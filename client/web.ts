import { Linking, Platform } from "react-native";
import {
  createHtmlPrintSession,
  type PrintIframeDocumentLike,
  type PrintIframeWindowLike,
} from "./printSession";

// Typechecks without the DOM library. Declare only what this module uses on web.
interface WebFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface WebInput {
  type: string;
  multiple: boolean;
  files: ArrayLike<WebFile> | null;
  onchange: (() => void) | null;
  oncancel?: (() => void) | null;
  click(): void;
}

interface WebAnchor {
  href: string;
  download: string;
  click(): void;
}

interface WebIframeElement {
  srcdoc: string;
  tabIndex: number;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  readonly contentWindow: PrintIframeWindowLike | null;
  readonly contentDocument: PrintIframeDocumentLike | null;
  readonly style: {
    position: string;
    left: string;
    top: string;
    width: string;
    height: string;
    border: string;
    opacity: string;
    pointerEvents: string;
  };
  setAttribute(name: string, value: string): void;
  remove(): void;
}

interface WebBlob {
  readonly size: number;
  readonly type: string;
}

declare const Blob: {
  new (parts: readonly Uint8Array[], options?: { type?: string }): WebBlob;
};

declare const URL: {
  createObjectURL(blob: WebBlob): string;
  revokeObjectURL(url: string): void;
};

declare const window: {
  open(url: string, target: string, features: string): unknown;
  btoa(str: string): string;
  atob(str: string): string;
  addEventListener?(type: "afterprint" | "focus", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener?(type: "afterprint" | "focus", listener: () => void): void;
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
};

declare const document: {
  title: string;
  readonly body: { appendChild(node: WebIframeElement): void } | null;
  createElement(tag: "input"): WebInput;
  createElement(tag: "a"): WebAnchor;
  createElement(tag: "iframe"): WebIframeElement;
};

export interface PickedAttachmentFile {
  filename: string;
  contentType: string;
  size: number;
  contentBase64: string;
}

export interface PickAttachmentOptions {
  maxBytes?: number;
  onSkipped?: (skippedNames: string[]) => void;
}

const DEFAULT_MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const ALLOWED_EXTERNAL_URL_RE = /^(?:https?:\/\/|mailto:)/i;

function sanitizeExternalUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  // Reject ASCII control characters (including CR/LF/TAB) that browsers may strip.
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (!ALLOWED_EXTERNAL_URL_RE.test(trimmed)) return null;
  return trimmed;
}

export async function openExternal(url: string): Promise<void> {
  const safeUrl = sanitizeExternalUrl(url);
  if (!safeUrl) return;
  if (Platform.OS === "web") {
    window.open(safeUrl, "_blank", "noopener,noreferrer");
    return;
  }
  await Linking.openURL(safeUrl);
}

export function canPickFiles(): boolean {
  return Platform.OS === "web";
}

export function canPrint(): boolean {
  return Platform.OS === "web";
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function pickAttachmentFiles(
  options?: number | PickAttachmentOptions,
): Promise<PickedAttachmentFile[]> {
  if (Platform.OS !== "web") {
    return Promise.resolve([]);
  }
  const maxBytes =
    typeof options === "number" ? options : (options?.maxBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES);
  const onSkipped = typeof options === "object" && options !== null ? options.onSkipped : undefined;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: PickedAttachmentFile[]) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.oncancel = () => finish([]);
    input.onchange = () => {
      const files = input.files;
      if (!files || files.length === 0) {
        finish([]);
        return;
      }
      const list: WebFile[] = [];
      const skipped: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (!f) continue;
        if (f.size <= maxBytes) {
          list.push(f);
        } else {
          skipped.push(f.name);
        }
      }
      if (skipped.length > 0) {
        onSkipped?.(skipped);
      }
      if (list.length === 0) {
        finish([]);
        return;
      }
      void Promise.all(
        list.map(async (file) => ({
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          size: file.size,
          contentBase64: arrayBufferToBase64(await file.arrayBuffer()),
        })),
      ).then(finish, () => finish([]));
    };
    input.click();
  });
}

export function triggerWebDownload(
  filename: string,
  contentType: string,
  contentBase64: string,
): boolean {
  if (Platform.OS !== "web") return false;
  const bytes = base64ToUint8Array(contentBase64);
  const blob = new Blob([bytes], {
    type: contentType || "application/octet-stream",
  });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  return true;
}

const webPrintSession = createHtmlPrintSession({
  createIframe: () => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-same-origin allow-modals");
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.style.position = "fixed";
    iframe.style.left = "-99999px";
    iframe.style.top = "0";
    iframe.style.width = "794px";
    iframe.style.height = "1123px";
    iframe.style.border = "0";
    iframe.style.opacity = "0";
    iframe.style.pointerEvents = "none";
    return iframe;
  },
  appendIframe: (iframe) => {
    document.body!.appendChild(iframe as WebIframeElement);
  },
  getTitle: () => document.title,
  setTitle: (nextTitle) => {
    document.title = nextTitle;
  },
  addAfterPrintListener: (listener) => {
    window.addEventListener?.("afterprint", listener, { once: true });
  },
  removeAfterPrintListener: (listener) => {
    window.removeEventListener?.("afterprint", listener);
  },
  requestAnimationFrame: (cb) =>
    typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(cb) : null,
  cancelAnimationFrame: (id) => {
    window.cancelAnimationFrame?.(id);
  },
});

export async function printHtmlDocument(html: string, title?: string): Promise<boolean> {
  if (Platform.OS !== "web" || !document.body) {
    return false;
  }
  return webPrintSession.print(html, title);
}
