import net from "node:net";
import tls from "node:tls";
import type { SecurityMode } from "../shared/contracts";

export interface Pop3Config {
  host: string;
  port: number;
  security: SecurityMode;
  username: string;
  password: string;
  timeoutMs?: number;
  maxMessageBytes?: number;
}

export interface Pop3UidEntry {
  msgNum: number;
  uid: string;
}

export class Pop3ServerError extends Error {
  readonly code = "POP3_ERR" as const;

  constructor(message: string) {
    super(message);
    this.name = "Pop3ServerError";
  }
}

interface Pop3Response {
  ok: boolean;
  data: Buffer;
}

interface Pop3Waiter {
  multiline: boolean;
  phase: "status" | "body";
  scannedChunks: number;
  scannedBytes: number;
  prevByte: number;
  tail: Buffer;
  resolve: (res: Pop3Response) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const CRLF = Buffer.from("\r\n");
const MULTI_END = Buffer.from("\r\n.\r\n");
const DEFAULT_MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const MAX_STATUS_LINE_BYTES = 64 * 1024;

function assertNoCrLf(value: string, label: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`Invalid POP3 ${label}: must not contain CR or LF characters`);
  }
}

function updateTail(tail: Buffer, chunk: Buffer, maxLen: number): Buffer {
  if (chunk.length >= maxLen) {
    return Buffer.from(chunk.subarray(chunk.length - maxLen));
  }
  const keepFromTail = Math.min(tail.length, maxLen - chunk.length);
  const next = Buffer.allocUnsafe(keepFromTail + chunk.length);
  if (keepFromTail > 0) {
    tail.copy(next, 0, tail.length - keepFromTail);
  }
  chunk.copy(next, keepFromTail);
  return next;
}

function unstuffDotLines(body: Buffer): Buffer {
  // RFC 1939 section 3: lines starting with ".." have one leading dot removed.
  if (body.indexOf("..") === -1) return body;
  const str = body.toString("binary");
  const unstuffed = str.replace(/(^|\r\n)\.\./g, "$1.");
  return Buffer.from(unstuffed, "binary");
}

export class Pop3Client {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private waiter: Pop3Waiter | null = null;
  private closed = false;
  private readonly config: Pop3Config;
  private readonly timeoutMs: number;
  private readonly maxMessageBytes: number;

  constructor(config: Pop3Config) {
    this.config = config;
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.maxMessageBytes = config.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  }

  async connect(): Promise<void> {
    assertNoCrLf(this.config.username, "username");
    assertNoCrLf(this.config.password, "password");

    const socket = await this.openSocket();
    this.attachSocket(socket);

    // Wait for server greeting (+OK ...)
    const greetingRes = await this.readResponse(false);
    const greeting = greetingRes.data.toString("utf8").trim();
    if (!greetingRes.ok || !greeting.startsWith("+OK")) {
      throw new Pop3ServerError(`POP3 greeting failed: ${greeting}`);
    }

    if (this.config.security === "starttls") {
      await this.command("STLS", false);
      await this.upgradeToTls();
    }

    await this.command(`USER ${this.config.username}`, false);
    await this.command(`PASS ${this.config.password}`, false);
  }

  private openSocket(): Promise<net.Socket | tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          sock.destroy();
          reject(new Error("POP3 connection timed out"));
        }
      }, this.timeoutMs);

      const onConnect = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sock.removeListener("error", onError);
        resolve(sock);
      };

      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sock.destroy();
        reject(err);
      };

      const tlsOptions: tls.ConnectionOptions = {
        host: this.config.host,
        port: this.config.port,
        ...(!net.isIP(this.config.host) ? { servername: this.config.host } : {}),
      };

      const sock: net.Socket | tls.TLSSocket =
        this.config.security === "tls"
          ? tls.connect(tlsOptions, onConnect)
          : net.connect(
              {
                host: this.config.host,
                port: this.config.port,
              },
              onConnect,
            );

      sock.once("error", onError);
    });
  }

  private upgradeToTls(): Promise<void> {
    const rawSocket = this.socket;
    if (!rawSocket) return Promise.reject(new Error("POP3 socket not connected"));

    rawSocket.removeAllListeners("data");
    rawSocket.removeAllListeners("error");
    rawSocket.removeAllListeners("close");
    this.chunks = [];
    this.bufferedBytes = 0;

    return new Promise((resolve, reject) => {
      let settled = false;
      let tlsSock: tls.TLSSocket | null = null;

      const cleanupOnFail = () => {
        this.closed = true;
        this.socket = null;
        if (tlsSock && !tlsSock.destroyed) {
          tlsSock.destroy();
        }
        if (!rawSocket.destroyed) {
          rawSocket.destroy();
        }
      };

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanupOnFail();
          reject(new Error("POP3 STARTTLS timed out"));
        }
      }, this.timeoutMs);

      const onError = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupOnFail();
        reject(err);
      };

      const onClose = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupOnFail();
        reject(new Error("POP3 connection closed during STARTTLS"));
      };

      const tlsOptions: tls.ConnectionOptions = {
        socket: rawSocket,
        ...(!net.isIP(this.config.host) ? { servername: this.config.host } : {}),
      };

      tlsSock = tls.connect(tlsOptions, () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        tlsSock!.removeListener("error", onError);
        tlsSock!.removeListener("close", onClose);
        this.attachSocket(tlsSock!);
        resolve();
      });

      tlsSock.once("error", onError);
      tlsSock.once("close", onClose);
    });
  }

  private attachSocket(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.closed = false;

    socket.on("data", (chunk: Buffer) => {
      if (chunk.length === 0) return;
      this.chunks.push(chunk);
      this.bufferedBytes += chunk.length;
      if (!this.waiter && this.bufferedBytes > this.maxMessageBytes + MAX_STATUS_LINE_BYTES) {
        this.close();
        return;
      }
      this.tryFlushWaiter();
    });

    socket.on("error", (err: Error) => {
      this.failWaiter(err);
    });

    socket.on("close", () => {
      this.closed = true;
      this.failWaiter(new Error("POP3 connection closed unexpectedly"));
    });
  }

  private consumeFront(byteCount: number): Buffer {
    if (byteCount <= 0) return Buffer.alloc(0);

    if (this.chunks.length > 0 && this.chunks[0].length >= byteCount) {
      const first = this.chunks[0];
      const out = first.subarray(0, byteCount);
      if (first.length === byteCount) {
        this.chunks.shift();
      } else {
        this.chunks[0] = first.subarray(byteCount);
      }
      this.bufferedBytes -= byteCount;
      return out;
    }

    const parts: Buffer[] = [];
    let remaining = byteCount;
    while (remaining > 0 && this.chunks.length > 0) {
      const head = this.chunks[0];
      if (head.length <= remaining) {
        parts.push(head);
        this.chunks.shift();
        remaining -= head.length;
      } else {
        parts.push(head.subarray(0, remaining));
        this.chunks[0] = head.subarray(remaining);
        remaining = 0;
      }
    }
    this.bufferedBytes -= byteCount;
    return Buffer.concat(parts, byteCount);
  }

  private resolveWaiter(res: Pop3Response) {
    if (!this.waiter) return;
    const w = this.waiter;
    this.waiter = null;
    clearTimeout(w.timer);
    w.resolve(res);
  }

  private failWaiter(err: Error) {
    if (!this.waiter) return;
    const w = this.waiter;
    this.waiter = null;
    clearTimeout(w.timer);
    w.reject(err);
  }

  private failAndClose(err: Error) {
    this.failWaiter(err);
    this.close();
  }

  private tryFlushWaiter() {
    const w = this.waiter;
    if (!w) return;

    if (w.phase === "status") {
      let crlfStart = -1;
      let crlfEnd = -1;

      while (w.scannedChunks < this.chunks.length) {
        const chunk = this.chunks[w.scannedChunks];
        if (w.prevByte === 0x0d && chunk[0] === 0x0a) {
          crlfStart = w.scannedBytes - 1;
          crlfEnd = w.scannedBytes + 1;
          break;
        }
        const idx = chunk.indexOf(CRLF);
        if (idx !== -1) {
          crlfStart = w.scannedBytes + idx;
          crlfEnd = crlfStart + CRLF.length;
          break;
        }
        w.prevByte = chunk[chunk.length - 1];
        w.scannedBytes += chunk.length;
        w.scannedChunks += 1;

        if (w.scannedBytes > MAX_STATUS_LINE_BYTES) {
          this.failAndClose(new Error("POP3 status line exceeds maximum allowed length"));
          return;
        }
      }

      if (crlfStart === -1) return;

      if (crlfStart > MAX_STATUS_LINE_BYTES) {
        this.failAndClose(new Error("POP3 status line exceeds maximum allowed length"));
        return;
      }

      const lineWithCrlf = this.consumeFront(crlfEnd);
      const statusBuf = lineWithCrlf.subarray(0, crlfStart);
      const statusLine = statusBuf.toString("utf8");

      // Even for multiline commands, an -ERR response is always a single line.
      if (statusLine.startsWith("-ERR")) {
        this.resolveWaiter({ ok: false, data: statusBuf });
        return;
      }

      if (!w.multiline) {
        this.resolveWaiter({ ok: true, data: statusBuf });
        return;
      }

      // Transition to scanning multiline body; start with virtual "\r\n" prefix from the
      // status line so empty bodies (".\r\n") and non-empty bodies ("\r\n.\r\n") match uniformly.
      w.phase = "body";
      w.scannedChunks = 0;
      w.scannedBytes = 0;
      w.tail = Buffer.from(CRLF);
    }

    // Multiline body scan using tail-aware chunk scanning
    let matchStart = -1;
    let matchEnd = -1;

    while (w.scannedChunks < this.chunks.length) {
      const chunk = this.chunks[w.scannedChunks];
      const prefixLen = Math.min(chunk.length, MULTI_END.length - 1);

      if (w.tail.length > 0 && prefixLen > 0) {
        const boundary = Buffer.allocUnsafe(w.tail.length + prefixLen);
        w.tail.copy(boundary, 0);
        chunk.copy(boundary, w.tail.length, 0, prefixLen);
        const bIdx = boundary.indexOf(MULTI_END);
        if (bIdx !== -1) {
          matchStart = w.scannedBytes - w.tail.length + bIdx;
          matchEnd = matchStart + MULTI_END.length;
          break;
        }
      }

      const cIdx = chunk.indexOf(MULTI_END);
      if (cIdx !== -1) {
        matchStart = w.scannedBytes + cIdx;
        matchEnd = matchStart + MULTI_END.length;
        break;
      }

      w.tail = updateTail(w.tail, chunk, MULTI_END.length - 1);
      w.scannedBytes += chunk.length;
      w.scannedChunks += 1;

      if (w.scannedBytes > this.maxMessageBytes + MULTI_END.length) {
        this.failAndClose(
          new Error(`POP3 response exceeds maximum allowed size of ${this.maxMessageBytes} bytes`),
        );
        return;
      }
    }

    if (matchEnd === -1) return;

    const rawBodyLen = Math.max(0, matchStart);
    if (rawBodyLen > this.maxMessageBytes) {
      this.failAndClose(
        new Error(`POP3 response exceeds maximum allowed size of ${this.maxMessageBytes} bytes`),
      );
      return;
    }

    const bodyWithTerm = this.consumeFront(matchEnd);
    const rawBody = bodyWithTerm.subarray(0, rawBodyLen);
    this.resolveWaiter({ ok: true, data: unstuffDotLines(rawBody) });
  }

  private readResponse(multiline: boolean): Promise<Pop3Response> {
    if (this.closed || !this.socket) {
      return Promise.reject(new Error("POP3 socket is closed"));
    }
    if (this.waiter) {
      return Promise.reject(new Error("POP3 command already in progress"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter && this.waiter.timer === timer) {
          this.waiter = null;
          reject(new Error("POP3 command timed out"));
        }
      }, this.timeoutMs);

      this.waiter = {
        multiline,
        phase: "status",
        scannedChunks: 0,
        scannedBytes: 0,
        prevByte: -1,
        tail: Buffer.alloc(0),
        resolve,
        reject,
        timer,
      };
      this.tryFlushWaiter();
    });
  }

  private async command(line: string, multiline: boolean): Promise<Buffer> {
    assertNoCrLf(line, "command");
    if (!this.socket || this.closed) {
      throw new Error("POP3 socket not connected");
    }
    const responsePromise = this.readResponse(multiline);
    this.socket.write(`${line}\r\n`);
    const result = await responsePromise;
    if (!result.ok) {
      const msg = result.data.toString("utf8").replace(/^-ERR\s*/i, "").trim() || "POP3 command failed";
      throw new Pop3ServerError(msg);
    }
    return result.data;
  }

  async stat(): Promise<{ count: number; totalSize: number }> {
    const res = (await this.command("STAT", false)).toString("utf8").trim();
    const parts = res.split(/\s+/);
    return {
      count: Number.parseInt(parts[1] ?? "0", 10) || 0,
      totalSize: Number.parseInt(parts[2] ?? "0", 10) || 0,
    };
  }

  async uidl(): Promise<Pop3UidEntry[]> {
    try {
      const body = (await this.command("UIDL", true)).toString("utf8");
      const entries: Pop3UidEntry[] = [];
      for (const line of body.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const space = trimmed.indexOf(" ");
        if (space <= 0) continue;
        const msgNum = Number.parseInt(trimmed.slice(0, space), 10);
        const uid = trimmed.slice(space + 1).trim();
        if (Number.isFinite(msgNum) && uid) {
          entries.push({ msgNum, uid });
        }
      }
      return entries;
    } catch (err) {
      if (!(err instanceof Pop3ServerError)) {
        throw err;
      }
      // Fallback to LIST only when server explicitly returns -ERR for UIDL
      const body = (await this.command("LIST", true)).toString("utf8");
      const entries: Pop3UidEntry[] = [];
      for (const line of body.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        const msgNum = Number.parseInt(parts[0] ?? "", 10);
        const size = parts[1] ?? "0";
        if (Number.isFinite(msgNum)) {
          entries.push({ msgNum, uid: `msg-${msgNum}-${size}` });
        }
      }
      return entries;
    }
  }

  async retr(msgNum: number): Promise<Buffer> {
    if (!Number.isInteger(msgNum) || msgNum <= 0) {
      throw new Error(`Invalid POP3 message number: ${msgNum}`);
    }
    return this.command(`RETR ${msgNum}`, true);
  }

  async dele(msgNum: number): Promise<void> {
    if (!Number.isInteger(msgNum) || msgNum <= 0) {
      throw new Error(`Invalid POP3 message number: ${msgNum}`);
    }
    await this.command(`DELE ${msgNum}`, false);
  }

  async quit(): Promise<void> {
    if (!this.socket || this.closed) return;
    try {
      await this.command("QUIT", false);
    } catch {
      // Ignore errors during disconnect
    } finally {
      this.close();
    }
  }

  close(): void {
    this.closed = true;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.failWaiter(new Error("POP3 connection closed"));
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
  }
}

export async function testPop3Connection(config: Pop3Config): Promise<void> {
  const client = new Pop3Client(config);
  try {
    await client.connect();
    await client.stat();
  } finally {
    await client.quit();
  }
}
