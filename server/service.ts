import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import type { PluginNotifications } from "@getpaseo/plugin/server";
import type {
  AccountInput,
  AccountPublic,
  AttachmentMeta,
  EmailAddress,
  ExportFormat,
  FolderId,
  MessageDetail,
  MessageSummary,
  OutgoingAttachment,
  RemoteMailboxInfo,
  SecurityMode,
  StoredFolder,
} from "../shared/contracts";
import {
  buildExportFilename,
  buildForwardSubject,
  buildQuotedBody,
  buildReplySubject,
  formatAddressFull,
  formatAddressShort,
  isValidEmailDomain,
  isValidEmailLocalPart,
  makeSnippet,
  normalizeAccountEmailInput,
  resolveReplyRecipients,
  resolveSmartReplyFrom,
  splitEmailAddress,
} from "../shared/format";
import {
  ACCOUNT_COLORS,
  classifyMailError,
  detectConfigForEmail,
  extractEmailDomain,
} from "../shared/presets";
import { synthesizeEmlBuffer, type ExportAttachmentInput } from "./export";
import {
  appendImapDraft,
  deleteImapMessagePermanently,
  deleteImapMessagesBatch,
  emptyImapSpamMailbox,
  emptyImapTrashMailbox,
  fetchImapRawMessage,
  listImapMailboxes,
  moveImapMessage,
  syncImapAccount,
  testImapConnection,
  updateImapFlags,
  type ImapConfig,
  type ImapMoveTarget,
} from "./imap";
import { parseRawEmail } from "./mime";
import { Pop3Client, testPop3Connection } from "./pop3";
import { sendSmtpMail, testSmtpConnection } from "./smtp";
import {
  EmailStorage,
  type DecryptedAccount,
  type SearchMessagesParams,
  type StoredAccountRecord,
} from "./storage";

export interface ResolvedOutgoingFrom {
  fromEmail: string;
  fromName: string;
  localPart: string;
  domain: string;
  isCustomPrefix: boolean;
}

export function resolveOutgoingFrom(
  account: Pick<
    StoredAccountRecord,
    "name" | "email" | "receiveProtocol" | "allowCustomFromPrefix"
  >,
  rawFromAddress?: string,
): ResolvedOutgoingFrom {
  const accountEmail = account.email.trim();
  const accountDomain = extractEmailDomain(accountEmail);
  if (!isValidEmailDomain(accountDomain)) {
    throw new Error("Account email domain is invalid");
  }

  const candidate = rawFromAddress?.trim() || accountEmail;
  if (/[\r\n]/.test(candidate)) {
    throw new Error("Invalid sender address");
  }

  const parts = splitEmailAddress(candidate);
  if (!parts || !parts.localPart) {
    throw new Error("Sender prefix is required");
  }

  const isSameAsAccount = candidate.toLowerCase() === accountEmail.toLowerCase();
  if (!isSameAsAccount) {
    if (!account.allowCustomFromPrefix) {
      throw new Error("Custom sender prefix is not enabled for this account");
    }
    if (parts.domain !== accountDomain) {
      throw new Error(`Sender domain must match ${accountDomain}`);
    }
    if (!isValidEmailLocalPart(parts.localPart) || candidate.length > 254) {
      throw new Error("Invalid sender prefix");
    }
  } else if (!isValidEmailLocalPart(parts.localPart) || candidate.length > 254) {
    throw new Error("Invalid sender address");
  }

  const fromEmail = `${parts.localPart}@${parts.domain}`;
  // Send bare email address (e.g. a@mail-1.com) without display name for custom prefixes
  // and SMTP-only accounts.
  const sendBare = !isSameAsAccount || account.receiveProtocol === "none";
  return {
    fromEmail,
    fromName: sendBare ? "" : account.name,
    localPart: parts.localPart,
    domain: parts.domain,
    isCustomPrefix: !isSameAsAccount,
  };
}

export type EmailEvent = {
  type: "updated" | "syncStart" | "syncEnd" | "newMail";
  accountId?: string;
  unreadCount?: number;
};

type EventListener = (event: EmailEvent) => void;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  return String(err);
}

function parseSimpleAddress(raw: string): EmailAddress {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.*?)\s*<([^<>]+)>$/);
  if (match) {
    const name = match[1].replace(/^["']|["']$/g, "").trim();
    return { name: name || undefined, address: match[2].trim() };
  }
  return { address: trimmed };
}

function normalizeMessageSize(size: number | undefined): number | undefined {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return undefined;
  return Math.floor(size);
}

function estimateMessageSize(
  text: string,
  html: string | null,
  attachments: readonly AttachmentMeta[],
): number {
  const attachmentBytes = attachments.reduce((sum, att) => {
    return sum + (Number.isFinite(att.size) && att.size > 0 ? Math.floor(att.size) : 0);
  }, 0);
  return (
    Buffer.byteLength(text, "utf8") +
    (html ? Buffer.byteLength(html, "utf8") : 0) +
    attachmentBytes
  );
}

function ensureMessageDetailSize(detail: MessageDetail): MessageDetail {
  return {
    ...detail,
    size:
      normalizeMessageSize(detail.size) ??
      estimateMessageSize(detail.text, detail.html, detail.attachments),
  };
}

const MAX_DELETED_REMOTE_UIDS = 2000;
const MAX_EML_PREVIEW_BYTES = 512 * 1024;
const MAX_EML_FULL_BYTES = 8 * 1024 * 1024;

export function sliceUtf8Buffer(buf: Buffer, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  if (buf.length <= maxBytes) return buf;
  if ((buf[maxBytes] & 0xc0) !== 0x80) {
    return buf.subarray(0, maxBytes);
  }
  let end = maxBytes;
  let steps = 0;
  while (end > 0 && steps < 3 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
    steps += 1;
  }
  if ((buf[end] & 0xc0) === 0x80) {
    return buf.subarray(0, maxBytes);
  }
  return buf.subarray(0, end);
}

function encodeScopedUid(mailbox: string, uid: string): string {
  return `${mailbox}:${uid}`;
}

function parseScopedUid(entry: string): { mailbox: string; uid: string } | null {
  const sepIdx = entry.lastIndexOf(":");
  if (sepIdx <= 0 || sepIdx === entry.length - 1) return null;
  return {
    mailbox: entry.slice(0, sepIdx),
    uid: entry.slice(sepIdx + 1),
  };
}

function appendDeletedRemoteUid(list: string[], key: string): string[] {
  if (!list.includes(key)) {
    list.push(key);
    if (list.length > MAX_DELETED_REMOTE_UIDS) {
      return list.slice(-MAX_DELETED_REMOTE_UIDS);
    }
  }
  return list;
}

async function writeUniqueDownloadFile(
  filename: string,
  buffer: Buffer,
  targetDir: string = join(homedir(), "Downloads"),
): Promise<string> {
  const rawName = basename(filename).replace(/[/\\:*?"<>|]/g, "_").trim();
  const safeName = !rawName || rawName === "." || rawName === ".." ? "attachment" : rawName;
  await mkdir(targetDir, { recursive: true });
  const ext = extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;

  for (let i = 0; i < 100; i++) {
    const candidate = join(targetDir, i === 0 ? safeName : `${stem} (${i})${ext}`);
    try {
      await writeFile(candidate, buffer, { flag: "wx" });
      return candidate;
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
        continue;
      }
      throw err;
    }
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    const fallback = join(targetDir, `${stem}-${Date.now()}-${randomUUID().slice(0, 6)}${ext}`);
    try {
      await writeFile(fallback, buffer, { flag: "wx" });
      return fallback;
    } catch (err) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
        continue;
      }
      throw err;
    }
  }

  throw new Error("Failed to save attachment to a unique path");
}

export interface ImapOperations {
  testImapConnection: typeof testImapConnection;
  listImapMailboxes: typeof listImapMailboxes;
  syncImapAccount: typeof syncImapAccount;
  fetchImapRawMessage: typeof fetchImapRawMessage;
  updateImapFlags: typeof updateImapFlags;
  moveImapMessage: typeof moveImapMessage;
  appendImapDraft: typeof appendImapDraft;
  deleteImapMessagesBatch: typeof deleteImapMessagesBatch;
  deleteImapMessagePermanently: typeof deleteImapMessagePermanently;
  emptyImapTrashMailbox: typeof emptyImapTrashMailbox;
  emptyImapSpamMailbox: typeof emptyImapSpamMailbox;
}

const DEFAULT_IMAP_OPERATIONS: ImapOperations = {
  testImapConnection,
  listImapMailboxes,
  syncImapAccount,
  fetchImapRawMessage,
  updateImapFlags,
  moveImapMessage,
  appendImapDraft,
  deleteImapMessagesBatch,
  deleteImapMessagePermanently,
  emptyImapTrashMailbox,
  emptyImapSpamMailbox,
};

export class EmailService {
  readonly storage: EmailStorage;
  private readonly notifications?: PluginNotifications;
  private readonly imapOps: ImapOperations;
  private readonly listeners = new Set<EventListener>();
  private readonly syncingPromises = new Map<
    string,
    Promise<{ newCount: number; error?: string; deleted?: boolean }>
  >();
  private readonly pendingImapMovesByAccount = new Map<string, Set<Promise<void>>>();
  private readonly pendingImapMovesByMessage = new Map<string, Set<Promise<void>>>();
  private readonly pendingMessageUpdates = new Map<string, Promise<void>>();
  private readonly pollIntervalUnitMs: number;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private syncIntervalMinutes = 5;
  private notifyNewMail = true;
  private disposed = false;

  constructor(options?: {
    dataDir?: string;
    notifications?: PluginNotifications;
    pollIntervalUnitMs?: number;
    imapOps?: Partial<ImapOperations>;
  }) {
    this.storage = new EmailStorage(options?.dataDir);
    this.notifications = options?.notifications;
    this.imapOps = {
      ...DEFAULT_IMAP_OPERATIONS,
      ...options?.imapOps,
    };
    this.pollIntervalUnitMs =
      typeof options?.pollIntervalUnitMs === "number" &&
      Number.isFinite(options.pollIntervalUnitMs) &&
      options.pollIntervalUnitMs > 0
        ? options.pollIntervalUnitMs
        : 60_000;
  }

  private trackPendingImapMove(accountId: string, messageId: string, promise: Promise<void>): void {
    let accountSet = this.pendingImapMovesByAccount.get(accountId);
    if (!accountSet) {
      accountSet = new Set();
      this.pendingImapMovesByAccount.set(accountId, accountSet);
    }

    const msgKey = `${accountId}\0${messageId}`;
    let msgSet = this.pendingImapMovesByMessage.get(msgKey);
    if (!msgSet) {
      msgSet = new Set();
      this.pendingImapMovesByMessage.set(msgKey, msgSet);
    }

    let tracked!: Promise<void>;
    tracked = promise
      .catch(() => {})
      .then(() => {
        accountSet.delete(tracked);
        if (accountSet.size === 0 && this.pendingImapMovesByAccount.get(accountId) === accountSet) {
          this.pendingImapMovesByAccount.delete(accountId);
        }
        msgSet.delete(tracked);
        if (msgSet.size === 0 && this.pendingImapMovesByMessage.get(msgKey) === msgSet) {
          this.pendingImapMovesByMessage.delete(msgKey);
        }
      });

    accountSet.add(tracked);
    msgSet.add(tracked);
  }

  private async waitForPendingImapMoves(accountId: string, messageId?: string): Promise<void> {
    while (true) {
      const set =
        messageId !== undefined
          ? this.pendingImapMovesByMessage.get(`${accountId}\0${messageId}`)
          : this.pendingImapMovesByAccount.get(accountId);
      if (!set || set.size === 0) return;
      const snapshot = Array.from(set);
      await Promise.allSettled(snapshot);
    }
  }

  private async withMessageUpdateLock<T>(
    accountId: string,
    messageId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = `${accountId}\0${messageId}`;
    const prev = this.pendingMessageUpdates.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.pendingMessageUpdates.set(key, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.pendingMessageUpdates.get(key) === chained) {
        this.pendingMessageUpdates.delete(key);
      }
    }
  }

  getConfig(): { syncIntervalMinutes: number; notifyNewMail: boolean; pollingActive: boolean } {
    return {
      syncIntervalMinutes: this.syncIntervalMinutes,
      notifyNewMail: this.notifyNewMail,
      pollingActive: this.syncTimer !== null,
    };
  }

  configure(settings: { syncIntervalMinutes: number; notifyNewMail: boolean }) {
    const nextInterval = Number.isFinite(settings.syncIntervalMinutes)
      ? Math.max(0, Math.min(120, Math.floor(settings.syncIntervalMinutes)))
      : 5;
    const intervalChanged = nextInterval !== this.syncIntervalMinutes;
    this.syncIntervalMinutes = nextInterval;
    this.notifyNewMail = Boolean(settings.notifyNewMail);
    if (intervalChanged || (this.syncIntervalMinutes > 0 && !this.syncTimer)) {
      this.scheduleBackgroundSync();
    }
  }

  private scheduleBackgroundSync() {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.disposed || this.syncIntervalMinutes <= 0) return;

    const intervalMs = Math.max(1, this.syncIntervalMinutes) * this.pollIntervalUnitMs;
    const timer = setInterval(() => {
      void this.syncAccounts({ notify: true }).catch(() => {});
    }, intervalMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as NodeJS.Timeout).unref();
    }
    this.syncTimer = timer;
  }

  dispose() {
    this.disposed = true;
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    this.listeners.clear();
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: EmailEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore individual subscriber failures
      }
    }
  }

  async getState() {
    const { accounts, counts, lastSyncAt } = await this.storage.computeCountsAndAccounts();
    return {
      accounts,
      counts,
      syncingAccountIds: Array.from(this.syncingPromises.keys()),
      lastSyncAt,
    };
  }

  async listMessages(input: {
    folder: FolderId;
    remoteMailbox?: string;
    accountId?: string | null;
    query?: string;
    limit?: number;
    offset?: number;
  }) {
    return this.storage.queryMessages(input);
  }

  async searchMessages(params: SearchMessagesParams) {
    return this.storage.searchMessages(params);
  }

  async findMessageOwnerAccount(
    messageId: string,
    allowedAccountIds?: readonly string[],
  ): Promise<string> {
    const accounts = await this.storage.listStoredAccounts();
    const allowedSet =
      allowedAccountIds && allowedAccountIds.length > 0 ? new Set(allowedAccountIds) : null;
    const candidates = allowedSet ? accounts.filter((a) => allowedSet.has(a.id)) : accounts;

    const matches: string[] = [];
    for (const acc of candidates) {
      const idx = await this.storage.loadAccountIndex(acc.id);
      if (idx.messages.some((m) => m.id === messageId)) {
        matches.push(acc.id);
      }
    }

    if (matches.length === 0) {
      throw new Error("Message not found");
    }
    if (matches.length > 1) {
      throw new Error(
        `Message ID matches multiple accounts (${matches.join(", ")}); specify accountId`,
      );
    }
    return matches[0];
  }

  private async resolveMessageAndOutgoingAccount(input: {
    messageId: string;
    referenceAccountId?: string;
    accountId?: string;
    allowedAccountIds?: readonly string[];
    fromAddress?: string;
  }): Promise<{
    original: MessageDetail;
    sourceAccountId: string;
    targetAccount: StoredAccountRecord;
    fromAddress?: string;
    allowedAccounts: StoredAccountRecord[];
  }> {
    const allAccounts = await this.storage.listStoredAccounts();
    const allowedSet =
      input.allowedAccountIds && input.allowedAccountIds.length > 0
        ? new Set(input.allowedAccountIds)
        : null;
    const allowedAccounts = allowedSet
      ? allAccounts.filter((a) => allowedSet.has(a.id))
      : allAccounts;

    const assertAllowed = (accId: string) => {
      if (allowedSet && !allowedSet.has(accId)) {
        throw new Error(`Access denied: account "${accId}" is not allowed`);
      }
    };

    let sourceAccountId: string;
    let explicitOutgoingAccountId: string | undefined;

    if (input.referenceAccountId) {
      assertAllowed(input.referenceAccountId);
      sourceAccountId = input.referenceAccountId;
      if (input.accountId) {
        assertAllowed(input.accountId);
        explicitOutgoingAccountId = input.accountId;
      }
    } else if (input.accountId) {
      assertAllowed(input.accountId);
      const idx = await this.storage.loadAccountIndex(input.accountId);
      if (idx.messages.some((m) => m.id === input.messageId)) {
        sourceAccountId = input.accountId;
      } else {
        sourceAccountId = await this.findMessageOwnerAccount(
          input.messageId,
          input.allowedAccountIds,
        );
        explicitOutgoingAccountId = input.accountId;
      }
    } else {
      sourceAccountId = await this.findMessageOwnerAccount(
        input.messageId,
        input.allowedAccountIds,
      );
    }

    const original = await this.getMessage(sourceAccountId, input.messageId);
    const smartFrom = resolveSmartReplyFrom(original, allowedAccounts);

    let targetAccountId = explicitOutgoingAccountId ?? smartFrom.accountId;
    let resolvedFromAddress =
      input.fromAddress?.trim() ||
      (targetAccountId === smartFrom.accountId ? smartFrom.fromAddress : undefined);

    let targetAccount = allowedAccounts.find((a) => a.id === targetAccountId);
    if (!targetAccount) {
      throw new Error("Account not found");
    }

    if (resolvedFromAddress) {
      try {
        resolveOutgoingFrom(targetAccount, resolvedFromAddress);
      } catch (err) {
        if (!explicitOutgoingAccountId) {
          const matchedAccounts = allowedAccounts.filter((acc) => {
            try {
              resolveOutgoingFrom(acc, resolvedFromAddress);
              return true;
            } catch {
              return false;
            }
          });
          if (matchedAccounts.length === 1) {
            targetAccount = matchedAccounts[0];
            targetAccountId = targetAccount.id;
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
    }

    return {
      original,
      sourceAccountId,
      targetAccount,
      fromAddress: resolvedFromAddress,
      allowedAccounts,
    };
  }

  async composeReply(input: {
    messageId: string;
    referenceAccountId?: string;
    accountId?: string;
    allowedAccountIds?: readonly string[];
    replyAll?: boolean;
    fromAddress?: string;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    text?: string;
    html?: string;
    includeQuote?: boolean;
    attachments?: OutgoingAttachment[];
    locale?: string;
  }): Promise<{
    accountId: string;
    fromAddress?: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    text: string;
    html?: string;
    inReplyTo?: string;
    references?: string[];
    attachments?: OutgoingAttachment[];
  }> {
    const { original, sourceAccountId, targetAccount, fromAddress, allowedAccounts } =
      await this.resolveMessageAndOutgoingAccount(input);

    const owningAccount = allowedAccounts.find((a) => a.id === sourceAccountId);
    const selfAddresses = [owningAccount?.email, targetAccount.email, fromAddress].filter(
      (addr): addr is string => Boolean(addr && !addr.startsWith("@")),
    );

    const resolvedRecipients = resolveReplyRecipients(original, {
      selfAddresses,
      all: Boolean(input.replyAll),
    });

    const to = input.to && input.to.length > 0 ? input.to : resolvedRecipients.to;
    const toLowerSet = new Set(to.map((addr) => addr.trim().toLowerCase()));

    const ccSeen = new Set<string>(toLowerSet);
    const mergedCc: string[] = [];
    for (const addr of [...resolvedRecipients.cc, ...(input.cc ?? [])]) {
      const trimmed = addr.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (!ccSeen.has(lower)) {
        ccSeen.add(lower);
        mergedCc.push(trimmed);
      }
    }

    const refs = [...(original.references ?? [])];
    if (original.messageId && !refs.includes(original.messageId)) {
      refs.push(original.messageId);
    }

    const bodyText = input.text ?? "";
    const includeQuote = input.includeQuote ?? true;
    const finalText = includeQuote
      ? `${bodyText}${buildQuotedBody(original.text || original.snippet, original.from, original.date, input.locale ?? "en")}`
      : bodyText;

    return {
      accountId: targetAccount.id,
      ...(fromAddress ? { fromAddress } : {}),
      to,
      ...(mergedCc.length > 0 ? { cc: mergedCc } : {}),
      ...(input.bcc && input.bcc.length > 0 ? { bcc: input.bcc } : {}),
      subject: input.subject !== undefined ? input.subject : buildReplySubject(original.subject),
      text: finalText,
      ...(input.html !== undefined ? { html: input.html } : {}),
      ...(original.messageId ? { inReplyTo: original.messageId } : {}),
      ...(refs.length > 0 ? { references: refs } : {}),
      ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
    };
  }

  async composeForward(input: {
    messageId: string;
    referenceAccountId?: string;
    accountId?: string;
    allowedAccountIds?: readonly string[];
    fromAddress?: string;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    note?: string;
    includeOriginalAttachments?: boolean;
    attachments?: OutgoingAttachment[];
  }): Promise<{
    accountId: string;
    fromAddress?: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    text: string;
    attachments?: OutgoingAttachment[];
  }> {
    const { original, sourceAccountId, targetAccount, fromAddress } =
      await this.resolveMessageAndOutgoingAccount(input);

    const headerLines = [
      "---------- Forwarded message ----------",
      `From: ${formatAddressFull(original.from)}`,
    ];
    if (original.replyTo && original.replyTo.length > 0) {
      headerLines.push(`Reply-To: ${original.replyTo.map(formatAddressFull).join(", ")}`);
    }
    headerLines.push(
      `Date: ${original.date}`,
      `Subject: ${original.subject}`,
      `To: ${original.to.map(formatAddressFull).join(", ")}`,
      "",
      original.text || original.snippet,
    );
    const forwardedBlock = headerLines.join("\n");
    const noteText = input.note?.trim() ?? "";
    const finalText = noteText ? `${noteText}\n\n${forwardedBlock}` : `\n\n${forwardedBlock}`;

    const includeOriginalAttachments = input.includeOriginalAttachments ?? true;
    const originalAttachments: OutgoingAttachment[] = [];
    if (includeOriginalAttachments && original.attachments.length > 0) {
      for (const meta of original.attachments) {
        const content = await this.storage.loadAttachmentBuffer(
          sourceAccountId,
          original.id,
          meta.id,
        );
        if (content) {
          originalAttachments.push({
            filename: meta.filename,
            contentType: meta.contentType,
            contentBase64: content.toString("base64"),
          });
        }
      }
    }

    const mergedAttachments = [...originalAttachments, ...(input.attachments ?? [])];

    return {
      accountId: targetAccount.id,
      ...(fromAddress ? { fromAddress } : {}),
      to: input.to ?? [],
      ...(input.cc && input.cc.length > 0 ? { cc: input.cc } : {}),
      ...(input.bcc && input.bcc.length > 0 ? { bcc: input.bcc } : {}),
      subject: input.subject !== undefined ? input.subject : buildForwardSubject(original.subject),
      text: finalText,
      ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
    };
  }

  async listAccountMailboxes(input: {
    accountId?: string;
    receiveHost?: string;
    receivePort?: number;
    receiveSecurity?: SecurityMode;
    username?: string;
    password?: string;
    email?: string;
  }): Promise<{ mailboxes: RemoteMailboxInfo[] }> {
    const existing = input.accountId
      ? await this.storage.getDecryptedAccount(input.accountId)
      : null;
    if (input.accountId && !existing) {
      throw new Error("Account not found");
    }
    if (existing && existing.receiveProtocol !== "imap" && !input.receiveHost) {
      throw new Error("Remote mailboxes are only available for IMAP accounts");
    }

    const host = input.receiveHost?.trim() || existing?.receiveHost || "";
    const port = input.receivePort ?? existing?.receivePort ?? 993;
    const security = input.receiveSecurity ?? existing?.receiveSecurity ?? "tls";
    const fallbackEmail = input.email?.trim() || existing?.email || "";
    const username = input.username?.trim() || existing?.username || fallbackEmail;
    const password =
      input.password && input.password.length > 0 ? input.password : (existing?.password ?? "");

    if (!host || !port || !username || !password) {
      throw new Error("IMAP connection details and password are required");
    }

    const mailboxes = await this.imapOps.listImapMailboxes({
      host,
      port,
      security,
      username,
      password,
    });
    return { mailboxes };
  }

  async getMessage(accountId: string, id: string): Promise<MessageDetail> {
    const cached = await this.storage.getMessageDetailFromCache(accountId, id);
    if (cached) {
      return ensureMessageDetailSize(cached);
    }

    // If summary exists without cached body (e.g. large IMAP email), download on demand.
    const idx = await this.storage.loadAccountIndex(accountId);
    const summary = idx.messages.find((m) => m.id === id);
    if (!summary) {
      throw new Error("Message not found");
    }

    if (summary.remoteMailbox && summary.remoteUid) {
      const account = await this.storage.getDecryptedAccount(accountId);
      if (account && account.receiveProtocol === "imap") {
        const raw = await this.imapOps.fetchImapRawMessage(
          {
            host: account.receiveHost,
            port: account.receivePort,
            security: account.receiveSecurity,
            username: account.username,
            password: account.password,
          },
          summary.remoteMailbox,
          summary.remoteUid,
        );
        if (raw) {
          const parsed = await parseRawEmail(raw);
          const nonInline = parsed.attachments.filter((a) => !a.meta.inline);
          await this.storage.saveMessageBody(
            accountId,
            id,
            {
              bcc: parsed.bcc.length > 0 ? parsed.bcc : undefined,
              text: parsed.text,
              html: parsed.html,
              attachments: nonInline.map((a) => a.meta),
              hasExternalImages: parsed.hasExternalImages,
              externalImageOrigins: parsed.externalImageOrigins,
              inReplyTo: parsed.inReplyTo,
              references: parsed.references.length > 0 ? parsed.references : undefined,
            },
            nonInline.map((a) => ({ id: a.meta.id, content: a.content })),
            raw,
          );

          await this.storage.mutateAccountIndex(accountId, (index) => {
            const target = index.messages.find((m) => m.id === id);
            if (target) {
              target.snippet = parsed.snippet;
              target.hasAttachments = nonInline.length > 0;
              target.attachmentCount = nonInline.length;
              target.size = raw.length;
              target.replyTo = parsed.replyTo.length > 0 ? parsed.replyTo : undefined;
            }
          });

          return ensureMessageDetailSize({
            ...summary,
            replyTo: parsed.replyTo.length > 0 ? parsed.replyTo : undefined,
            size: raw.length,
            snippet: parsed.snippet,
            hasAttachments: nonInline.length > 0,
            attachmentCount: nonInline.length,
            bcc: parsed.bcc.length > 0 ? parsed.bcc : undefined,
            text: parsed.text,
            html: parsed.html,
            attachments: nonInline.map((a) => a.meta),
            hasExternalImages: parsed.hasExternalImages,
            externalImageOrigins: parsed.externalImageOrigins,
            inReplyTo: parsed.inReplyTo,
            references: parsed.references.length > 0 ? parsed.references : undefined,
          });
        }
      }
    }

    return ensureMessageDetailSize({
      ...summary,
      text: summary.snippet,
      html: null,
      attachments: [],
      hasExternalImages: false,
      externalImageOrigins: [],
    });
  }

  private async loadOrFetchRawMessage(
    accountId: string,
    id: string,
  ): Promise<{ summary: MessageSummary; rawBuf: Buffer | null }> {
    const idx = await this.storage.loadAccountIndex(accountId);
    const summary = idx.messages.find((m) => m.id === id);
    if (!summary) {
      throw new Error("Message not found");
    }

    let rawBuf = await this.storage.loadMessageRaw(accountId, id);

    if (!rawBuf && summary.remoteUid) {
      const account = await this.storage.getDecryptedAccount(accountId);
      if (account?.receiveProtocol === "imap" && summary.remoteMailbox) {
        const fetched = await this.imapOps.fetchImapRawMessage(
          {
            host: account.receiveHost,
            port: account.receivePort,
            security: account.receiveSecurity,
            username: account.username,
            password: account.password,
          },
          summary.remoteMailbox,
          summary.remoteUid,
        );
        if (fetched) {
          await this.storage.saveMessageRaw(accountId, id, fetched);
          rawBuf = fetched;
        }
      } else if (account?.receiveProtocol === "pop3") {
        const client = new Pop3Client({
          host: account.receiveHost,
          port: account.receivePort,
          security: account.receiveSecurity,
          username: account.username,
          password: account.password,
        });
        try {
          await client.connect();
          const entries = await client.uidl();
          const match = entries.find((entry) => entry.uid === summary.remoteUid);
          if (match) {
            const fetched = await client.retr(match.msgNum);
            await this.storage.saveMessageRaw(accountId, id, fetched);
            rawBuf = fetched;
          }
        } finally {
          await client.quit();
        }
      }
    }

    return { summary, rawBuf };
  }

  async getMessageRaw(
    accountId: string,
    id: string,
    options?: { full?: boolean; maxBytes?: number },
  ): Promise<{ raw: string; size: number; truncated: boolean; available: boolean }> {
    const { rawBuf } = await this.loadOrFetchRawMessage(accountId, id);

    if (!rawBuf) {
      return { raw: "", size: 0, truncated: false, available: false };
    }

    const defaultLimit = options?.full ? MAX_EML_FULL_BYTES : MAX_EML_PREVIEW_BYTES;
    const limit =
      typeof options?.maxBytes === "number" &&
      Number.isFinite(options.maxBytes) &&
      options.maxBytes > 0
        ? Math.min(Math.floor(options.maxBytes), MAX_EML_FULL_BYTES)
        : defaultLimit;
    const truncated = rawBuf.length > limit;
    const slice = truncated ? sliceUtf8Buffer(rawBuf, limit) : rawBuf;

    return {
      raw: slice.toString("utf8"),
      size: rawBuf.length,
      truncated,
      available: true,
    };
  }

  private async resolvePasswordForInput(input: AccountInput): Promise<string> {
    if (input.password && input.password.length > 0) {
      return input.password;
    }
    if (input.id) {
      const existing = await this.storage.getDecryptedAccount(input.id);
      if (existing?.password) return existing.password;
    }
    throw new Error("Password is required");
  }

  async testAccount(input: AccountInput): Promise<{
    ok: boolean;
    receiveOk: boolean;
    smtpOk: boolean;
    errorCode?: string;
    error?: string;
  }> {
    let password: string;
    try {
      password = await this.resolvePasswordForInput(input);
    } catch (err) {
      return {
        ok: false,
        receiveOk: false,
        smtpOk: false,
        errorCode: "auth_failed",
        error: errorMessage(err),
      };
    }

    const existing = input.id
      ? (await this.storage.listStoredAccounts()).find((a) => a.id === input.id)
      : undefined;
    const isSmtpOnly = input.receiveProtocol === "none";
    const normalizedEmail = normalizeAccountEmailInput(input.email, input.receiveProtocol);
    const emailParts = splitEmailAddress(normalizedEmail);
    const hasValidDomain = Boolean(
      emailParts && isValidEmailDomain(emailParts.domain) && normalizedEmail.length <= 254,
    );
    if (isSmtpOnly) {
      if (!hasValidDomain) {
        return {
          ok: false,
          receiveOk: true,
          smtpOk: false,
          errorCode: "unknown",
          error: "Invalid sender domain or email address",
        };
      }
      if (emailParts?.localPart && !isValidEmailLocalPart(emailParts.localPart)) {
        return {
          ok: false,
          receiveOk: true,
          smtpOk: false,
          errorCode: "unknown",
          error: "Invalid sender prefix",
        };
      }
      const effectiveAllowCustomFromPrefix =
        input.allowCustomFromPrefix ?? existing?.allowCustomFromPrefix ?? true;
      if (!emailParts?.localPart && !effectiveAllowCustomFromPrefix) {
        return {
          ok: false,
          receiveOk: true,
          smtpOk: false,
          errorCode: "unknown",
          error: "Custom sender prefix is required for domain-only SMTP accounts",
        };
      }
    } else if (
      !hasValidDomain ||
      !emailParts?.localPart ||
      !isValidEmailLocalPart(emailParts.localPart)
    ) {
      return {
        ok: false,
        receiveOk: false,
        smtpOk: false,
        errorCode: "unknown",
        error: "Invalid email address",
      };
    }

    const fallbackUser = emailParts?.localPart ? normalizedEmail : "";
    const receiveUsername = input.username?.trim() || fallbackUser;
    const smtpUsername =
      input.smtpUsername !== undefined
        ? input.smtpUsername.trim() || fallbackUser
        : input.username?.trim() || fallbackUser;
    if (!smtpUsername || (!isSmtpOnly && !receiveUsername)) {
      return {
        ok: false,
        receiveOk: input.receiveProtocol === "none",
        smtpOk: false,
        errorCode: "auth_failed",
        error: "SMTP username is required",
      };
    }

    let receiveOk = input.receiveProtocol === "none";
    let smtpOk = false;
    let firstError = "";

    if (input.receiveProtocol !== "none") {
      try {
        if (input.receiveProtocol === "pop3") {
          await testPop3Connection({
            host: input.receiveHost,
            port: input.receivePort,
            security: input.receiveSecurity,
            username: receiveUsername,
            password,
          });
        } else {
          await this.imapOps.testImapConnection({
            host: input.receiveHost,
            port: input.receivePort,
            security: input.receiveSecurity,
            username: receiveUsername,
            password,
          });
        }
        receiveOk = true;
      } catch (err) {
        firstError = errorMessage(err);
      }
    }

    try {
      await testSmtpConnection({
        host: input.smtpHost,
        port: input.smtpPort,
        security: input.smtpSecurity,
        username: smtpUsername,
        password,
      });
      smtpOk = true;
    } catch (err) {
      if (!firstError) {
        firstError = errorMessage(err);
      }
    }

    if (receiveOk && smtpOk) {
      return { ok: true, receiveOk: true, smtpOk: true };
    }

    const presetId = input.presetId || detectConfigForEmail(normalizedEmail)?.presetId;
    return {
      ok: false,
      receiveOk,
      smtpOk,
      errorCode: classifyMailError(firstError, presetId),
      error: firstError,
    };
  }

  async saveAccount(input: AccountInput): Promise<AccountPublic> {
    if (!input.skipVerify) {
      const check = await this.testAccount(input);
      if (!check.ok) {
        throw new Error(check.error || "Connection test failed");
      }
    }

    const existingList = await this.storage.listStoredAccounts();
    const existing = input.id ? existingList.find((a) => a.id === input.id) : undefined;
    if (!existing && (!input.password || input.password.length === 0)) {
      throw new Error("Password is required");
    }
    const id = existing?.id ?? randomUUID();
    const isSmtpOnly = input.receiveProtocol === "none";
    const email = normalizeAccountEmailInput(input.email, input.receiveProtocol);
    const emailParts = splitEmailAddress(email);
    const hasValidDomain = Boolean(
      emailParts && isValidEmailDomain(emailParts.domain) && email.length <= 254,
    );
    if (isSmtpOnly) {
      if (!hasValidDomain) {
        throw new Error("Invalid sender domain or email address");
      }
      if (emailParts?.localPart && !isValidEmailLocalPart(emailParts.localPart)) {
        throw new Error("Invalid sender prefix");
      }
    } else if (
      !hasValidDomain ||
      !emailParts?.localPart ||
      !isValidEmailLocalPart(emailParts.localPart)
    ) {
      throw new Error("Invalid email address");
    }
    const fallbackUser = emailParts?.localPart ? email : "";
    const receiveUsername = input.username?.trim() || fallbackUser;
    const smtpUsername =
      input.smtpUsername !== undefined
        ? input.smtpUsername.trim() || fallbackUser
        : input.username?.trim() || fallbackUser;
    if (!smtpUsername || (!isSmtpOnly && !receiveUsername)) {
      throw new Error("SMTP username is required");
    }
    const storedUsername = isSmtpOnly ? smtpUsername : receiveUsername;
    const detected = isSmtpOnly ? null : detectConfigForEmail(email, input.receiveProtocol);
    const defaultName = isSmtpOnly
      ? emailParts?.domain || email
      : email.split("@")[0] || email;
    const color =
      input.color ||
      existing?.color ||
      detected?.color ||
      ACCOUNT_COLORS[existingList.length % ACCOUNT_COLORS.length];

    const allowCustomFromPrefix =
      input.allowCustomFromPrefix ??
      existing?.allowCustomFromPrefix ??
      (isSmtpOnly ? true : false);
    if (isSmtpOnly && !emailParts?.localPart && !allowCustomFromPrefix) {
      throw new Error("Custom sender prefix is required for domain-only SMTP accounts");
    }
    const domainChanged =
      Boolean(existing) && extractEmailDomain(existing!.email) !== extractEmailDomain(email);

    const previousSubscribedPaths = new Set(
      (existing?.subscribedMailboxes ?? []).map((m) => m.path),
    );

    const savedRecord = await this.storage.saveAccount({
      id,
      name: input.name?.trim() || existing?.name || defaultName,
      email,
      color,
      presetId: isSmtpOnly ? "custom" : input.presetId || detected?.presetId || "custom",
      receiveProtocol: input.receiveProtocol,
      receiveHost: isSmtpOnly ? "" : input.receiveHost.trim(),
      receivePort: isSmtpOnly ? 0 : input.receivePort,
      receiveSecurity: isSmtpOnly ? "none" : input.receiveSecurity,
      smtpHost: input.smtpHost.trim(),
      smtpPort: input.smtpPort,
      smtpSecurity: input.smtpSecurity,
      username: storedUsername,
      smtpUsername,
      password: input.password,
      allowCustomFromPrefix,
      recentFromPrefixes: domainChanged ? [] : existing?.recentFromPrefixes,
      subscribedMailboxes: input.receiveProtocol === "imap" ? input.subscribedMailboxes : [],
      lastSyncAt: isSmtpOnly ? null : (existing?.lastSyncAt ?? null),
      lastError: null,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    });

    // Clean up local cache only (never touch server) for unsubscribed remote folders.
    const nextSubscribedPaths = new Set(
      (savedRecord.subscribedMailboxes ?? []).map((m) => m.path),
    );
    const removedSubscribedPaths = new Set<string>();
    for (const prevPath of previousSubscribedPaths) {
      if (!nextSubscribedPaths.has(prevPath)) {
        removedSubscribedPaths.add(prevPath);
      }
    }
    if (existing && (removedSubscribedPaths.size > 0 || savedRecord.receiveProtocol !== "imap")) {
      const removedArtifactIds: string[] = [];
      await this.storage.mutateAccountIndex(id, (idx) => {
        const remaining: MessageSummary[] = [];
        for (const msg of idx.messages) {
          const isOrphanCustom =
            msg.folder === "custom" &&
            (savedRecord.receiveProtocol !== "imap" ||
              !msg.remoteMailbox ||
              !nextSubscribedPaths.has(msg.remoteMailbox));
          if (isOrphanCustom) {
            removedArtifactIds.push(msg.id);
          } else {
            remaining.push(msg);
          }
        }
        idx.messages = remaining;

        if (removedSubscribedPaths.size > 0) {
          idx.deletedRemoteUids = idx.deletedRemoteUids.filter((entry) => {
            const parsed = parseScopedUid(entry);
            return !(parsed && removedSubscribedPaths.has(parsed.mailbox));
          });
        }
      });

      for (const removedId of removedArtifactIds) {
        await this.storage.removeMessageArtifacts(id, removedId);
      }
    }

    this.emit({ type: "updated", accountId: id });

    // Kick off initial sync in the background for accounts with an incoming server.
    if (!isSmtpOnly) {
      void this.syncAccounts({ accountId: id, notify: false }).catch(() => {});
    }

    const state = await this.storage.computeCountsAndAccounts();
    const saved = state.accounts.find((a) => a.id === id);
    if (!saved) {
      throw new Error("Failed to read saved account");
    }
    return saved;
  }

  async deleteAccount(accountId: string): Promise<void> {
    await this.storage.deleteAccount(accountId);
    this.emit({ type: "updated", accountId });
  }

  async syncAccounts(options?: {
    accountId?: string;
    notify?: boolean;
  }): Promise<{
    synced: number;
    newCount: number;
    errors: Array<{ accountId: string; error: string }>;
  }> {
    const accounts = await this.storage.listDecryptedAccounts();
    const targets = (
      options?.accountId ? accounts.filter((a) => a.id === options.accountId) : accounts
    ).filter((a) => a.receiveProtocol !== "none");

    let synced = 0;
    let totalNew = 0;
    const errors: Array<{ accountId: string; error: string }> = [];

    for (const account of targets) {
      let inFlight = this.syncingPromises.get(account.id);
      if (!inFlight) {
        this.emit({ type: "syncStart", accountId: account.id });
        inFlight = (async () => {
          try {
            const { newInboxMessages } = await this.syncSingleAccount(account);
            if (!(await this.storage.accountExists(account.id))) {
              return { newCount: 0, deleted: true };
            }
            const now = new Date().toISOString();
            await this.storage.updateAccountSyncStatus(account.id, {
              lastSyncAt: now,
              lastError: null,
            });

            if (
              options?.notify &&
              this.notifyNewMail &&
              newInboxMessages.length > 0 &&
              this.notifications
            ) {
              newInboxMessages.sort(
                (a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0),
              );
              const newest = newInboxMessages[0];
              const title =
                newInboxMessages.length === 1
                  ? formatAddressShort(newest.from)
                  : `${account.name} (${newInboxMessages.length})`;
              const body =
                newInboxMessages.length === 1
                  ? newest.subject || newest.snippet || "(No subject)"
                  : newest.subject || newest.snippet || "";
              void this.notifications
                .send({
                  title,
                  body,
                  key: `email:${account.id}:${newest.id}`,
                  open: {
                    type: "screen",
                    screenId: "email",
                    params: { accountId: account.id, messageId: newest.id },
                  },
                })
                .catch(() => {});
            }

            return { newCount: newInboxMessages.length };
          } catch (err) {
            if (!(await this.storage.accountExists(account.id))) {
              return { newCount: 0, deleted: true };
            }
            const msg = errorMessage(err);
            await this.storage.updateAccountSyncStatus(account.id, { lastError: msg });
            return { newCount: 0, error: msg };
          } finally {
            this.syncingPromises.delete(account.id);
            this.emit({ type: "syncEnd", accountId: account.id });
          }
        })();
        this.syncingPromises.set(account.id, inFlight);
      }

      const outcome = await inFlight;
      if (outcome.deleted) {
        continue;
      }
      if (outcome.error) {
        errors.push({ accountId: account.id, error: outcome.error });
      } else {
        synced += 1;
        totalNew += outcome.newCount;
      }
    }

    const { counts } = await this.storage.computeCountsAndAccounts();
    this.emit({
      type: totalNew > 0 ? "newMail" : "updated",
      unreadCount: counts.inboxUnread,
    });

    return { synced, newCount: totalNew, errors };
  }

  private async syncSingleAccount(
    account: DecryptedAccount,
  ): Promise<{ newInboxMessages: MessageSummary[] }> {
    if (!(await this.storage.accountExists(account.id))) {
      return { newInboxMessages: [] };
    }
    const existingIndex = await this.storage.loadAccountIndex(account.id);
    const isFirstSync = account.lastSyncAt === null;
    const newInboxMessages: MessageSummary[] = [];

    if (account.receiveProtocol === "pop3") {
      const knownUids = new Set<string>([
        ...existingIndex.deletedRemoteUids,
        ...existingIndex.messages
          .map((m) => m.remoteUid)
          .filter((u): u is string => Boolean(u)),
      ]);

      const client = new Pop3Client({
        host: account.receiveHost,
        port: account.receivePort,
        security: account.receiveSecurity,
        username: account.username,
        password: account.password,
      });

      const downloaded: Array<{
        summary: MessageSummary;
        parsed: Awaited<ReturnType<typeof parseRawEmail>>;
        raw: Buffer;
      }> = [];

      try {
        await client.connect();
        const entries = await client.uidl();
        // Download newest unseen messages first (capped to 40 per sync).
        const unseen = entries.filter((e) => !knownUids.has(e.uid)).slice(-40).reverse();

        for (const entry of unseen) {
          const raw = await client.retr(entry.msgNum);
          const parsed = await parseRawEmail(raw);
          const nonInline = parsed.attachments.filter((a) => !a.meta.inline);
          const summary: MessageSummary = {
            id: `pop3:${entry.uid}`,
            accountId: account.id,
            folder: "inbox",
            remoteUid: entry.uid,
            remoteMailbox: "INBOX",
            messageId: parsed.messageId,
            subject: parsed.subject,
            from: parsed.from,
            replyTo: parsed.replyTo.length > 0 ? parsed.replyTo : undefined,
            to: parsed.to,
            cc: parsed.cc.length > 0 ? parsed.cc : undefined,
            date: parsed.date,
            snippet: parsed.snippet,
            read: false,
            starred: false,
            hasAttachments: nonInline.length > 0,
            attachmentCount: nonInline.length,
            size: raw.length,
          };
          downloaded.push({ summary, parsed, raw });
        }
      } finally {
        await client.quit();
      }

      if (!(await this.storage.accountExists(account.id))) {
        return { newInboxMessages: [] };
      }

      for (const item of downloaded) {
        const nonInline = item.parsed.attachments.filter((a) => !a.meta.inline);
        await this.storage.saveMessageBody(
          account.id,
          item.summary.id,
          {
            bcc: item.parsed.bcc.length > 0 ? item.parsed.bcc : undefined,
            text: item.parsed.text,
            html: item.parsed.html,
            attachments: nonInline.map((a) => a.meta),
            hasExternalImages: item.parsed.hasExternalImages,
            externalImageOrigins: item.parsed.externalImageOrigins,
            inReplyTo: item.parsed.inReplyTo,
            references: item.parsed.references.length > 0 ? item.parsed.references : undefined,
          },
          nonInline.map((a) => ({ id: a.meta.id, content: a.content })),
          item.raw,
        );
      }

      if (downloaded.length > 0) {
        await this.storage.mutateAccountIndex(account.id, (idx) => {
          const existingIds = new Set(idx.messages.map((m) => m.id));
          for (const item of downloaded) {
            if (!existingIds.has(item.summary.id)) {
              idx.messages.push(item.summary);
              existingIds.add(item.summary.id);
              if (!isFirstSync) {
                newInboxMessages.push(item.summary);
              }
            }
          }
        });
      }

      return { newInboxMessages };
    }

    // IMAP sync
    await this.waitForPendingImapMoves(account.id);
    const imapIndex = await this.storage.loadAccountIndex(account.id);
    const knownUidsByMailbox = new Map<string, Set<string>>();
    const preSyncRemoteScopedUids = new Set<string>();
    const addKnownUid = (mailbox: string, uid: string) => {
      let set = knownUidsByMailbox.get(mailbox);
      if (!set) {
        set = new Set<string>();
        knownUidsByMailbox.set(mailbox, set);
      }
      set.add(uid);
    };

    for (const msg of imapIndex.messages) {
      if (!msg.remoteMailbox || !msg.remoteUid) continue;
      addKnownUid(msg.remoteMailbox, msg.remoteUid);
      preSyncRemoteScopedUids.add(encodeScopedUid(msg.remoteMailbox, msg.remoteUid));
    }
    for (const entry of imapIndex.deletedRemoteUids) {
      const parsed = parseScopedUid(entry);
      if (parsed) {
        addKnownUid(parsed.mailbox, parsed.uid);
      }
    }

    const subscribedPaths = (account.subscribedMailboxes ?? []).map((m) => m.path);
    const { downloaded, flagUpdates, syncedWindows } = await this.imapOps.syncImapAccount(
      account.id,
      {
        host: account.receiveHost,
        port: account.receivePort,
        security: account.receiveSecurity,
        username: account.username,
        password: account.password,
      },
      knownUidsByMailbox,
      undefined,
      subscribedPaths,
    );

    const latestAccounts = await this.storage.listStoredAccounts();
    const latestAccount = latestAccounts.find((a) => a.id === account.id);
    if (!latestAccount) {
      return { newInboxMessages: [] };
    }
    const activeSubscribedPaths = new Set(
      latestAccount.receiveProtocol === "imap"
        ? (latestAccount.subscribedMailboxes ?? []).map((m) => m.path)
        : [],
    );
    const filteredDownloaded = downloaded.filter(
      (item) =>
        item.summary.folder !== "custom" ||
        (Boolean(item.summary.remoteMailbox) && activeSubscribedPaths.has(item.summary.remoteMailbox!)),
    );

    for (const item of filteredDownloaded) {
      if (!item.parsed) continue;
      const nonInline = item.parsed.attachments.filter((a) => !a.meta.inline);
      await this.storage.saveMessageBody(
        account.id,
        item.summary.id,
        {
          bcc: item.parsed.bcc.length > 0 ? item.parsed.bcc : undefined,
          text: item.parsed.text,
          html: item.parsed.html,
          attachments: nonInline.map((a) => a.meta),
          hasExternalImages: item.parsed.hasExternalImages,
          externalImageOrigins: item.parsed.externalImageOrigins,
          inReplyTo: item.parsed.inReplyTo,
          references: item.parsed.references.length > 0 ? item.parsed.references : undefined,
        },
        nonInline.map((a) => ({ id: a.meta.id, content: a.content })),
        item.raw,
      );
    }

    const removedArtifactIds: string[] = [];

    await this.storage.mutateAccountIndex(account.id, (idx) => {
      // Reconcile remotely deleted/moved messages within synced windows
      if (syncedWindows.length > 0) {
        const windowByMailbox = new Map(
          syncedWindows.map((w) => [
            w.remoteMailbox,
            { folder: w.folder, minUid: w.minUid, presentSet: new Set(w.presentUids) },
          ]),
        );
        const remaining: MessageSummary[] = [];
        for (const msg of idx.messages) {
          const win = msg.remoteMailbox ? windowByMailbox.get(msg.remoteMailbox) : undefined;
          if (
            win &&
            msg.remoteMailbox &&
            msg.remoteUid &&
            preSyncRemoteScopedUids.has(encodeScopedUid(msg.remoteMailbox, msg.remoteUid)) &&
            (win.minUid === null || Number.parseInt(msg.remoteUid, 10) >= win.minUid) &&
            !win.presentSet.has(msg.remoteUid)
          ) {
            removedArtifactIds.push(msg.id);
            continue;
          }
          // If a previously custom-subscribed mailbox (e.g. Drafts) is now mapped to a
          // built-in system folder, migrate its cached messages to the built-in folder.
          if (win && win.folder !== "custom" && msg.folder === "custom") {
            msg.folder = win.folder;
            if (win.folder === "drafts") {
              msg.read = true;
            }
          }
          remaining.push(msg);
        }
        idx.messages = remaining;
      }

      // Apply flag updates from server
      if (flagUpdates.length > 0) {
        const updateMap = new Map(
          flagUpdates.map((u) => [encodeScopedUid(u.remoteMailbox, u.remoteUid), u]),
        );
        for (const msg of idx.messages) {
          if (!msg.remoteMailbox || !msg.remoteUid) continue;
          const upd = updateMap.get(encodeScopedUid(msg.remoteMailbox, msg.remoteUid));
          if (upd) {
            msg.read = upd.read;
            msg.starred = upd.starred;
            if (upd.size !== undefined) {
              msg.size = upd.size;
            }
            if (msg.replyTo === undefined && upd.replyTo !== undefined) {
              msg.replyTo = upd.replyTo;
            }
          }
        }
      }

      const deletedRemoteUidSet = new Set(idx.deletedRemoteUids);
      const existingIds = new Set(idx.messages.map((m) => m.id));
      for (const item of filteredDownloaded) {
        if (existingIds.has(item.summary.id)) continue;
        if (
          item.summary.remoteMailbox &&
          item.summary.remoteUid &&
          deletedRemoteUidSet.has(
            encodeScopedUid(item.summary.remoteMailbox, item.summary.remoteUid),
          )
        ) {
          if (item.parsed) {
            removedArtifactIds.push(item.summary.id);
          }
          continue;
        }

        // Deduplicate UID-less local copies across all folders (e.g. locally sent messages or
        // messages moved on non-UIDPLUS servers) when the remote copy arrives in the same folder.
        let replacedLocalCopy = false;
        if (item.summary.messageId) {
          const localCopyIdx = idx.messages.findIndex(
            (m) =>
              m.folder === item.summary.folder &&
              (m.folder !== "custom" ||
                (Boolean(item.summary.remoteMailbox) &&
                  m.remoteMailbox === item.summary.remoteMailbox)) &&
              !m.remoteUid &&
              m.messageId &&
              m.messageId === item.summary.messageId,
          );
          if (localCopyIdx >= 0) {
            const [removedLocal] = idx.messages.splice(localCopyIdx, 1);
            if (removedLocal) {
              removedArtifactIds.push(removedLocal.id);
              existingIds.delete(removedLocal.id);
              replacedLocalCopy = true;
            }
          }
        }

        idx.messages.push(item.summary);
        existingIds.add(item.summary.id);

        if (
          !isFirstSync &&
          !replacedLocalCopy &&
          item.summary.folder === "inbox" &&
          !item.summary.read
        ) {
          newInboxMessages.push(item.summary);
        }
      }
    });

    for (const removedId of removedArtifactIds) {
      await this.storage.removeMessageArtifacts(account.id, removedId);
    }

    const mappedSystemPathsToPrune = new Set<string>();
    for (const win of syncedWindows) {
      if (win.folder !== "custom" && activeSubscribedPaths.has(win.remoteMailbox)) {
        mappedSystemPathsToPrune.add(win.remoteMailbox);
      }
    }
    if (mappedSystemPathsToPrune.size > 0) {
      await this.storage.pruneSubscribedMailboxes(account.id, mappedSystemPathsToPrune);
    }

    return { newInboxMessages };
  }

  async updateMessage(input: {
    accountId: string;
    id: string;
    read?: boolean;
    starred?: boolean;
    folder?: StoredFolder;
    targetMailbox?: string;
  }): Promise<MessageSummary> {
    const targetSummary = await this.withMessageUpdateLock(
      input.accountId,
      input.id,
      async () => {
        await this.waitForPendingImapMoves(input.accountId, input.id);

        const normalizedTargetMailbox = input.targetMailbox?.trim() || undefined;
        let decryptedAccount: DecryptedAccount | null | undefined;

        if (input.folder !== undefined) {
          const storedAccount = (await this.storage.listStoredAccounts()).find(
            (a) => a.id === input.accountId,
          );
          if (!storedAccount) {
            throw new Error("Account not found");
          }
          if (
            storedAccount.receiveProtocol === "none" &&
            (input.folder === "inbox" ||
              input.folder === "archive" ||
              input.folder === "spam" ||
              input.folder === "custom")
          ) {
            throw new Error("SMTP-only accounts do not support incoming folders");
          }
          if (input.folder === "custom") {
            if (!normalizedTargetMailbox) {
              throw new Error("Target mailbox is required when moving to a custom folder");
            }
            if (storedAccount.receiveProtocol !== "imap") {
              throw new Error("Custom folders are only supported for IMAP accounts");
            }
            if (normalizedTargetMailbox.toUpperCase() === "INBOX") {
              throw new Error("INBOX cannot be used as a custom target mailbox");
            }
            const isSubscribed = (storedAccount.subscribedMailboxes ?? []).some(
              (m) => m.path === normalizedTargetMailbox,
            );
            if (!isSubscribed) {
              throw new Error("Target mailbox is not subscribed");
            }
          }
          if (storedAccount.receiveProtocol === "imap") {
            decryptedAccount = await this.storage.getDecryptedAccount(input.accountId);
            if (!decryptedAccount) {
              throw new Error("Account not found");
            }
          } else {
            decryptedAccount = null;
          }
        }

        const existingIdx = await this.storage.loadAccountIndex(input.accountId);
        const existingMsg = existingIdx.messages.find((m) => m.id === input.id);
        if (!existingMsg) {
          throw new Error("Message not found");
        }

        const previousMailbox = existingMsg.remoteMailbox;
        const remoteUid = existingMsg.remoteUid;
        const folderChanged =
          input.folder !== undefined &&
          !(
            existingMsg.folder === input.folder &&
            (input.folder !== "custom" || existingMsg.remoteMailbox === normalizedTargetMailbox)
          );

        const needsImapAccount = Boolean(
          previousMailbox &&
            remoteUid &&
            (folderChanged || input.read !== undefined || input.starred !== undefined),
        );
        const imapAccount = needsImapAccount
          ? decryptedAccount !== undefined
            ? decryptedAccount
            : await this.storage.getDecryptedAccount(input.accountId)
          : null;
        const activeImapAccount =
          imapAccount && imapAccount.receiveProtocol === "imap" ? imapAccount : null;

        let moveTarget: ImapMoveTarget | null = null;
        if (activeImapAccount && previousMailbox && remoteUid && folderChanged) {
          if (
            input.folder === "trash" ||
            input.folder === "inbox" ||
            input.folder === "archive" ||
            input.folder === "spam"
          ) {
            moveTarget = input.folder;
          } else if (input.folder === "custom" && normalizedTargetMailbox) {
            moveTarget = { mailbox: normalizedTargetMailbox };
          }
        }

        // Non-trash IMAP moves (archive, spam, inbox, custom) require remote confirmation
        // before mutating local state so local and server never silently diverge.
        if (
          moveTarget &&
          activeImapAccount &&
          previousMailbox &&
          remoteUid &&
          input.folder !== undefined &&
          input.folder !== "trash"
        ) {
          const imapConfig: ImapConfig = {
            host: activeImapAccount.receiveHost,
            port: activeImapAccount.receivePort,
            security: activeImapAccount.receiveSecurity,
            username: activeImapAccount.username,
            password: activeImapAccount.password,
          };
          const oldMailbox = previousMailbox;
          const oldUid = remoteUid;
          const targetFolder = input.folder;
          const target = moveTarget;

          let finishTrackedMove!: () => void;
          const trackedMove = new Promise<void>((resolve) => {
            finishTrackedMove = resolve;
          });
          this.trackPendingImapMove(input.accountId, input.id, trackedMove);

          try {
            if (input.read !== undefined || input.starred !== undefined) {
              await this.imapOps
                .updateImapFlags(imapConfig, oldMailbox, oldUid, {
                  read: input.read,
                  starred: input.starred,
                })
                .catch(() => {});
            }

            const res = await this.imapOps.moveImapMessage(imapConfig, oldMailbox, oldUid, target);
            if (!res) {
              if (targetFolder === "custom" && normalizedTargetMailbox) {
                throw new Error(
                  `Failed to move message to "${normalizedTargetMailbox}" on IMAP server`,
                );
              }
              if (targetFolder === "archive" || targetFolder === "spam") {
                throw new Error(
                  `Remote ${targetFolder} mailbox is not available on this IMAP server`,
                );
              }
              throw new Error(`Failed to move message to ${targetFolder} on IMAP server`);
            }

            let summary: MessageSummary | undefined;
            await this.storage.mutateAccountIndex(input.accountId, (idx) => {
              const msg = idx.messages.find((m) => m.id === input.id);
              if (!msg) throw new Error("Message not found");
              if (input.read !== undefined) msg.read = input.read;
              if (input.starred !== undefined) msg.starred = input.starred;
              msg.folder = targetFolder;
              if (res.newUid) {
                msg.remoteMailbox = res.mailbox;
                msg.remoteUid = res.newUid;
              } else if (targetFolder === "custom") {
                msg.remoteMailbox = res.mailbox;
                msg.remoteUid = undefined;
              } else {
                msg.remoteMailbox = undefined;
                msg.remoteUid = undefined;
              }
              if (res.mailbox !== oldMailbox || res.newUid !== oldUid) {
                idx.deletedRemoteUids = appendDeletedRemoteUid(
                  idx.deletedRemoteUids,
                  encodeScopedUid(oldMailbox, oldUid),
                );
              }
              summary = { ...msg };
            });

            if (!summary) {
              throw new Error("Message not found");
            }
            return summary;
          } finally {
            finishTrackedMove();
          }
        }

        let summary: MessageSummary | undefined;
        await this.storage.mutateAccountIndex(input.accountId, (idx) => {
          const msg = idx.messages.find((m) => m.id === input.id);
          if (!msg) throw new Error("Message not found");

          if (input.read !== undefined) msg.read = input.read;
          if (input.starred !== undefined) msg.starred = input.starred;
          if (input.folder !== undefined && folderChanged) {
            msg.folder = input.folder;
            if (input.folder === "custom" && normalizedTargetMailbox) {
              msg.remoteMailbox = normalizedTargetMailbox;
              msg.remoteUid = undefined;
            }
          }
          summary = { ...msg };
        });

        if (!summary) {
          throw new Error("Message not found");
        }

        // Best-effort remote IMAP sync for flag updates and optimistic move-to-trash.
        if (activeImapAccount && previousMailbox && remoteUid) {
          const imapConfig: ImapConfig = {
            host: activeImapAccount.receiveHost,
            port: activeImapAccount.receivePort,
            security: activeImapAccount.receiveSecurity,
            username: activeImapAccount.username,
            password: activeImapAccount.password,
          };
          const flagPromise =
            input.read !== undefined || input.starred !== undefined
              ? this.imapOps
                  .updateImapFlags(imapConfig, previousMailbox, remoteUid, {
                    read: input.read,
                    starred: input.starred,
                  })
                  .catch(() => {})
              : Promise.resolve();

          if (moveTarget === "trash") {
            const oldMailbox = previousMailbox;
            const oldUid = remoteUid;
            const moveTask = flagPromise
              .then(() => this.imapOps.moveImapMessage(imapConfig, oldMailbox, oldUid, "trash"))
              .then(async (res) => {
                if (!res) return;
                await this.storage.mutateAccountIndex(input.accountId, (idx) => {
                  const msg = idx.messages.find((m) => m.id === input.id);
                  if (msg && msg.folder === "trash") {
                    if (res.newUid) {
                      msg.remoteMailbox = res.mailbox;
                      msg.remoteUid = res.newUid;
                    } else {
                      msg.remoteMailbox = undefined;
                      msg.remoteUid = undefined;
                    }
                  }
                  if (res.mailbox !== oldMailbox || res.newUid !== oldUid) {
                    idx.deletedRemoteUids = appendDeletedRemoteUid(
                      idx.deletedRemoteUids,
                      encodeScopedUid(oldMailbox, oldUid),
                    );
                  }
                });
              })
              .catch(() => {});
            this.trackPendingImapMove(input.accountId, input.id, moveTask);
          }
        }

        return summary;
      },
    );

    const { counts } = await this.storage.computeCountsAndAccounts();
    this.emit({ type: "updated", accountId: input.accountId, unreadCount: counts.inboxUnread });
    return targetSummary;
  }

  async deleteMessagePermanently(accountId: string, id: string): Promise<void> {
    await this.waitForPendingImapMoves(accountId, id);

    const account = await this.storage.getDecryptedAccount(accountId);
    const idx = await this.storage.loadAccountIndex(accountId);
    const target = idx.messages.find((m) => m.id === id);

    if (
      target?.remoteUid &&
      target.remoteMailbox &&
      account &&
      account.receiveProtocol === "imap" &&
      !target.id.startsWith("pop3:")
    ) {
      await this.imapOps.deleteImapMessagePermanently(
        {
          host: account.receiveHost,
          port: account.receivePort,
          security: account.receiveSecurity,
          username: account.username,
          password: account.password,
        },
        target.remoteMailbox,
        target.remoteUid,
      );
    }

    await this.storage.mutateAccountIndex(accountId, (currentIdx) => {
      const pos = currentIdx.messages.findIndex((m) => m.id === id);
      if (pos >= 0) {
        const removed = currentIdx.messages[pos];
        currentIdx.messages.splice(pos, 1);
        if (removed.remoteUid) {
          const isImap = account?.receiveProtocol === "imap" && !removed.id.startsWith("pop3:");
          const key =
            isImap && removed.remoteMailbox
              ? encodeScopedUid(removed.remoteMailbox, removed.remoteUid)
              : removed.remoteUid;
          currentIdx.deletedRemoteUids = appendDeletedRemoteUid(currentIdx.deletedRemoteUids, key);
        }
      }
    });

    await this.storage.removeMessageArtifacts(accountId, id);

    const { counts } = await this.storage.computeCountsAndAccounts();
    this.emit({ type: "updated", accountId, unreadCount: counts.inboxUnread });
  }

  async emptyTrash(accountId?: string | null): Promise<number> {
    return this.emptySpecialFolder("trash", accountId);
  }

  async emptySpam(accountId?: string | null): Promise<number> {
    return this.emptySpecialFolder("spam", accountId);
  }

  private async emptySpecialFolder(
    folder: "trash" | "spam",
    accountId?: string | null,
  ): Promise<number> {
    const accounts = await this.storage.listStoredAccounts();
    const targets = accountId ? accounts.filter((a) => a.id === accountId) : accounts;
    let deleted = 0;

    for (const acc of targets) {
      await this.waitForPendingImapMoves(acc.id);

      if (acc.receiveProtocol === "imap") {
        const decrypted = await this.storage.getDecryptedAccount(acc.id);
        if (!decrypted) continue;

        const idx = await this.storage.loadAccountIndex(acc.id);
        const localFolderMessages = idx.messages.filter((m) => m.folder === folder);
        const targetMessageIds = new Set(localFolderMessages.map((m) => m.id));

        const imapConfig: ImapConfig = {
          host: decrypted.receiveHost,
          port: decrypted.receivePort,
          security: decrypted.receiveSecurity,
          username: decrypted.username,
          password: decrypted.password,
        };

        const remoteResult =
          folder === "trash"
            ? await this.imapOps.emptyImapTrashMailbox(imapConfig)
            : await this.imapOps.emptyImapSpamMailbox(imapConfig);

        const nonTargetUidsByMailbox = new Map<string, string[]>();
        for (const msg of localFolderMessages) {
          if (!msg.remoteMailbox || !msg.remoteUid || msg.id.startsWith("pop3:")) continue;
          if (remoteResult.mailbox && msg.remoteMailbox === remoteResult.mailbox) {
            continue;
          }
          let uids = nonTargetUidsByMailbox.get(msg.remoteMailbox);
          if (!uids) {
            uids = [];
            nonTargetUidsByMailbox.set(msg.remoteMailbox, uids);
          }
          uids.push(msg.remoteUid);
        }

        for (const [mailbox, uids] of nonTargetUidsByMailbox) {
          await this.imapOps.deleteImapMessagesBatch(imapConfig, mailbox, uids);
        }

        const hasStaleDeletedUids =
          remoteResult.mailbox !== null &&
          idx.deletedRemoteUids.some((entry) => {
            const parsed = parseScopedUid(entry);
            return parsed !== null && parsed.mailbox === remoteResult.mailbox;
          });

        const removed: MessageSummary[] = [];
        if (localFolderMessages.length > 0 || hasStaleDeletedUids) {
          await this.storage.mutateAccountIndex(acc.id, (currentIdx) => {
            if (remoteResult.mailbox) {
              const emptiedMailbox = remoteResult.mailbox;
              currentIdx.deletedRemoteUids = currentIdx.deletedRemoteUids.filter((entry) => {
                const parsed = parseScopedUid(entry);
                return !(parsed && parsed.mailbox === emptiedMailbox);
              });
            }

            const remaining: MessageSummary[] = [];
            for (const msg of currentIdx.messages) {
              if (msg.folder === folder && targetMessageIds.has(msg.id)) {
                removed.push(msg);
                if (msg.remoteUid) {
                  const isImap = !msg.id.startsWith("pop3:");
                  if (
                    isImap &&
                    msg.remoteMailbox &&
                    remoteResult.mailbox &&
                    msg.remoteMailbox === remoteResult.mailbox
                  ) {
                    continue;
                  }
                  const key =
                    isImap && msg.remoteMailbox
                      ? encodeScopedUid(msg.remoteMailbox, msg.remoteUid)
                      : msg.remoteUid;
                  currentIdx.deletedRemoteUids = appendDeletedRemoteUid(
                    currentIdx.deletedRemoteUids,
                    key,
                  );
                }
              } else {
                remaining.push(msg);
              }
            }
            currentIdx.messages = remaining;
          });
        }

        for (const msg of removed) {
          await this.storage.removeMessageArtifacts(acc.id, msg.id);
        }

        const localInMailboxCount = removed.filter(
          (msg) =>
            remoteResult.mailbox !== null &&
            (msg.remoteMailbox === remoteResult.mailbox ||
              (!msg.remoteMailbox && msg.id.startsWith("imap:"))),
        ).length;
        const localOtherMailboxCount = removed.length - localInMailboxCount;
        deleted +=
          localOtherMailboxCount +
          Math.max(localInMailboxCount, remoteResult.deletedCount);
        continue;
      }

      const removed: MessageSummary[] = [];

      await this.storage.mutateAccountIndex(acc.id, (idx) => {
        const remaining: MessageSummary[] = [];
        for (const msg of idx.messages) {
          if (msg.folder === folder) {
            removed.push(msg);
            if (msg.remoteUid) {
              idx.deletedRemoteUids = appendDeletedRemoteUid(idx.deletedRemoteUids, msg.remoteUid);
            }
          } else {
            remaining.push(msg);
          }
        }
        idx.messages = remaining;
      });

      if (removed.length === 0) continue;
      deleted += removed.length;

      for (const msg of removed) {
        await this.storage.removeMessageArtifacts(acc.id, msg.id);
      }
    }

    if (deleted > 0) {
      const { counts } = await this.storage.computeCountsAndAccounts();
      this.emit({
        type: "updated",
        accountId: accountId ?? undefined,
        unreadCount: counts.inboxUnread,
      });
    }

    return deleted;
  }

  async sendEmail(input: {
    accountId: string;
    fromAddress?: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    text: string;
    html?: string;
    inReplyTo?: string;
    references?: string[];
    draftId?: string;
    draftAccountId?: string;
    draftAttachmentIds?: string[];
    attachments?: OutgoingAttachment[];
  }): Promise<MessageSummary> {
    const account = await this.storage.getDecryptedAccount(input.accountId);
    if (!account) {
      throw new Error("Account not found");
    }

    const resolvedFrom = resolveOutgoingFrom(account, input.fromAddress);

    const draftOwnerId = input.draftAccountId ?? account.id;
    let draftSummary: MessageSummary | undefined;
    if (input.draftId) {
      await this.waitForPendingImapMoves(draftOwnerId, input.draftId);
      const draftIdx = await this.storage.loadAccountIndex(draftOwnerId);
      const candidate = draftIdx.messages.find((m) => m.id === input.draftId);
      if (candidate?.folder === "drafts") {
        draftSummary = candidate;
      }
    }
    const validDraftId = draftSummary?.id;
    const draftAttachments: OutgoingAttachment[] = [];
    if (validDraftId && input.draftAttachmentIds && input.draftAttachmentIds.length > 0) {
      const draftBody = await this.storage.loadMessageBody(draftOwnerId, validDraftId);
      if (draftBody) {
        const keepSet = new Set(input.draftAttachmentIds);
        for (const meta of draftBody.attachments) {
          if (!keepSet.has(meta.id)) continue;
          const content = await this.storage.loadAttachmentBuffer(
            draftOwnerId,
            validDraftId,
            meta.id,
          );
          if (content) {
            draftAttachments.push({
              filename: meta.filename,
              contentType: meta.contentType,
              contentBase64: content.toString("base64"),
            });
          }
        }
      }
    }

    const mergedAttachments = [...draftAttachments, ...(input.attachments ?? [])];

    const { messageId, raw: sentRaw } = await sendSmtpMail(
      {
        host: account.smtpHost,
        port: account.smtpPort,
        security: account.smtpSecurity,
        username: account.smtpUsername?.trim() || account.username,
        password: account.password,
      },
      {
        fromName: resolvedFrom.fromName,
        fromEmail: resolvedFrom.fromEmail,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        subject: input.subject,
        text: input.text,
        html: input.html,
        inReplyTo: input.inReplyTo,
        references: input.references,
        attachments: mergedAttachments.length > 0 ? mergedAttachments : undefined,
      },
    );

    const id = `local:sent:${randomUUID()}`;
    const now = new Date().toISOString();
    const savedAttachments = mergedAttachments.map((att, index) => {
      const content = Buffer.from(att.contentBase64, "base64");
      return {
        meta: {
          id: `att-${index}-${randomUUID().slice(0, 8)}`,
          filename: att.filename,
          contentType: att.contentType || "application/octet-stream",
          size: content.length,
        },
        content,
      };
    });

    const summary: MessageSummary = {
      id,
      accountId: account.id,
      folder: "sent",
      messageId,
      subject: input.subject.trim(),
      from: resolvedFrom.fromName
        ? { name: resolvedFrom.fromName, address: resolvedFrom.fromEmail }
        : { address: resolvedFrom.fromEmail },
      to: input.to.map(parseSimpleAddress),
      cc: input.cc && input.cc.length > 0 ? input.cc.map(parseSimpleAddress) : undefined,
      date: now,
      snippet: makeSnippet(input.text || input.subject),
      read: true,
      starred: false,
      hasAttachments: savedAttachments.length > 0,
      attachmentCount: savedAttachments.length,
      size: estimateMessageSize(
        input.text,
        input.html ?? null,
        savedAttachments.map((a) => a.meta),
      ),
    };

    await this.storage.saveMessageBody(
      account.id,
      id,
      {
        bcc: input.bcc && input.bcc.length > 0 ? input.bcc.map(parseSimpleAddress) : undefined,
        text: input.text,
        html: input.html ?? null,
        attachments: savedAttachments.map((a) => a.meta),
        hasExternalImages: false,
        externalImageOrigins: [],
        inReplyTo: input.inReplyTo,
        references: input.references,
      },
      savedAttachments.map((a) => ({ id: a.meta.id, content: a.content })),
      sentRaw,
    );

    let draftOwnerAccount: DecryptedAccount | null = null;
    let finishTrackedDraftDelete: (() => void) | null = null;
    if (
      validDraftId &&
      draftSummary?.folder === "drafts" &&
      draftSummary.remoteMailbox &&
      draftSummary.remoteUid &&
      !draftSummary.id.startsWith("pop3:")
    ) {
      draftOwnerAccount =
        draftOwnerId === account.id
          ? account
          : await this.storage.getDecryptedAccount(draftOwnerId);
      if (draftOwnerAccount?.receiveProtocol === "imap") {
        const trackedDelete = new Promise<void>((resolve) => {
          finishTrackedDraftDelete = resolve;
        });
        this.trackPendingImapMove(draftOwnerId, validDraftId, trackedDelete);
      }
    }

    try {
      let remoteDraftDeleted = false;
      if (
        validDraftId &&
        draftSummary?.folder === "drafts" &&
        draftSummary.remoteMailbox &&
        draftSummary.remoteUid &&
        draftOwnerAccount?.receiveProtocol === "imap"
      ) {
        remoteDraftDeleted = await this.imapOps
          .deleteImapMessagePermanently(
            {
              host: draftOwnerAccount.receiveHost,
              port: draftOwnerAccount.receivePort,
              security: draftOwnerAccount.receiveSecurity,
              username: draftOwnerAccount.username,
              password: draftOwnerAccount.password,
            },
            draftSummary.remoteMailbox,
            draftSummary.remoteUid,
          )
          .then(
            () => true,
            () => false,
          );
      }

      let removedLocalDraft = false;
      await this.storage.mutateAccountIndex(account.id, (idx) => {
        idx.messages.unshift(summary);
        if (validDraftId && draftOwnerId === account.id) {
          const removedDraft = idx.messages.find((m) => m.id === validDraftId);
          if (removedDraft?.folder === "drafts") {
            removedLocalDraft = true;
            idx.messages = idx.messages.filter((m) => m.id !== validDraftId);
            if (
              remoteDraftDeleted &&
              removedDraft.remoteMailbox &&
              removedDraft.remoteUid &&
              account.receiveProtocol === "imap" &&
              !removedDraft.id.startsWith("pop3:")
            ) {
              idx.deletedRemoteUids = appendDeletedRemoteUid(
                idx.deletedRemoteUids,
                encodeScopedUid(removedDraft.remoteMailbox, removedDraft.remoteUid),
              );
            }
          }
        }
      });

      if (validDraftId) {
        if (draftOwnerId !== account.id) {
          const isImapDraftOwner = draftOwnerAccount?.receiveProtocol === "imap";
          await this.storage.mutateAccountIndex(draftOwnerId, (idx) => {
            const removedDraft = idx.messages.find((m) => m.id === validDraftId);
            if (removedDraft?.folder === "drafts") {
              removedLocalDraft = true;
              idx.messages = idx.messages.filter((m) => m.id !== validDraftId);
              if (
                remoteDraftDeleted &&
                removedDraft.remoteMailbox &&
                removedDraft.remoteUid &&
                isImapDraftOwner &&
                !removedDraft.id.startsWith("pop3:")
              ) {
                idx.deletedRemoteUids = appendDeletedRemoteUid(
                  idx.deletedRemoteUids,
                  encodeScopedUid(removedDraft.remoteMailbox, removedDraft.remoteUid),
                );
              }
            }
          });
        }
        if (removedLocalDraft) {
          await this.storage.removeMessageArtifacts(draftOwnerId, validDraftId);
        }
      }
    } finally {
      if (finishTrackedDraftDelete) {
        (finishTrackedDraftDelete as () => void)();
      }
    }

    if (account.allowCustomFromPrefix && resolvedFrom.localPart) {
      await this.storage.recordRecentFromPrefix(account.id, resolvedFrom.localPart).catch(() => {});
    }

    this.emit({ type: "updated", accountId: account.id });
    return summary;
  }

  async saveDraft(input: {
    id?: string;
    accountId: string;
    previousAccountId?: string;
    fromAddress?: string;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    text: string;
    inReplyTo?: string;
    references?: string[];
    attachments?: OutgoingAttachment[];
    keepAttachmentIds?: string[];
  }): Promise<MessageSummary> {
    const account = await this.storage.getDecryptedAccount(input.accountId);
    if (!account) {
      throw new Error("Account not found");
    }

    let draftFrom: EmailAddress =
      account.receiveProtocol === "none"
        ? { address: account.email }
        : { name: account.name, address: account.email };
    if (input.fromAddress?.trim()) {
      const resolved = resolveOutgoingFrom(account, input.fromAddress);
      draftFrom = resolved.fromName
        ? { name: resolved.fromName, address: resolved.fromEmail }
        : { address: resolved.fromEmail };
    }

    const sourceAccountId = input.previousAccountId ?? account.id;
    let existingDraft: MessageSummary | undefined;
    if (input.id) {
      await this.waitForPendingImapMoves(sourceAccountId, input.id);
      const sourceIdx = await this.storage.loadAccountIndex(sourceAccountId);
      const candidate = sourceIdx.messages.find((m) => m.id === input.id);
      if (candidate?.folder === "drafts") {
        existingDraft = candidate;
      }
    }
    const existingDraftId = existingDraft?.id;

    const keptAttachments: Array<{ meta: AttachmentMeta; content: Buffer }> = [];
    if (existingDraftId && input.keepAttachmentIds && input.keepAttachmentIds.length > 0) {
      const existingBody = await this.storage.loadMessageBody(sourceAccountId, existingDraftId);
      if (existingBody) {
        const keepSet = new Set(input.keepAttachmentIds);
        for (const meta of existingBody.attachments) {
          if (!keepSet.has(meta.id)) continue;
          const content = await this.storage.loadAttachmentBuffer(
            sourceAccountId,
            existingDraftId,
            meta.id,
          );
          if (content) {
            keptAttachments.push({ meta, content });
          }
        }
      }
    }

    const newAttachments = (input.attachments ?? []).map((att, index) => {
      const content = Buffer.from(att.contentBase64, "base64");
      return {
        meta: {
          id: `att-${keptAttachments.length + index}-${randomUUID().slice(0, 8)}`,
          filename: att.filename,
          contentType: att.contentType || "application/octet-stream",
          size: content.length,
        } as AttachmentMeta,
        content,
      };
    });

    const allAttachments = [...keptAttachments, ...newAttachments];
    const now = new Date().toISOString();
    const toList = input.to.map(parseSimpleAddress);
    const ccList = input.cc && input.cc.length > 0 ? input.cc.map(parseSimpleAddress) : undefined;
    const bccList =
      input.bcc && input.bcc.length > 0 ? input.bcc.map(parseSimpleAddress) : undefined;
    const starred = existingDraft?.starred ?? false;

    const sameAccountReplace =
      account.receiveProtocol === "imap" &&
      sourceAccountId === account.id &&
      existingDraft?.folder === "drafts" &&
      existingDraft.remoteMailbox &&
      existingDraft.remoteUid &&
      !existingDraft.id.startsWith("pop3:")
        ? { mailbox: existingDraft.remoteMailbox, uid: existingDraft.remoteUid }
        : undefined;

    let id =
      sourceAccountId === account.id && existingDraftId?.startsWith("local:draft:")
        ? existingDraftId
        : `local:draft:${randomUUID()}`;
    let remoteMailbox: string | undefined;
    let remoteUid: string | undefined;
    let messageId: string | undefined;
    let rawDraftBuf: Buffer | undefined;

    let finishTrackedSave: (() => void) | null = null;
    if (account.receiveProtocol === "imap") {
      const trackedSave = new Promise<void>((resolve) => {
        finishTrackedSave = resolve;
      });
      this.trackPendingImapMove(account.id, existingDraftId ?? id, trackedSave);
    }

    let summary!: MessageSummary;
    try {
      let replacedRemoteDeleted = false;
      if (account.receiveProtocol === "imap") {
        const domain = extractEmailDomain(draftFrom.address) || "local.paseo";
        const draftMessageId = `<draft-${randomUUID()}@${domain}>`;
        const draftDetailForEml: MessageDetail = {
          id,
          accountId: account.id,
          folder: "drafts",
          messageId: draftMessageId,
          subject: input.subject.trim(),
          from: draftFrom,
          to: toList,
          cc: ccList,
          bcc: bccList,
          date: now,
          snippet: makeSnippet(input.text || input.subject),
          read: true,
          starred,
          hasAttachments: allAttachments.length > 0,
          attachmentCount: allAttachments.length,
          text: input.text,
          html: null,
          attachments: allAttachments.map((a) => a.meta),
          hasExternalImages: false,
          externalImageOrigins: [],
          inReplyTo: input.inReplyTo,
          references: input.references,
        };
        const synthesized = await synthesizeEmlBuffer(
          draftDetailForEml,
          allAttachments.map((a) => ({
            filename: a.meta.filename,
            contentType: a.meta.contentType,
            content: a.content,
          })),
        );

        const remoteResult = await this.imapOps.appendImapDraft(
          {
            host: account.receiveHost,
            port: account.receivePort,
            security: account.receiveSecurity,
            username: account.username,
            password: account.password,
          },
          synthesized,
          {
            replace: sameAccountReplace,
            date: new Date(now),
            starred,
          },
        );

        if (remoteResult) {
          replacedRemoteDeleted = remoteResult.replacedDeleted === true;
          messageId = draftMessageId;
          rawDraftBuf = synthesized;
          if (remoteResult.uid) {
            id = `imap:${remoteResult.mailbox}:${remoteResult.uid}`;
            remoteMailbox = remoteResult.mailbox;
            remoteUid = remoteResult.uid;
          } else {
            id = `local:draft:${randomUUID()}`;
            remoteMailbox = undefined;
            remoteUid = undefined;
          }
        }
      }

      summary = {
        id,
        accountId: account.id,
        folder: "drafts",
        ...(remoteUid ? { remoteUid } : {}),
        ...(remoteMailbox ? { remoteMailbox } : {}),
        ...(messageId ? { messageId } : {}),
        subject: input.subject.trim(),
        from: draftFrom,
        to: toList,
        cc: ccList,
        date: now,
        snippet: makeSnippet(input.text || input.subject),
        read: true,
        starred,
        hasAttachments: allAttachments.length > 0,
        attachmentCount: allAttachments.length,
        size: rawDraftBuf
          ? rawDraftBuf.length
          : estimateMessageSize(input.text, null, allAttachments.map((a) => a.meta)),
      };

      await this.storage.saveMessageBody(
        account.id,
        id,
        {
          bcc: bccList,
          text: input.text,
          html: null,
          attachments: allAttachments.map((a) => a.meta),
          hasExternalImages: false,
          externalImageOrigins: [],
          inReplyTo: input.inReplyTo,
          references: input.references,
        },
        allAttachments.map((a) => ({ id: a.meta.id, content: a.content })),
        rawDraftBuf,
      );

      let removedOldSameAccountDraft = false;
      await this.storage.mutateAccountIndex(account.id, (idx) => {
        if (sourceAccountId === account.id && existingDraftId && existingDraftId !== id) {
          const oldEntry = idx.messages.find((m) => m.id === existingDraftId);
          if (oldEntry?.folder === "drafts") {
            removedOldSameAccountDraft = true;
            idx.messages = idx.messages.filter((m) => m.id !== existingDraftId);
          }
        }
        if (
          replacedRemoteDeleted &&
          sameAccountReplace &&
          (remoteMailbox !== sameAccountReplace.mailbox || remoteUid !== sameAccountReplace.uid)
        ) {
          idx.deletedRemoteUids = appendDeletedRemoteUid(
            idx.deletedRemoteUids,
            encodeScopedUid(sameAccountReplace.mailbox, sameAccountReplace.uid),
          );
        }
        const existingIdx = idx.messages.findIndex((m) => m.id === id);
        if (existingIdx >= 0) {
          idx.messages[existingIdx] = summary;
        } else {
          idx.messages.unshift(summary);
        }
      });

      if (removedOldSameAccountDraft && existingDraftId) {
        await this.storage.removeMessageArtifacts(account.id, existingDraftId);
      }
    } finally {
      if (finishTrackedSave) {
        (finishTrackedSave as () => void)();
      }
    }

    if (
      input.previousAccountId &&
      input.previousAccountId !== account.id &&
      existingDraftId &&
      existingDraft?.folder === "drafts"
    ) {
      const oldId = existingDraftId;
      let prevRemoteDeleted = false;
      let finishTrackedPrevDelete: (() => void) | null = null;
      const prevAccount =
        existingDraft.remoteMailbox &&
        existingDraft.remoteUid &&
        !existingDraft.id.startsWith("pop3:")
          ? await this.storage.getDecryptedAccount(input.previousAccountId)
          : null;

      if (prevAccount?.receiveProtocol === "imap") {
        const trackedPrevDelete = new Promise<void>((resolve) => {
          finishTrackedPrevDelete = resolve;
        });
        this.trackPendingImapMove(input.previousAccountId, oldId, trackedPrevDelete);
      }

      try {
        if (
          prevAccount?.receiveProtocol === "imap" &&
          existingDraft.remoteMailbox &&
          existingDraft.remoteUid
        ) {
          prevRemoteDeleted = await this.imapOps
            .deleteImapMessagePermanently(
              {
                host: prevAccount.receiveHost,
                port: prevAccount.receivePort,
                security: prevAccount.receiveSecurity,
                username: prevAccount.username,
                password: prevAccount.password,
              },
              existingDraft.remoteMailbox,
              existingDraft.remoteUid,
            )
            .then(
              () => true,
              () => false,
            );
        }

        let removedPrevDraft = false;
        await this.storage.mutateAccountIndex(input.previousAccountId, (idx) => {
          const oldEntry = idx.messages.find((m) => m.id === oldId);
          if (oldEntry?.folder === "drafts") {
            removedPrevDraft = true;
            idx.messages = idx.messages.filter((m) => m.id !== oldId);
            if (
              prevRemoteDeleted &&
              oldEntry.remoteMailbox &&
              oldEntry.remoteUid
            ) {
              idx.deletedRemoteUids = appendDeletedRemoteUid(
                idx.deletedRemoteUids,
                encodeScopedUid(oldEntry.remoteMailbox, oldEntry.remoteUid),
              );
            }
          }
        });
        if (removedPrevDraft) {
          await this.storage.removeMessageArtifacts(input.previousAccountId, oldId);
        }
      } finally {
        if (finishTrackedPrevDelete) {
          (finishTrackedPrevDelete as () => void)();
        }
      }
    }

    this.emit({ type: "updated", accountId: account.id });
    return summary;
  }

  async getAttachment(input: {
    accountId: string;
    messageId: string;
    attachmentId: string;
    saveToDownloads?: boolean;
    saveDir?: string;
  }) {
    const detail = await this.getMessage(input.accountId, input.messageId);
    const meta = detail.attachments.find((a) => a.id === input.attachmentId);
    if (!meta) {
      throw new Error("Attachment not found");
    }

    const buffer = await this.storage.loadAttachmentBuffer(
      input.accountId,
      input.messageId,
      input.attachmentId,
    );
    if (!buffer) {
      throw new Error("Attachment data unavailable");
    }

    if (input.saveToDownloads || input.saveDir) {
      const targetPath = await writeUniqueDownloadFile(
        meta.filename,
        buffer,
        input.saveDir ?? join(homedir(), "Downloads"),
      );
      return {
        filename: meta.filename,
        contentType: meta.contentType,
        size: buffer.length,
        savedPath: targetPath,
      };
    }

    return {
      filename: meta.filename,
      contentType: meta.contentType,
      size: buffer.length,
      contentBase64: buffer.toString("base64"),
    };
  }

  async exportMessage(input: {
    accountId: string;
    id: string;
    format: ExportFormat;
    saveToDownloads?: boolean;
  }): Promise<{
    filename: string;
    contentType: string;
    size: number;
    savedPath?: string;
    contentBase64?: string;
  }> {
    const contentType = "message/rfc822";
    const idx = await this.storage.loadAccountIndex(input.accountId);
    const summary = idx.messages.find((m) => m.id === input.id);
    if (!summary) {
      throw new Error("Message not found");
    }
    const subject = summary.subject;
    const dateIso = summary.date;

    let rawBuf: Buffer | null = null;
    try {
      ({ rawBuf } = await this.loadOrFetchRawMessage(input.accountId, input.id));
    } catch (err) {
      if (err instanceof Error && err.message === "Message not found") {
        throw err;
      }
      // Offline or remote message gone: fall back to synthesizing RFC 5322 EML from cached body
      rawBuf = null;
    }

    let buffer: Buffer;
    if (rawBuf) {
      buffer = rawBuf;
    } else {
      const detail = await this.getMessage(input.accountId, input.id);
      const attachments: ExportAttachmentInput[] = [];
      for (const att of detail.attachments) {
        const content = await this.storage.loadAttachmentBuffer(
          input.accountId,
          input.id,
          att.id,
        );
        if (content) {
          attachments.push({
            filename: att.filename,
            contentType: att.contentType,
            content,
          });
        }
      }
      buffer = await synthesizeEmlBuffer(detail, attachments);
    }

    const filename = buildExportFilename(subject, dateIso, input.format);

    if (input.saveToDownloads) {
      const savedPath = await writeUniqueDownloadFile(filename, buffer);
      return {
        filename: basename(savedPath),
        contentType,
        size: buffer.length,
        savedPath,
      };
    }

    return {
      filename,
      contentType,
      size: buffer.length,
      contentBase64: buffer.toString("base64"),
    };
  }
}
