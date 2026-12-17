export interface EmailHtmlThemeColors {
  surface0: string;
  foreground: string;
  foregroundMuted: string;
  border: string;
  accent: string;
}

const SAFE_CSS_COLOR_RE = /^[#a-zA-Z0-9(),.%\s-]+$/;
const DANGEROUS_CSS_COLOR_FN_RE = /\b(?:expression|url)\s*\(/i;

function sanitizeCssColor(value: string | undefined, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.length > 100 ||
    !SAFE_CSS_COLOR_RE.test(trimmed) ||
    DANGEROUS_CSS_COLOR_FN_RE.test(trimmed)
  ) {
    return fallback;
  }
  return trimmed;
}

function isHexDark(color: string): boolean {
  const hex = color.trim().replace(/^#/, "");
  if (hex.length !== 6 && hex.length !== 3) return false;
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.45;
}

const DOC_WRAPPER_RE = /<(?:!doctype|\/?(?:html|head|body))(?:\s|>|\/|$)/i;

function extractDocumentParts(rawHtml: string): {
  headStyles: string[];
  bodyContent: string;
  hasWrapperStyling: boolean;
} {
  if (!DOC_WRAPPER_RE.test(rawHtml)) {
    return { headStyles: [], bodyContent: rawHtml, hasWrapperStyling: false };
  }

  const headStyles: string[] = [];
  let hasWrapperStyling = false;

  const extractStylesFrom = (segment: string) => {
    const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
    let match: RegExpExecArray | null;
    while ((match = styleRe.exec(segment)) !== null) {
      const css = (match[1] ?? "").replace(/<\/style/gi, "<\\/style").trim();
      if (css) {
        headStyles.push(`<style>${css}</style>`);
      }
    }
  };

  const headOpenMatch = /<head\b[^>]*>/i.exec(rawHtml);
  const bodyOpenMatch = /<body\b([^>]*)>/i.exec(rawHtml);

  if (headOpenMatch) {
    const headContentStart = headOpenMatch.index + headOpenMatch[0].length;
    const headCloseMatch = /<\/head\s*>/i.exec(rawHtml.slice(headContentStart));
    if (headCloseMatch) {
      extractStylesFrom(rawHtml.slice(headContentStart, headContentStart + headCloseMatch.index));
    } else if (bodyOpenMatch && bodyOpenMatch.index > headContentStart) {
      extractStylesFrom(rawHtml.slice(headContentStart, bodyOpenMatch.index));
    }
  }

  let bodyContent: string;
  if (bodyOpenMatch) {
    const bodyAttrs = bodyOpenMatch[1] ?? "";
    if (/bgcolor=|background(?:-color)?:/i.test(bodyAttrs)) {
      hasWrapperStyling = true;
    }
    const bodyStart = bodyOpenMatch.index + bodyOpenMatch[0].length;
    const afterBodyOpen = rawHtml.slice(bodyStart);
    const bodyCloseMatches = Array.from(afterBodyOpen.matchAll(/<\/body\s*>/gi));
    const lastBodyClose = bodyCloseMatches[bodyCloseMatches.length - 1];
    bodyContent = lastBodyClose?.index !== undefined
      ? afterBodyOpen.slice(0, lastBodyClose.index)
      : afterBodyOpen;
  } else {
    bodyContent = rawHtml.replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, "");
  }

  bodyContent = bodyContent
    .replace(/<!doctype\b[^>]*>/gi, "")
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, "");

  return { headStyles, bodyContent, hasWrapperStyling };
}

const LINK_INTERCEPT_SCRIPT = `<script>
(function () {
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (target && target.nodeType === 3) {
      target = target.parentElement;
    }
    if (!target || typeof target.closest !== "function") return;
    var anchor = target.closest("a[href]");
    if (!anchor) return;
    var rawHref = anchor.getAttribute("href");
    if (!rawHref) return;
    var trimmed = rawHref.trim();
    if (!trimmed || trimmed.charAt(0) === "#") return;
    event.preventDefault();
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
        var href = parsed.href;
        if (window.parent && typeof window.parent.postMessage === "function") {
          window.parent.postMessage({ type: "paseo-email:open-link", url: href }, "*");
        }
      }
    } catch (_) {}
  });
})();
</script>`;

export interface BuildEmailHtmlOptions {
  showImages?: boolean;
  blockTrackers?: boolean;
  includeLinkInterceptor?: boolean;
  preserveImageAlt?: boolean;
}

export interface TrackerSanitizeResult {
  html: string;
  blockedPixels: number;
  cleanedLinks: number;
  blockedTotal: number;
  hasRemainingImages: boolean;
  remainingExternalImageOrigins: string[];
}

export interface PreparedEmailHtmlBody {
  headStyles: string[];
  bodyHtml: string;
  hasWrapperStyling: boolean;
  blockedPixels: number;
  cleanedLinks: number;
  blockedTotal: number;
  hasImages: boolean;
  externalImageOrigins: string[];
}

export interface PreparedEmailHtmlDocument {
  html: string;
  blockedPixels: number;
  cleanedLinks: number;
  blockedTotal: number;
  hasImages: boolean;
  externalImageOrigins: string[];
}

function decodeBasicHtmlEntities(input: string): string {
  return input.replace(
    /&#x([0-9a-fA-F]{1,7});?|&#([0-9]{1,8});?|&(amp|lt|gt|quot|apos);/gi,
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
      switch (named?.toLowerCase()) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default:
          return match;
      }
    },
  );
}

function escapeHtmlAttrValue(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "dclid",
  "msclkid",
  "twclid",
  "ttclid",
  "yclid",
  "li_fat_id",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "mkt_tok",
  "oly_anon_id",
  "oly_enc_id",
  "vero_id",
  "vero_conv",
  "rb_clickid",
  "wickedid",
  "_openstat",
  "igshid",
  "_ke",
  "ck_subscriber_id",
  "trk_contact",
  "trk_msg",
  "trk_module",
  "trk_sid",
  "ml_subscriber",
  "ml_subscriber_hash",
  "bsft_eid",
  "bsft_uid",
  "sc_lid",
  "sc_llid",
  "sc_eh",
  "sc_uid",
  "elqtrackid",
  "elqtrack",
  "elqaid",
  "elqat",
  "s_cid",
]);

const TRACKING_QUERY_PARAM_PREFIXES = ["utm_", "hsa_", "mtm_", "pk_", "piwik_"] as const;

function isTrackingQueryParam(name: string): boolean {
  const lower = name.toLowerCase();
  if (TRACKING_QUERY_PARAMS.has(lower)) return true;
  for (const prefix of TRACKING_QUERY_PARAM_PREFIXES) {
    if (lower.startsWith(prefix)) return true;
  }
  return false;
}

export function stripTrackingParamsFromUrl(rawUrl: string): {
  url: string;
  strippedCount: number;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { url: rawUrl, strippedCount: 0 };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { url: rawUrl, strippedCount: 0 };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { url: rawUrl, strippedCount: 0 };
  }

  let strippedCount = 0;
  const keys = Array.from(new Set(parsed.searchParams.keys()));
  for (const key of keys) {
    if (isTrackingQueryParam(key)) {
      strippedCount += parsed.searchParams.getAll(key).length;
      parsed.searchParams.delete(key);
    }
  }

  if (strippedCount === 0) {
    return { url: rawUrl, strippedCount: 0 };
  }

  return { url: parsed.toString(), strippedCount };
}

const TRACKING_HOST_SUFFIXES = [
  "google-analytics.com",
  "doubleclick.net",
  "mailtrack.io",
  "mailstat.us",
  "mailfoogae.appspot.com",
  "emltrk.com",
  "t.yesware.com",
  "t.hubspotemail.net",
  "track.hubspot.com",
  "mktotracking.com",
  "bat.bing.com",
  "px.ads.linkedin.com",
  "tr.snapchat.com",
  "analytics.twitter.com",
  "hm.baidu.com",
  "mc.yandex.ru",
  "everestengagement.com",
  "pixel.app.returnpath.net",
  "pixel.monitor1.returnpath.net",
  "pixel.inbox.exacttarget.com",
  "pstmrk.it",
] as const;

const TRACKING_HOST_PATTERNS = [
  /^t\.sidekickopen\d*\.com$/i,
  /^trk\.klclick\d*\.com$/i,
  /^open\.s\d+\.exacttarget\.com$/i,
  /^(?:email-open|mailtrack)\./i,
] as const;

const TRACKING_HOST_PATH_RULES: ReadonlyArray<{ suffix: string; pathRe: RegExp }> = [
  { suffix: "facebook.com", pathRe: /^\/tr(?:\/|$)/i },
  { suffix: "sendgrid.net", pathRe: /^\/(?:wf\/open|mpss\/o\/)/i },
  { suffix: "list-manage.com", pathRe: /^\/track\/open/i },
  { suffix: "mandrillapp.com", pathRe: /^\/track\/open/i },
  { suffix: "intercom-mail.com", pathRe: /^\/via\/o(?:\/|$)/i },
  { suffix: "awstrack.me", pathRe: /^\/I0\// },
  { suffix: "mailgun.org", pathRe: /^\/o\//i },
  { suffix: "mailgun.net", pathRe: /^\/o\//i },
  { suffix: "linkedin.com", pathRe: /^\/emimp\//i },
  { suffix: "substack.com", pathRe: /^\/o\//i },
  { suffix: "beehiiv.com", pathRe: /^\/o\//i },
  { suffix: "customeriomail.com", pathRe: /^\/e\/o\//i },
  { suffix: "email.mixmax.com", pathRe: /^\/(?:api\/track|e\/o\/)/i },
  { suffix: "r20.rs6.net", pathRe: /^\/on\.jsp$/i },
  { suffix: "github.com", pathRe: /^\/notifications\/beacon\//i },
  { suffix: "sparkpostmail.com", pathRe: /^\/q\//i },
  { suffix: "segment.io", pathRe: /^\/v\d+\/pixel/i },
  { suffix: "mixpanel.com", pathRe: /^\/track(?:\/|$)/i },
];

const GENERIC_TRACKING_PATH_PATTERNS = [
  /\/(?:wf\/open|track\/open(?:\.php)?|tracking\/open|tr\/open|notifications\/beacon\/|emimp\/|v\d+\/pixel\/)/i,
  /(?:^|\/)(?:1x1|email[-_]?open|mail[-_]?open)\.(?:gif|png)$/i,
  /(?:^|\/)(?:open|pixel|beacon|track|tracker|spy)\.gif$/i,
  /(?:^|\/)(?:piwik|matomo)\.php$/i,
] as const;

function hostMatchesSuffix(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

export function isTrackingResourceUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  for (const suffix of TRACKING_HOST_SUFFIXES) {
    if (hostMatchesSuffix(host, suffix)) return true;
  }

  for (const re of TRACKING_HOST_PATTERNS) {
    if (re.test(host)) return true;
  }

  for (const rule of TRACKING_HOST_PATH_RULES) {
    if (hostMatchesSuffix(host, rule.suffix) && rule.pathRe.test(pathname)) {
      return true;
    }
  }

  for (const re of GENERIC_TRACKING_PATH_PATTERNS) {
    if (re.test(pathname)) return true;
  }

  return false;
}

function recordHttpsOrigin(rawUrl: string, origins?: Set<string>): void {
  if (!origins) return;
  const trimmed = rawUrl.trim();
  if (!trimmed) return;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      origins.add(`${parsed.origin}/`);
    }
  } catch {
    // Ignore non-URL values (e.g. data: or invalid)
  }
}

type ParsedDimension = { kind: "px" | "percent"; value: number };

function parseDimension(raw: string | undefined): ParsedDimension | null {
  if (!raw) return null;
  const cleaned = decodeBasicHtmlEntities(raw).replace(/!important/gi, "").trim().toLowerCase();
  const pxMatch = /^(\d+(?:\.\d+)?)\s*(?:px)?$/.exec(cleaned);
  if (pxMatch) {
    const num = Number.parseFloat(pxMatch[1]);
    return Number.isFinite(num) ? { kind: "px", value: num } : null;
  }
  const pctMatch = /^(\d+(?:\.\d+)?)\s*%$/.exec(cleaned);
  if (pctMatch) {
    const num = Number.parseFloat(pctMatch[1]);
    return Number.isFinite(num) ? { kind: "percent", value: num } : null;
  }
  return null;
}

function isNormalDimension(dim: ParsedDimension | null): boolean {
  if (!dim) return false;
  return dim.kind === "percent" ? dim.value > 0 : dim.value > 2;
}

function parseInlineCssProps(style: string): Map<string, string> {
  const props = new Map<string, string>();
  const parts = style.split(";");
  for (const part of parts) {
    const colonIdx = part.indexOf(":");
    if (colonIdx === -1) continue;
    const key = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (key && val) {
      props.set(key, val);
    }
  }
  return props;
}

function isTrackingPixelImg(
  attrs: ReadonlyArray<{ name: string; value: string; hasValue: boolean }>,
  decodedSrc: string,
): boolean {
  let parsedSrc: URL;
  try {
    parsedSrc = new URL(decodedSrc.trim());
  } catch {
    return false;
  }
  if (parsedSrc.protocol !== "http:" && parsedSrc.protocol !== "https:") {
    return false;
  }

  if (isTrackingResourceUrl(parsedSrc.href)) {
    return true;
  }

  const styleAttr = attrs.find((a) => a.name === "style" && a.hasValue);
  const styleProps = styleAttr ? parseInlineCssProps(decodeBasicHtmlEntities(styleAttr.value)) : null;

  const widthAttr = attrs.find((a) => a.name === "width" && a.hasValue);
  const heightAttr = attrs.find((a) => a.name === "height" && a.hasValue);

  const attrW = parseDimension(widthAttr?.value);
  const attrH = parseDimension(heightAttr?.value);
  const cssW = parseDimension(styleProps?.get("width"));
  const cssH = parseDimension(styleProps?.get("height"));
  const cssMaxW = parseDimension(styleProps?.get("max-width"));
  const cssMaxH = parseDimension(styleProps?.get("max-height"));

  const effW = cssW ?? attrW;
  const effH = cssH ?? attrH;

  if (effW?.value === 0 || effH?.value === 0) return true;

  const boundedW = effW ?? cssMaxW;
  const boundedH = effH ?? cssMaxH;
  if (
    boundedW?.kind === "px" &&
    boundedH?.kind === "px" &&
    boundedW.value <= 2 &&
    boundedH.value <= 2
  ) {
    return true;
  }

  const hasExplicitNormalSize = isNormalDimension(effW) || isNormalDimension(effH);

  let isHiddenByCss = false;
  if (styleProps) {
    const displayVal = styleProps.get("display")?.replace(/!important/gi, "").trim().toLowerCase();
    if (displayVal === "none") isHiddenByCss = true;
    const visibilityVal = styleProps
      .get("visibility")
      ?.replace(/!important/gi, "")
      .trim()
      .toLowerCase();
    if (visibilityVal === "hidden") isHiddenByCss = true;
    const opacityRaw = styleProps.get("opacity")?.replace(/!important/gi, "").trim();
    if (opacityRaw !== undefined) {
      const opacityVal = Number.parseFloat(opacityRaw);
      if (Number.isFinite(opacityVal) && opacityVal === 0) isHiddenByCss = true;
    }
    if (cssMaxW?.value === 0 || cssMaxH?.value === 0) {
      isHiddenByCss = true;
    }
  }

  if (isHiddenByCss && !hasExplicitNormalSize) {
    return true;
  }

  return false;
}

function extractCssFunctionUrls(fnName: string, rawArgs: string): string[] {
  const decodedArgs = decodeBasicHtmlEntities(rawArgs).trim();
  if (!decodedArgs) return [];

  if (fnName.toLowerCase() === "url") {
    let unquoted = decodedArgs;
    if (
      (unquoted.startsWith('"') && unquoted.endsWith('"') && unquoted.length >= 2) ||
      (unquoted.startsWith("'") && unquoted.endsWith("'") && unquoted.length >= 2)
    ) {
      unquoted = unquoted.slice(1, -1).trim();
    }
    return unquoted ? [unquoted] : [];
  }

  // image-set(...) / -webkit-image-set(...)
  const urls: string[] = [];
  const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|"([^"]*)"|'([^']*)'/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(decodedArgs)) !== null) {
    const candidate = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim();
    if (candidate) urls.push(candidate);
  }
  return urls;
}

function transformCssUrls(
  css: string,
  options?: {
    onlyTrackers?: boolean;
    origins?: Set<string>;
  },
): { css: string; hadUrl: boolean; strippedCount: number; hasKeptUrl: boolean } {
  const onlyTrackers = options?.onlyTrackers ?? false;
  const origins = options?.origins;
  let out = "";
  let hadUrl = false;
  let strippedCount = 0;
  let hasKeptUrl = false;
  let i = 0;
  const len = css.length;
  let quote: string | null = null;

  while (i < len) {
    const ch = css[i];
    if (quote) {
      if (ch === "\\" && i + 1 < len) {
        out += ch + css[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote || ch === "\n" || ch === "\r" || ch === "\f") {
        quote = null;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && css[i + 1] === "*") {
      const closeIdx = css.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        out += css.slice(i);
        break;
      }
      out += css.slice(i, closeIdx + 2);
      i = closeIdx + 2;
      continue;
    }

    if (
      (ch === "u" || ch === "U" || ch === "i" || ch === "I" || ch === "-") &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(css[i - 1]))
    ) {
      const fnOpen = /^(url|(?:-webkit-)?image-set)\s*\(/i.exec(css.slice(i));
      if (fnOpen) {
        const argStart = i + fnOpen[0].length;
        let j = argStart;
        let innerQuote: string | null = null;
        let depth = 1;
        while (j < len && depth > 0) {
          const c = css[j];
          if (innerQuote) {
            if (c === "\\" && j + 1 < len) {
              j += 2;
              continue;
            }
            if (c === innerQuote || c === "\n" || c === "\r" || c === "\f") {
              innerQuote = null;
            }
            j += 1;
            continue;
          }
          if (c === "'" || c === '"') {
            innerQuote = c;
            j += 1;
            continue;
          }
          if (c === "(") {
            depth += 1;
            j += 1;
            continue;
          }
          if (c === ")") {
            depth -= 1;
            if (depth === 0) break;
            j += 1;
            continue;
          }
          j += 1;
        }
        const nextIdx = j < len && css[j] === ")" ? j + 1 : j;
        const candidateUrls = extractCssFunctionUrls(fnOpen[1], css.slice(argStart, j));
        if (candidateUrls.length === 0) {
          out += css.slice(i, nextIdx);
          i = nextIdx;
          continue;
        }

        hadUrl = true;
        if (!onlyTrackers) {
          for (const u of candidateUrls) {
            recordHttpsOrigin(u, origins);
          }
          strippedCount += 1;
          out += "none";
          i = nextIdx;
          continue;
        }

        const hasTracker = candidateUrls.some((u) => isTrackingResourceUrl(u));
        if (hasTracker) {
          strippedCount += 1;
          out += "none";
        } else {
          hasKeptUrl = true;
          for (const u of candidateUrls) {
            recordHttpsOrigin(u, origins);
          }
          out += css.slice(i, nextIdx);
        }
        i = nextIdx;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return { css: out, hadUrl, strippedCount, hasKeptUrl };
}

function isHtmlSpaceChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isAsciiLetter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

interface ScannedAttr {
  rawStart: number;
  rawEnd: number;
  name: string;
  value: string;
  hasValue: boolean;
  quote: string;
}

function scanStartTag(
  html: string,
  lt: number,
): {
  tagName: string;
  rawTagName: string;
  attrs: ScannedAttr[];
  selfClosing: boolean;
  tagEnd: number;
} | null {
  const len = html.length;
  let nameEnd = lt + 1;
  while (
    nameEnd < len &&
    !isHtmlSpaceChar(html[nameEnd]) &&
    html[nameEnd] !== "/" &&
    html[nameEnd] !== ">"
  ) {
    nameEnd += 1;
  }
  const rawTagName = html.slice(lt + 1, nameEnd);
  const tagName = rawTagName.toLowerCase();

  let j = nameEnd;
  const attrs: ScannedAttr[] = [];
  let selfClosing = false;
  let tagEnd = -1;

  while (j < len) {
    while (j < len && isHtmlSpaceChar(html[j])) j += 1;
    if (j >= len) break;

    if (html[j] === ">") {
      tagEnd = j + 1;
      break;
    }
    if (html[j] === "/" && html[j + 1] === ">") {
      selfClosing = true;
      tagEnd = j + 2;
      break;
    }
    if (html[j] === "/") {
      j += 1;
      continue;
    }

    const attrStart = j;
    while (
      j < len &&
      !isHtmlSpaceChar(html[j]) &&
      html[j] !== "=" &&
      html[j] !== "/" &&
      html[j] !== ">"
    ) {
      j += 1;
    }
    const attrName = html.slice(attrStart, j).toLowerCase();

    while (j < len && isHtmlSpaceChar(html[j])) j += 1;

    let hasValue = false;
    let attrValue = "";
    let quote = "";
    if (j < len && html[j] === "=") {
      hasValue = true;
      j += 1;
      while (j < len && isHtmlSpaceChar(html[j])) j += 1;
      if (j < len && (html[j] === '"' || html[j] === "'")) {
        quote = html[j];
        j += 1;
        const valStart = j;
        const closeQ = html.indexOf(quote, valStart);
        if (closeQ === -1) {
          attrValue = html.slice(valStart);
          j = len;
        } else {
          attrValue = html.slice(valStart, closeQ);
          j = closeQ + 1;
        }
      } else {
        const valStart = j;
        while (j < len && !isHtmlSpaceChar(html[j]) && html[j] !== ">") {
          j += 1;
        }
        attrValue = html.slice(valStart, j);
      }
    }

    attrs.push({
      rawStart: attrStart,
      rawEnd: j,
      name: attrName,
      value: attrValue,
      hasValue,
      quote,
    });
  }

  if (tagEnd === -1) {
    return null;
  }

  return { tagName, rawTagName, attrs, selfClosing, tagEnd };
}

function processHtmlImages(
  html: string,
  strip: boolean,
  origins?: Set<string>,
  preserveAlt = true,
): { html: string; hasImages: boolean } {
  const out: string[] = [];
  let hasImages = false;
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (strip) out.push(html.slice(i));
      break;
    }
    if (lt > i && strip) {
      out.push(html.slice(i, lt));
    }

    if (lt + 1 >= len) {
      if (strip) out.push("<");
      break;
    }

    // Comment
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      const next = end === -1 ? len : end + 3;
      if (strip) out.push(html.slice(lt, next));
      i = next;
      continue;
    }

    const nextCh = html[lt + 1];
    // Closing tag, declaration, or non-tag "<"
    if (!isAsciiLetter(nextCh)) {
      if (nextCh === "/" || nextCh === "!" || nextCh === "?") {
        const gt = html.indexOf(">", lt + 2);
        const next = gt === -1 ? len : gt + 1;
        if (strip) out.push(html.slice(lt, next));
        i = next;
      } else {
        if (strip) out.push("<");
        i = lt + 1;
      }
      continue;
    }

    const scanned = scanStartTag(html, lt);
    if (!scanned) {
      if (strip) out.push(html.slice(lt));
      break;
    }
    const { tagName, rawTagName, attrs, selfClosing, tagEnd } = scanned;

    // Handle <style> blocks
    if (tagName === "style") {
      const openTag = html.slice(lt, tagEnd);
      const afterOpen = html.slice(tagEnd);
      const closeMatch = /<\/style\s*>/i.exec(afterOpen);
      const cssEnd = closeMatch ? tagEnd + closeMatch.index : len;
      const afterClose = closeMatch ? cssEnd + closeMatch[0].length : len;
      const cssBody = html.slice(tagEnd, cssEnd);
      const cssRes = transformCssUrls(cssBody, { origins });
      if (cssRes.hadUrl) {
        hasImages = true;
        if (!strip && !origins) return { html, hasImages: true };
      }
      if (strip) {
        out.push(openTag);
        out.push(cssRes.css);
        if (closeMatch) out.push(closeMatch[0]);
      }
      i = afterClose;
      continue;
    }

    // Handle <source> tags (e.g. inside <picture>) when stripping images
    if (tagName === "source") {
      const hasMediaSrc = attrs.some(
        (attr) =>
          (attr.name === "src" || attr.name === "srcset") && attr.hasValue && attr.value.trim().length > 0,
      );
      if (hasMediaSrc) {
        hasImages = true;
        if (!strip && !origins) return { html, hasImages: true };
        if (strip) {
          i = tagEnd;
          continue;
        }
      }
    }

    // Handle <img> tags (preserve alt text as a safe inline fallback when stripping)
    if (tagName === "img") {
      hasImages = true;
      if (!strip && !origins) return { html, hasImages: true };
      if (origins) {
        const srcAttr = attrs.find((attr) => attr.name === "src" && attr.hasValue);
        if (srcAttr) {
          recordHttpsOrigin(decodeBasicHtmlEntities(srcAttr.value), origins);
        }
        for (const attr of attrs) {
          if (attr.name === "style" && attr.hasValue) {
            transformCssUrls(decodeBasicHtmlEntities(attr.value), { origins });
          }
        }
      }
      if (strip && preserveAlt) {
        const altAttr = attrs.find((attr) => attr.name === "alt" && attr.hasValue);
        const altText = altAttr ? altAttr.value.trim() : "";
        if (altText.length > 0) {
          const safeAlt = altText.replace(/</g, "&lt;").replace(/>/g, "&gt;");
          out.push(`<span class="paseo-img-alt">${safeAlt}</span>`);
        }
      }
      i = tagEnd;
      continue;
    }

    // Inspect background="..." and style="...url(...)..." attributes
    let tagModified = false;
    const rebuiltAttrs: string[] = [];

    for (const attr of attrs) {
      if (attr.name === "background" && attr.value.trim().length > 0) {
        hasImages = true;
        if (origins) {
          recordHttpsOrigin(decodeBasicHtmlEntities(attr.value), origins);
        }
        if (!strip && !origins) return { html, hasImages: true };
        if (strip) {
          tagModified = true;
          continue;
        }
      }

      if (attr.name === "style" && attr.hasValue) {
        const decodedStyle = decodeBasicHtmlEntities(attr.value);
        const cssRes = transformCssUrls(decodedStyle, { origins });
        if (cssRes.hadUrl) {
          hasImages = true;
          if (!strip && !origins) return { html, hasImages: true };
          if (strip) {
            tagModified = true;
            rebuiltAttrs.push(`style="${escapeHtmlAttrValue(cssRes.css)}"`);
            continue;
          }
        }
      }

      if (strip) {
        rebuiltAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
      }
    }

    if (strip) {
      if (tagModified) {
        const attrPart = rebuiltAttrs.length > 0 ? ` ${rebuiltAttrs.join(" ")}` : "";
        out.push(`<${rawTagName}${attrPart}${selfClosing ? " />" : ">"}`);
      } else {
        out.push(html.slice(lt, tagEnd));
      }
    }

    i = tagEnd;
  }

  return { html: strip ? out.join("") : html, hasImages };
}

function processHtmlTrackers(
  html: string,
  origins: Set<string>,
): {
  html: string;
  blockedPixels: number;
  cleanedLinks: number;
  hasRemainingImages: boolean;
} {
  const out: string[] = [];
  let blockedPixels = 0;
  let cleanedLinks = 0;
  let hasRemainingImages = false;
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) {
      out.push(html.slice(i, lt));
    }

    if (lt + 1 >= len) {
      out.push("<");
      break;
    }

    // Comment
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      const next = end === -1 ? len : end + 3;
      out.push(html.slice(lt, next));
      i = next;
      continue;
    }

    const nextCh = html[lt + 1];
    if (!isAsciiLetter(nextCh)) {
      if (nextCh === "/" || nextCh === "!" || nextCh === "?") {
        const gt = html.indexOf(">", lt + 2);
        const next = gt === -1 ? len : gt + 1;
        out.push(html.slice(lt, next));
        i = next;
      } else {
        out.push("<");
        i = lt + 1;
      }
      continue;
    }

    const scanned = scanStartTag(html, lt);
    if (!scanned) {
      out.push(html.slice(lt));
      break;
    }
    const { tagName, rawTagName, attrs, selfClosing, tagEnd } = scanned;

    // Handle <style> blocks
    if (tagName === "style") {
      const openTag = html.slice(lt, tagEnd);
      const afterOpen = html.slice(tagEnd);
      const closeMatch = /<\/style\s*>/i.exec(afterOpen);
      const cssEnd = closeMatch ? tagEnd + closeMatch.index : len;
      const afterClose = closeMatch ? cssEnd + closeMatch[0].length : len;
      const cssBody = html.slice(tagEnd, cssEnd);
      const cssRes = transformCssUrls(cssBody, { onlyTrackers: true, origins });
      blockedPixels += cssRes.strippedCount;
      if (cssRes.hasKeptUrl) {
        hasRemainingImages = true;
      }
      out.push(openTag);
      out.push(cssRes.css);
      if (closeMatch) out.push(closeMatch[0]);
      i = afterClose;
      continue;
    }

    // Handle <img> tags: remove tracking pixels completely, keep legitimate images
    if (tagName === "img") {
      const srcAttr = attrs.find((attr) => attr.name === "src" && attr.hasValue);
      const decodedSrc = srcAttr ? decodeBasicHtmlEntities(srcAttr.value) : "";
      if (decodedSrc && isTrackingPixelImg(attrs, decodedSrc)) {
        blockedPixels += 1;
        i = tagEnd;
        continue;
      }
      hasRemainingImages = true;
      if (decodedSrc) {
        recordHttpsOrigin(decodedSrc, origins);
      }
      // Also check inline style for tracker CSS urls on kept <img> tags
      let imgModified = false;
      const rebuiltImgAttrs: string[] = [];
      for (const attr of attrs) {
        if (attr.name === "style" && attr.hasValue) {
          const decodedStyle = decodeBasicHtmlEntities(attr.value);
          const cssRes = transformCssUrls(decodedStyle, { onlyTrackers: true, origins });
          blockedPixels += cssRes.strippedCount;
          if (cssRes.strippedCount > 0) {
            imgModified = true;
            rebuiltImgAttrs.push(`style="${escapeHtmlAttrValue(cssRes.css)}"`);
            continue;
          }
        }
        rebuiltImgAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
      }
      if (imgModified) {
        const attrPart = rebuiltImgAttrs.length > 0 ? ` ${rebuiltImgAttrs.join(" ")}` : "";
        out.push(`<${rawTagName}${attrPart}${selfClosing ? " />" : ">"}`);
      } else {
        out.push(html.slice(lt, tagEnd));
      }
      i = tagEnd;
      continue;
    }

    // Inspect attributes for link trackers, ping, background trackers, and CSS tracker URLs
    let tagModified = false;
    const rebuiltAttrs: string[] = [];

    for (const attr of attrs) {
      if ((tagName === "a" || tagName === "area") && attr.name === "ping") {
        tagModified = true;
        blockedPixels += 1;
        continue;
      }

      if ((tagName === "a" || tagName === "area") && attr.name === "href" && attr.hasValue) {
        const decodedHref = decodeBasicHtmlEntities(attr.value);
        const cleaned = stripTrackingParamsFromUrl(decodedHref);
        if (cleaned.strippedCount > 0) {
          tagModified = true;
          cleanedLinks += 1;
          rebuiltAttrs.push(`href="${escapeHtmlAttrValue(cleaned.url)}"`);
          continue;
        }
      }

      if (attr.name === "background" && attr.value.trim().length > 0) {
        const decodedBg = decodeBasicHtmlEntities(attr.value);
        if (isTrackingResourceUrl(decodedBg)) {
          tagModified = true;
          blockedPixels += 1;
          continue;
        }
        hasRemainingImages = true;
        recordHttpsOrigin(decodedBg, origins);
      }

      if (attr.name === "style" && attr.hasValue) {
        const decodedStyle = decodeBasicHtmlEntities(attr.value);
        const cssRes = transformCssUrls(decodedStyle, { onlyTrackers: true, origins });
        blockedPixels += cssRes.strippedCount;
        if (cssRes.hasKeptUrl) {
          hasRemainingImages = true;
        }
        if (cssRes.strippedCount > 0) {
          tagModified = true;
          rebuiltAttrs.push(`style="${escapeHtmlAttrValue(cssRes.css)}"`);
          continue;
        }
      }

      rebuiltAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
    }

    if (tagModified) {
      const attrPart = rebuiltAttrs.length > 0 ? ` ${rebuiltAttrs.join(" ")}` : "";
      out.push(`<${rawTagName}${attrPart}${selfClosing ? " />" : ">"}`);
    } else {
      out.push(html.slice(lt, tagEnd));
    }

    i = tagEnd;
  }

  return {
    html: out.join(""),
    blockedPixels,
    cleanedLinks,
    hasRemainingImages,
  };
}

export function stripEmailTrackers(bodyHtml: string): TrackerSanitizeResult {
  const { headStyles, bodyContent } = extractDocumentParts(bodyHtml);
  const origins = new Set<string>();
  let blockedPixels = 0;
  let hasRemainingImages = false;

  const cleanedHeadStyles = headStyles.map((styleTag) => {
    const inner = styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
    const cssRes = transformCssUrls(inner, { onlyTrackers: true, origins });
    blockedPixels += cssRes.strippedCount;
    if (cssRes.hasKeptUrl) {
      hasRemainingImages = true;
    }
    return `<style>${cssRes.css}</style>`;
  });

  const bodyRes = processHtmlTrackers(bodyContent, origins);
  blockedPixels += bodyRes.blockedPixels;
  if (bodyRes.hasRemainingImages) {
    hasRemainingImages = true;
  }

  const combinedHtml =
    cleanedHeadStyles.length > 0
      ? `${cleanedHeadStyles.join("\n")}${bodyRes.html}`
      : bodyRes.html;

  return {
    html: combinedHtml,
    blockedPixels,
    cleanedLinks: bodyRes.cleanedLinks,
    blockedTotal: blockedPixels + bodyRes.cleanedLinks,
    hasRemainingImages,
    remainingExternalImageOrigins: Array.from(origins),
  };
}

export function htmlContainsImages(bodyHtml: string): boolean {
  const { headStyles, bodyContent } = extractDocumentParts(bodyHtml);
  for (const styleTag of headStyles) {
    const inner = styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
    if (transformCssUrls(inner).hadUrl) {
      return true;
    }
  }
  return processHtmlImages(bodyContent, false).hasImages;
}

export function prepareEmailHtmlBody(
  bodyHtml: string,
  options?: Pick<BuildEmailHtmlOptions, "showImages" | "blockTrackers" | "preserveImageAlt">,
): PreparedEmailHtmlBody {
  const showImages = options?.showImages ?? true;
  const blockTrackers = options?.blockTrackers ?? false;
  const preserveImageAlt = options?.preserveImageAlt ?? true;
  const { headStyles, bodyContent, hasWrapperStyling } = extractDocumentParts(bodyHtml);

  let workingHeadStyles = headStyles;
  let workingBodyContent = bodyContent;
  let blockedPixels = 0;
  let cleanedLinks = 0;
  let hasImages = false;
  const origins = new Set<string>();

  if (blockTrackers) {
    workingHeadStyles = headStyles.map((styleTag) => {
      const inner = styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
      const cssRes = transformCssUrls(inner, { onlyTrackers: true, origins });
      blockedPixels += cssRes.strippedCount;
      if (cssRes.hasKeptUrl) {
        hasImages = true;
      }
      return `<style>${cssRes.css}</style>`;
    });

    const trackerRes = processHtmlTrackers(bodyContent, origins);
    workingBodyContent = trackerRes.html;
    blockedPixels += trackerRes.blockedPixels;
    cleanedLinks += trackerRes.cleanedLinks;
    if (trackerRes.hasRemainingImages) {
      hasImages = true;
    }
  } else {
    for (const styleTag of headStyles) {
      const inner = styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
      if (transformCssUrls(inner, { origins }).hadUrl) {
        hasImages = true;
      }
    }
    const imgScan = processHtmlImages(bodyContent, false, origins);
    if (imgScan.hasImages) {
      hasImages = true;
    }
  }

  const finalHeadStyles = showImages
    ? workingHeadStyles
    : workingHeadStyles.map((styleTag) => {
        const inner = styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
        return `<style>${transformCssUrls(inner).css}</style>`;
      });
  const finalBodyContent = showImages
    ? workingBodyContent
    : processHtmlImages(workingBodyContent, true, undefined, preserveImageAlt).html;

  return {
    headStyles: finalHeadStyles,
    bodyHtml: finalBodyContent,
    hasWrapperStyling,
    blockedPixels,
    cleanedLinks,
    blockedTotal: blockedPixels + cleanedLinks,
    hasImages,
    externalImageOrigins: Array.from(origins),
  };
}

export function prepareEmailHtmlDocument(
  bodyHtml: string,
  colors: EmailHtmlThemeColors,
  options?: BuildEmailHtmlOptions,
): PreparedEmailHtmlDocument {
  const showImages = options?.showImages ?? true;
  const blockTrackers = options?.blockTrackers ?? false;
  const includeLinkInterceptor = options?.includeLinkInterceptor ?? true;
  const preserveImageAlt = options?.preserveImageAlt ?? true;
  const prepared = prepareEmailHtmlBody(bodyHtml, {
    showImages,
    blockTrackers,
    preserveImageAlt,
  });

  const safeSurface0 = sanitizeCssColor(colors.surface0, "#ffffff");
  const safeForeground = sanitizeCssColor(colors.foreground, "#1f2937");
  const safeMuted = sanitizeCssColor(colors.foregroundMuted, "#6b7280");
  const safeBorder = sanitizeCssColor(colors.border, "#e5e7eb");
  const safeAccent = sanitizeCssColor(colors.accent, "#2563eb");

  const dark = isHexDark(safeSurface0);
  const hasExplicitStyling =
    prepared.hasWrapperStyling ||
    prepared.headStyles.length > 0 ||
    /<(?:table|style)\b|bgcolor=|background(?:-color)?:/i.test(prepared.bodyHtml);
  const bg = hasExplicitStyling ? "#ffffff" : safeSurface0;
  const fg = hasExplicitStyling ? "#1f2937" : safeForeground;
  const muted = hasExplicitStyling ? "#6b7280" : safeMuted;
  const border = hasExplicitStyling ? "#e5e7eb" : safeBorder;
  const link = safeAccent;
  const cardPadding = hasExplicitStyling && dark ? "16px" : "2px 0";
  const cardRadius = hasExplicitStyling && dark ? "10px" : "0";

  const extraHeadStyles = prepared.headStyles.length > 0 ? `\n${prepared.headStyles.join("\n")}` : "";
  const referrerMeta = blockTrackers ? `\n<meta name="referrer" content="no-referrer" />` : "";
  const hideImagesStyle = showImages
    ? ""
    : `\n  img { display: none !important; }\n  .paseo-img-alt { color: ${muted}; font-size: 12px; }\n  a .paseo-img-alt { color: inherit; }`;

  const scriptBlock = includeLinkInterceptor ? `\n${LINK_INTERCEPT_SCRIPT}` : "";

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />${referrerMeta}
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 14px;
    line-height: 1.65;
    word-wrap: break-word;
    overflow-wrap: anywhere;
    -webkit-font-smoothing: antialiased;
  }
  .paseo-mail-root {
    padding: ${cardPadding};
    border-radius: ${cardRadius};
    box-sizing: border-box;
    max-width: 100%;
  }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; }
  a { color: ${link}; }
  blockquote {
    margin: 10px 0;
    padding: 0 0 0 12px;
    border-left: 2px solid ${border};
    color: ${muted};
  }
  pre, code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12.5px;
    white-space: pre-wrap;
  }
  hr { border: none; border-top: 1px solid ${border}; margin: 16px 0; }${hideImagesStyle}
</style>${extraHeadStyles}
</head>
<body>
<div class="paseo-mail-root">${prepared.bodyHtml}</div>${scriptBlock}
</body>
</html>`;

  return {
    html,
    blockedPixels: prepared.blockedPixels,
    cleanedLinks: prepared.cleanedLinks,
    blockedTotal: prepared.blockedTotal,
    hasImages: prepared.hasImages,
    externalImageOrigins: prepared.externalImageOrigins,
  };
}

export function buildEmailHtmlDocument(
  bodyHtml: string,
  colors: EmailHtmlThemeColors,
  options?: BuildEmailHtmlOptions,
): string {
  return prepareEmailHtmlDocument(bodyHtml, colors, options).html;
}
