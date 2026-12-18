import type { MessageDetail } from "./contracts";
import { buildPrintDocumentTitle, formatAddressFull, formatFileSize, formatFullDate } from "./format";
import { prepareEmailHtmlBody } from "./html-doc";

export interface BuildEmailPrintHtmlOptions {
  locale?: string;
  showImages?: boolean;
  allowInlineImages?: boolean;
  blockTrackers?: boolean;
  blockTrackingLinks?: boolean;
  imageCsp?: "none" | "data-only" | "allow-remote";
  documentTitle?: string;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function printLabelsForLocale(locale: string | undefined) {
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
      batchTitle: (count: number) => `邮件 (${count} 封)`,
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
    batchTitle: (count: number) => `Emails (${count})`,
  };
}

function stripDangerousActiveTags(html: string): string {
  return html
    .replace(/<(script|iframe|object|noscript|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:script|iframe|object|embed|meta|link|base)\b[^>]*\/?>/gi, "");
}

const RECURSIVE_CSS_AT_RULES = new Set([
  "media",
  "supports",
  "layer",
  "container",
  "document",
  "-moz-document",
  "scope",
]);
const STRIPPED_BLOCK_AT_RULES = new Set(["page"]);
const STRIPPED_STATEMENT_AT_RULES = new Set(["charset", "import", "page"]);

function extractStyleTagInnerCss(styleTag: string): string {
  return styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
}

function escapeCssForStyleTag(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

function extractInlineStyleBlocks(html: string): { html: string; styles: string[] } {
  const out: string[] = [];
  const styles: string[] = [];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) {
      out.push(html.slice(i, lt));
    }

    // Preserve HTML comments verbatim (do not extract <style> inside comments)
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      const next = end === -1 ? len : end + 3;
      out.push(html.slice(lt, next));
      i = next;
      continue;
    }

    const maybeStyle = html.slice(lt + 1, lt + 6).toLowerCase();
    const afterName = html[lt + 6];
    const isStyleBoundary =
      afterName === undefined ||
      afterName === ">" ||
      afterName === "/" ||
      afterName === " " ||
      afterName === "\t" ||
      afterName === "\n" ||
      afterName === "\r" ||
      afterName === "\f";

    if (maybeStyle === "style" && isStyleBoundary) {
      let j = lt + 6;
      let quote: string | null = null;
      let tagEnd = -1;
      let selfClosing = false;
      while (j < len) {
        const ch = html[j];
        if (quote) {
          if (ch === quote) quote = null;
          j += 1;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          j += 1;
          continue;
        }
        if (ch === ">") {
          tagEnd = j + 1;
          selfClosing = html[j - 1] === "/";
          break;
        }
        j += 1;
      }

      if (tagEnd === -1) {
        out.push(html.slice(lt));
        break;
      }
      if (selfClosing) {
        i = tagEnd;
        continue;
      }

      const closeMatch = /<\/style\s*>/i.exec(html.slice(tagEnd));
      const cssEnd = closeMatch ? tagEnd + closeMatch.index : len;
      const afterClose = closeMatch ? cssEnd + closeMatch[0].length : len;
      const innerCss = html.slice(tagEnd, cssEnd).trim();
      if (innerCss) {
        styles.push(innerCss);
      }
      i = afterClose;
      continue;
    }

    out.push("<");
    i = lt + 1;
  }

  return { html: out.join(""), styles };
}

function skipCssString(css: string, start: number): number {
  const quote = css[start];
  const len = css.length;
  let i = start + 1;
  while (i < len) {
    const ch = css[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    if (ch === "\n" || ch === "\r" || ch === "\f") {
      return i;
    }
    i += 1;
  }
  return len;
}

function skipCssComment(css: string, start: number): number {
  const closeIdx = css.indexOf("*/", start + 2);
  return closeIdx === -1 ? css.length : closeIdx + 2;
}

function stripCssComments(input: string): string {
  const len = input.length;
  let out = "";
  let i = 0;
  while (i < len) {
    const ch = input[i];
    if (ch === "\\" && i + 1 < len) {
      out += input.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const next = skipCssString(input, i);
      out += input.slice(i, next);
      i = next;
      continue;
    }
    if (ch === "/" && input[i + 1] === "*") {
      i = skipCssComment(input, i);
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function decodeCssIdent(raw: string): string {
  return raw.replace(
    /\\([0-9a-fA-F]{1,6})\s?|\\(.)/g,
    (_m, hex: string | undefined, ch: string | undefined) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return "";
      }
      return ch ?? "";
    },
  );
}

function findMatchingBrace(css: string, openBraceIdx: number): number {
  const len = css.length;
  let depth = 1;
  let i = openBraceIdx + 1;
  while (i < len) {
    const ch = css[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(css, i);
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = skipCssComment(css, i);
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return len;
}

function splitTopLevelSelectors(rawList: string): string[] {
  const clean = stripCssComments(rawList);
  const selectors: string[] = [];
  const len = clean.length;
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < len) {
    const ch = clean[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(clean, i);
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      selectors.push(clean.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }

  selectors.push(clean.slice(start));
  return selectors;
}

function scopeSingleSelector(rawSelector: string, scopeSelector: string): string {
  const sel = rawSelector.trim();
  if (!sel) return "";

  const htmlBodyMatch = /^(?:html|:root)(?:\s*>\s*|\s+)body(?![a-zA-Z0-9_-])([\s\S]*)$/i.exec(sel);
  if (htmlBodyMatch) {
    const rest = htmlBodyMatch[1];
    if (/^\s*[+~]/.test(rest)) return "";
    return `${scopeSelector}${rest}`;
  }

  const rootMatch = /^(?:html|body|:root)(?![a-zA-Z0-9_-])([\s\S]*)$/i.exec(sel);
  if (rootMatch) {
    const rest = rootMatch[1];
    if (/^\s*[+~]/.test(rest)) return "";
    return `${scopeSelector}${rest}`;
  }

  return `${scopeSelector} ${sel}`;
}

function scopeSelectorList(rawList: string, scopeSelector: string): string {
  const seen = new Set<string>();
  const scoped: string[] = [];
  for (const part of splitTopLevelSelectors(rawList)) {
    const next = scopeSingleSelector(part, scopeSelector);
    if (!next || seen.has(next)) continue;
    seen.add(next);
    scoped.push(next);
  }
  return scoped.join(", ");
}

function scanPreludeEnd(css: string, start: number): number {
  const len = css.length;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = start;

  while (i < len) {
    const ch = css[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(css, i);
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      i = skipCssComment(css, i);
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (parenDepth === 0 && bracketDepth === 0 && (ch === "{" || ch === ";" || ch === "}")) {
      return i;
    }
    i += 1;
  }

  return len;
}

function scopeEmailCss(css: string, scopeSelector: string): string {
  const out: string[] = [];
  const len = css.length;
  let i = 0;

  while (i < len) {
    while (i < len) {
      const ch = css[i];
      if (
        ch === " " ||
        ch === "\t" ||
        ch === "\n" ||
        ch === "\r" ||
        ch === "\f" ||
        ch === ";" ||
        ch === "}"
      ) {
        i += 1;
        continue;
      }
      if (ch === "/" && css[i + 1] === "*") {
        i = skipCssComment(css, i);
        continue;
      }
      if (css.startsWith("<!--", i)) {
        i += 4;
        continue;
      }
      if (css.startsWith("-->", i)) {
        i += 3;
        continue;
      }
      break;
    }
    if (i >= len) break;

    if (css[i] === "@") {
      let nameEnd = i + 1;
      while (nameEnd < len) {
        const ch = css[nameEnd];
        if (ch === "\\" && nameEnd + 1 < len) {
          nameEnd += 2;
          continue;
        }
        if (
          ch === " " ||
          ch === "\t" ||
          ch === "\n" ||
          ch === "\r" ||
          ch === "\f" ||
          ch === "{" ||
          ch === ";" ||
          ch === "}" ||
          ch === "(" ||
          ch === '"' ||
          ch === "'" ||
          ch === "/"
        ) {
          break;
        }
        nameEnd += 1;
      }
      const atName = decodeCssIdent(css.slice(i + 1, nameEnd)).toLowerCase();
      const endIdx = scanPreludeEnd(css, i);

      if (endIdx < len && css[endIdx] === ";") {
        const statement = css.slice(i, endIdx + 1).trim();
        i = endIdx + 1;
        if (!STRIPPED_STATEMENT_AT_RULES.has(atName) && statement) {
          out.push(statement);
        }
        continue;
      }

      if (endIdx < len && css[endIdx] === "{") {
        const prelude = css.slice(i, endIdx).trim();
        const closeIdx = findMatchingBrace(css, endIdx);
        const inner = css.slice(endIdx + 1, closeIdx);
        i = closeIdx < len ? closeIdx + 1 : len;

        if (STRIPPED_BLOCK_AT_RULES.has(atName)) {
          continue;
        }
        if (RECURSIVE_CSS_AT_RULES.has(atName)) {
          const scopedInner = scopeEmailCss(inner, scopeSelector).trim();
          if (scopedInner) {
            out.push(`${prelude} {\n${scopedInner}\n}`);
          }
          continue;
        }
        out.push(`${prelude} {${inner}}`);
        continue;
      }

      i = endIdx < len ? endIdx + 1 : len;
      continue;
    }

    const endIdx = scanPreludeEnd(css, i);
    if (endIdx < len && css[endIdx] === "{") {
      const rawSelectors = css.slice(i, endIdx);
      const closeIdx = findMatchingBrace(css, endIdx);
      const body = css.slice(endIdx + 1, closeIdx);
      i = closeIdx < len ? closeIdx + 1 : len;

      const scopedSelectors = scopeSelectorList(rawSelectors, scopeSelector);
      if (scopedSelectors) {
        out.push(`${scopedSelectors} {${body}}`);
      }
      continue;
    }

    i = endIdx < len ? endIdx + 1 : len;
  }

  return out.join("\n");
}

function buildPlainTextBodyHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return `<div class="paseo-print-plain"></div>`;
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
          `<blockquote class="paseo-print-plain-quote">${escapeHtml(unquoted)}</blockquote>`,
        );
      }
    } else if (para.trim()) {
      parts.push(`<p class="paseo-print-plain-para">${escapeHtml(para.trim())}</p>`);
    }
  }

  return `<div class="paseo-print-plain">${parts.join("\n")}</div>`;
}

function renderMessageSection(
  detail: MessageDetail,
  index: number,
  options: {
    locale: string;
    showImages: boolean;
    allowInlineImages: boolean;
    blockTrackers: boolean;
    blockTrackingLinks: boolean;
  },
): {
  headStyles: string[];
  sectionHtml: string;
} {
  const { locale, showImages, allowInlineImages, blockTrackers, blockTrackingLinks } = options;
  const labels = printLabelsForLocale(locale);
  const scopeId = `paseo-print-msg-${index}`;
  const scopeSelector = `#${scopeId}`;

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
  const emailHeadStyles: string[] = [];
  let emailBodyHtml: string;

  if (hasHtml) {
    const prepared = prepareEmailHtmlBody(detail.html!, {
      showImages,
      allowInlineImages,
      blockTrackers,
      blockTrackingLinks,
      preserveImageAlt: false,
      senderDomain: detail.from.address,
    });
    const strippedBody = stripDangerousActiveTags(prepared.bodyHtml);
    const extractedBody = extractInlineStyleBlocks(strippedBody);
    emailBodyHtml = extractedBody.html;

    const rawCssBlocks = [
      ...prepared.headStyles.map(extractStyleTagInnerCss),
      ...extractedBody.styles,
    ];
    for (const rawCss of rawCssBlocks) {
      const scoped = scopeEmailCss(rawCss, scopeSelector).trim();
      if (scoped) {
        emailHeadStyles.push(`<style>${escapeCssForStyleTag(scoped)}</style>`);
      }
    }
  } else {
    emailBodyHtml = buildPlainTextBodyHtml(detail.text || "");
  }

  const metaRowsHtml = metaRows
    .map(
      (row) =>
        `<div class="paseo-print-meta-row"><div class="paseo-print-meta-label">${escapeHtml(row.label)}</div><div class="paseo-print-meta-value">${escapeHtml(row.value)}</div></div>`,
    )
    .join("\n");

  const attachmentsHtml =
    detail.attachments.length > 0
      ? `\n<section class="paseo-print-attachments">
  <div class="paseo-print-att-title">${escapeHtml(labels.attachmentsTitle(detail.attachments.length))}</div>
  <ul class="paseo-print-att-list">
    ${detail.attachments
      .map(
        (att) =>
          `<li class="paseo-print-att-item">${escapeHtml(att.filename)} <span class="paseo-print-att-size">(${escapeHtml(formatFileSize(att.size))})</span></li>`,
      )
      .join("\n    ")}
  </ul>
</section>`
      : "";

  const sectionHtml = `<article class="paseo-print-message">
<header class="paseo-print-header">
  <h1 class="paseo-print-subject">${escapeHtml(subjectText)}</h1>
  <div class="paseo-print-meta">
${metaRowsHtml}
  </div>
</header>
<main class="paseo-mail-root" id="${scopeId}">${emailBodyHtml}</main>${attachmentsHtml}
</article>`;

  return {
    headStyles: emailHeadStyles,
    sectionHtml,
  };
}

export function buildBatchEmailPrintHtml(
  details: readonly MessageDetail[],
  options?: BuildEmailPrintHtmlOptions,
): string {
  const locale = options?.locale ?? "en";
  const showImages = options?.showImages ?? false;
  const allowInlineImages = options?.allowInlineImages ?? false;
  const blockTrackers = options?.blockTrackers ?? true;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const labels = printLabelsForLocale(locale);
  const imageCsp =
    options?.imageCsp ??
    (showImages ? "allow-remote" : allowInlineImages ? "data-only" : "none");

  const defaultTitle =
    details.length === 1
      ? details[0]!.subject.trim() || labels.noSubject
      : details.length > 1
        ? labels.batchTitle(details.length)
        : labels.noSubject;
  const documentTitle = options?.documentTitle?.trim() || defaultTitle;

  const allHeadStyles: string[] = [];
  const sectionHtmlList: string[] = [];

  for (let i = 0; i < details.length; i += 1) {
    const rendered = renderMessageSection(details[i]!, i, {
      locale,
      showImages,
      allowInlineImages,
      blockTrackers,
      blockTrackingLinks,
    });
    if (rendered.headStyles.length > 0) {
      allHeadStyles.push(...rendered.headStyles);
    }
    sectionHtmlList.push(rendered.sectionHtml);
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
  const extraHeadStyles = allHeadStyles.length > 0 ? `\n${allHeadStyles.join("\n")}` : "";
  const hideImagesGuardCss =
    showImages
      ? ""
      : allowInlineImages
        ? "\n  video, canvas, object, embed, iframe { display: none !important; }"
        : "\n  img, picture, source, svg, video, canvas, object, embed, iframe { display: none !important; }";

  return `<!doctype html>
<html lang="${escapeHtml(locale)}">
<head>
<meta http-equiv="Content-Security-Policy" content="${cspContent}" />
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />${referrerMeta}
<title>${escapeHtml(documentTitle)}</title>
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
  .paseo-print-message {
    break-after: page;
    page-break-after: always;
  }
  .paseo-print-message:last-child {
    break-after: auto;
    page-break-after: auto;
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
  .paseo-print-plain {
    white-space: normal;
  }
  .paseo-print-plain-para {
    margin: 0 0 10px 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .paseo-print-plain-quote {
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
  .paseo-print-message {
    display: block !important;
    margin: 0 !important;
    padding: 0 !important;
    break-after: page !important;
    page-break-after: always !important;
  }
  .paseo-print-message:last-child {
    break-after: auto !important;
    page-break-after: auto !important;
  }
  .paseo-print-message > .paseo-print-header,
  .paseo-print-message > .paseo-print-header *,
  .paseo-print-message > .paseo-print-attachments,
  .paseo-print-message > .paseo-print-attachments * {
    box-sizing: border-box !important;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
    text-align: left !important;
    background: transparent !important;
  }
  .paseo-print-message > .paseo-print-header {
    margin: 0 0 16px 0 !important;
    padding: 0 0 12px 0 !important;
    border-bottom: 1px solid #d1d5db !important;
    break-inside: avoid;
  }
  .paseo-print-message > .paseo-print-header .paseo-print-subject {
    margin: 0 0 10px 0 !important;
    padding: 0 !important;
    font-size: 18px !important;
    font-weight: 700 !important;
    line-height: 1.35 !important;
    color: #111827 !important;
    word-break: break-word !important;
  }
  .paseo-print-message > .paseo-print-header .paseo-print-meta {
    display: flex !important;
    flex-direction: column !important;
    gap: 4px !important;
  }
  .paseo-print-message > .paseo-print-header .paseo-print-meta-row {
    display: flex !important;
    flex-direction: row !important;
    align-items: baseline !important;
    gap: 10px !important;
    font-size: 12px !important;
    line-height: 1.45 !important;
  }
  .paseo-print-message > .paseo-print-header .paseo-print-meta-label {
    flex: 0 0 76px !important;
    width: 76px !important;
    text-align: right !important;
    font-weight: 600 !important;
    color: #6b7280 !important;
  }
  .paseo-print-message > .paseo-print-header .paseo-print-meta-value {
    flex: 1 1 auto !important;
    min-width: 0 !important;
    color: #1f2937 !important;
    word-break: break-word !important;
  }
  .paseo-print-message > .paseo-print-attachments {
    margin: 18px 0 0 0 !important;
    padding: 12px 0 0 0 !important;
    border-top: 1px solid #d1d5db !important;
    break-inside: avoid;
  }
  .paseo-print-message > .paseo-print-attachments .paseo-print-att-title {
    margin: 0 0 6px 0 !important;
    font-size: 12.5px !important;
    font-weight: 700 !important;
    color: #1f2937 !important;
  }
  .paseo-print-message > .paseo-print-attachments .paseo-print-att-list {
    margin: 0 !important;
    padding: 0 0 0 18px !important;
    list-style: disc !important;
  }
  .paseo-print-message > .paseo-print-attachments .paseo-print-att-item {
    margin: 2px 0 !important;
    font-size: 12px !important;
    line-height: 1.45 !important;
    color: #374151 !important;
  }
  .paseo-print-message > .paseo-print-attachments .paseo-print-att-size {
    color: #6b7280 !important;
  }
  .paseo-mail-root img {
    max-width: 100% !important;
    height: auto !important;
  }${hideImagesGuardCss}
</style>
</head>
<body>
${sectionHtmlList.join("\n")}
</body>
</html>`;
}

export function buildEmailPrintHtml(
  detail: MessageDetail,
  options?: BuildEmailPrintHtmlOptions,
): string {
  return buildBatchEmailPrintHtml([detail], options);
}

export function resolveBatchPrintTitle(
  details: readonly Pick<MessageDetail, "subject" | "date">[],
  locale?: string,
): string {
  if (details.length === 1) {
    return buildPrintDocumentTitle(details[0]!.subject, details[0]!.date);
  }
  const labels = printLabelsForLocale(locale);
  return details.length > 1 ? labels.batchTitle(details.length) : "email";
}
