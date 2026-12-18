import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import fontkit from "@pdf-lib/fontkit";
import nodemailer from "nodemailer";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { EmailAddress, MessageDetail } from "../shared/contracts";
import { formatAddressFull, formatFileSize, formatFullDate } from "../shared/format";
import { prepareEmailHtmlBody, stripEmailTrackers } from "../shared/html-doc";

const execFileAsync = promisify(execFile);

export interface ExportAttachmentInput {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface RenderEmailPdfOptions {
  locale?: string;
  showImages?: boolean;
  blockTrackers?: boolean;
  blockTrackingLinks?: boolean;
  renderer?: "auto" | "chromium" | "pdf-lib";
}

export interface BuildEmailExportHtmlOptions {
  locale?: string;
  showImages?: boolean;
  blockTrackers?: boolean;
  blockTrackingLinks?: boolean;
  imageCsp?: "none" | "data-only" | "allow-remote";
}

interface ResolvedChromiumBrowser {
  executablePath: string;
  isHeadlessShell: boolean;
}

interface FontBytesPair {
  regularBytes: Uint8Array | null;
  boldBytes: Uint8Array | null;
  isUnicode: boolean;
}

const FONT_CANDIDATES: ReadonlyArray<{ regular: string; bold?: string }> = [
  // macOS: Arial Unicode covers Latin + CJK + symbols in a single TTF
  { regular: "/System/Library/Fonts/Supplemental/Arial Unicode.ttf" },
  { regular: "/Library/Fonts/Arial Unicode.ttf" },
  // Linux: Noto Sans CJK / DejaVu / Liberation
  {
    regular: "/usr/share/fonts/opentype/noto/NotoSansSC-Regular.otf",
    bold: "/usr/share/fonts/opentype/noto/NotoSansSC-Bold.otf",
  },
  {
    regular: "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf",
    bold: "/usr/share/fonts/truetype/noto/NotoSansSC-Bold.ttf",
  },
  {
    regular: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    bold: "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  },
  {
    regular: "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    bold: "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  },
  // Windows: SimHei / Segoe UI / Arial
  { regular: "C:\\Windows\\Fonts\\simhei.ttf" },
  {
    regular: "C:\\Windows\\Fonts\\segoeui.ttf",
    bold: "C:\\Windows\\Fonts\\segoeuib.ttf",
  },
  {
    regular: "C:\\Windows\\Fonts\\arial.ttf",
    bold: "C:\\Windows\\Fonts\\arialbd.ttf",
  },
  // macOS Latin fallback
  {
    regular: "/System/Library/Fonts/Supplemental/Arial.ttf",
    bold: "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  },
];

let cachedFontBytes: FontBytesPair | null = null;
let cachedChromiumBrowser: ResolvedChromiumBrowser | null | undefined = undefined;

function resolveSystemFontBytes(): FontBytesPair {
  if (cachedFontBytes) return cachedFontBytes;

  for (const candidate of FONT_CANDIDATES) {
    if (!existsSync(candidate.regular)) continue;
    try {
      const regularBytes = readFileSync(candidate.regular);
      let boldBytes: Uint8Array | null = null;
      if (candidate.bold && existsSync(candidate.bold)) {
        try {
          boldBytes = readFileSync(candidate.bold);
        } catch {
          boldBytes = null;
        }
      }
      cachedFontBytes = {
        regularBytes,
        boldBytes,
        isUnicode: true,
      };
      return cachedFontBytes;
    } catch {
      continue;
    }
  }

  cachedFontBytes = { regularBytes: null, boldBytes: null, isUnicode: false };
  return cachedFontBytes;
}

function isHeadlessShellExecutable(executablePath: string): boolean {
  const name = basename(executablePath).toLowerCase();
  return name.includes("headless-shell") || name.includes("headless_shell");
}

function findPlaywrightChromium(cacheDirs: readonly string[]): ResolvedChromiumBrowser | null {
  for (const cacheDir of cacheDirs) {
    if (!cacheDir || !existsSync(cacheDir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(cacheDir);
    } catch {
      continue;
    }

    // Prefer chrome-headless-shell first (fast startup, lightweight PDF printing)
    const headlessShellDirs = entries
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort()
      .reverse();
    for (const dirName of headlessShellDirs) {
      const base = join(cacheDir, dirName);
      let subEntries: string[];
      try {
        subEntries = readdirSync(base);
      } catch {
        continue;
      }
      const candidates = [
        ...subEntries.map((sub) => join(base, sub, "chrome-headless-shell")),
        ...subEntries.map((sub) => join(base, sub, "chrome-headless-shell.exe")),
        ...subEntries.map((sub) => join(base, sub, "headless_shell")),
      ];
      for (const candidate of candidates) {
        if (existsSync(candidate)) {
          return { executablePath: candidate, isHeadlessShell: true };
        }
      }
    }

    // Fall back to Playwright full Chromium builds
    const chromiumDirs = entries
      .filter((name) => /^chromium-\d+/.test(name))
      .sort()
      .reverse();
    for (const dirName of chromiumDirs) {
      const base = join(cacheDir, dirName);
      let subEntries: string[];
      try {
        subEntries = readdirSync(base);
      } catch {
        continue;
      }
      for (const sub of subEntries) {
        const candidates = [
          join(base, sub, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          join(base, sub, "Chromium.app", "Contents", "MacOS", "Chromium"),
          join(base, sub, "chrome"),
          join(base, sub, "chrome.exe"),
        ];
        for (const candidate of candidates) {
          if (existsSync(candidate)) {
            return { executablePath: candidate, isHeadlessShell: false };
          }
        }
      }
    }
  }

  return null;
}

function findExecutableInPath(names: readonly string[]): string | null {
  const pathEnv = process.env.PATH ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = pathEnv.split(sep).filter(Boolean);
  for (const name of names) {
    for (const dir of dirs) {
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

export function resolveChromiumBrowser(): ResolvedChromiumBrowser | null {
  const envOverride =
    process.env.PASEO_EMAIL_PDF_BROWSER?.trim() ||
    process.env.CHROME_PATH?.trim() ||
    process.env.CHROMIUM_PATH?.trim();
  if (envOverride) {
    if (envOverride.toLowerCase() === "none") {
      return null;
    }
    if (existsSync(envOverride)) {
      return {
        executablePath: envOverride,
        isHeadlessShell: isHeadlessShellExecutable(envOverride),
      };
    }
  }

  if (cachedChromiumBrowser !== undefined) {
    if (cachedChromiumBrowser === null || existsSync(cachedChromiumBrowser.executablePath)) {
      return cachedChromiumBrowser;
    }
    cachedChromiumBrowser = undefined;
  }

  const home = homedir();
  const playwrightDirs: string[] = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    playwrightDirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  if (process.platform === "darwin") {
    playwrightDirs.push(join(home, "Library", "Caches", "ms-playwright"));
  } else if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    playwrightDirs.push(join(localAppData, "ms-playwright"));
  } else {
    const xdgCache = process.env.XDG_CACHE_HOME || join(home, ".cache");
    playwrightDirs.push(join(xdgCache, "ms-playwright"));
  }

  const playwrightBrowser = findPlaywrightChromium(playwrightDirs);
  if (playwrightBrowser) {
    cachedChromiumBrowser = playwrightBrowser;
    return playwrightBrowser;
  }

  const platformCandidates: string[] = [];
  if (process.platform === "darwin") {
    const appRoots = ["/Applications", join(home, "Applications")];
    const macBrowsers: ReadonlyArray<[string, string]> = [
      ["Google Chrome.app", "Google Chrome"],
      ["Microsoft Edge.app", "Microsoft Edge"],
      ["Brave Browser.app", "Brave Browser"],
      ["Chromium.app", "Chromium"],
      ["Arc.app", "Arc"],
      ["Vivaldi.app", "Vivaldi"],
      ["Google Chrome Canary.app", "Google Chrome Canary"],
    ];
    for (const root of appRoots) {
      for (const [app, bin] of macBrowsers) {
        platformCandidates.push(join(root, app, "Contents", "MacOS", bin));
      }
    }
  } else if (process.platform === "win32") {
    const roots = [
      process.env.PROGRAMFILES,
      process.env["PROGRAMFILES(X86)"],
      process.env.LOCALAPPDATA,
    ].filter((v): v is string => Boolean(v));
    for (const root of roots) {
      platformCandidates.push(
        join(root, "Google", "Chrome", "Application", "chrome.exe"),
        join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
        join(root, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
      );
    }
  } else {
    platformCandidates.push(
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/microsoft-edge",
      "/usr/bin/brave-browser",
      "/snap/bin/chromium",
    );
  }

  for (const candidate of platformCandidates) {
    if (existsSync(candidate)) {
      cachedChromiumBrowser = {
        executablePath: candidate,
        isHeadlessShell: isHeadlessShellExecutable(candidate),
      };
      return cachedChromiumBrowser;
    }
  }

  if (process.platform !== "win32") {
    const fromPath = findExecutableInPath([
      "chromium",
      "chromium-browser",
      "google-chrome",
      "google-chrome-stable",
      "microsoft-edge",
      "brave-browser",
    ]);
    if (fromPath) {
      cachedChromiumBrowser = {
        executablePath: fromPath,
        isHeadlessShell: isHeadlessShellExecutable(fromPath),
      };
      return cachedChromiumBrowser;
    }
  }

  cachedChromiumBrowser = null;
  return null;
}

function stripCrLf(value: string): string {
  return value.replace(/[\r\n]+/g, "");
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type NodemailerAddress = { name: string; address: string } | string;

function toNodemailerAddress(addr: EmailAddress): NodemailerAddress | undefined {
  const name = addr.name ? stripCrLf(addr.name).trim() : "";
  const address = stripCrLf(addr.address).trim();
  if (!address || address.startsWith("@")) return undefined;
  return name ? { name, address } : address;
}

function toNodemailerAddressList(
  addrs?: readonly EmailAddress[],
): NodemailerAddress[] | undefined {
  if (!addrs || addrs.length === 0) return undefined;
  const mapped = addrs
    .map(toNodemailerAddress)
    .filter((entry): entry is NodemailerAddress => entry !== undefined);
  return mapped.length > 0 ? mapped : undefined;
}

export async function synthesizeEmlBuffer(
  detail: MessageDetail,
  attachments: readonly ExportAttachmentInput[] = [],
): Promise<Buffer> {
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  });

  const parsedDate = detail.date ? new Date(detail.date) : null;
  const validDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : undefined;

  const messageId = detail.messageId ? stripCrLf(detail.messageId).trim() || undefined : undefined;
  const inReplyTo = detail.inReplyTo ? stripCrLf(detail.inReplyTo).trim() || undefined : undefined;
  const references = detail.references
    ?.map((ref) => stripCrLf(ref).trim())
    .filter(Boolean);

  const compiled = await composer.sendMail({
    from: toNodemailerAddress(detail.from),
    replyTo: toNodemailerAddressList(detail.replyTo),
    to: toNodemailerAddressList(detail.to),
    cc: toNodemailerAddressList(detail.cc),
    bcc: toNodemailerAddressList(detail.bcc),
    subject: stripCrLf(detail.subject),
    date: validDate,
    messageId,
    inReplyTo,
    references: references && references.length > 0 ? references : undefined,
    text: detail.text,
    html: detail.html ?? undefined,
    attachments:
      attachments.length > 0
        ? attachments.map((att) => ({
            filename: att.filename,
            content: att.content,
            contentType: att.contentType || "application/octet-stream",
          }))
        : undefined,
  });

  if (Buffer.isBuffer(compiled.message)) {
    return compiled.message;
  }
  return Buffer.from(String(compiled.message ?? ""), "utf8");
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
  middot: "·",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  times: "×",
  divide: "÷",
  plusmn: "±",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&#x([0-9a-fA-F]{1,7});?|&#([0-9]{1,8});?|&([a-zA-Z][a-zA-Z0-9]{1,12});/g,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (named) {
        const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return match;
    },
  );
}

function pdfLabelsForLocale(locale: string | undefined) {
  const isZh = (locale ?? "").toLowerCase().startsWith("zh");
  if (isZh) {
    return {
      noSubject: "(无主题)",
      from: "发件人",
      replyTo: "回复至",
      to: "收件人",
      cc: "抄送",
      bcc: "密送",
      date: "日期时间",
      attachments: "附件",
      attachmentsTitle: (count: number) => `附件 (${count})`,
    };
  }
  return {
    noSubject: "(No Subject)",
    from: "From",
    replyTo: "Reply-To",
    to: "To",
    cc: "Cc",
    bcc: "Bcc",
    date: "Date",
    attachments: "Attachments",
    attachmentsTitle: (count: number) => `Attachments (${count})`,
  };
}

function stripDangerousActiveTags(html: string): string {
  return html
    .replace(/<(script|iframe|object|noscript|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:script|iframe|object|embed|meta|link|base)\b[^>]*\/?>/gi, "");
}

function buildPlainTextBodyHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return `<div class="paseo-pdf-plain"></div>`;
  }

  const blocks = normalized.split(/\n{2,}/);
  const parts: string[] = [];
  for (const para of blocks) {
    const lines = para.split("\n");
    const allQuoted = lines.every((line) => line.trim() === "" || line.trimStart().startsWith(">"));
    if (allQuoted && lines.some((line) => line.trimStart().startsWith(">"))) {
      const unquoted = lines
        .map((line) => line.replace(/^\s*>\s?/, ""))
        .join("\n")
        .trim();
      if (unquoted) {
        parts.push(
          `<blockquote class="paseo-pdf-plain-quote">${escapeHtml(unquoted)}</blockquote>`,
        );
      }
    } else if (para.trim()) {
      parts.push(`<p class="paseo-pdf-plain-para">${escapeHtml(para.trim())}</p>`);
    }
  }

  return `<div class="paseo-pdf-plain">${parts.join("\n")}</div>`;
}

export function buildEmailExportHtml(
  detail: MessageDetail,
  options?: BuildEmailExportHtmlOptions,
): string {
  const locale = options?.locale ?? "en";
  const showImages = options?.showImages ?? false;
  const blockTrackers = options?.blockTrackers ?? true;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const labels = pdfLabelsForLocale(locale);
  const imageCsp = options?.imageCsp ?? (showImages ? "allow-remote" : "none");

  const subjectText = detail.subject.trim() || labels.noSubject;
  const fromText = formatAddressFull(detail.from);
  const metaRows: Array<{ label: string; value: string }> = [
    { label: labels.from, value: fromText },
  ];
  if (detail.replyTo && detail.replyTo.length > 0) {
    metaRows.push({
      label: labels.replyTo,
      value: detail.replyTo.map(formatAddressFull).join(", "),
    });
  }
  if (detail.to.length > 0) {
    metaRows.push({
      label: labels.to,
      value: detail.to.map(formatAddressFull).join(", "),
    });
  }
  if (detail.cc && detail.cc.length > 0) {
    metaRows.push({
      label: labels.cc,
      value: detail.cc.map(formatAddressFull).join(", "),
    });
  }
  if (detail.bcc && detail.bcc.length > 0) {
    metaRows.push({
      label: labels.bcc,
      value: detail.bcc.map(formatAddressFull).join(", "),
    });
  }
  const formattedDate = formatFullDate(detail.date, locale) || detail.date;
  if (formattedDate) {
    metaRows.push({ label: labels.date, value: formattedDate });
  }
  if (detail.attachments.length > 0) {
    const totalBytes = detail.attachments.reduce((sum, a) => sum + a.size, 0);
    metaRows.push({
      label: labels.attachments,
      value: `${detail.attachments.length} (${formatFileSize(totalBytes)})`,
    });
  }

  const hasHtml = typeof detail.html === "string" && detail.html.trim().length > 0;
  let emailHeadStyles: string[] = [];
  let emailBodyHtml: string;

  if (hasHtml) {
    const prepared = prepareEmailHtmlBody(detail.html!, {
      showImages,
      blockTrackers,
      blockTrackingLinks,
      preserveImageAlt: false,
      senderDomain: detail.from.address,
    });
    emailHeadStyles = prepared.headStyles;
    emailBodyHtml = stripDangerousActiveTags(prepared.bodyHtml);
  } else {
    emailBodyHtml = buildPlainTextBodyHtml(detail.text || "");
  }

  const imgSrcDirective =
    imageCsp === "none"
      ? "img-src 'none'"
      : imageCsp === "data-only"
        ? "img-src data:"
        : "img-src data: https: http:";
  const cspContent = [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    imgSrcDirective,
    "style-src 'unsafe-inline'",
    "font-src data:",
  ].join("; ");

  const referrerMeta =
    blockTrackers || blockTrackingLinks ? `\n<meta name="referrer" content="no-referrer" />` : "";
  const extraHeadStyles = emailHeadStyles.length > 0 ? `\n${emailHeadStyles.join("\n")}` : "";
  const hideImagesGuardCss = showImages
    ? ""
    : "\n  img, picture, source, svg, video, canvas, object, embed, iframe { display: none !important; }";

  const metaRowsHtml = metaRows
    .map(
      (row) =>
        `<div class="paseo-pdf-meta-row"><div class="paseo-pdf-meta-label">${escapeHtml(row.label)}</div><div class="paseo-pdf-meta-value">${escapeHtml(row.value)}</div></div>`,
    )
    .join("\n");

  const attachmentsHtml =
    detail.attachments.length > 0
      ? `\n<section id="paseo-pdf-attachments">
  <div class="paseo-pdf-att-title">${escapeHtml(labels.attachmentsTitle(detail.attachments.length))}</div>
  <ul class="paseo-pdf-att-list">
    ${detail.attachments
      .map(
        (att) =>
          `<li class="paseo-pdf-att-item">${escapeHtml(att.filename)} <span class="paseo-pdf-att-size">(${escapeHtml(formatFileSize(att.size))})</span></li>`,
      )
      .join("\n    ")}
  </ul>
</section>`
      : "";

  return `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta http-equiv="Content-Security-Policy" content="${cspContent}" />
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />${referrerMeta}
<title>${escapeHtml(subjectText)}</title>
<style>
  @page {
    size: A4;
    margin: 14mm 12mm;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #1f2937;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13.5px;
    line-height: 1.6;
    word-wrap: break-word;
    overflow-wrap: anywhere;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .paseo-mail-root {
    box-sizing: border-box;
    max-width: 100%;
    padding: 0;
    overflow-x: hidden;
  }
  .paseo-mail-root img { max-width: 100%; height: auto; }
  .paseo-mail-root table { max-width: 100%; }
  .paseo-mail-root a { color: #2563eb; }
  .paseo-mail-root blockquote {
    margin: 10px 0;
    padding: 0 0 0 12px;
    border-left: 2px solid #d1d5db;
    color: #4b5563;
  }
  .paseo-mail-root pre, .paseo-mail-root code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .paseo-mail-root hr {
    border: none;
    border-top: 1px solid #e5e7eb;
    margin: 14px 0;
  }
  .paseo-pdf-plain {
    white-space: normal;
  }
  .paseo-pdf-plain-para {
    margin: 0 0 10px 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .paseo-pdf-plain-quote {
    margin: 0 0 10px 0;
    padding: 2px 0 2px 12px;
    border-left: 2px solid #cbd5e1;
    color: #4b5563;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
</style>${extraHeadStyles}
<style>
  html, body {
    background: #ffffff !important;
    margin: 0 !important;
    padding: 0 !important;
  }
  #paseo-pdf-header, #paseo-pdf-header *, #paseo-pdf-attachments, #paseo-pdf-attachments * {
    box-sizing: border-box !important;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
    text-align: left !important;
    background: transparent !important;
  }
  #paseo-pdf-header {
    margin: 0 0 16px 0 !important;
    padding: 0 0 12px 0 !important;
    border-bottom: 1px solid #d1d5db !important;
    break-inside: avoid;
  }
  #paseo-pdf-header .paseo-pdf-subject {
    margin: 0 0 10px 0 !important;
    padding: 0 !important;
    font-size: 18px !important;
    font-weight: 700 !important;
    line-height: 1.35 !important;
    color: #111827 !important;
    word-break: break-word !important;
  }
  #paseo-pdf-header .paseo-pdf-meta {
    display: flex !important;
    flex-direction: column !important;
    gap: 4px !important;
  }
  #paseo-pdf-header .paseo-pdf-meta-row {
    display: flex !important;
    flex-direction: row !important;
    align-items: baseline !important;
    gap: 10px !important;
    font-size: 12px !important;
    line-height: 1.45 !important;
  }
  #paseo-pdf-header .paseo-pdf-meta-label {
    flex: 0 0 76px !important;
    width: 76px !important;
    text-align: right !important;
    font-weight: 600 !important;
    color: #6b7280 !important;
  }
  #paseo-pdf-header .paseo-pdf-meta-value {
    flex: 1 1 auto !important;
    min-width: 0 !important;
    color: #1f2937 !important;
    word-break: break-word !important;
  }
  #paseo-pdf-attachments {
    margin: 18px 0 0 0 !important;
    padding: 12px 0 0 0 !important;
    border-top: 1px solid #d1d5db !important;
    break-inside: avoid;
  }
  #paseo-pdf-attachments .paseo-pdf-att-title {
    margin: 0 0 6px 0 !important;
    font-size: 12.5px !important;
    font-weight: 700 !important;
    color: #1f2937 !important;
  }
  #paseo-pdf-attachments .paseo-pdf-att-list {
    margin: 0 !important;
    padding: 0 0 0 18px !important;
    list-style: disc !important;
  }
  #paseo-pdf-attachments .paseo-pdf-att-item {
    margin: 2px 0 !important;
    font-size: 12px !important;
    line-height: 1.45 !important;
    color: #374151 !important;
  }
  #paseo-pdf-attachments .paseo-pdf-att-size {
    color: #6b7280 !important;
  }
  .paseo-mail-root img {
    max-width: 100% !important;
    height: auto !important;
  }${hideImagesGuardCss}
</style>
</head>
<body>
<header id="paseo-pdf-header">
  <h1 class="paseo-pdf-subject">${escapeHtml(subjectText)}</h1>
  <div class="paseo-pdf-meta">
${metaRowsHtml}
  </div>
</header>
<main class="paseo-mail-root">${emailBodyHtml}</main>${attachmentsHtml}
</body>
</html>`;
}

const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_FETCHED_IMAGE_BYTES = 20 * 1024 * 1024;
const ALLOWED_FETCHED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
]);

function detectImageMimeFromMagic(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return "image/gif";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

async function fetchImageAsDataUri(url: string, timeoutMs = 4_000): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(parsed.href, {
      redirect: "follow",
      referrerPolicy: "no-referrer",
      headers: { Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5" },
      signal: controller.signal as unknown as NonNullable<Parameters<typeof fetch>[1]>["signal"],
    });
    if (!res.ok) return null;
    const contentLength = Number.parseInt(res.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_INLINE_IMAGE_BYTES) {
      return null;
    }
    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.length === 0 || rawBuf.length > MAX_INLINE_IMAGE_BYTES) {
      return null;
    }
    const headerMime = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const sniffed = detectImageMimeFromMagic(rawBuf);
    const mime =
      headerMime && ALLOWED_FETCHED_IMAGE_MIMES.has(headerMime)
        ? headerMime === "image/jpg"
          ? "image/jpeg"
          : headerMime
        : sniffed;
    if (!mime) return null;
    return `data:${mime};base64,${rawBuf.toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function inlineReachableRemoteImagesInHtml(rawHtml: string, timeoutMs = 4_000): Promise<string> {
  const urlMatches = new Set<string>();
  const imgTagRe = /<img\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = imgTagRe.exec(rawHtml)) !== null) {
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[0]);
    const decoded = decodeHtmlEntities((srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "").trim());
    if (/^https?:\/\//i.test(decoded)) {
      urlMatches.add(decoded);
    }
  }

  if (urlMatches.size === 0) return rawHtml;

  let totalBytes = 0;
  const resolvedMap = new Map<string, string | null>();
  const urls = Array.from(urlMatches).slice(0, 24);
  await Promise.all(
    urls.map(async (url) => {
      const dataUri = await fetchImageAsDataUri(url, timeoutMs);
      if (dataUri) {
        const estimatedBytes = Math.ceil((dataUri.length * 3) / 4);
        if (totalBytes + estimatedBytes <= MAX_TOTAL_FETCHED_IMAGE_BYTES) {
          totalBytes += estimatedBytes;
          resolvedMap.set(url, dataUri);
          return;
        }
      }
      resolvedMap.set(url, null);
    }),
  );

  return rawHtml.replace(imgTagRe, (tag) => {
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (!srcMatch) return tag;
    const decoded = decodeHtmlEntities((srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "").trim());
    if (!/^https?:\/\//i.test(decoded)) return tag;
    const inlined = resolvedMap.get(decoded);
    if (!inlined) {
      // Remove unreachable/hanging image tag instead of rendering a broken image box
      return "";
    }
    return tag.replace(srcMatch[0], () => `src="${inlined}"`);
  });
}

async function runChromiumPrintToPdf(
  browser: ResolvedChromiumBrowser,
  html: string,
  timeoutMs: number,
  useLegacyHeadlessFlag = false,
): Promise<Buffer> {
  const tempDir = await mkdtemp(join(tmpdir(), "paseo-email-pdf-"));
  try {
    const htmlPath = join(tempDir, "email.html");
    const pdfPath = join(tempDir, "email.pdf");
    const profileDir = join(tempDir, "profile");
    await writeFile(htmlPath, html, "utf8");

    const args: string[] = [];
    if (!browser.isHeadlessShell) {
      args.push(useLegacyHeadlessFlag ? "--headless" : "--headless=new");
    }
    args.push(
      "--disable-gpu",
      "--no-first-run",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-default-apps",
      "--mute-audio",
      "--hide-scrollbars",
      "--run-all-compositor-stages-before-draw",
    );
    if (process.platform === "linux") {
      args.push("--no-sandbox");
    }
    args.push(
      `--user-data-dir=${profileDir}`,
      "--no-pdf-header-footer",
      `--print-to-pdf=${pdfPath}`,
      pathToFileURL(htmlPath).href,
    );

    await execFileAsync(browser.executablePath, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });

    const pdfBuf = await readFile(pdfPath);
    if (pdfBuf.length < 16 || pdfBuf.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new Error("Chromium did not produce a valid PDF buffer");
    }
    return pdfBuf;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function renderEmailPdfWithChromium(
  detail: MessageDetail,
  options: { locale?: string; showImages: boolean; blockTrackers: boolean; blockTrackingLinks: boolean },
): Promise<Buffer | null> {
  const browser = resolveChromiumBrowser();
  if (!browser) return null;

  const html = buildEmailExportHtml(detail, {
    locale: options.locale,
    showImages: options.showImages,
    blockTrackers: options.blockTrackers,
    blockTrackingLinks: options.blockTrackingLinks,
    imageCsp: options.showImages ? "allow-remote" : "none",
  });
  const timeoutMs = options.showImages ? 20_000 : 12_000;

  try {
    return await runChromiumPrintToPdf(browser, html, timeoutMs, false);
  } catch (err) {
    const timedOut =
      err instanceof Error &&
      ("killed" in err && Boolean((err as { killed?: boolean }).killed) ||
        ("code" in err && (err as { code?: unknown }).code === "ETIMEDOUT"));

    // Older Chromium builds may not support --headless=new
    if (!timedOut && !browser.isHeadlessShell) {
      try {
        return await runChromiumPrintToPdf(browser, html, timeoutMs, true);
      } catch {
        // Fall through to recovery/fallback
      }
    }

    // If a hanging remote image timed out Chromium when showImages=true,
    // inline reachable images with tight per-image timeouts and print offline.
    if (timedOut && options.showImages && detail.html) {
      try {
        const cleanedForInline =
          options.blockTrackers || options.blockTrackingLinks
            ? stripEmailTrackers(detail.html, {
                senderDomain: detail.from.address,
                blockTrackers: options.blockTrackers,
                blockTrackingLinks: options.blockTrackingLinks,
              }).html
            : detail.html;
        const inlinedHtml = await inlineReachableRemoteImagesInHtml(cleanedForInline, 4_000);
        const offlineExportHtml = buildEmailExportHtml(
          { ...detail, html: inlinedHtml },
          {
            locale: options.locale,
            showImages: true,
            blockTrackers: options.blockTrackers,
            blockTrackingLinks: options.blockTrackingLinks,
            imageCsp: "data-only",
          },
        );
        return await runChromiumPrintToPdf(browser, offlineExportHtml, 12_000, false);
      } catch {
        // Fall back to pdf-lib
      }
    }

    return null;
  }
}

export type PdfBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string; links?: Array<{ label: string; href: string }> }
  | { type: "blockquote"; text: string }
  | { type: "listItem"; bullet: string; text: string; depth: number }
  | { type: "code"; text: string }
  | { type: "table"; rows: string[][] }
  | { type: "hr" }
  | { type: "image"; kind: "png" | "jpg"; buffer: Buffer; alt?: string };

const DATA_IMAGE_RE = /^data:image\/(png|jpe?g);base64,([a-zA-Z0-9+/=\s]+)$/i;

function decodeSafeDataImage(src: string): { kind: "png" | "jpg"; buffer: Buffer } | null {
  const trimmed = src.trim();
  const match = DATA_IMAGE_RE.exec(trimmed);
  if (!match) return null;
  const kind = match[1].toLowerCase() === "png" ? "png" : "jpg";
  const b64 = match[2].replace(/\s+/g, "");
  if (b64.length > Math.ceil((MAX_INLINE_IMAGE_BYTES * 4) / 3) + 4) {
    return null;
  }
  const buffer = Buffer.from(b64, "base64");
  if (buffer.length === 0 || buffer.length > MAX_INLINE_IMAGE_BYTES) return null;
  return { kind, buffer };
}

function normalizeInlineText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractInlineTextWithLinks(fragment: string): {
  text: string;
  links: Array<{ label: string; href: string }>;
} {
  const links: Array<{ label: string; href: string }> = [];
  const withBr = fragment.replace(/<br\s*\/?>/gi, "\n");
  const withLinks = withBr.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi,
    (_m, dq: string | undefined, sq: string | undefined, uq: string | undefined, inner: string) => {
      const href = decodeHtmlEntities((dq ?? sq ?? uq ?? "").trim());
      const label = normalizeInlineText(decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")));
      if (href && /^https?:\/\//i.test(href)) {
        if (label && label !== href) {
          links.push({ label, href });
          return `${label} (${href})`;
        }
        links.push({ label: href, href });
        return href;
      }
      return label || href;
    },
  );
  const stripped = withLinks.replace(/<[^>]+>/g, "");
  return {
    text: normalizeInlineText(decodeHtmlEntities(stripped)),
    links,
  };
}

function extractHtmlBody(rawHtml: string): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(rawHtml);
  let body = bodyMatch ? bodyMatch[1] : rawHtml;
  body = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(?:head|style|script|noscript|title|meta|link)\b[^>]*>[\s\S]*?<\/(?:head|style|script|noscript|title)\s*>/gi,
      "",
    )
    .replace(/<(?:meta|link|base)\b[^>]*\/?>/gi, "");
  return body;
}

function extractTableRows(tableHtml: string): string[][] {
  const rows: string[][] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tableHtml)) !== null) {
    const rowHtml = trMatch[1] ?? "";
    const cells: string[] = [];
    const cellRe = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)\s*>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowHtml)) !== null) {
      const { text } = extractInlineTextWithLinks(cellMatch[1] ?? "");
      cells.push(text.replace(/\n+/g, " ").trim());
    }
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  return rows;
}

function isSimpleDataTable(tableHtml: string): boolean {
  if (/<table\b/i.test(tableHtml.replace(/^<table\b[^>]*>/i, ""))) return false;
  const rows = extractTableRows(tableHtml);
  if (rows.length < 2) return false;
  const maxCols = rows.reduce((max, r) => Math.max(max, r.length), 0);
  return maxCols >= 2 && maxCols <= 6 && rows.length <= 40;
}

export function extractPdfBlocksFromHtml(
  rawHtml: string,
  options?: {
    showImages?: boolean;
    blockTrackers?: boolean;
    blockTrackingLinks?: boolean;
    senderDomain?: string;
  },
): PdfBlock[] {
  const showImages = options?.showImages ?? false;
  const blockTrackers = options?.blockTrackers ?? true;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const cleanedHtml =
    blockTrackers || blockTrackingLinks
      ? stripEmailTrackers(rawHtml, {
          senderDomain: options?.senderDomain,
          blockTrackers,
          blockTrackingLinks,
        }).html
      : rawHtml;
  const body = extractHtmlBody(cleanedHtml);

  const blocks: PdfBlock[] = [];
  const tokenRe =
    /<(h[1-6]|pre|blockquote|ul|ol|table|p|div|li)\b[^>]*>[\s\S]*?<\/\1\s*>|<hr\b[^>]*\/?>|<img\b[^>]*\/?>/gi;

  const pushInlineChunk = (chunk: string) => {
    const { text, links } = extractInlineTextWithLinks(chunk);
    if (text) {
      blocks.push({ type: "paragraph", text, links: links.length > 0 ? links : undefined });
    }
  };

  const walkFragment = (html: string, listDepth = 0) => {
    let cursor = 0;
    const re = new RegExp(tokenRe.source, "gi");
    let match: RegExpExecArray | null;

    while ((match = re.exec(html)) !== null) {
      if (match.index > cursor) {
        pushInlineChunk(html.slice(cursor, match.index));
      }

      const full = match[0];
      const tag = (match[1] ?? "").toLowerCase();

      if (!tag) {
        if (/^<hr\b/i.test(full)) {
          blocks.push({ type: "hr" });
        } else if (/^<img\b/i.test(full)) {
          // When images were NOT loaded (showImages === false), omit images completely
          // without adding placeholder text.
          if (showImages) {
            const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(full);
            const alt = decodeHtmlEntities((altMatch?.[1] ?? altMatch?.[2] ?? altMatch?.[3] ?? "").trim());
            const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(full);
            const src = decodeHtmlEntities((srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "").trim());
            const img = src ? decodeSafeDataImage(src) : null;
            if (img) {
              blocks.push({ type: "image", kind: img.kind, buffer: img.buffer, alt: alt || undefined });
            }
          }
        }
        cursor = re.lastIndex;
        continue;
      }

      const inner = full.replace(/^<[^>]+>/, "").replace(/<\/[^>]+>$/, "");

      if (/^h[1-6]$/.test(tag)) {
        const level = Number.parseInt(tag[1], 10);
        const { text } = extractInlineTextWithLinks(inner);
        if (text) {
          blocks.push({ type: "heading", level, text });
        }
      } else if (tag === "pre") {
        const codeText = decodeHtmlEntities(inner.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""))
          .replace(/\r\n?/g, "\n")
          .replace(/^\n+|\n+$/g, "");
        if (codeText) {
          blocks.push({ type: "code", text: codeText });
        }
      } else if (tag === "blockquote") {
        const { text } = extractInlineTextWithLinks(inner);
        if (text) {
          blocks.push({ type: "blockquote", text });
        }
      } else if (tag === "ul" || tag === "ol") {
        const ordered = tag === "ol";
        const liRe = /<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi;
        let liMatch: RegExpExecArray | null;
        let idx = 1;
        let foundItems = false;
        while ((liMatch = liRe.exec(inner)) !== null) {
          foundItems = true;
          const { text } = extractInlineTextWithLinks(liMatch[1] ?? "");
          if (text) {
            blocks.push({
              type: "listItem",
              bullet: ordered ? `${idx}.` : "•",
              text,
              depth: listDepth,
            });
            idx += 1;
          }
        }
        if (!foundItems) {
          walkFragment(inner, listDepth + 1);
        }
      } else if (tag === "table") {
        if (isSimpleDataTable(full)) {
          const rows = extractTableRows(full);
          if (rows.length > 0) {
            blocks.push({ type: "table", rows });
          }
        } else {
          const cellRe = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)\s*>/gi;
          let cellMatch: RegExpExecArray | null;
          let foundCell = false;
          while ((cellMatch = cellRe.exec(inner)) !== null) {
            foundCell = true;
            walkFragment(cellMatch[1] ?? "", listDepth);
          }
          if (!foundCell) {
            walkFragment(inner, listDepth);
          }
        }
      } else if (tag === "div" || tag === "p") {
        if (/<(?:h[1-6]|pre|blockquote|ul|ol|table|p|div|hr|img)\b/i.test(inner)) {
          walkFragment(inner, listDepth);
        } else {
          pushInlineChunk(inner);
        }
      } else if (tag === "li") {
        const { text } = extractInlineTextWithLinks(inner);
        if (text) {
          blocks.push({ type: "listItem", bullet: "•", text, depth: listDepth });
        }
      }

      cursor = re.lastIndex;
    }

    if (cursor < html.length) {
      pushInlineChunk(html.slice(cursor));
    }
  };

  walkFragment(body, 0);
  return blocks;
}

function extractPdfBlocksFromPlainText(text: string): PdfBlock[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const blocks: PdfBlock[] = [];
  const paragraphs = normalized.split(/\n{2,}/);
  for (const para of paragraphs) {
    const lines = para.split("\n");
    const allQuoted = lines.every((line) => line.trim() === "" || line.trimStart().startsWith(">"));
    if (allQuoted && lines.some((line) => line.trimStart().startsWith(">"))) {
      const unquoted = lines
        .map((line) => line.replace(/^\s*>\s?/, ""))
        .join("\n")
        .trim();
      if (unquoted) {
        blocks.push({ type: "blockquote", text: unquoted });
      }
    } else {
      const cleaned = para.trim();
      if (cleaned) {
        blocks.push({ type: "paragraph", text: cleaned });
      }
    }
  }
  return blocks;
}

function sanitizePdfText(text: string, isUnicode: boolean): string {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  if (isUnicode) return normalized;
  return normalized.replace(/[^\u0020-\u007e\u00a0-\u00ff\n]/g, "?");
}

function safeMeasureWidth(font: PDFFont, text: string, size: number): number {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    return text.length * size * 0.6;
  }
}

function wrapSingleLine(
  line: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string[] {
  if (!line) return [""];
  if (safeMeasureWidth(font, line, fontSize) <= maxWidth) return [line];

  const out: string[] = [];
  const chars = Array.from(line);
  let current = "";
  let lastBreakIdx = -1;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = current + ch;
    if (safeMeasureWidth(font, next, fontSize) <= maxWidth) {
      current = next;
      if (ch === " " || ch === "-" || ch === "/") {
        lastBreakIdx = current.length;
      }
    } else {
      if (lastBreakIdx > 0 && current.length - lastBreakIdx < 24) {
        const head = current.slice(0, lastBreakIdx).trimEnd();
        const tail = current.slice(lastBreakIdx).trimStart();
        if (head) out.push(head);
        current = tail + ch;
      } else {
        if (current) out.push(current.trimEnd());
        current = ch === " " ? "" : ch;
      }
      lastBreakIdx = -1;
      if (current && safeMeasureWidth(font, current, fontSize) > maxWidth && Array.from(current).length > 1) {
        const subChars = Array.from(current);
        const last = subChars.pop() ?? "";
        if (subChars.length > 0) out.push(subChars.join(""));
        current = last;
      }
    }
  }

  if (current) out.push(current.trimEnd());
  return out.length > 0 ? out : [""];
}

function wrapTextToLines(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string[] {
  const result: string[] = [];
  const rawLines = text.split("\n");
  for (const rawLine of rawLines) {
    result.push(...wrapSingleLine(rawLine, font, fontSize, maxWidth));
  }
  return result;
}

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 48;
const MARGIN_TOP = 48;
const MARGIN_BOTTOM = 54;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

const COLOR_HEADING = rgb(0.067, 0.094, 0.153); // #111827
const COLOR_TEXT = rgb(0.122, 0.161, 0.216); // #1F2937
const COLOR_MUTED = rgb(0.42, 0.447, 0.502); // #6B7280
const COLOR_QUOTE = rgb(0.294, 0.333, 0.388); // #4B5563
const COLOR_BORDER = rgb(0.82, 0.835, 0.859); // #D1D5DB
const COLOR_BORDER_LIGHT = rgb(0.898, 0.906, 0.922); // #E5E7EB
const COLOR_QUOTE_BAR = rgb(0.796, 0.835, 0.882); // #CBD5E1
const COLOR_CODE_BG = rgb(0.953, 0.957, 0.965); // #F3F4F6
const COLOR_FOOTER = rgb(0.612, 0.639, 0.686); // #9CA3AF

async function renderEmailPdfWithPdfLib(
  detail: MessageDetail,
  options: { locale?: string; showImages: boolean; blockTrackers: boolean; blockTrackingLinks: boolean },
): Promise<Buffer> {
  const locale = options.locale ?? "en";
  const { showImages, blockTrackers, blockTrackingLinks } = options;
  const labels = pdfLabelsForLocale(locale);

  const pdfDoc = await PDFDocument.create();
  const fontBytes = resolveSystemFontBytes();

  let regularFont: PDFFont;
  let boldFont: PDFFont;
  let isUnicode = false;

  if (fontBytes.regularBytes) {
    try {
      pdfDoc.registerFontkit(fontkit);
      regularFont = await pdfDoc.embedFont(fontBytes.regularBytes, { subset: true });
      boldFont = fontBytes.boldBytes
        ? await pdfDoc.embedFont(fontBytes.boldBytes, { subset: true })
        : regularFont;
      isUnicode = true;
    } catch {
      regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
      boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
      isUnicode = false;
    }
  } else {
    regularFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    isUnicode = false;
  }

  const clean = (value: string) => sanitizePdfText(value, isUnicode);
  const subjectText = clean(detail.subject.trim() || labels.noSubject);
  const fromText = clean(formatAddressFull(detail.from));

  pdfDoc.setTitle(subjectText);
  pdfDoc.setAuthor(fromText);
  pdfDoc.setCreator("Paseo Email");

  const pages: PDFPage[] = [];
  let page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  pages.push(page);
  let cursorY = PAGE_HEIGHT - MARGIN_TOP;

  const addNewPage = () => {
    page = pdfDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    pages.push(page);
    cursorY = PAGE_HEIGHT - MARGIN_TOP;
  };

  const ensureSpace = (heightNeeded: number) => {
    if (cursorY - heightNeeded < MARGIN_BOTTOM) {
      addNewPage();
    }
  };

  const drawSafeText = (
    targetPage: PDFPage,
    text: string,
    opts: { x: number; y: number; size: number; font: PDFFont; color: ReturnType<typeof rgb> },
  ) => {
    if (!text) return;
    try {
      targetPage.drawText(text, opts);
    } catch {
      targetPage.drawText(sanitizePdfText(text, false), opts);
    }
  };

  const drawWrappedLines = (
    lines: readonly string[],
    opts: {
      x: number;
      size: number;
      lineHeight: number;
      font: PDFFont;
      color: ReturnType<typeof rgb>;
      quoteBarX?: number;
    },
  ) => {
    for (const line of lines) {
      ensureSpace(opts.lineHeight);
      const baselineY = cursorY - opts.size;
      if (opts.quoteBarX !== undefined) {
        page.drawLine({
          start: { x: opts.quoteBarX, y: cursorY },
          end: { x: opts.quoteBarX, y: cursorY - opts.lineHeight },
          thickness: 2,
          color: COLOR_QUOTE_BAR,
        });
      }
      drawSafeText(page, line, {
        x: opts.x,
        y: baselineY,
        size: opts.size,
        font: opts.font,
        color: opts.color,
      });
      cursorY -= opts.lineHeight;
    }
  };

  // 1. Subject heading
  const subjectLines = wrapTextToLines(subjectText, boldFont, 15, CONTENT_WIDTH);
  drawWrappedLines(subjectLines, {
    x: MARGIN_X,
    size: 15,
    lineHeight: 20,
    font: boldFont,
    color: COLOR_HEADING,
  });
  cursorY -= 8;

  // 2. Metadata header rows
  const metaRows: Array<{ label: string; value: string }> = [
    { label: labels.from, value: fromText },
  ];
  if (detail.replyTo && detail.replyTo.length > 0) {
    metaRows.push({
      label: labels.replyTo,
      value: clean(detail.replyTo.map(formatAddressFull).join(", ")),
    });
  }
  if (detail.to.length > 0) {
    metaRows.push({
      label: labels.to,
      value: clean(detail.to.map(formatAddressFull).join(", ")),
    });
  }
  if (detail.cc && detail.cc.length > 0) {
    metaRows.push({
      label: labels.cc,
      value: clean(detail.cc.map(formatAddressFull).join(", ")),
    });
  }
  if (detail.bcc && detail.bcc.length > 0) {
    metaRows.push({
      label: labels.bcc,
      value: clean(detail.bcc.map(formatAddressFull).join(", ")),
    });
  }
  const formattedDate = formatFullDate(detail.date, locale) || detail.date;
  if (formattedDate) {
    metaRows.push({ label: labels.date, value: clean(formattedDate) });
  }
  if (detail.attachments.length > 0) {
    const totalBytes = detail.attachments.reduce((sum, a) => sum + a.size, 0);
    metaRows.push({
      label: labels.attachments,
      value: clean(`${detail.attachments.length} (${formatFileSize(totalBytes)})`),
    });
  }

  const labelWidth = 66;
  const valueX = MARGIN_X + labelWidth + 10;
  const valueWidth = CONTENT_WIDTH - labelWidth - 10;
  const metaFontSize = 9.5;
  const metaLineHeight = 13.5;

  for (const row of metaRows) {
    const valLines = wrapTextToLines(row.value, regularFont, metaFontSize, valueWidth);
    const rowHeight = Math.max(1, valLines.length) * metaLineHeight;
    ensureSpace(rowHeight + 3);

    const labelStr = clean(row.label);
    const labelActualW = safeMeasureWidth(boldFont, labelStr, metaFontSize);
    const labelX = MARGIN_X + Math.max(0, labelWidth - labelActualW);
    drawSafeText(page, labelStr, {
      x: labelX,
      y: cursorY - metaFontSize,
      size: metaFontSize,
      font: boldFont,
      color: COLOR_MUTED,
    });

    for (const vLine of valLines) {
      drawSafeText(page, vLine, {
        x: valueX,
        y: cursorY - metaFontSize,
        size: metaFontSize,
        font: regularFont,
        color: COLOR_TEXT,
      });
      cursorY -= metaLineHeight;
    }
    cursorY -= 2.5;
  }

  // Header divider rule
  cursorY -= 6;
  ensureSpace(16);
  page.drawLine({
    start: { x: MARGIN_X, y: cursorY },
    end: { x: MARGIN_X + CONTENT_WIDTH, y: cursorY },
    thickness: 1,
    color: COLOR_BORDER,
  });
  cursorY -= 16;

  // 3. Body blocks (HTML by default; inline remote images when showImages=true)
  let blocks: PdfBlock[] = [];
  if (detail.html && detail.html.trim().length > 0) {
    const htmlForBlocks = showImages
      ? await inlineReachableRemoteImagesInHtml(
          blockTrackers || blockTrackingLinks
            ? stripEmailTrackers(detail.html, {
                senderDomain: detail.from.address,
                blockTrackers,
                blockTrackingLinks,
              }).html
            : detail.html,
          4_000,
        )
      : detail.html;
    blocks = extractPdfBlocksFromHtml(htmlForBlocks, {
      showImages,
      blockTrackers: showImages ? false : blockTrackers,
      blockTrackingLinks: showImages ? false : blockTrackingLinks,
      senderDomain: detail.from.address,
    });
  } else if (detail.text) {
    blocks = extractPdfBlocksFromPlainText(detail.text);
  }

  for (const block of blocks) {
    if (block.type === "heading") {
      const size = block.level === 1 ? 13.5 : block.level === 2 ? 12 : 10.5;
      const lineHeight = size + 5;
      const lines = wrapTextToLines(clean(block.text), boldFont, size, CONTENT_WIDTH);
      ensureSpace(Math.min(lines.length * lineHeight + 6, 48));
      drawWrappedLines(lines, {
        x: MARGIN_X,
        size,
        lineHeight,
        font: boldFont,
        color: COLOR_HEADING,
      });
      cursorY -= 6;
    } else if (block.type === "paragraph") {
      const lines = wrapTextToLines(clean(block.text), regularFont, 10, CONTENT_WIDTH);
      drawWrappedLines(lines, {
        x: MARGIN_X,
        size: 10,
        lineHeight: 15,
        font: regularFont,
        color: COLOR_TEXT,
      });
      cursorY -= 7;
    } else if (block.type === "listItem") {
      const indent = Math.min(block.depth, 4) * 14;
      const bulletX = MARGIN_X + 6 + indent;
      const textX = bulletX + 14;
      const itemWidth = Math.max(120, CONTENT_WIDTH - (textX - MARGIN_X));
      const lines = wrapTextToLines(clean(block.text), regularFont, 10, itemWidth);
      ensureSpace(15);
      drawSafeText(page, clean(block.bullet), {
        x: bulletX,
        y: cursorY - 10,
        size: 10,
        font: regularFont,
        color: COLOR_QUOTE,
      });
      drawWrappedLines(lines, {
        x: textX,
        size: 10,
        lineHeight: 14.5,
        font: regularFont,
        color: COLOR_TEXT,
      });
      cursorY -= 3.5;
    } else if (block.type === "blockquote") {
      const quoteX = MARGIN_X + 12;
      const quoteWidth = CONTENT_WIDTH - 12;
      const lines = wrapTextToLines(clean(block.text), regularFont, 9.5, quoteWidth);
      drawWrappedLines(lines, {
        x: quoteX,
        size: 9.5,
        lineHeight: 14,
        font: regularFont,
        color: COLOR_QUOTE,
        quoteBarX: MARGIN_X + 4,
      });
      cursorY -= 7;
    } else if (block.type === "code") {
      const codeFontSize = 8.8;
      const codeLineHeight = 12.5;
      const codeWidth = CONTENT_WIDTH - 16;
      const lines = wrapTextToLines(clean(block.text), regularFont, codeFontSize, codeWidth);
      const totalBoxH = lines.length * codeLineHeight + 12;
      if (totalBoxH <= PAGE_HEIGHT - MARGIN_TOP - MARGIN_BOTTOM) {
        ensureSpace(totalBoxH + 4);
        const boxBottomY = cursorY - totalBoxH;
        page.drawRectangle({
          x: MARGIN_X,
          y: boxBottomY,
          width: CONTENT_WIDTH,
          height: totalBoxH,
          color: COLOR_CODE_BG,
          borderColor: COLOR_BORDER_LIGHT,
          borderWidth: 0.75,
        });
        cursorY -= 6;
        drawWrappedLines(lines, {
          x: MARGIN_X + 8,
          size: codeFontSize,
          lineHeight: codeLineHeight,
          font: regularFont,
          color: COLOR_TEXT,
        });
        cursorY = boxBottomY - 8;
      } else {
        drawWrappedLines(lines, {
          x: MARGIN_X + 8,
          size: codeFontSize,
          lineHeight: codeLineHeight,
          font: regularFont,
          color: COLOR_TEXT,
          quoteBarX: MARGIN_X + 2,
        });
        cursorY -= 8;
      }
    } else if (block.type === "hr") {
      ensureSpace(14);
      cursorY -= 4;
      page.drawLine({
        start: { x: MARGIN_X, y: cursorY },
        end: { x: MARGIN_X + CONTENT_WIDTH, y: cursorY },
        thickness: 0.75,
        color: COLOR_BORDER_LIGHT,
      });
      cursorY -= 10;
    } else if (block.type === "table") {
      const colCount = block.rows.reduce((max, r) => Math.max(max, r.length), 1);
      const colWidth = CONTENT_WIDTH / colCount;
      const cellSize = 9;
      const cellLineH = 12.5;

      for (let rIdx = 0; rIdx < block.rows.length; rIdx++) {
        const row = block.rows[rIdx];
        const cellFont = rIdx === 0 ? boldFont : regularFont;
        const wrappedCells = Array.from({ length: colCount }, (_, cIdx) =>
          wrapTextToLines(clean(row[cIdx] ?? ""), cellFont, cellSize, Math.max(30, colWidth - 8)),
        );
        const maxLines = wrappedCells.reduce((max, lines) => Math.max(max, lines.length), 1);
        const rowH = maxLines * cellLineH + 8;
        ensureSpace(rowH + 2);

        const rowTopY = cursorY;
        for (let cIdx = 0; cIdx < colCount; cIdx++) {
          let cellY = rowTopY - 4;
          for (const cellLine of wrappedCells[cIdx]) {
            drawSafeText(page, cellLine, {
              x: MARGIN_X + cIdx * colWidth + 4,
              y: cellY - cellSize,
              size: cellSize,
              font: cellFont,
              color: rIdx === 0 ? COLOR_HEADING : COLOR_TEXT,
            });
            cellY -= cellLineH;
          }
        }
        cursorY = rowTopY - rowH;
        page.drawLine({
          start: { x: MARGIN_X, y: cursorY },
          end: { x: MARGIN_X + CONTENT_WIDTH, y: cursorY },
          thickness: 0.5,
          color: COLOR_BORDER_LIGHT,
        });
        cursorY -= 2;
      }
      cursorY -= 6;
    } else if (block.type === "image") {
      try {
        const embedded =
          block.kind === "png"
            ? await pdfDoc.embedPng(block.buffer)
            : await pdfDoc.embedJpg(block.buffer);
        const maxImgH = 320;
        const scale = Math.min(
          1,
          CONTENT_WIDTH / Math.max(1, embedded.width),
          maxImgH / Math.max(1, embedded.height),
        );
        const drawW = embedded.width * scale;
        const drawH = embedded.height * scale;
        ensureSpace(drawH + 10);
        page.drawImage(embedded, {
          x: MARGIN_X,
          y: cursorY - drawH,
          width: drawW,
          height: drawH,
        });
        cursorY -= drawH + 10;
      } catch {
        // Ignore undecodable images cleanly
      }
    }
  }

  // 4. Attachments section
  if (detail.attachments.length > 0) {
    ensureSpace(44);
    cursorY -= 6;
    page.drawLine({
      start: { x: MARGIN_X, y: cursorY },
      end: { x: MARGIN_X + CONTENT_WIDTH, y: cursorY },
      thickness: 0.75,
      color: COLOR_BORDER,
    });
    cursorY -= 14;

    const attHeaderLines = wrapTextToLines(
      clean(labels.attachmentsTitle(detail.attachments.length)),
      boldFont,
      10,
      CONTENT_WIDTH,
    );
    drawWrappedLines(attHeaderLines, {
      x: MARGIN_X,
      size: 10,
      lineHeight: 14,
      font: boldFont,
      color: COLOR_TEXT,
    });
    cursorY -= 3;

    for (const att of detail.attachments) {
      const attLines = wrapTextToLines(
        clean(`• ${att.filename} (${formatFileSize(att.size)})`),
        regularFont,
        9.5,
        CONTENT_WIDTH - 8,
      );
      drawWrappedLines(attLines, {
        x: MARGIN_X + 8,
        size: 9.5,
        lineHeight: 13.5,
        font: regularFont,
        color: COLOR_QUOTE,
      });
      cursorY -= 2;
    }
  }

  // 5. Page number footers
  const totalPages = pages.length;
  for (let i = 0; i < totalPages; i++) {
    const label = `${i + 1} / ${totalPages}`;
    const labelW = safeMeasureWidth(regularFont, label, 8.5);
    drawSafeText(pages[i], label, {
      x: (PAGE_WIDTH - labelW) / 2,
      y: 26,
      size: 8.5,
      font: regularFont,
      color: COLOR_FOOTER,
    });
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

export async function renderEmailPdfBuffer(
  detail: MessageDetail,
  options?: RenderEmailPdfOptions,
): Promise<Buffer> {
  const locale = options?.locale ?? "en";
  const showImages = options?.showImages ?? false;
  const blockTrackers = options?.blockTrackers ?? true;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const renderer = options?.renderer ?? "auto";

  if (renderer !== "pdf-lib") {
    const chromiumPdf = await renderEmailPdfWithChromium(detail, {
      locale,
      showImages,
      blockTrackers,
      blockTrackingLinks,
    });
    if (chromiumPdf) {
      return chromiumPdf;
    }
    if (renderer === "chromium") {
      throw new Error("No Chromium browser available for HTML-to-PDF rendering");
    }
  }

  return renderEmailPdfWithPdfLib(detail, {
    locale,
    showImages,
    blockTrackers,
    blockTrackingLinks,
  });
}
