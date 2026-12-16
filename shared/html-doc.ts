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
}

function transformCssUrls(css: string): { css: string; hadUrl: boolean } {
  let out = "";
  let hadUrl = false;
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
      const fnOpen = /^(?:url|(?:-webkit-)?image-set)\s*\(/i.exec(css.slice(i));
      if (fnOpen) {
        let j = i + fnOpen[0].length;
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
        hadUrl = true;
        out += "none";
        i = j < len && css[j] === ")" ? j + 1 : j;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return { css: out, hadUrl };
}

function isHtmlSpaceChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isAsciiLetter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function processHtmlImages(html: string, strip: boolean): { html: string; hasImages: boolean } {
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

    // Parse start tag name
    let nameEnd = lt + 1;
    while (
      nameEnd < len &&
      !isHtmlSpaceChar(html[nameEnd]) &&
      html[nameEnd] !== "/" &&
      html[nameEnd] !== ">"
    ) {
      nameEnd += 1;
    }
    const tagName = html.slice(lt + 1, nameEnd).toLowerCase();

    // Scan attributes up to closing ">"
    let j = nameEnd;
    const attrs: Array<{
      rawStart: number;
      rawEnd: number;
      name: string;
      value: string;
      hasValue: boolean;
      quote: string;
    }> = [];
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
      if (strip) out.push(html.slice(lt));
      break;
    }

    // Handle <style> blocks
    if (tagName === "style") {
      const openTag = html.slice(lt, tagEnd);
      const afterOpen = html.slice(tagEnd);
      const closeMatch = /<\/style\s*>/i.exec(afterOpen);
      const cssEnd = closeMatch ? tagEnd + closeMatch.index : len;
      const afterClose = closeMatch ? cssEnd + closeMatch[0].length : len;
      const cssBody = html.slice(tagEnd, cssEnd);
      const cssRes = transformCssUrls(cssBody);
      if (cssRes.hadUrl) {
        hasImages = true;
        if (!strip) return { html, hasImages: true };
      }
      if (strip) {
        out.push(openTag);
        out.push(cssRes.css);
        if (closeMatch) out.push(closeMatch[0]);
      }
      i = afterClose;
      continue;
    }

    // Handle <img> tags (preserve alt text as a safe inline fallback when stripping)
    if (tagName === "img") {
      hasImages = true;
      if (!strip) return { html, hasImages: true };
      const altAttr = attrs.find((attr) => attr.name === "alt" && attr.hasValue);
      const altText = altAttr ? altAttr.value.trim() : "";
      if (altText.length > 0) {
        const safeAlt = altText.replace(/</g, "&lt;").replace(/>/g, "&gt;");
        out.push(`<span class="paseo-img-alt">${safeAlt}</span>`);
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
        if (!strip) return { html, hasImages: true };
        tagModified = true;
        continue;
      }

      if (attr.name === "style" && attr.hasValue) {
        const cssRes = transformCssUrls(attr.value);
        if (cssRes.hadUrl) {
          hasImages = true;
          if (!strip) return { html, hasImages: true };
          tagModified = true;
          const safeCss = cssRes.css.replace(/"/g, "&quot;");
          rebuiltAttrs.push(`style="${safeCss}"`);
          continue;
        }
      }

      if (strip) {
        rebuiltAttrs.push(html.slice(attr.rawStart, attr.rawEnd));
      }
    }

    if (strip) {
      if (tagModified) {
        const attrPart = rebuiltAttrs.length > 0 ? ` ${rebuiltAttrs.join(" ")}` : "";
        out.push(`<${html.slice(lt + 1, nameEnd)}${attrPart}${selfClosing ? " />" : ">"}`);
      } else {
        out.push(html.slice(lt, tagEnd));
      }
    }

    i = tagEnd;
  }

  return { html: strip ? out.join("") : html, hasImages };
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

export function buildEmailHtmlDocument(
  bodyHtml: string,
  colors: EmailHtmlThemeColors,
  options?: BuildEmailHtmlOptions,
): string {
  const showImages = options?.showImages ?? true;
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

  const finalHeadStyles = showImages
    ? headStyles
    : headStyles.map((styleTag) => {
        const inner = styleTag.replace(/^<style\b[^>]*>/i, "").replace(/<\/style\s*>$/i, "");
        return `<style>${transformCssUrls(inner).css}</style>`;
      });
  const finalBodyContent = showImages ? bodyContent : processHtmlImages(bodyContent, true).html;
  const extraHeadStyles = finalHeadStyles.length > 0 ? `\n${finalHeadStyles.join("\n")}` : "";
  const hideImagesStyle = showImages
    ? ""
    : `\n  img { display: none !important; }\n  .paseo-img-alt { color: ${muted}; font-size: 12px; }\n  a .paseo-img-alt { color: inherit; }`;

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
  hr { border: none; border-top: 1px solid ${border}; margin: 16px 0; }${hideImagesStyle}
</style>${extraHeadStyles}
</head>
<body>
<div class="paseo-mail-root">${finalBodyContent}</div>
${LINK_INTERCEPT_SCRIPT}
</body>
</html>`;
}
