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

export function buildEmailHtmlDocument(bodyHtml: string, colors: EmailHtmlThemeColors): string {
  const { headStyles, bodyContent, hasWrapperStyling } = extractDocumentParts(bodyHtml);

  const safeSurface0 = sanitizeCssColor(colors.surface0, "#ffffff");
  const safeForeground = sanitizeCssColor(colors.foreground, "#1f2937");
  const safeMuted = sanitizeCssColor(colors.foregroundMuted, "#6b7280");
  const safeBorder = sanitizeCssColor(colors.border, "#e5e7eb");
  const safeAccent = sanitizeCssColor(colors.accent, "#2563eb");

  const dark = isHexDark(safeSurface0);
  const hasExplicitStyling =
    hasWrapperStyling ||
    headStyles.length > 0 ||
    /<(?:table|style)\b|bgcolor=|background(?:-color)?:/i.test(bodyContent);
  const bg = hasExplicitStyling ? "#ffffff" : safeSurface0;
  const fg = hasExplicitStyling ? "#1f2937" : safeForeground;
  const muted = hasExplicitStyling ? "#6b7280" : safeMuted;
  const border = hasExplicitStyling ? "#e5e7eb" : safeBorder;
  const link = safeAccent;
  const cardPadding = hasExplicitStyling && dark ? "16px" : "2px 0";
  const cardRadius = hasExplicitStyling && dark ? "10px" : "0";
  const extraHeadStyles = headStyles.length > 0 ? `\n${headStyles.join("\n")}` : "";

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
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
  hr { border: none; border-top: 1px solid ${border}; margin: 16px 0; }
</style>${extraHeadStyles}
</head>
<body>
<div class="paseo-mail-root">${bodyContent}</div>
${LINK_INTERCEPT_SCRIPT}
</body>
</html>`;
}
