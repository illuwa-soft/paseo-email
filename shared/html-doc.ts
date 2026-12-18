import {
  PrivacyReportCollector,
  extractPlainTextUrls,
  inspectImageUrlSignals,
  inspectTrackingLink,
  normalizeSenderDomain,
  stripTrackingParamsFromUrl,
  type EmailPrivacyReport,
  type PrivacyConfidence,
  type PrivacyReasonCode,
  type PrivacySourceKind,
} from "./privacy";

export {
  TRACKING_QUERY_PARAMS,
  analyzePlainTextPrivacy,
  createEmptyPrivacyReport,
  extractPlainTextUrls,
  getRegistrableDomain,
  inspectImageUrlSignals,
  inspectOutgoingLink,
  inspectTrackingLink,
  isTrackingQueryParam,
  isTrackingResourceUrl,
  normalizeSenderDomain,
  resolvePrivacyInspectorVisualState,
  resolvePrivacyPillState,
  sameSenderHost,
  stripTrackingParamsFromUrl,
  type AnalyzePlainTextPrivacyOptions,
  type CleanedLinkFinding,
  type EmailPrivacyReport,
  type EmailPrivacySummary,
  type ExternalImageFinding,
  type ImageUrlSignalAnalysis,
  type InspectOutgoingLinkOptions,
  type LinkRiskLevel,
  type LinkWarningReason,
  type OutgoingLinkInspection,
  type PrivacyConfidence,
  type PrivacyFinding,
  type PrivacyInspectorVisualState,
  type PrivacyModuleCountTone,
  type PrivacyModuleIconTone,
  type PrivacyModuleProtectionState,
  type PrivacyModuleVisualState,
  type PrivacyPillKind,
  type PrivacyPillState,
  type PrivacyReasonCode,
  type PrivacySourceKind,
  type ResolvePrivacyInspectorVisualStateInput,
  type ResolvePrivacyPillInput,
  type TrackingLinkAnalysis,
  type TrackingLinkFinding,
} from "./privacy";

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
    bodyContent =
      lastBodyClose?.index !== undefined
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
        var visibleText = (anchor.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500);
        if (window.parent && typeof window.parent.postMessage === "function") {
          window.parent.postMessage({ type: "paseo-email:open-link", url: href, text: visibleText }, "*");
        }
      }
    } catch (_) {}
  });
})();
</script>`;

export interface BuildEmailHtmlOptions {
  showImages?: boolean;
  allowInlineImages?: boolean;
  blockTrackers?: boolean;
  blockTrackingLinks?: boolean;
  includeLinkInterceptor?: boolean;
  preserveImageAlt?: boolean;
  senderDomain?: string;
}

export interface TrackerSanitizeResult {
  html: string;
  blockedPixels: number;
  cleanedLinks: number;
  blockedTotal: number;
  hasRemainingImages: boolean;
  hasRemoteImages: boolean;
  remainingExternalImageOrigins: string[];
  privacyReport: EmailPrivacyReport;
}

export interface PreparedEmailHtmlBody {
  headStyles: string[];
  bodyHtml: string;
  hasWrapperStyling: boolean;
  blockedPixels: number;
  cleanedLinks: number;
  blockedTotal: number;
  hasImages: boolean;
  hasRemoteImages: boolean;
  externalImageOrigins: string[];
  privacyReport: EmailPrivacyReport;
}

export interface PreparedEmailHtmlDocument {
  html: string;
  blockedPixels: number;
  cleanedLinks: number;
  blockedTotal: number;
  hasImages: boolean;
  hasRemoteImages: boolean;
  externalImageOrigins: string[];
  privacyReport: EmailPrivacyReport;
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

function isRemoteHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const SAFE_INLINE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|bmp|x-icon);base64,[A-Za-z0-9+/=\s]+$/i;

function isSafeInlineDataImageUrl(rawUrl: string): boolean {
  return SAFE_INLINE_DATA_IMAGE_RE.test(rawUrl.trim());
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

interface SrcsetEntry {
  url: string;
  descriptor: string;
}

function parseSrcsetEntries(rawSrcset: string): SrcsetEntry[] {
  const decoded = decodeBasicHtmlEntities(rawSrcset).trim();
  if (!decoded) return [];
  const entries: SrcsetEntry[] = [];
  let i = 0;
  const len = decoded.length;
  while (i < len) {
    while (i < len && (isHtmlSpaceChar(decoded[i]) || decoded[i] === ",")) {
      i += 1;
    }
    if (i >= len) break;
    const start = i;
    let url = "";
    if (decoded.slice(i, i + 5).toLowerCase() === "data:") {
      // data: URIs contain a comma before the payload; stop at whitespace or a subsequent candidate comma
      let seenDataComma = false;
      while (i < len && !isHtmlSpaceChar(decoded[i])) {
        if (decoded[i] === ",") {
          if (seenDataComma) break;
          seenDataComma = true;
        }
        i += 1;
      }
      url = decoded.slice(start, i).trim();
    } else {
      while (i < len && !isHtmlSpaceChar(decoded[i]) && decoded[i] !== ",") {
        i += 1;
      }
      url = decoded.slice(start, i).trim();
    }
    const descStart = i;
    while (i < len && decoded[i] !== ",") {
      i += 1;
    }
    const descriptor = decoded.slice(descStart, i).trim();
    if (url) {
      entries.push({ url, descriptor });
    }
    if (i < len && decoded[i] === ",") i += 1;
  }
  return entries;
}

function formatSrcsetEntries(entries: ReadonlyArray<SrcsetEntry>): string {
  return entries
    .map((entry) => (entry.descriptor ? `${entry.url} ${entry.descriptor}` : entry.url))
    .join(", ");
}

function extractSrcsetUrls(rawSrcset: string): string[] {
  return parseSrcsetEntries(rawSrcset).map((entry) => entry.url);
}

// ============================================================================
// Expanded CSS dimension & visibility analysis
// ============================================================================

type ParsedDimension = {
  kind: "px" | "pt" | "percent" | "relative" | "other";
  value: number;
};

function parseDimension(raw: string | undefined): ParsedDimension | null {
  if (!raw) return null;
  const cleaned = decodeBasicHtmlEntities(raw).replace(/!important/gi, "").trim().toLowerCase();
  const match = /^((?:\d+(?:\.\d+)?)|\.\d+)\s*([a-z%]*)$/.exec(cleaned);
  if (!match) return null;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = match[2] ?? "";

  if (unit === "" || unit === "px") {
    return { kind: "px", value: num };
  }
  if (unit === "pt") {
    return { kind: "pt", value: num };
  }
  if (unit === "%") {
    return { kind: "percent", value: num };
  }
  if (unit === "em" || unit === "rem") {
    return { kind: "relative", value: num };
  }
  if (
    unit === "vw" ||
    unit === "vh" ||
    unit === "vmin" ||
    unit === "vmax" ||
    unit === "ex" ||
    unit === "ch" ||
    unit === "cm" ||
    unit === "mm" ||
    unit === "in" ||
    unit === "pc" ||
    unit === "q"
  ) {
    return { kind: "other", value: num };
  }
  return null;
}

function isTinyDimension(dim: ParsedDimension | null): boolean {
  if (!dim) return false;
  if (dim.value === 0) return true;
  if (dim.kind === "px") return dim.value <= 2;
  if (dim.kind === "pt") return dim.value <= 2;
  if (dim.kind === "relative") return dim.value <= 0.15;
  return false;
}

function isNormalDimension(dim: ParsedDimension | null): boolean {
  if (!dim) return false;
  if (dim.kind === "px") return dim.value > 2;
  if (dim.kind === "pt") return dim.value > 2;
  if (dim.kind === "relative") return dim.value > 0.15;
  return dim.value > 0;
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

interface ElementVisualSignals {
  isZeroSize: boolean;
  isTinySize: boolean;
  hasExplicitNormalSize: boolean;
  isHiddenByCss: boolean;
}

function inspectElementVisualSignals(
  attrs: ReadonlyArray<{ name: string; value: string; hasValue: boolean }>,
): ElementVisualSignals {
  const styleAttr = attrs.find((a) => a.name === "style" && a.hasValue);
  const styleProps = styleAttr
    ? parseInlineCssProps(decodeBasicHtmlEntities(styleAttr.value))
    : null;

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

  const isZeroSize = effW?.value === 0 || effH?.value === 0;

  const boundedW = effW ?? cssMaxW;
  const boundedH = effH ?? cssMaxH;
  const isTinySize = !isZeroSize && isTinyDimension(boundedW) && isTinyDimension(boundedH);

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

  return {
    isZeroSize,
    isTinySize,
    hasExplicitNormalSize,
    isHiddenByCss,
  };
}

interface ImagePrivacyDecision {
  isRemote: boolean;
  url: string;
  host: string;
  sameSender: boolean;
  block: boolean;
  suspicious: boolean;
  confidence: PrivacyConfidence;
  reasonCode?: PrivacyReasonCode;
  signals: string[];
}

function evaluateImageUrlPrivacy(
  rawUrl: string,
  visualSignals: ElementVisualSignals | null,
  source: PrivacySourceKind,
  senderDomain?: string,
): ImagePrivacyDecision {
  const analysis = inspectImageUrlSignals(rawUrl, senderDomain);
  if (!analysis) {
    return {
      isRemote: false,
      url: rawUrl,
      host: "",
      sameSender: false,
      block: false,
      suspicious: false,
      confidence: "low",
      signals: [],
    };
  }

  const { url, host, sameSender, isKnownTracker, strongSignalCategories, signals, hasMarketingParams } =
    analysis;

  // 1. Known high-confidence tracker resource URL
  if (isKnownTracker) {
    return {
      isRemote: true,
      url,
      host,
      sameSender,
      block: true,
      suspicious: false,
      confidence: "high",
      reasonCode: "known_tracker_url",
      signals,
    };
  }

  const hasUrlSignal = strongSignalCategories.length >= 1 || hasMarketingParams;

  // 2. Explicit 0-size or <=2px / <=2pt tiny element
  if (visualSignals?.isZeroSize) {
    return {
      isRemote: true,
      url,
      host,
      sameSender,
      block: true,
      suspicious: false,
      confidence: hasUrlSignal ? "high" : "medium",
      reasonCode: source === "img" ? "zero_size_pixel" : "css_background_pixel",
      signals: [...signals, "zero_size"],
    };
  }

  if (visualSignals?.isTinySize) {
    return {
      isRemote: true,
      url,
      host,
      sameSender,
      block: true,
      suspicious: false,
      confidence: hasUrlSignal ? "high" : "medium",
      reasonCode: source === "img" ? "tiny_pixel" : "css_background_pixel",
      signals: [...signals, "tiny_dimensions"],
    };
  }

  // 3. CSS-hidden element without explicit normal size
  if (visualSignals?.isHiddenByCss && !visualSignals.hasExplicitNormalSize) {
    return {
      isRemote: true,
      url,
      host,
      sameSender,
      block: true,
      suspicious: false,
      confidence: strongSignalCategories.length >= 1 ? "high" : "medium",
      reasonCode: source === "img" ? "hidden_element_pixel" : "css_background_pixel",
      signals: [...signals, "css_hidden"],
    };
  }

  // 4. CSS-hidden element WITH explicit normal size:
  //    Preserve responsive hidden images unless they ALSO carry strong URL tracking signals from non-sender domain.
  if (
    visualSignals?.isHiddenByCss &&
    visualSignals.hasExplicitNormalSize &&
    !sameSender &&
    strongSignalCategories.length >= 2
  ) {
    return {
      isRemote: true,
      url,
      host,
      sameSender,
      block: true,
      suspicious: false,
      confidence: "high",
      reasonCode: "hidden_tracker_url",
      signals: [...signals, "css_hidden"],
    };
  }

  // 5. Non-sender visible image with >= 2 strong URL signals: report as medium-confidence suspicious (do NOT block)
  if (!sameSender && strongSignalCategories.length >= 2) {
    return {
      isRemote: true,
      url,
      host,
      sameSender,
      block: false,
      suspicious: true,
      confidence: "medium",
      reasonCode: "suspicious_tracking_url",
      signals,
    };
  }

  // 6. Normal external image (including sameSender images with marketing params)
  return {
    isRemote: true,
    url,
    host,
    sameSender,
    block: false,
    suspicious: false,
    confidence: "low",
    signals,
  };
}

function extractUrlHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function extractStyleTagInnerCss(styleTag: string): string {
  return styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
}

function recordBlockedPixelDecision(
  decision: ImagePrivacyDecision,
  source: PrivacySourceKind,
  fallbackReason: PrivacyReasonCode,
  collector?: PrivacyReportCollector,
): void {
  if (!collector) return;
  collector.addBlockedPixel({
    url: decision.url,
    host: decision.host,
    confidence: decision.confidence,
    reasonCode: decision.reasonCode ?? fallbackReason,
    signals: decision.signals,
    source,
  });
}

function recordNonBlockedImage(
  decision: ImagePrivacyDecision,
  source: PrivacySourceKind,
  origins?: Set<string>,
  collector?: PrivacyReportCollector,
): void {
  if (!decision.isRemote) return;
  recordHttpsOrigin(decision.url, origins);
  if (collector) {
    collector.addExternalImage({
      url: decision.url,
      host: decision.host,
      source,
      sameSender: decision.sameSender,
    });
    if ((decision.suspicious || decision.block) && decision.reasonCode) {
      collector.addSuspiciousImage({
        url: decision.url,
        host: decision.host,
        confidence: decision.confidence,
        reasonCode: decision.reasonCode,
        signals: decision.signals,
        source,
      });
    }
  }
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

interface TransformCssUrlsOptions {
  onlyTrackers?: boolean;
  keepSafeInlineData?: boolean;
  origins?: Set<string>;
  collector?: PrivacyReportCollector;
  senderDomain?: string;
  source?: PrivacySourceKind;
  elementVisualSignals?: ElementVisualSignals | null;
}

function transformCssUrls(
  css: string,
  options?: TransformCssUrlsOptions,
): {
  css: string;
  hadUrl: boolean;
  strippedCount: number;
  hasKeptUrl: boolean;
  hasRemoteUrl: boolean;
} {
  const onlyTrackers = options?.onlyTrackers ?? false;
  const keepSafeInlineData = options?.keepSafeInlineData ?? false;
  const origins = options?.origins;
  const collector = options?.collector;
  const senderDomain = options?.senderDomain;
  const source: PrivacySourceKind = options?.source ?? "css_style";
  const elementVisualSignals = options?.elementVisualSignals ?? null;

  let out = "";
  let hadUrl = false;
  let strippedCount = 0;
  let hasKeptUrl = false;
  let hasRemoteUrl = false;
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
            const decision = evaluateImageUrlPrivacy(u, elementVisualSignals, source, senderDomain);
            if (decision.isRemote) {
              hasRemoteUrl = true;
              recordNonBlockedImage(decision, source, origins, collector);
            }
          }
          if (keepSafeInlineData && candidateUrls.every((u) => isSafeInlineDataImageUrl(u))) {
            hasKeptUrl = true;
            out += css.slice(i, nextIdx);
          } else {
            strippedCount += 1;
            out += "none";
          }
          i = nextIdx;
          continue;
        }

        const decisions = candidateUrls.map((u) =>
          evaluateImageUrlPrivacy(u, elementVisualSignals, source, senderDomain),
        );
        const blockedDecisions = decisions.filter((d) => d.block);
        if (blockedDecisions.length > 0) {
          strippedCount += 1;
          recordBlockedPixelDecision(blockedDecisions[0], source, "known_tracker_url", collector);
          out += "none";
        } else {
          hasKeptUrl = true;
          for (const decision of decisions) {
            if (decision.isRemote) {
              hasRemoteUrl = true;
              recordNonBlockedImage(decision, source, origins, collector);
            }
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

  return { css: out, hadUrl, strippedCount, hasKeptUrl, hasRemoteUrl };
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

function rebuildStartTag(
  rawTagName: string,
  rebuiltAttrs: ReadonlyArray<string>,
  selfClosing: boolean,
): string {
  const attrPart = rebuiltAttrs.length > 0 ? ` ${rebuiltAttrs.join(" ")}` : "";
  return `<${rawTagName}${attrPart}${selfClosing ? " />" : ">"}`;
}

function processCssWithTrackerMode(
  cssBody: string,
  options: {
    blockTrackers: boolean;
    origins?: Set<string>;
    collector?: PrivacyReportCollector;
    senderDomain?: string;
    source: PrivacySourceKind;
    elementVisualSignals?: ElementVisualSignals | null;
  },
): {
  css: string;
  blockedCount: number;
  hasRemainingImages: boolean;
  hasRemoteImages: boolean;
  modified: boolean;
} {
  const cssRes = transformCssUrls(cssBody, {
    onlyTrackers: options.blockTrackers,
    origins: options.origins,
    collector: options.collector,
    senderDomain: options.senderDomain,
    source: options.source,
    elementVisualSignals: options.elementVisualSignals,
  });
  if (options.blockTrackers) {
    return {
      css: cssRes.css,
      blockedCount: cssRes.strippedCount,
      hasRemainingImages: cssRes.hasKeptUrl,
      hasRemoteImages: cssRes.hasRemoteUrl,
      modified: cssRes.strippedCount > 0,
    };
  }
  return {
    css: cssBody,
    blockedCount: 0,
    hasRemainingImages: cssRes.hadUrl,
    hasRemoteImages: cssRes.hasRemoteUrl,
    modified: false,
  };
}

function processHeadStyleTags(
  headStyles: ReadonlyArray<string>,
  options: {
    blockTrackers: boolean;
    origins: Set<string>;
    collector: PrivacyReportCollector;
    senderDomain?: string;
  },
): {
  headStyles: string[];
  blockedPixels: number;
  hasRemainingImages: boolean;
  hasRemoteImages: boolean;
} {
  let blockedPixels = 0;
  let hasRemainingImages = false;
  let hasRemoteImages = false;
  const processedStyles = headStyles.map((styleTag) => {
    const inner = extractStyleTagInnerCss(styleTag);
    const cssRes = processCssWithTrackerMode(inner, {
      blockTrackers: options.blockTrackers,
      origins: options.origins,
      collector: options.collector,
      senderDomain: options.senderDomain,
      source: "css_style",
    });
    blockedPixels += cssRes.blockedCount;
    if (cssRes.hasRemainingImages) hasRemainingImages = true;
    if (cssRes.hasRemoteImages) hasRemoteImages = true;
    return options.blockTrackers ? `<style>${cssRes.css}</style>` : styleTag;
  });
  return {
    headStyles: processedStyles,
    blockedPixels,
    hasRemainingImages,
    hasRemoteImages,
  };
}

function collectSourceTagUrls(attrs: ReadonlyArray<ScannedAttr>): string[] {
  const urls: string[] = [];
  for (const attr of attrs) {
    if (attr.name === "src" && attr.hasValue && attr.value.trim().length > 0) {
      urls.push(decodeBasicHtmlEntities(attr.value).trim());
    } else if (attr.name === "srcset" && attr.hasValue && attr.value.trim().length > 0) {
      urls.push(...extractSrcsetUrls(attr.value));
    }
  }
  return urls;
}

function collectImgTagUrls(attrs: ReadonlyArray<ScannedAttr>, decodedSrc: string): string[] {
  const urls: string[] = [];
  if (decodedSrc) urls.push(decodedSrc);
  for (const attr of attrs) {
    if (attr.name === "srcset" && attr.hasValue) {
      urls.push(...extractSrcsetUrls(attr.value));
    }
  }
  return urls;
}

function scanImageUrlsNonBlocking(
  urls: ReadonlyArray<string>,
  options: {
    visualSignals: ElementVisualSignals | null;
    source: PrivacySourceKind;
    origins?: Set<string>;
    collector?: PrivacyReportCollector;
    senderDomain?: string;
  },
): { hasRemoteImages: boolean } {
  let hasRemoteImages = false;
  for (const u of urls) {
    const decision = evaluateImageUrlPrivacy(
      u,
      options.visualSignals,
      options.source,
      options.senderDomain,
    );
    if (decision.isRemote) {
      hasRemoteImages = true;
      recordNonBlockedImage(decision, options.source, options.origins, options.collector);
    }
  }
  return { hasRemoteImages };
}

function scanInlineStyleUrlsNonBlocking(
  attrs: ReadonlyArray<ScannedAttr>,
  options: {
    visualSignals: ElementVisualSignals | null;
    origins?: Set<string>;
    collector?: PrivacyReportCollector;
    senderDomain?: string;
  },
): { hasRemoteImages: boolean } {
  let hasRemoteImages = false;
  for (const attr of attrs) {
    if (attr.name === "style" && attr.hasValue) {
      const cssRes = transformCssUrls(decodeBasicHtmlEntities(attr.value), {
        origins: options.origins,
        collector: options.collector,
        senderDomain: options.senderDomain,
        source: "css_inline",
        elementVisualSignals: options.visualSignals,
      });
      if (cssRes.hasRemoteUrl) hasRemoteImages = true;
    }
  }
  return { hasRemoteImages };
}

function filterTrackerSrcsetEntries(
  evaluated: ReadonlyArray<{ entry: SrcsetEntry; decision: ImagePrivacyDecision }>,
  source: PrivacySourceKind,
  origins: Set<string>,
  collector: PrivacyReportCollector,
): {
  keptEntries: SrcsetEntry[];
  blockedCount: number;
  hasRemoteImages: boolean;
} {
  const keptEntries: SrcsetEntry[] = [];
  let blockedCount = 0;
  let hasRemoteImages = false;
  for (const { entry, decision } of evaluated) {
    if (decision.block) {
      blockedCount += 1;
      recordBlockedPixelDecision(decision, source, "known_tracker_url", collector);
    } else {
      keptEntries.push(entry);
      if (decision.isRemote) {
        hasRemoteImages = true;
        recordNonBlockedImage(decision, source, origins, collector);
      }
    }
  }
  return { keptEntries, blockedCount, hasRemoteImages };
}

function inspectLinkPingAttribute(
  rawAttrValue: string,
  blockTrackers: boolean,
  collector?: PrivacyReportCollector,
): { blocked: boolean } {
  const rawPing = decodeBasicHtmlEntities(rawAttrValue).trim();
  const firstUrl = rawPing.split(/\s+/).find((token) => isRemoteHttpUrl(token)) ?? rawPing;
  const pingHost = extractUrlHostname(firstUrl);
  if (blockTrackers) {
    collector?.addBlockedPixel({
      url: firstUrl,
      host: pingHost,
      confidence: "high",
      reasonCode: "link_ping_attribute",
      signals: ["ping_attribute"],
      source: "ping",
    });
    return { blocked: true };
  }
  if (firstUrl && collector) {
    collector.addSuspiciousImage({
      url: firstUrl,
      host: pingHost,
      confidence: "high",
      reasonCode: "link_ping_attribute",
      signals: ["ping_attribute"],
      source: "ping",
    });
  }
  return { blocked: false };
}

function recordDetectedTrackingLink(
  rawUrl: string,
  source: "link" | "plain_text",
  collector: PrivacyReportCollector,
  senderDomain?: string,
): void {
  const trackingLink = inspectTrackingLink(rawUrl, senderDomain);
  if (trackingLink) {
    collector.addTrackingLink({
      ...trackingLink,
      source,
    });
    return;
  }
  const cleaned = stripTrackingParamsFromUrl(rawUrl);
  if (cleaned.strippedCount > 0) {
    const trimmedUrl = rawUrl.trim();
    collector.addTrackingLink({
      url: trimmedUrl,
      host: extractUrlHostname(trimmedUrl),
      confidence: "low",
      reasonCode: "tracking_query_params",
      signals: ["tracking_query_params"],
      isRedirect: false,
      cleanedUrl: cleaned.url,
      removedParams: cleaned.removedParams,
      source,
    });
  }
}

function processLinkHrefAttribute(
  rawAttrValue: string,
  blockTrackingLinks: boolean,
  collector: PrivacyReportCollector,
  senderDomain?: string,
): { cleanedHref: string | null } {
  const decodedHref = decodeBasicHtmlEntities(rawAttrValue);
  if (!blockTrackingLinks) {
    recordDetectedTrackingLink(decodedHref, "link", collector, senderDomain);
    return { cleanedHref: null };
  }
  const cleaned = stripTrackingParamsFromUrl(decodedHref);
  const trackingLink = inspectTrackingLink(decodedHref, senderDomain);
  if (trackingLink) {
    collector.addTrackingLink({
      ...trackingLink,
      ...(cleaned.strippedCount > 0
        ? { cleanedUrl: cleaned.url, removedParams: cleaned.removedParams }
        : {}),
      source: "link",
    });
  }
  if (cleaned.strippedCount > 0) {
    if (!trackingLink) {
      const trimmedHref = decodedHref.trim();
      collector.addCleanedLink({
        originalUrl: trimmedHref,
        cleanedUrl: cleaned.url,
        host: extractUrlHostname(trimmedHref),
        removedParams: cleaned.removedParams,
        source: "link",
      });
    }
    return { cleanedHref: cleaned.url };
  }
  return { cleanedHref: null };
}

function scanBareTextForTrackingLinks(
  textChunk: string,
  collector: PrivacyReportCollector,
  senderDomain: string | undefined,
  budget: { remaining: number },
): void {
  if (budget.remaining <= 0) return;
  if (!/https?:\/\//i.test(textChunk)) return;
  const decoded = decodeBasicHtmlEntities(textChunk);
  const urls = extractPlainTextUrls(decoded, budget.remaining);
  budget.remaining -= urls.length;
  for (const rawUrl of urls) {
    recordDetectedTrackingLink(rawUrl, "plain_text", collector, senderDomain);
  }
}

function parseClosingTagName(html: string, lt: number, end: number): string {
  // html[lt] === '<', html[lt + 1] === '/'
  let p = lt + 2;
  while (p < end && isHtmlSpaceChar(html[p])) p += 1;
  const start = p;
  while (p < end && !isHtmlSpaceChar(html[p]) && html[p] !== ">") p += 1;
  return html.slice(start, p).toLowerCase();
}

interface ProcessHtmlImagesOptions {
  strip: boolean;
  origins?: Set<string>;
  preserveAlt?: boolean;
  keepSafeInlineData?: boolean;
  collector?: PrivacyReportCollector;
  senderDomain?: string;
}

function processHtmlImages(
  html: string,
  options: ProcessHtmlImagesOptions,
): { html: string; hasImages: boolean; hasRemoteImages: boolean } {
  const {
    strip,
    origins,
    preserveAlt = true,
    keepSafeInlineData = false,
    collector,
    senderDomain,
  } = options;
  const needFullScan = strip || Boolean(origins) || Boolean(collector);
  const out: string[] = [];
  let hasImages = false;
  let hasRemoteImages = false;
  let anchorDepth = 0;
  let skipTextDepth = 0;
  const bareUrlBudget = { remaining: 200 };
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      const tail = html.slice(i);
      if (collector && anchorDepth === 0 && skipTextDepth === 0) {
        scanBareTextForTrackingLinks(tail, collector, senderDomain, bareUrlBudget);
      }
      if (strip) out.push(tail);
      break;
    }
    if (lt > i) {
      const chunk = html.slice(i, lt);
      if (collector && anchorDepth === 0 && skipTextDepth === 0) {
        scanBareTextForTrackingLinks(chunk, collector, senderDomain, bareUrlBudget);
      }
      if (strip) out.push(chunk);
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
        if (nextCh === "/") {
          const closeName = parseClosingTagName(html, lt, next);
          if (closeName === "a" && anchorDepth > 0) anchorDepth -= 1;
          if ((closeName === "script" || closeName === "title") && skipTextDepth > 0) {
            skipTextDepth -= 1;
          }
        }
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

    if (tagName === "a" && !selfClosing) anchorDepth += 1;
    if ((tagName === "script" || tagName === "title") && !selfClosing) skipTextDepth += 1;

    // Handle <style> blocks
    if (tagName === "style") {
      const openTag = html.slice(lt, tagEnd);
      const afterOpen = html.slice(tagEnd);
      const closeMatch = /<\/style\s*>/i.exec(afterOpen);
      const cssEnd = closeMatch ? tagEnd + closeMatch.index : len;
      const afterClose = closeMatch ? cssEnd + closeMatch[0].length : len;
      const cssBody = html.slice(tagEnd, cssEnd);
      const cssRes = transformCssUrls(cssBody, {
        keepSafeInlineData,
        origins,
        collector,
        senderDomain,
        source: "css_style",
      });
      if (cssRes.hadUrl) {
        hasImages = true;
        if (cssRes.hasRemoteUrl) hasRemoteImages = true;
        if (!needFullScan) return { html, hasImages: true, hasRemoteImages };
      }
      if (strip) {
        out.push(openTag);
        out.push(cssRes.css);
        if (closeMatch) out.push(closeMatch[0]);
      }
      i = afterClose;
      continue;
    }

    // Handle <source> tags (e.g. inside <picture>)
    if (tagName === "source") {
      const sourceUrls = collectSourceTagUrls(attrs);
      if (sourceUrls.length > 0) {
        hasImages = true;
        if (
          scanImageUrlsNonBlocking(sourceUrls, {
            visualSignals: null,
            source: "source",
            origins,
            collector,
            senderDomain,
          }).hasRemoteImages
        ) {
          hasRemoteImages = true;
        }
        if (!needFullScan) return { html, hasImages: true, hasRemoteImages };
        if (strip) {
          if (keepSafeInlineData && sourceUrls.every((u) => isSafeInlineDataImageUrl(u))) {
            out.push(html.slice(lt, tagEnd));
          }
          i = tagEnd;
          continue;
        }
      }
    }

    // Handle <img> tags
    if (tagName === "img") {
      hasImages = true;
      const srcAttr = attrs.find((attr) => attr.name === "src" && attr.hasValue);
      const decodedSrc = srcAttr ? decodeBasicHtmlEntities(srcAttr.value).trim() : "";
      const visualSignals = collector ? inspectElementVisualSignals(attrs) : null;

      if (
        scanImageUrlsNonBlocking(collectImgTagUrls(attrs, decodedSrc), {
          visualSignals,
          source: "img",
          origins,
          collector,
          senderDomain,
        }).hasRemoteImages
      ) {
        hasRemoteImages = true;
      }

      if (!needFullScan) return { html, hasImages: true, hasRemoteImages };

      if (strip && keepSafeInlineData && decodedSrc && isSafeInlineDataImageUrl(decodedSrc)) {
        // Keep safe local data:image/... <img>, but strip any remote CSS url() or non-safe srcset
        let imgModified = false;
        const rebuiltImgAttrs: string[] = [];
        for (const attr of attrs) {
          if (attr.name === "srcset") {
            const urls = attr.hasValue ? extractSrcsetUrls(attr.value) : [];
            if (urls.length === 0 || !urls.every((u) => isSafeInlineDataImageUrl(u))) {
              imgModified = true;
              continue;
            }
          }
          if (attr.name === "style" && attr.hasValue) {
            const decodedStyle = decodeBasicHtmlEntities(attr.value);
            const cssRes = transformCssUrls(decodedStyle, {
              keepSafeInlineData: true,
              origins,
              collector,
              senderDomain,
              source: "css_inline",
              elementVisualSignals: visualSignals,
            });
            if (cssRes.hasRemoteUrl) hasRemoteImages = true;
            if (cssRes.strippedCount > 0) {
              imgModified = true;
              rebuiltImgAttrs.push(`style="${escapeHtmlAttrValue(cssRes.css)}"`);
              continue;
            }
          }
          rebuiltImgAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
        }
        out.push(
          imgModified
            ? rebuildStartTag(rawTagName, rebuiltImgAttrs, selfClosing)
            : html.slice(lt, tagEnd),
        );
        i = tagEnd;
        continue;
      }

      if (origins || collector) {
        if (
          scanInlineStyleUrlsNonBlocking(attrs, {
            visualSignals,
            origins,
            collector,
            senderDomain,
          }).hasRemoteImages
        ) {
          hasRemoteImages = true;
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

    // Inspect background="...", style="...url(...)...", and links (for collector)
    const hasBgOrStyle = attrs.some(
      (a) =>
        (a.name === "background" && a.value.trim().length > 0) ||
        (a.name === "style" && a.hasValue),
    );
    const visualSignals = collector && hasBgOrStyle ? inspectElementVisualSignals(attrs) : null;

    let tagModified = false;
    const rebuiltAttrs: string[] = [];

    for (const attr of attrs) {
      if (collector && (tagName === "a" || tagName === "area") && attr.name === "ping") {
        inspectLinkPingAttribute(attr.value, false, collector);
      }

      if (
        collector &&
        (tagName === "a" || tagName === "area") &&
        attr.name === "href" &&
        attr.hasValue
      ) {
        recordDetectedTrackingLink(
          decodeBasicHtmlEntities(attr.value),
          "link",
          collector,
          senderDomain,
        );
      }

      if (attr.name === "background" && attr.value.trim().length > 0) {
        const decodedBg = decodeBasicHtmlEntities(attr.value).trim();
        hasImages = true;
        const decision = evaluateImageUrlPrivacy(
          decodedBg,
          visualSignals,
          "background_attr",
          senderDomain,
        );
        if (decision.isRemote) {
          hasRemoteImages = true;
          recordNonBlockedImage(decision, "background_attr", origins, collector);
        }
        if (!needFullScan) return { html, hasImages: true, hasRemoteImages };
        if (strip) {
          if (!(keepSafeInlineData && isSafeInlineDataImageUrl(decodedBg))) {
            tagModified = true;
            continue;
          }
        }
      }

      if (attr.name === "style" && attr.hasValue) {
        const decodedStyle = decodeBasicHtmlEntities(attr.value);
        const cssRes = transformCssUrls(decodedStyle, {
          keepSafeInlineData,
          origins,
          collector,
          senderDomain,
          source: "css_inline",
          elementVisualSignals: visualSignals,
        });
        if (cssRes.hadUrl) {
          hasImages = true;
          if (cssRes.hasRemoteUrl) hasRemoteImages = true;
          if (!needFullScan) return { html, hasImages: true, hasRemoteImages };
          if (strip && cssRes.strippedCount > 0) {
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
      out.push(
        tagModified ? rebuildStartTag(rawTagName, rebuiltAttrs, selfClosing) : html.slice(lt, tagEnd),
      );
    }

    i = tagEnd;
  }

  return { html: strip ? out.join("") : html, hasImages, hasRemoteImages };
}

function processHtmlTrackers(
  html: string,
  origins: Set<string>,
  collector: PrivacyReportCollector,
  senderDomain?: string,
  options?: { blockTrackers?: boolean; blockTrackingLinks?: boolean },
): {
  html: string;
  blockedPixels: number;
  cleanedLinks: number;
  hasRemainingImages: boolean;
  hasRemoteImages: boolean;
} {
  const blockTrackers = options?.blockTrackers ?? true;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const out: string[] = [];
  let blockedPixels = 0;
  let cleanedLinks = 0;
  let hasRemainingImages = false;
  let hasRemoteImages = false;
  let anchorDepth = 0;
  let skipTextDepth = 0;
  const bareUrlBudget = { remaining: 200 };
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      const tail = html.slice(i);
      if (anchorDepth === 0 && skipTextDepth === 0) {
        scanBareTextForTrackingLinks(tail, collector, senderDomain, bareUrlBudget);
      }
      out.push(tail);
      break;
    }
    if (lt > i) {
      const chunk = html.slice(i, lt);
      if (anchorDepth === 0 && skipTextDepth === 0) {
        scanBareTextForTrackingLinks(chunk, collector, senderDomain, bareUrlBudget);
      }
      out.push(chunk);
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
        if (nextCh === "/") {
          const closeName = parseClosingTagName(html, lt, next);
          if (closeName === "a" && anchorDepth > 0) anchorDepth -= 1;
          if ((closeName === "script" || closeName === "title") && skipTextDepth > 0) {
            skipTextDepth -= 1;
          }
        }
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

    if (tagName === "a" && !selfClosing) anchorDepth += 1;
    if ((tagName === "script" || tagName === "title") && !selfClosing) skipTextDepth += 1;

    // Handle <style> blocks
    if (tagName === "style") {
      const openTag = html.slice(lt, tagEnd);
      const afterOpen = html.slice(tagEnd);
      const closeMatch = /<\/style\s*>/i.exec(afterOpen);
      const cssEnd = closeMatch ? tagEnd + closeMatch.index : len;
      const afterClose = closeMatch ? cssEnd + closeMatch[0].length : len;
      const cssBody = html.slice(tagEnd, cssEnd);
      const cssRes = processCssWithTrackerMode(cssBody, {
        blockTrackers,
        origins,
        collector,
        senderDomain,
        source: "css_style",
      });
      blockedPixels += cssRes.blockedCount;
      if (cssRes.hasRemainingImages) hasRemainingImages = true;
      if (cssRes.hasRemoteImages) hasRemoteImages = true;
      out.push(openTag);
      out.push(cssRes.css);
      if (closeMatch) out.push(closeMatch[0]);
      i = afterClose;
      continue;
    }

    // Handle <source> tags (e.g. inside <picture>)
    if (tagName === "source") {
      if (!blockTrackers) {
        const sourceUrls = collectSourceTagUrls(attrs);
        if (sourceUrls.length > 0) {
          hasRemainingImages = true;
          if (
            scanImageUrlsNonBlocking(sourceUrls, {
              visualSignals: null,
              source: "source",
              origins,
              collector,
              senderDomain,
            }).hasRemoteImages
          ) {
            hasRemoteImages = true;
          }
          out.push(html.slice(lt, tagEnd));
          i = tagEnd;
          continue;
        }
      } else {
        const srcAttrDecisions = new Map<ScannedAttr, ImagePrivacyDecision>();
        const srcsetAttrEvaluations = new Map<
          ScannedAttr,
          Array<{ entry: SrcsetEntry; decision: ImagePrivacyDecision }>
        >();
        const allDecisions: ImagePrivacyDecision[] = [];

        for (const attr of attrs) {
          if (attr.name === "src" && attr.hasValue && attr.value.trim().length > 0) {
            const decision = evaluateImageUrlPrivacy(
              decodeBasicHtmlEntities(attr.value).trim(),
              null,
              "source",
              senderDomain,
            );
            srcAttrDecisions.set(attr, decision);
            allDecisions.push(decision);
          } else if (attr.name === "srcset" && attr.hasValue && attr.value.trim().length > 0) {
            const evaluated = parseSrcsetEntries(attr.value).map((entry) => ({
              entry,
              decision: evaluateImageUrlPrivacy(entry.url, null, "source", senderDomain),
            }));
            if (evaluated.length > 0) {
              srcsetAttrEvaluations.set(attr, evaluated);
              for (const item of evaluated) {
                allDecisions.push(item.decision);
              }
            }
          }
        }

        if (allDecisions.length > 0) {
          const allBlocked = allDecisions.every((d) => d.block);
          if (allBlocked) {
            blockedPixels += 1;
            recordBlockedPixelDecision(allDecisions[0], "source", "known_tracker_url", collector);
            i = tagEnd;
            continue;
          }

          hasRemainingImages = true;
          let sourceModified = false;
          const rebuiltSourceAttrs: string[] = [];

          for (const attr of attrs) {
            const srcDecision = srcAttrDecisions.get(attr);
            if (srcDecision) {
              if (srcDecision.block) {
                sourceModified = true;
                blockedPixels += 1;
                recordBlockedPixelDecision(srcDecision, "source", "known_tracker_url", collector);
                continue;
              }
              if (srcDecision.isRemote) {
                hasRemoteImages = true;
                recordNonBlockedImage(srcDecision, "source", origins, collector);
              }
              rebuiltSourceAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
              continue;
            }

            const srcsetEvaluated = srcsetAttrEvaluations.get(attr);
            if (srcsetEvaluated) {
              const filtered = filterTrackerSrcsetEntries(
                srcsetEvaluated,
                "source",
                origins,
                collector,
              );
              blockedPixels += filtered.blockedCount;
              if (filtered.hasRemoteImages) hasRemoteImages = true;
              if (filtered.blockedCount > 0) {
                sourceModified = true;
                if (filtered.keptEntries.length > 0) {
                  rebuiltSourceAttrs.push(
                    `srcset="${escapeHtmlAttrValue(formatSrcsetEntries(filtered.keptEntries))}"`,
                  );
                }
                continue;
              }
              rebuiltSourceAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
              continue;
            }

            rebuiltSourceAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
          }

          out.push(
            sourceModified
              ? rebuildStartTag(rawTagName, rebuiltSourceAttrs, selfClosing)
              : html.slice(lt, tagEnd),
          );
          i = tagEnd;
          continue;
        }
      }
    }

    // Handle <img> tags: remove tracking pixels completely when blockTrackers is enabled
    if (tagName === "img") {
      const srcAttr = attrs.find((attr) => attr.name === "src" && attr.hasValue);
      const decodedSrc = srcAttr ? decodeBasicHtmlEntities(srcAttr.value).trim() : "";
      const visualSignals = inspectElementVisualSignals(attrs);

      if (!blockTrackers) {
        hasRemainingImages = true;
        if (
          scanImageUrlsNonBlocking(collectImgTagUrls(attrs, decodedSrc), {
            visualSignals,
            source: "img",
            origins,
            collector,
            senderDomain,
          }).hasRemoteImages
        ) {
          hasRemoteImages = true;
        }
        if (
          scanInlineStyleUrlsNonBlocking(attrs, {
            visualSignals,
            origins,
            collector,
            senderDomain,
          }).hasRemoteImages
        ) {
          hasRemoteImages = true;
        }
        out.push(html.slice(lt, tagEnd));
        i = tagEnd;
        continue;
      }

      let srcDecision: ImagePrivacyDecision | null = null;
      if (decodedSrc) {
        srcDecision = evaluateImageUrlPrivacy(decodedSrc, visualSignals, "img", senderDomain);
        if (srcDecision.block) {
          blockedPixels += 1;
          recordBlockedPixelDecision(srcDecision, "img", "known_tracker_url", collector);
          i = tagEnd;
          continue;
        }
      }

      const srcsetAttrEvaluations = new Map<
        ScannedAttr,
        Array<{ entry: SrcsetEntry; decision: ImagePrivacyDecision }>
      >();
      const allSrcsetDecisions: ImagePrivacyDecision[] = [];
      for (const attr of attrs) {
        if (attr.name === "srcset" && attr.hasValue) {
          const evaluated = parseSrcsetEntries(attr.value).map((entry) => ({
            entry,
            decision: evaluateImageUrlPrivacy(entry.url, visualSignals, "img", senderDomain),
          }));
          if (evaluated.length > 0) {
            srcsetAttrEvaluations.set(attr, evaluated);
            for (const item of evaluated) {
              allSrcsetDecisions.push(item.decision);
            }
          }
        }
      }

      if (
        !decodedSrc &&
        allSrcsetDecisions.length > 0 &&
        allSrcsetDecisions.every((d) => d.block)
      ) {
        blockedPixels += 1;
        recordBlockedPixelDecision(allSrcsetDecisions[0], "img", "known_tracker_url", collector);
        i = tagEnd;
        continue;
      }

      if (srcDecision?.isRemote) {
        hasRemoteImages = true;
        recordNonBlockedImage(srcDecision, "img", origins, collector);
      }

      hasRemainingImages = true;

      let imgModified = false;
      const rebuiltImgAttrs: string[] = [];
      for (const attr of attrs) {
        const srcsetEvaluated = srcsetAttrEvaluations.get(attr);
        if (srcsetEvaluated) {
          const filtered = filterTrackerSrcsetEntries(srcsetEvaluated, "img", origins, collector);
          blockedPixels += filtered.blockedCount;
          if (filtered.hasRemoteImages) hasRemoteImages = true;
          if (filtered.blockedCount > 0) {
            imgModified = true;
            if (filtered.keptEntries.length > 0) {
              rebuiltImgAttrs.push(
                `srcset="${escapeHtmlAttrValue(formatSrcsetEntries(filtered.keptEntries))}"`,
              );
            }
            continue;
          }
          rebuiltImgAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
          continue;
        }

        if (attr.name === "style" && attr.hasValue) {
          const cssRes = processCssWithTrackerMode(decodeBasicHtmlEntities(attr.value), {
            blockTrackers: true,
            origins,
            collector,
            senderDomain,
            source: "css_inline",
            elementVisualSignals: visualSignals,
          });
          blockedPixels += cssRes.blockedCount;
          if (cssRes.hasRemoteImages) hasRemoteImages = true;
          if (cssRes.modified) {
            imgModified = true;
            rebuiltImgAttrs.push(`style="${escapeHtmlAttrValue(cssRes.css)}"`);
            continue;
          }
        }
        rebuiltImgAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
      }
      out.push(
        imgModified
          ? rebuildStartTag(rawTagName, rebuiltImgAttrs, selfClosing)
          : html.slice(lt, tagEnd),
      );
      i = tagEnd;
      continue;
    }

    // Inspect attributes for link trackers, ping, background trackers, and CSS tracker URLs
    const hasBgOrStyle = attrs.some(
      (a) =>
        (a.name === "background" && a.value.trim().length > 0) ||
        (a.name === "style" && a.hasValue),
    );
    const visualSignals = hasBgOrStyle ? inspectElementVisualSignals(attrs) : null;

    let tagModified = false;
    const rebuiltAttrs: string[] = [];

    for (const attr of attrs) {
      if ((tagName === "a" || tagName === "area") && attr.name === "ping") {
        if (inspectLinkPingAttribute(attr.value, blockTrackers, collector).blocked) {
          tagModified = true;
          blockedPixels += 1;
          continue;
        }
      }

      if ((tagName === "a" || tagName === "area") && attr.name === "href" && attr.hasValue) {
        const { cleanedHref } = processLinkHrefAttribute(
          attr.value,
          blockTrackingLinks,
          collector,
          senderDomain,
        );
        if (cleanedHref !== null) {
          tagModified = true;
          cleanedLinks += 1;
          rebuiltAttrs.push(`href="${escapeHtmlAttrValue(cleanedHref)}"`);
          continue;
        }
      }

      if (attr.name === "background" && attr.value.trim().length > 0) {
        const decodedBg = decodeBasicHtmlEntities(attr.value).trim();
        const decision = evaluateImageUrlPrivacy(
          decodedBg,
          visualSignals,
          "background_attr",
          senderDomain,
        );
        if (blockTrackers && decision.block) {
          tagModified = true;
          blockedPixels += 1;
          recordBlockedPixelDecision(decision, "background_attr", "css_background_pixel", collector);
          continue;
        }
        hasRemainingImages = true;
        if (decision.isRemote) {
          hasRemoteImages = true;
          recordNonBlockedImage(decision, "background_attr", origins, collector);
        }
      }

      if (attr.name === "style" && attr.hasValue) {
        const cssRes = processCssWithTrackerMode(decodeBasicHtmlEntities(attr.value), {
          blockTrackers,
          origins,
          collector,
          senderDomain,
          source: "css_inline",
          elementVisualSignals: visualSignals,
        });
        blockedPixels += cssRes.blockedCount;
        if (cssRes.hasRemainingImages) hasRemainingImages = true;
        if (cssRes.hasRemoteImages) hasRemoteImages = true;
        if (cssRes.modified) {
          tagModified = true;
          rebuiltAttrs.push(`style="${escapeHtmlAttrValue(cssRes.css)}"`);
          continue;
        }
      }

      rebuiltAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
    }

    out.push(
      tagModified ? rebuildStartTag(rawTagName, rebuiltAttrs, selfClosing) : html.slice(lt, tagEnd),
    );

    i = tagEnd;
  }

  return {
    html: out.join(""),
    blockedPixels,
    cleanedLinks,
    hasRemainingImages,
    hasRemoteImages,
  };
}

export function stripEmailTrackers(
  bodyHtml: string,
  options?: { senderDomain?: string; blockTrackers?: boolean; blockTrackingLinks?: boolean },
): TrackerSanitizeResult {
  const senderDomain = normalizeSenderDomain(options?.senderDomain) ?? undefined;
  const blockTrackers = options?.blockTrackers ?? true;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const { headStyles, bodyContent } = extractDocumentParts(bodyHtml);
  const origins = new Set<string>();
  const collector = new PrivacyReportCollector();

  const headRes = processHeadStyleTags(headStyles, {
    blockTrackers,
    origins,
    collector,
    senderDomain,
  });
  let blockedPixels = headRes.blockedPixels;
  let hasRemainingImages = headRes.hasRemainingImages;
  let hasRemoteImages = headRes.hasRemoteImages;

  const bodyRes = processHtmlTrackers(bodyContent, origins, collector, senderDomain, {
    blockTrackers,
    blockTrackingLinks,
  });
  blockedPixels += bodyRes.blockedPixels;
  if (bodyRes.hasRemainingImages) {
    hasRemainingImages = true;
  }
  if (bodyRes.hasRemoteImages) {
    hasRemoteImages = true;
  }

  const combinedHtml =
    headRes.headStyles.length > 0
      ? `${headRes.headStyles.join("\n")}${bodyRes.html}`
      : bodyRes.html;

  return {
    html: combinedHtml,
    blockedPixels,
    cleanedLinks: bodyRes.cleanedLinks,
    blockedTotal: blockedPixels + bodyRes.cleanedLinks,
    hasRemainingImages,
    hasRemoteImages,
    remainingExternalImageOrigins: Array.from(origins),
    privacyReport: collector.build(),
  };
}

export function htmlContainsImages(bodyHtml: string): boolean {
  const { headStyles, bodyContent } = extractDocumentParts(bodyHtml);
  for (const styleTag of headStyles) {
    if (transformCssUrls(extractStyleTagInnerCss(styleTag)).hadUrl) {
      return true;
    }
  }
  return processHtmlImages(bodyContent, { strip: false }).hasImages;
}

export function prepareEmailHtmlBody(
  bodyHtml: string,
  options?: Pick<
    BuildEmailHtmlOptions,
    | "showImages"
    | "allowInlineImages"
    | "blockTrackers"
    | "blockTrackingLinks"
    | "preserveImageAlt"
    | "senderDomain"
  >,
): PreparedEmailHtmlBody {
  const showImages = options?.showImages ?? true;
  const allowInlineImages = options?.allowInlineImages ?? false;
  const blockTrackers = options?.blockTrackers ?? false;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const preserveImageAlt = options?.preserveImageAlt ?? true;
  const senderDomain = normalizeSenderDomain(options?.senderDomain) ?? undefined;
  const { headStyles, bodyContent, hasWrapperStyling } = extractDocumentParts(bodyHtml);

  const origins = new Set<string>();
  const collector = new PrivacyReportCollector();
  const headRes = processHeadStyleTags(headStyles, {
    blockTrackers,
    origins,
    collector,
    senderDomain,
  });
  const workingHeadStyles = headRes.headStyles;
  let workingBodyContent = bodyContent;
  let blockedPixels = headRes.blockedPixels;
  let cleanedLinks = 0;
  let hasImages = headRes.hasRemainingImages;
  let hasRemoteImages = headRes.hasRemoteImages;

  if (blockTrackers || blockTrackingLinks) {
    const trackerRes = processHtmlTrackers(bodyContent, origins, collector, senderDomain, {
      blockTrackers,
      blockTrackingLinks,
    });
    workingBodyContent = trackerRes.html;
    blockedPixels += trackerRes.blockedPixels;
    cleanedLinks += trackerRes.cleanedLinks;
    if (trackerRes.hasRemainingImages) {
      hasImages = true;
    }
    if (trackerRes.hasRemoteImages) {
      hasRemoteImages = true;
    }
  } else {
    const imgScan = processHtmlImages(bodyContent, {
      strip: false,
      origins,
      collector,
      senderDomain,
    });
    if (imgScan.hasImages) {
      hasImages = true;
    }
    if (imgScan.hasRemoteImages) {
      hasRemoteImages = true;
    }
  }

  const keepSafeInlineData = !showImages && allowInlineImages;
  const finalHeadStyles = showImages
    ? workingHeadStyles
    : workingHeadStyles.map(
        (styleTag) =>
          `<style>${transformCssUrls(extractStyleTagInnerCss(styleTag), { keepSafeInlineData }).css}</style>`,
      );
  const finalBodyContent = showImages
    ? workingBodyContent
    : processHtmlImages(workingBodyContent, {
        strip: true,
        preserveAlt: preserveImageAlt,
        keepSafeInlineData,
      }).html;

  return {
    headStyles: finalHeadStyles,
    bodyHtml: finalBodyContent,
    hasWrapperStyling,
    blockedPixels,
    cleanedLinks,
    blockedTotal: blockedPixels + cleanedLinks,
    hasImages,
    hasRemoteImages,
    externalImageOrigins: Array.from(origins),
    privacyReport: collector.build(),
  };
}

export function prepareEmailHtmlDocument(
  bodyHtml: string,
  colors: EmailHtmlThemeColors,
  options?: BuildEmailHtmlOptions,
): PreparedEmailHtmlDocument {
  const showImages = options?.showImages ?? true;
  const allowInlineImages = options?.allowInlineImages ?? false;
  const blockTrackers = options?.blockTrackers ?? false;
  const blockTrackingLinks = options?.blockTrackingLinks ?? blockTrackers;
  const includeLinkInterceptor = options?.includeLinkInterceptor ?? true;
  const preserveImageAlt = options?.preserveImageAlt ?? true;
  const senderDomain = options?.senderDomain;
  const prepared = prepareEmailHtmlBody(bodyHtml, {
    showImages,
    allowInlineImages,
    blockTrackers,
    blockTrackingLinks,
    preserveImageAlt,
    senderDomain,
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

  const extraHeadStyles =
    prepared.headStyles.length > 0 ? `\n${prepared.headStyles.join("\n")}` : "";
  const referrerMeta =
    blockTrackers || blockTrackingLinks ? `\n<meta name="referrer" content="no-referrer" />` : "";
  const hideImagesStyle = showImages
    ? ""
    : allowInlineImages
      ? `\n  .paseo-img-alt { color: ${muted}; font-size: 12px; }\n  a .paseo-img-alt { color: inherit; }`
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
    hasRemoteImages: prepared.hasRemoteImages,
    externalImageOrigins: prepared.externalImageOrigins,
    privacyReport: prepared.privacyReport,
  };
}

export function buildEmailHtmlDocument(
  bodyHtml: string,
  colors: EmailHtmlThemeColors,
  options?: BuildEmailHtmlOptions,
): string {
  return prepareEmailHtmlDocument(bodyHtml, colors, options).html;
}
