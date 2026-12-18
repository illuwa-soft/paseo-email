export interface PrintImageLike {
  readonly complete: boolean;
  addEventListener(type: "load" | "error", listener: () => void, options?: { once?: boolean }): void;
}

export interface PrintIframeDocumentLike {
  readonly images?: ArrayLike<PrintImageLike>;
  readonly fonts?: { readonly ready?: Promise<unknown> };
}

export interface PrintIframeWindowLike {
  focus(): void;
  print(): void;
  addEventListener(type: "afterprint", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "afterprint", listener: () => void): void;
}

export interface PrintIframeElementLike {
  srcdoc: string;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  readonly contentWindow: PrintIframeWindowLike | null;
  readonly contentDocument: PrintIframeDocumentLike | null;
  remove(): void;
}

export interface HtmlPrintHost {
  createIframe(): PrintIframeElementLike;
  appendIframe(iframe: PrintIframeElementLike): void;
  getTitle(): string;
  setTitle(title: string): void;
  addAfterPrintListener?(listener: () => void): void;
  removeAfterPrintListener?(listener: () => void): void;
  requestAnimationFrame?(cb: () => void): number | null;
  cancelAnimationFrame?(id: number): void;
}

export interface HtmlPrintSessionOptions {
  loadTimeoutMs?: number;
  assetsTimeoutMs?: number;
  rafPaintDelayMs?: number;
  fallbackPaintDelayMs?: number;
  afterPrintCleanupDelayMs?: number;
  titleRestoreTimeoutMs?: number;
  gcTimeoutMs?: number;
}

interface CancellableWait {
  promise: Promise<void>;
  cancel: () => void;
}

function waitForIframeAssets(
  doc: PrintIframeDocumentLike | null,
  timeoutMs: number,
): CancellableWait {
  if (!doc) {
    return { promise: Promise.resolve(), cancel: () => {} };
  }

  const tasks: Promise<void>[] = [];

  if (doc.images && doc.images.length > 0) {
    for (let i = 0; i < doc.images.length; i += 1) {
      const img = doc.images[i];
      if (!img || img.complete) continue;
      tasks.push(
        new Promise<void>((resolve) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
        }),
      );
    }
  }

  if (doc.fonts?.ready) {
    tasks.push(
      doc.fonts.ready.then(
        () => undefined,
        () => undefined,
      ),
    );
  }

  if (tasks.length === 0) {
    return { promise: Promise.resolve(), cancel: () => {} };
  }

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolveFn: (() => void) | null = null;
  const done = () => {
    if (settled) return;
    settled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    resolveFn?.();
  };

  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
    timer = setTimeout(done, timeoutMs);
    void Promise.all(tasks).then(done, done);
  });

  return { promise, cancel: done };
}

function nextPaintTick(
  host: Pick<HtmlPrintHost, "requestAnimationFrame" | "cancelAnimationFrame">,
  rafPaintDelayMs: number,
  fallbackPaintDelayMs: number,
): CancellableWait {
  let settled = false;
  let rafId: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolveFn: (() => void) | null = null;
  const done = () => {
    if (settled) return;
    settled = true;
    if (rafId !== null) {
      host.cancelAnimationFrame?.(rafId);
      rafId = null;
    }
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    resolveFn?.();
  };

  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
    const scheduledId =
      typeof host.requestAnimationFrame === "function"
        ? host.requestAnimationFrame(() => {
            rafId = null;
            if (settled) return;
            timer = setTimeout(done, rafPaintDelayMs);
          })
        : null;
    if (scheduledId !== null) {
      if (!settled) {
        rafId = scheduledId;
      }
    } else if (!settled) {
      timer = setTimeout(done, fallbackPaintDelayMs);
    }
  });

  return { promise, cancel: done };
}

export function createHtmlPrintSession(
  host: HtmlPrintHost,
  options?: HtmlPrintSessionOptions,
): {
  print(html: string, title?: string): Promise<boolean>;
  cleanupActive(): void;
} {
  const loadTimeoutMs = options?.loadTimeoutMs ?? 10_000;
  const assetsTimeoutMs = options?.assetsTimeoutMs ?? 4_000;
  const rafPaintDelayMs = options?.rafPaintDelayMs ?? 30;
  const fallbackPaintDelayMs = options?.fallbackPaintDelayMs ?? 50;
  const afterPrintCleanupDelayMs = options?.afterPrintCleanupDelayMs ?? 150;
  const titleRestoreTimeoutMs = options?.titleRestoreTimeoutMs ?? 30_000;
  const gcTimeoutMs = options?.gcTimeoutMs ?? 300_000;

  let activePrintCleanup: ((superseded?: boolean) => void) | null = null;

  const cleanupActive = () => {
    if (activePrintCleanup) {
      const prev = activePrintCleanup;
      activePrintCleanup = null;
      prev(false);
    }
  };

  const print = async (html: string, title?: string): Promise<boolean> => {
    // Supersede any lingering or in-flight print call cleanly without triggering a failure toast
    if (activePrintCleanup) {
      const prev = activePrintCleanup;
      activePrintCleanup = null;
      prev(true);
    }

    const iframe = host.createIframe();
    const trimmedTitle = title?.trim();
    const previousTitle = host.getTitle();
    let titleApplied = false;
    let titleRestored = false;
    let cleanedUp = false;
    let superseded = false;
    let gcTimer: ReturnType<typeof setTimeout> | null = null;
    let titleTimer: ReturnType<typeof setTimeout> | null = null;
    let afterPrintTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelPendingWait: (() => void) | null = null;
    let frameWindow: PrintIframeWindowLike | null = null;

    const restoreTitle = () => {
      if (titleRestored) return;
      titleRestored = true;
      if (titleTimer !== null) {
        clearTimeout(titleTimer);
        titleTimer = null;
      }
      if (titleApplied && trimmedTitle && host.getTitle() === trimmedTitle) {
        host.setTitle(previousTitle);
      }
    };

    const cleanup = (isSuperseded = false) => {
      if (isSuperseded) {
        superseded = true;
      }
      if (cleanedUp) return;
      cleanedUp = true;
      const cancelWait = cancelPendingWait;
      cancelPendingWait = null;
      cancelWait?.();
      restoreTitle();
      if (afterPrintTimer !== null) {
        clearTimeout(afterPrintTimer);
        afterPrintTimer = null;
      }
      if (gcTimer !== null) {
        clearTimeout(gcTimer);
        gcTimer = null;
      }
      if (frameWindow) {
        try {
          frameWindow.removeEventListener("afterprint", handleAfterPrint);
        } catch {
          // Ignore teardown errors
        }
      }
      try {
        host.removeAfterPrintListener?.(handleAfterPrint);
      } catch {
        // Ignore teardown errors
      }
      iframe.onload = null;
      iframe.onerror = null;
      try {
        iframe.remove();
      } catch {
        // Ignore removal errors
      }
      if (activePrintCleanup === cleanup) {
        activePrintCleanup = null;
      }
    };

    const handleAfterPrint = () => {
      restoreTitle();
      if (cleanedUp || afterPrintTimer !== null) return;
      afterPrintTimer = setTimeout(() => {
        afterPrintTimer = null;
        cleanup();
      }, afterPrintCleanupDelayMs);
    };

    activePrintCleanup = cleanup;

    const loaded = await new Promise<boolean>((resolve) => {
      let settled = false;
      let loadTimer: ReturnType<typeof setTimeout> | null = null;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (loadTimer !== null) {
          clearTimeout(loadTimer);
          loadTimer = null;
        }
        if (cancelPendingWait === cancel) {
          cancelPendingWait = null;
        }
        resolve(ok);
      };
      const cancel = () => finish(false);
      cancelPendingWait = cancel;
      loadTimer = setTimeout(() => finish(false), loadTimeoutMs);
      iframe.onload = () => finish(true);
      iframe.onerror = () => finish(false);
      try {
        iframe.srcdoc = html;
        host.appendIframe(iframe);
      } catch {
        finish(false);
      }
    });

    if (superseded) {
      return true;
    }
    if (!loaded || cleanedUp) {
      cleanup();
      return false;
    }

    frameWindow = iframe.contentWindow;
    if (!frameWindow || typeof frameWindow.print !== "function") {
      cleanup();
      return false;
    }

    const assetsWait = waitForIframeAssets(iframe.contentDocument, assetsTimeoutMs);
    cancelPendingWait = assetsWait.cancel;
    await assetsWait.promise;
    if (cancelPendingWait === assetsWait.cancel) {
      cancelPendingWait = null;
    }
    if (superseded) return true;
    if (cleanedUp) return false;

    const paintWait = nextPaintTick(host, rafPaintDelayMs, fallbackPaintDelayMs);
    cancelPendingWait = paintWait.cancel;
    await paintWait.promise;
    if (cancelPendingWait === paintWait.cancel) {
      cancelPendingWait = null;
    }
    if (superseded) return true;
    if (cleanedUp) return false;

    try {
      frameWindow.addEventListener("afterprint", handleAfterPrint, { once: true });
      host.addAfterPrintListener?.(handleAfterPrint);

      if (trimmedTitle) {
        host.setTitle(trimmedTitle);
        titleApplied = true;
        titleTimer = setTimeout(restoreTitle, titleRestoreTimeoutMs);
      }
      // Safety net if a runtime never emits afterprint (keeps frame alive long enough for async print sheets)
      gcTimer = setTimeout(() => cleanup(), gcTimeoutMs);

      frameWindow.focus();
      frameWindow.print();
      return true;
    } catch {
      if (superseded) return true;
      cleanup();
      return false;
    }
  };

  return { print, cleanupActive };
}
