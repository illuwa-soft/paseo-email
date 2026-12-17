import { createHash } from "node:crypto";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { AttachmentMeta, EmailAddress } from "../shared/contracts";
import { makeSnippet } from "../shared/format";

export interface ParsedAttachmentData {
  meta: AttachmentMeta;
  content: Buffer;
}

export interface ParsedEmailResult {
  messageId?: string;
  inReplyTo?: string;
  references: string[];
  subject: string;
  from: EmailAddress;
  replyTo: EmailAddress[];
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  date: string;
  text: string;
  html: string | null;
  snippet: string;
  attachments: ParsedAttachmentData[];
  hasExternalImages: boolean;
  externalImageOrigins: string[];
}

function normalizeAddressObject(input: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!input) return [];
  const list = Array.isArray(input) ? input : [input];
  const results: EmailAddress[] = [];
  for (const item of list) {
    for (const entry of item.value ?? []) {
      const address = (entry.address ?? "").trim();
      if (!address) continue;
      const name = entry.name?.trim() || undefined;
      results.push({ name, address });
    }
  }
  return results;
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const ALLOWED_TAGS = new Set([
  "div",
  "span",
  "p",
  "br",
  "hr",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "colgroup",
  "col",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "code",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "del",
  "ins",
  "sub",
  "sup",
  "small",
  "mark",
  "font",
  "center",
  "article",
  "section",
  "header",
  "footer",
  "main",
  "aside",
  "figure",
  "figcaption",
  "address",
  "abbr",
  "cite",
  "q",
  "style",
]);

const VOID_TAGS = new Set(["br", "hr", "img", "col"]);

const STRIP_VOID_TAGS = new Set(["meta", "base", "link", "input", "embed", "frame"]);

const STRIP_RAW_TEXT_TAGS = new Set(["script", "textarea", "title", "iframe"]);

const STRIP_CONTAINER_TAGS = new Set([
  "noscript",
  "frameset",
  "object",
  "applet",
  "svg",
  "math",
  "template",
  "form",
  "button",
  "select",
  "option",
]);

const FOREIGN_SELF_CLOSING_STRIP_TAGS = new Set(["svg", "math"]);

const RAW_TEXT_TAGS = new Set(["style", "script", "textarea", "title", "iframe"]);

const SAFE_CID_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-icon",
]);

const SAFE_DIRECT_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_CID_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|bmp|x-icon);base64,[A-Za-z0-9+/=\s]+$/i;

const GLOBAL_ALLOWED_ATTRS = new Set([
  "class",
  "id",
  "title",
  "dir",
  "lang",
  "style",
  "align",
  "valign",
  "bgcolor",
  "color",
  "width",
  "height",
  "role",
  "aria-label",
  "aria-hidden",
]);

const TAG_ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "target", "name"]),
  img: new Set(["src", "alt", "border", "hspace", "vspace"]),
  table: new Set(["border", "cellpadding", "cellspacing", "summary", "frame", "rules", "background"]),
  td: new Set(["colspan", "rowspan", "headers", "scope", "nowrap", "background"]),
  th: new Set(["colspan", "rowspan", "headers", "scope", "nowrap", "background"]),
  tr: new Set(["background"]),
  thead: new Set(["background"]),
  tbody: new Set(["background"]),
  tfoot: new Set(["background"]),
  div: new Set(["background"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "type", "reversed"]),
  li: new Set(["value"]),
  font: new Set(["face", "size", "color"]),
  hr: new Set(["noshade", "size"]),
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  colon: ":",
  tab: "\t",
  newline: "\n",
  sol: "/",
  bsol: "\\",
  lpar: "(",
  rpar: ")",
  semi: ";",
  num: "#",
  commat: "@",
  equals: "=",
  grave: "`",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  ndash: "\u2013",
  mdash: "\u2014",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  hellip: "\u2026",
  bull: "\u2022",
  middot: "\u00b7",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&#x([0-9a-fA-F]{1,7});?|&#([0-9]{1,8});?|&([a-zA-Z][a-zA-Z0-9]{1,30});/g,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        if (code === 0) return "";
        if (Number.isNaN(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return "\ufffd";
        }
        return String.fromCodePoint(code);
      }
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        if (code === 0) return "";
        if (Number.isNaN(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return "\ufffd";
        }
        return String.fromCodePoint(code);
      }
      if (named !== undefined) {
        const resolved = NAMED_ENTITIES[named] ?? NAMED_ENTITIES[named.toLowerCase()];
        if (resolved !== undefined) return resolved;
      }
      return match;
    },
  );
}

function escapeHtmlText(input: string): string {
  return input.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlAttr(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function stripControlChars(input: string): string {
  return input.replace(/[\u0000-\u001f\u007f]/g, "");
}

function getSafeCidImageType(contentType: string): string | null {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return SAFE_CID_IMAGE_TYPES.has(base) ? base : null;
}

function sanitizeHref(rawValue: string): string | null {
  const cleaned = stripControlChars(rawValue).trim();
  if (!cleaned) return null;
  if (cleaned.startsWith("#")) return cleaned;
  try {
    const parsed = new URL(cleaned);
    if (
      parsed.protocol === "https:" ||
      parsed.protocol === "http:" ||
      parsed.protocol === "mailto:"
    ) {
      return parsed.href;
    }
  } catch {
    // Reject malformed or relative URLs
  }
  return null;
}

function sanitizeImageUrl(
  rawValue: string,
  cidMap: Map<string, string>,
  origins: Set<string>,
  options: { allowHttp: boolean },
): string | null {
  const cleaned = stripControlChars(rawValue).trim();
  if (!cleaned) return null;

  if (/^cid:/i.test(cleaned)) {
    const cidKey = cleaned.slice(4).replace(/^<|>$/g, "").trim().toLowerCase();
    const resolved = cidMap.get(cidKey);
    if (!resolved) return null;
    const cleanResolved = stripControlChars(resolved).trim();
    if (SAFE_CID_DATA_IMAGE_RE.test(cleanResolved)) {
      return cleanResolved.replace(/\s+/g, "");
    }
    return null;
  }

  if (/^data:/i.test(cleaned)) {
    if (SAFE_DIRECT_DATA_IMAGE_RE.test(cleaned)) {
      return cleaned.replace(/\s+/g, "");
    }
    return null;
  }

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === "https:") {
      origins.add(`${parsed.origin}/`);
      return parsed.href;
    }
    if (options.allowHttp && parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {
    // Reject malformed or relative URLs
  }
  return null;
}

function decodeCssEscapes(input: string): string {
  let out = "";
  let i = 0;
  const len = input.length;
  while (i < len) {
    const ch = input[i];
    if (ch === "\\" && i + 1 < len) {
      const next = input[i + 1];
      if (next === "\n" || next === "\f") {
        i += 2;
        continue;
      }
      if (next === "\r") {
        i += input[i + 2] === "\n" ? 3 : 2;
        continue;
      }
      const hexMatch = /^[0-9a-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?/.exec(input.slice(i + 1));
      if (hexMatch) {
        const hexDigits = /^[0-9a-fA-F]{1,6}/.exec(hexMatch[0])![0];
        const code = Number.parseInt(hexDigits, 16);
        if (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
          out += String.fromCodePoint(code);
        }
        i += 1 + hexMatch[0].length;
        continue;
      }
      out += next;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripCssCommentsAndNormalizeEscapes(css: string): string {
  let out = "";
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
      if (ch === quote) {
        quote = null;
      } else if (ch === "\n" || ch === "\r" || ch === "\f") {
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
      if (closeIdx === -1) break;
      i = closeIdx + 2;
      continue;
    }

    if (ch === "\\" && i + 1 < len) {
      const hexMatch = /^[0-9a-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?/.exec(css.slice(i + 1));
      if (hexMatch) {
        const hexDigits = /^[0-9a-fA-F]{1,6}/.exec(hexMatch[0])![0];
        const code = Number.parseInt(hexDigits, 16);
        if (
          (code >= 0x41 && code <= 0x5a) ||
          (code >= 0x61 && code <= 0x7a) ||
          (code >= 0x30 && code <= 0x39) ||
          code === 0x2d ||
          code === 0x5f ||
          code === 0x40 ||
          code === 0x3a ||
          code === 0x28 ||
          code === 0x29
        ) {
          out += String.fromCharCode(code);
          i += 1 + hexMatch[0].length;
          continue;
        }
      } else {
        const next = css[i + 1];
        if ((next >= "g" && next <= "z") || (next >= "G" && next <= "Z") || next === "@" || next === "-") {
          out += next;
          i += 2;
          continue;
        }
      }
      out += ch + css[i + 1];
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function stripAtImportRules(css: string): string {
  let out = "";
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

    if (ch === "@" && /^@import(?=[\s"'(/]|$)/i.test(css.slice(i))) {
      i += 7;
      let innerQuote: string | null = null;
      let parenDepth = 0;
      while (i < len) {
        const c = css[i];
        if (innerQuote) {
          if (c === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (c === innerQuote || c === "\n" || c === "\r" || c === "\f") {
            innerQuote = null;
          }
          i += 1;
          continue;
        }
        if (c === "'" || c === '"') {
          innerQuote = c;
          i += 1;
          continue;
        }
        if (c === "(") {
          parenDepth += 1;
          i += 1;
          continue;
        }
        if (c === ")" && parenDepth > 0) {
          parenDepth -= 1;
          i += 1;
          continue;
        }
        if (parenDepth === 0 && c === ";") {
          i += 1;
          break;
        }
        if (parenDepth === 0 && c === "}") {
          break;
        }
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

const DANGEROUS_CSS_DECL_RE =
  /expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding\s*:|(?:^|[^a-z-])(?:-ms-)?behavior\s*:/i;

function isDangerousCssDeclaration(decl: string): boolean {
  if (DANGEROUS_CSS_DECL_RE.test(decl)) return true;
  const decoded = decodeCssEscapes(decl);
  return DANGEROUS_CSS_DECL_RE.test(decoded);
}

function stripDangerousCssDeclarations(css: string): string {
  let out = "";
  let segStart = 0;
  let i = 0;
  const len = css.length;
  let quote: string | null = null;
  let parenDepth = 0;

  while (i < len) {
    const ch = css[i];
    if (quote) {
      if (ch === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === quote || ch === "\n" || ch === "\r" || ch === "\f") {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      i += 1;
      continue;
    }

    if (ch === "(") {
      parenDepth += 1;
      i += 1;
      continue;
    }

    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      i += 1;
      continue;
    }

    if (parenDepth === 0 && (ch === ";" || ch === "{" || ch === "}")) {
      const seg = css.slice(segStart, i);
      if (ch === "{") {
        out += seg + "{";
      } else {
        if (!isDangerousCssDeclaration(seg)) {
          out += seg + ch;
        } else if (ch === "}") {
          out += "}";
        }
      }
      i += 1;
      segStart = i;
      continue;
    }

    i += 1;
  }

  if (segStart < len) {
    const tail = css.slice(segStart);
    if (!isDangerousCssDeclaration(tail)) {
      out += tail;
    }
  }

  return out;
}

function escapeCssSingleQuotedUrl(url: string): string {
  return url
    .replace(/\\/g, "%5C")
    .replace(/'/g, "%27")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/[\r\n\f]/g, "");
}

function sanitizeCssUrls(
  css: string,
  cidMap: Map<string, string>,
  origins: Set<string>,
): string {
  let out = "";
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

    if (
      (ch === "u" || ch === "U") &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(css[i - 1]))
    ) {
      const urlOpen = /^url\s*\(/i.exec(css.slice(i));
      if (urlOpen) {
        const argStart = i + urlOpen[0].length;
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
            if (c === innerQuote) {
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

        const rawArg = css.slice(argStart, j).trim();
        let unquoted = rawArg;
        if (
          (unquoted.startsWith('"') && unquoted.endsWith('"') && unquoted.length >= 2) ||
          (unquoted.startsWith("'") && unquoted.endsWith("'") && unquoted.length >= 2)
        ) {
          unquoted = unquoted.slice(1, -1);
        }
        const decodedUrl = decodeHtmlEntities(decodeCssEscapes(unquoted));
        const safeUrl = sanitizeImageUrl(decodedUrl, cidMap, origins, { allowHttp: false });
        out += safeUrl ? `url('${escapeCssSingleQuotedUrl(safeUrl)}')` : "none";
        i = j < len && css[j] === ")" ? j + 1 : j;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function sanitizeCss(
  css: string,
  cidMap: Map<string, string>,
  origins: Set<string>,
  isBlock: boolean,
): string {
  let result = stripCssCommentsAndNormalizeEscapes(css);
  result = stripAtImportRules(result);
  result = stripDangerousCssDeclarations(result);
  result = sanitizeCssUrls(result, cidMap, origins);
  // Defense-in-depth scrub in case of malformed CSS without delimiters
  result = result
    .replace(/@import\b[^;{}]*/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/expression\s*\(/gi, "")
    .replace(/javascript\s*:/gi, "")
    .replace(/vbscript\s*:/gi, "")
    .replace(/-moz-binding\s*:[^;{}]*/gi, "")
    .replace(/(^|[^a-z-])(?:-ms-)?behavior\s*:[^;{}]*/gi, "$1");

  if (isBlock) {
    result = result.replace(/<\/style/gi, "<\\/style");
  }

  return result.trim();
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function findRawTextClose(input: string, fromIndex: number, tagName: string): {
  contentEnd: number;
  afterClose: number;
} {
  const len = input.length;
  const targetLen = tagName.length;
  let pos = fromIndex;

  while (pos < len) {
    const idx = input.indexOf("</", pos);
    if (idx === -1) {
      return { contentEnd: len, afterClose: len };
    }
    const nameEnd = idx + 2 + targetLen;
    if (nameEnd <= len && input.slice(idx + 2, nameEnd).toLowerCase() === tagName) {
      if (nameEnd < len) {
        const delim = input.charCodeAt(nameEnd);
        if (isHtmlSpace(delim) || delim === 47 /* / */ || delim === 62 /* > */) {
          const gtIdx = input.indexOf(">", nameEnd);
          return {
            contentEnd: idx,
            afterClose: gtIdx === -1 ? len : gtIdx + 1,
          };
        }
      }
    }
    pos = idx + 2;
  }

  return { contentEnd: len, afterClose: len };
}

function isAttrAllowedForTag(tagName: string, attrName: string): boolean {
  if (attrName.startsWith("on")) return false;
  if (tagName === "style") return false;
  if (GLOBAL_ALLOWED_ATTRS.has(attrName)) return true;
  const perTag = TAG_ALLOWED_ATTRS[tagName];
  return perTag ? perTag.has(attrName) : false;
}

export function sanitizeEmailHtml(
  rawHtml: string,
  cidMap: Map<string, string>,
): { html: string; hasExternalImages: boolean; externalImageOrigins: string[] } {
  const origins = new Set<string>();
  const out: string[] = [];
  const openStack: string[] = [];

  let skipTag: string | null = null;
  let skipDepth = 0;

  let i = 0;
  const len = rawHtml.length;

  const emitText = (text: string) => {
    if (!text || skipDepth > 0) return;
    out.push(escapeHtmlText(decodeHtmlEntities(text)));
  };

  while (i < len) {
    const lt = rawHtml.indexOf("<", i);
    if (lt === -1) {
      emitText(rawHtml.slice(i));
      break;
    }
    if (lt > i) {
      emitText(rawHtml.slice(i, lt));
      i = lt;
    }

    if (i + 1 >= len) {
      emitText("<");
      break;
    }

    const nextChar = rawHtml[i + 1];

    // Comments, CDATA, DOCTYPE, bogus declarations
    if (nextChar === "!") {
      if (rawHtml.startsWith("<!--", i)) {
        if (rawHtml.startsWith("<!-->", i)) {
          i += 5;
          continue;
        }
        if (rawHtml.startsWith("<!--->", i)) {
          i += 6;
          continue;
        }
        const endComment = rawHtml.indexOf("-->", i + 4);
        const endBang = rawHtml.indexOf("--!>", i + 4);
        if (endComment === -1 && endBang === -1) {
          break;
        }
        if (endBang !== -1 && (endComment === -1 || endBang < endComment)) {
          i = endBang + 4;
        } else {
          i = endComment + 3;
        }
        continue;
      }
      if (rawHtml.slice(i, i + 9).toUpperCase() === "<![CDATA[") {
        const endCdata = rawHtml.indexOf("]]>", i + 9);
        i = endCdata === -1 ? len : endCdata + 3;
        continue;
      }
      const gt = rawHtml.indexOf(">", i + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Processing instruction / bogus comment
    if (nextChar === "?") {
      const gt = rawHtml.indexOf(">", i + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Repeated "<" (e.g., "<<script>...")
    if (nextChar === "<") {
      emitText("<");
      i += 1;
      continue;
    }

    // End tag
    if (nextChar === "/") {
      if (i + 2 >= len) break;
      const firstCode = rawHtml.charCodeAt(i + 2);
      if (!isAsciiAlpha(firstCode)) {
        const gt = rawHtml.indexOf(">", i + 2);
        i = gt === -1 ? len : gt + 1;
        continue;
      }

      let j = i + 2;
      while (j < len) {
        const c = rawHtml.charCodeAt(j);
        if (isHtmlSpace(c) || c === 47 /* / */ || c === 62 /* > */) break;
        j += 1;
      }
      const endTagName = rawHtml.slice(i + 2, j).toLowerCase();
      const gt = rawHtml.indexOf(">", j);
      if (gt === -1) {
        break;
      }
      i = gt + 1;

      if (skipDepth > 0) {
        if (endTagName === skipTag) {
          skipDepth -= 1;
          if (skipDepth === 0) {
            skipTag = null;
          }
        }
        continue;
      }

      if (ALLOWED_TAGS.has(endTagName) && !VOID_TAGS.has(endTagName) && endTagName !== "style") {
        const stackIdx = openStack.lastIndexOf(endTagName);
        if (stackIdx !== -1) {
          for (let k = openStack.length - 1; k >= stackIdx; k--) {
            out.push(`</${openStack[k]}>`);
          }
          openStack.length = stackIdx;
        }
      }
      continue;
    }

    // Non-tag "<" (e.g., "a < 5")
    if (!isAsciiAlpha(nextChar.charCodeAt(0))) {
      emitText("<");
      i += 1;
      continue;
    }

    // Start tag name
    let j = i + 1;
    let sawNestedLt = false;
    while (j < len) {
      const c = rawHtml.charCodeAt(j);
      if (c === 60 /* < */) {
        sawNestedLt = true;
        break;
      }
      if (isHtmlSpace(c) || c === 47 /* / */ || c === 62 /* > */) break;
      j += 1;
    }

    // Defeat nested-tag smuggling such as "<scr<script></script>ipt>"
    if (sawNestedLt) {
      i = j;
      continue;
    }

    const tagName = rawHtml.slice(i + 1, j).toLowerCase();
    const attrs: Array<{ name: string; value: string }> = [];
    const seenAttrs = new Set<string>();
    let selfClosing = false;
    let tagClosed = false;

    while (j < len) {
      while (j < len && isHtmlSpace(rawHtml.charCodeAt(j))) j += 1;
      if (j >= len) break;

      const ch = rawHtml[j];
      if (ch === ">") {
        j += 1;
        tagClosed = true;
        break;
      }
      if (ch === "/") {
        if (j + 1 < len && rawHtml[j + 1] === ">") {
          selfClosing = true;
          j += 2;
          tagClosed = true;
          break;
        }
        // Slash followed by attribute name (e.g., "<img/onload=alert(1)>")
        j += 1;
        continue;
      }

      // Attribute name
      const attrNameStart = j;
      if (rawHtml[j] === "=") {
        j += 1;
      }
      while (j < len) {
        const c = rawHtml.charCodeAt(j);
        if (isHtmlSpace(c) || c === 61 /* = */ || c === 47 /* / */ || c === 62 /* > */) break;
        j += 1;
      }
      const attrName = rawHtml.slice(attrNameStart, j).toLowerCase();

      while (j < len && isHtmlSpace(rawHtml.charCodeAt(j))) j += 1;

      let attrValue = "";
      if (j < len && rawHtml[j] === "=") {
        j += 1;
        while (j < len && isHtmlSpace(rawHtml.charCodeAt(j))) j += 1;
        if (j < len && (rawHtml[j] === '"' || rawHtml[j] === "'")) {
          const quoteChar = rawHtml[j];
          j += 1;
          const valStart = j;
          const closeQuote = rawHtml.indexOf(quoteChar, valStart);
          if (closeQuote === -1) {
            j = len;
            break;
          }
          attrValue = rawHtml.slice(valStart, closeQuote);
          j = closeQuote + 1;
        } else {
          const valStart = j;
          while (j < len) {
            const c = rawHtml.charCodeAt(j);
            if (isHtmlSpace(c) || c === 62 /* > */) break;
            j += 1;
          }
          attrValue = rawHtml.slice(valStart, j);
        }
      }

      if (attrName && !seenAttrs.has(attrName)) {
        seenAttrs.add(attrName);
        attrs.push({ name: attrName, value: decodeHtmlEntities(attrValue) });
      }
    }

    if (!tagClosed) {
      // Discard incomplete tag at EOF
      break;
    }

    i = j;

    // Handle raw-text elements (script, style, textarea, title, iframe)
    if (RAW_TEXT_TAGS.has(tagName)) {
      const inForeignSkip =
        skipDepth > 0 &&
        skipTag !== null &&
        FOREIGN_SELF_CLOSING_STRIP_TAGS.has(skipTag) &&
        selfClosing;
      if (inForeignSkip) {
        continue;
      }
      const { contentEnd, afterClose } = findRawTextClose(rawHtml, i, tagName);
      const rawContent = rawHtml.slice(i, contentEnd);
      i = afterClose;

      if (skipDepth > 0 || STRIP_RAW_TEXT_TAGS.has(tagName)) {
        continue;
      }
      if (tagName === "style") {
        const sanitizedCss = sanitizeCss(rawContent, cidMap, origins, true);
        if (sanitizedCss) {
          out.push(`<style>${sanitizedCss}</style>`);
        }
      }
      continue;
    }

    // Inside a stripped container (e.g., <svg>, <math>, <form>, <object>, etc.)
    if (skipDepth > 0) {
      if (tagName === skipTag && !(FOREIGN_SELF_CLOSING_STRIP_TAGS.has(tagName) && selfClosing)) {
        skipDepth += 1;
      }
      continue;
    }

    if (STRIP_VOID_TAGS.has(tagName)) {
      continue;
    }

    if (STRIP_CONTAINER_TAGS.has(tagName)) {
      if (!(FOREIGN_SELF_CLOSING_STRIP_TAGS.has(tagName) && selfClosing)) {
        skipTag = tagName;
        skipDepth = 1;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tagName)) {
      // Unknown/wrapper tag (e.g., html, head, body): strip tag, keep inner content
      continue;
    }

    // Serialize allowed tag with strictly sanitized attributes
    const safeAttrs: string[] = [];
    let hasValidHref = false;

    for (const attr of attrs) {
      if (!isAttrAllowedForTag(tagName, attr.name)) continue;

      if (attr.name === "style") {
        const sanitizedStyle = sanitizeCss(attr.value, cidMap, origins, false);
        if (sanitizedStyle) {
          safeAttrs.push(`style="${escapeHtmlAttr(sanitizedStyle)}"`);
        }
        continue;
      }

      if (tagName === "a" && attr.name === "href") {
        const safeHref = sanitizeHref(attr.value);
        if (safeHref) {
          hasValidHref = true;
          safeAttrs.push(`href="${escapeHtmlAttr(safeHref)}"`);
        }
        continue;
      }

      if (tagName === "a" && attr.name === "target") {
        const lowered = attr.value.trim().toLowerCase();
        if (lowered === "_blank" || lowered === "_self") {
          safeAttrs.push(`target="${lowered}"`);
        }
        continue;
      }

      if (tagName === "img" && attr.name === "src") {
        const safeSrc = sanitizeImageUrl(attr.value, cidMap, origins, { allowHttp: true });
        if (safeSrc) {
          safeAttrs.push(`src="${escapeHtmlAttr(safeSrc)}"`);
        }
        continue;
      }

      if (attr.name === "background") {
        const safeBg = sanitizeImageUrl(attr.value, cidMap, origins, { allowHttp: true });
        if (safeBg) {
          safeAttrs.push(`background="${escapeHtmlAttr(safeBg)}"`);
        }
        continue;
      }

      safeAttrs.push(`${attr.name}="${escapeHtmlAttr(attr.value)}"`);
    }

    if (tagName === "a" && hasValidHref) {
      safeAttrs.push('rel="noopener noreferrer"');
    }

    const attrSuffix = safeAttrs.length > 0 ? ` ${safeAttrs.join(" ")}` : "";
    out.push(`<${tagName}${attrSuffix}>`);

    if (!VOID_TAGS.has(tagName)) {
      openStack.push(tagName);
    }
  }

  for (let k = openStack.length - 1; k >= 0; k--) {
    out.push(`</${openStack[k]}>`);
  }

  return {
    html: out.join(""),
    hasExternalImages: origins.size > 0,
    externalImageOrigins: Array.from(origins),
  };
}

function normalizeReferences(refs: ParsedMail["references"]): string[] {
  if (!refs) return [];
  if (Array.isArray(refs)) return refs.map((r) => r.trim()).filter(Boolean);
  return refs
    .split(/\s+/)
    .map((r) => r.trim())
    .filter(Boolean);
}

export async function parseRawEmail(raw: Buffer | string): Promise<ParsedEmailResult> {
  const parsed = await simpleParser(raw, { keepCidLinks: true });

  const fromList = normalizeAddressObject(parsed.from);
  const from: EmailAddress = fromList[0] ?? { address: "unknown@unknown" };
  const replyTo = normalizeAddressObject(parsed.replyTo);
  const to = normalizeAddressObject(parsed.to);
  const cc = normalizeAddressObject(parsed.cc);
  const bcc = normalizeAddressObject(parsed.bcc);

  const cidMap = new Map<string, string>();
  const attachments: ParsedAttachmentData[] = [];

  for (let idx = 0; idx < (parsed.attachments ?? []).length; idx++) {
    const att = parsed.attachments[idx];
    const content = Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content ?? "");
    const contentType = att.contentType || "application/octet-stream";
    const filename = att.filename?.trim() || `attachment-${idx + 1}`;
    const cid = att.cid ? att.cid.replace(/^<|>$/g, "").trim().toLowerCase() : undefined;
    const isInline = att.contentDisposition === "inline" && Boolean(cid);

    const safeCidType = getSafeCidImageType(contentType);
    if (cid && safeCidType && content.length <= 5 * 1024 * 1024) {
      cidMap.set(cid, `data:${safeCidType};base64,${content.toString("base64")}`);
    }

    const idHash = createHash("sha1")
      .update(`${idx}:${filename}:${content.length}:${cid ?? ""}`)
      .digest("hex")
      .slice(0, 12);

    attachments.push({
      meta: {
        id: idHash,
        filename,
        contentType,
        size: att.size ?? content.length,
        contentId: cid,
        inline: isInline,
      },
      content,
    });
  }

  const rawHtml = typeof parsed.html === "string" && parsed.html.trim().length > 0 ? parsed.html : null;
  let sanitizedHtml: string | null = null;
  let hasExternalImages = false;
  let externalImageOrigins: string[] = [];

  if (rawHtml) {
    const res = sanitizeEmailHtml(rawHtml, cidMap);
    sanitizedHtml = res.html;
    hasExternalImages = res.hasExternalImages;
    externalImageOrigins = res.externalImageOrigins;
  }

  const text = (parsed.text ?? "").trim() || (sanitizedHtml ? stripHtmlToText(sanitizedHtml) : "");
  const snippet = makeSnippet(text || parsed.subject || "");
  const date = parsed.date && !Number.isNaN(parsed.date.getTime())
    ? parsed.date.toISOString()
    : new Date().toISOString();

  return {
    messageId: parsed.messageId?.trim() || undefined,
    inReplyTo: parsed.inReplyTo?.trim() || undefined,
    references: normalizeReferences(parsed.references),
    subject: (parsed.subject ?? "").trim(),
    from,
    replyTo,
    to,
    cc,
    bcc,
    date,
    text,
    html: sanitizedHtml,
    snippet,
    attachments,
    hasExternalImages,
    externalImageOrigins,
  };
}
