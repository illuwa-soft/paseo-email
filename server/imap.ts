import { ImapFlow, type ListResponse, type MessageEnvelopeObject } from "imapflow";
import type {
  EmailAddress,
  MessageSummary,
  RemoteMailboxInfo,
  SecurityMode,
  StoredFolder,
} from "../shared/contracts";
import { parseRawEmail, type ParsedEmailResult } from "./mime";

export interface ImapConfig {
  host: string;
  port: number;
  security: SecurityMode;
  username: string;
  password: string;
}

export interface ImapSyncedMessage {
  summary: MessageSummary;
  parsed?: ParsedEmailResult;
  raw?: Buffer;
}

export interface ImapFlagUpdate {
  remoteMailbox: string;
  remoteUid: string;
  read: boolean;
  starred: boolean;
  size?: number;
  replyTo?: EmailAddress[];
}

export interface ImapSyncedWindow {
  remoteMailbox: string;
  folder: StoredFolder;
  /**
   * Lowest UID included in the synced window when only a tail slice of the mailbox
   * was fetched (`startSeq > 1`). `null` when the entire mailbox was scanned
   * (either empty or `exists <= limit`), meaning there is no lower UID cutoff.
   */
  minUid: number | null;
  presentUids: string[];
}

export interface ImapSystemMailboxMap {
  sent: string | null;
  drafts: string | null;
  archive: string | null;
  spam: string | null;
  trash: string | null;
}

export interface ImapSyncResult {
  downloaded: ImapSyncedMessage[];
  flagUpdates: ImapFlagUpdate[];
  syncedWindows: ImapSyncedWindow[];
  systemMailboxes?: ImapSystemMailboxMap;
}

export interface ImapMoveResult {
  mailbox: string;
  newUid?: string;
}

export interface ImapBatchMoveResult {
  mailbox: string;
  uidMap: Map<string, string>;
}

export interface ImapEmptyTrashResult {
  mailbox: string | null;
  deletedCount: number;
}

export interface ImapAppendDraftResult {
  mailbox: string;
  uid?: string;
  replacedDeleted?: boolean;
}

export const SENT_FALLBACK_NAMES: readonly string[] = [
  "Sent",
  "Sent Messages",
  "Sent Items",
  "已发送",
  "[Gmail]/Sent Mail",
];

export const DRAFTS_FALLBACK_NAMES: readonly string[] = [
  "Drafts",
  "Draft",
  "草稿箱",
  "草稿",
  "[Gmail]/Drafts",
];

export const ARCHIVE_FALLBACK_NAMES: readonly string[] = [
  "Archive",
  "Archives",
  "归档",
  "已归档",
];

export const SPAM_FALLBACK_NAMES: readonly string[] = [
  "Spam",
  "Junk",
  "Junk E-mail",
  "Junk Mail",
  "Bulk Mail",
  "垃圾邮件",
  "[Gmail]/Spam",
];

export const TRASH_FALLBACK_NAMES: readonly string[] = [
  "Trash",
  "Deleted Messages",
  "Deleted Items",
  "Deleted",
  "已删除",
  "废纸篓",
  "[Gmail]/Trash",
];

export type ImapMoveTarget = "inbox" | "archive" | "spam" | "trash" | { mailbox: string };

const MAX_INLINE_DOWNLOAD_BYTES = 12 * 1024 * 1024;

export function safeIsoDate(raw: Date | string | undefined): string {
  if (raw instanceof Date || (typeof raw === "string" && raw.trim().length > 0)) {
    const parsed = raw instanceof Date ? raw : new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return new Date().toISOString();
}

export function extractEnvelopeReplyTo(
  env: MessageEnvelopeObject | undefined,
): EmailAddress[] | undefined {
  const rawReplyTo = (env?.replyTo ?? [])
    .filter((a) => Boolean(a.address?.trim()))
    .map((a) => ({
      name: a.name?.trim() || undefined,
      address: a.address!.trim(),
    }));
  if (rawReplyTo.length === 0) return undefined;

  const rawFrom = (env?.from ?? [])
    .filter((a) => Boolean(a.address?.trim()))
    .map((a) => ({
      name: a.name?.trim() || undefined,
      address: a.address!.trim(),
    }));

  // RFC 3501 requires IMAP servers to populate ENVELOPE reply-to with from
  // when the Reply-To header is absent. Only keep ENVELOPE reply-to when it
  // differs from From so emails without a Reply-To header stay clean.
  if (
    rawReplyTo.length === rawFrom.length &&
    rawReplyTo.every(
      (addr, idx) =>
        addr.address.toLowerCase() === rawFrom[idx].address.toLowerCase() &&
        (addr.name ?? "") === (rawFrom[idx].name ?? ""),
    )
  ) {
    return undefined;
  }

  return rawReplyTo;
}

function parsePositiveUid(uid: string): number | null {
  const trimmed = uid.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const numericUid = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(numericUid) || numericUid <= 0) return null;
  return numericUid;
}

function formatUidRange(uids: readonly number[]): string {
  const sorted = [...uids].sort((a, b) => a - b);
  const parts: string[] = [];
  let rangeStart = sorted[0];
  let rangeEnd = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const uid = sorted[i];
    if (uid === rangeEnd) continue;
    if (uid === rangeEnd + 1) {
      rangeEnd = uid;
    } else {
      parts.push(rangeStart === rangeEnd ? String(rangeStart) : `${rangeStart}:${rangeEnd}`);
      rangeStart = uid;
      rangeEnd = uid;
    }
  }
  parts.push(rangeStart === rangeEnd ? String(rangeStart) : `${rangeStart}:${rangeEnd}`);
  return parts.join(",");
}

function createImapClient(config: ImapConfig): ImapFlow {
  return new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.security === "tls",
    doSTARTTLS:
      config.security === "starttls"
        ? true
        : config.security === "none"
          ? false
          : undefined,
    auth: {
      user: config.username,
      pass: config.password,
    },
    // Sends RFC 2971 IMAP ID so 163.com / 126.com / yeah.net do not reject with "Unsafe Login".
    clientInfo: {
      name: "Paseo Email",
      version: "1.0.0",
      vendor: "Paseo",
      "support-url": "https://paseo.sh",
    },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

function isMailboxSelectable(mailbox: ListResponse): boolean {
  if (!mailbox.flags) return true;
  for (const flag of mailbox.flags) {
    const lower = flag.toLowerCase();
    if (lower === "\\noselect" || lower === "\\nonexistent") {
      return false;
    }
  }
  return true;
}

function findMailboxBySpecialUse(
  list: ListResponse[],
  specialUse: string,
  fallbackNames: readonly string[],
  excludedPaths?: ReadonlySet<string>,
): string | null {
  const isAllowed = (m: ListResponse) =>
    isMailboxSelectable(m) &&
    m.path.toUpperCase() !== "INBOX" &&
    (!excludedPaths || !excludedPaths.has(m.path));

  const bySpecialUse = list.find((m) => isAllowed(m) && m.specialUse === specialUse);
  if (bySpecialUse) return bySpecialUse.path;

  for (const name of fallbackNames) {
    const lower = name.toLowerCase();
    const match = list.find(
      (m) =>
        isAllowed(m) &&
        (m.name.toLowerCase() === lower || m.path.toLowerCase() === lower),
    );
    if (match) return match.path;
  }
  return null;
}

export interface ResolvedSystemMailboxes {
  sent: string | null;
  drafts: string | null;
  archive: string | null;
  spam: string | null;
  trash: string | null;
  pathToFolder: Map<string, StoredFolder>;
}

export function resolveSystemMailboxes(list: ListResponse[]): ResolvedSystemMailboxes {
  const used = new Set<string>();
  const pathToFolder = new Map<string, StoredFolder>();

  const inbox = list.find((m) => m.path.toUpperCase() === "INBOX");
  if (inbox) {
    used.add(inbox.path);
    pathToFolder.set(inbox.path, "inbox");
  } else {
    used.add("INBOX");
    pathToFolder.set("INBOX", "inbox");
  }

  const sent = findMailboxBySpecialUse(list, "\\Sent", SENT_FALLBACK_NAMES, used);
  if (sent) {
    used.add(sent);
    pathToFolder.set(sent, "sent");
  }

  const drafts = findMailboxBySpecialUse(list, "\\Drafts", DRAFTS_FALLBACK_NAMES, used);
  if (drafts) {
    used.add(drafts);
    pathToFolder.set(drafts, "drafts");
  }

  const archive = findMailboxBySpecialUse(list, "\\Archive", ARCHIVE_FALLBACK_NAMES, used);
  if (archive) {
    used.add(archive);
    pathToFolder.set(archive, "archive");
  }

  const spam = findMailboxBySpecialUse(list, "\\Junk", SPAM_FALLBACK_NAMES, used);
  if (spam) {
    used.add(spam);
    pathToFolder.set(spam, "spam");
  }

  const trash = findMailboxBySpecialUse(list, "\\Trash", TRASH_FALLBACK_NAMES, used);
  if (trash) {
    used.add(trash);
    pathToFolder.set(trash, "trash");
  }

  return { sent, drafts, archive, spam, trash, pathToFolder };
}

export async function listImapMailboxes(config: ImapConfig): Promise<RemoteMailboxInfo[]> {
  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    let mailboxes: ListResponse[];
    try {
      mailboxes = await client.list({ statusQuery: { messages: true, unseen: true } });
    } catch {
      mailboxes = await client.list();
    }

    const resolved = resolveSystemMailboxes(mailboxes);
    const items: RemoteMailboxInfo[] = mailboxes.map((m) => {
      const mapped =
        m.path.toUpperCase() === "INBOX" ? "inbox" : resolved.pathToFolder.get(m.path);
      return {
        path: m.path,
        name: m.name || m.path,
        delimiter: m.delimiter || undefined,
        specialUse: m.specialUse || undefined,
        selectable: isMailboxSelectable(m),
        mappedSystemFolder: mapped,
        messages:
          typeof m.status?.messages === "number" && Number.isFinite(m.status.messages)
            ? Math.max(0, Math.floor(m.status.messages))
            : undefined,
        unseen:
          typeof m.status?.unseen === "number" && Number.isFinite(m.status.unseen)
            ? Math.max(0, Math.floor(m.status.unseen))
            : undefined,
      };
    });

    items.sort((a, b) => {
      if (a.path.toUpperCase() === "INBOX") return -1;
      if (b.path.toUpperCase() === "INBOX") return 1;
      return a.path.localeCompare(b.path, undefined, { sensitivity: "base" });
    });

    return items;
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function testImapConnection(config: ImapConfig): Promise<void> {
  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    lock.release();
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function syncImapAccount(
  accountId: string,
  config: ImapConfig,
  knownUidsByMailbox: Map<string, Set<string>>,
  limits: {
    inbox?: number;
    sent?: number;
    drafts?: number;
    archive?: number;
    spam?: number;
    trash?: number;
    custom?: number;
  } = {},
  subscribedMailboxes: readonly string[] = [],
): Promise<ImapSyncResult> {
  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();

  const downloaded: ImapSyncedMessage[] = [];
  const flagUpdates: ImapFlagUpdate[] = [];
  const syncedWindows: ImapSyncedWindow[] = [];
  let systemMailboxes: ImapSystemMailboxMap | undefined;

  try {
    const mailboxes = await client.list();
    const resolved = resolveSystemMailboxes(mailboxes);
    systemMailboxes = {
      sent: resolved.sent,
      drafts: resolved.drafts,
      archive: resolved.archive,
      spam: resolved.spam,
      trash: resolved.trash,
    };
    const seenPaths = new Set<string>(["INBOX"]);

    const targets: Array<{ path: string; folder: StoredFolder; max: number }> = [
      { path: "INBOX", folder: "inbox", max: limits.inbox ?? 50 },
    ];
    if (resolved.sent) {
      seenPaths.add(resolved.sent);
      targets.push({ path: resolved.sent, folder: "sent", max: limits.sent ?? 25 });
    }
    if (resolved.drafts) {
      seenPaths.add(resolved.drafts);
      targets.push({ path: resolved.drafts, folder: "drafts", max: limits.drafts ?? 25 });
    }
    if (resolved.archive) {
      seenPaths.add(resolved.archive);
      targets.push({ path: resolved.archive, folder: "archive", max: limits.archive ?? 25 });
    }
    if (resolved.spam) {
      seenPaths.add(resolved.spam);
      targets.push({ path: resolved.spam, folder: "spam", max: limits.spam ?? 20 });
    }
    if (resolved.trash) {
      seenPaths.add(resolved.trash);
      targets.push({ path: resolved.trash, folder: "trash", max: limits.trash ?? 20 });
    }

    const selectableByPath = new Map<string, ListResponse>();
    for (const m of mailboxes) {
      if (isMailboxSelectable(m)) {
        selectableByPath.set(m.path, m);
      }
    }

    for (const rawPath of subscribedMailboxes) {
      const subPath = rawPath.trim();
      if (!subPath || subPath.toUpperCase() === "INBOX" || seenPaths.has(subPath)) {
        continue;
      }
      if (!selectableByPath.has(subPath)) {
        continue;
      }
      seenPaths.add(subPath);
      targets.push({ path: subPath, folder: "custom", max: limits.custom ?? 25 });
    }

    for (const target of targets) {
      let lock;
      try {
        lock = await client.getMailboxLock(target.path);
      } catch {
        continue;
      }

      try {
        const mailboxInfo = client.mailbox;
        if (!mailboxInfo || typeof mailboxInfo === "boolean") continue;
        const exists = mailboxInfo.exists;
        if (!exists || exists <= 0) {
          syncedWindows.push({
            remoteMailbox: target.path,
            folder: target.folder,
            minUid: null,
            presentUids: [],
          });
          continue;
        }

        const startSeq = Math.max(1, exists - target.max + 1);
        const range = `${startSeq}:${exists}`;
        const knownSet = knownUidsByMailbox.get(target.path) ?? new Set<string>();
        const toDownloadUids: number[] = [];
        const mailboxDownloaded: ImapSyncedMessage[] = [];
        const presentUids: string[] = [];
        let minSeenUid: number | null = null;

        // Fast pass: fetch UID, flags, envelope, size
        for await (const msg of client.fetch(range, {
          uid: true,
          flags: true,
          envelope: true,
          size: true,
        })) {
          const uidStr = String(msg.uid);
          presentUids.push(uidStr);
          if (minSeenUid === null || msg.uid < minSeenUid) {
            minSeenUid = msg.uid;
          }

          const flags = msg.flags ?? new Set<string>();
          const read = target.folder === "drafts" ? true : flags.has("\\Seen");
          const starred = flags.has("\\Flagged");
          const size =
            typeof msg.size === "number" && Number.isFinite(msg.size) && msg.size >= 0
              ? Math.floor(msg.size)
              : undefined;

          if (knownSet.has(uidStr)) {
            flagUpdates.push({
              remoteMailbox: target.path,
              remoteUid: uidStr,
              read,
              starred,
              size,
              replyTo: extractEnvelopeReplyTo(msg.envelope),
            });
            continue;
          }

          if ((msg.size ?? 0) <= MAX_INLINE_DOWNLOAD_BYTES) {
            toDownloadUids.push(msg.uid);
          } else {
            // Very large email: store envelope summary now, fetch full body on demand.
            const env = msg.envelope;
            const fromAddr = env?.from?.[0];
            mailboxDownloaded.push({
              summary: {
                id: `imap:${target.path}:${uidStr}`,
                accountId,
                folder: target.folder,
                remoteUid: uidStr,
                remoteMailbox: target.path,
                messageId: env?.messageId?.trim() || undefined,
                subject: env?.subject?.trim() || "",
                from: {
                  name: fromAddr?.name?.trim() || undefined,
                  address: fromAddr?.address?.trim() || "unknown@unknown",
                },
                replyTo: extractEnvelopeReplyTo(env),
                to: (env?.to ?? [])
                  .filter((a) => Boolean(a.address))
                  .map((a) => ({
                    name: a.name?.trim() || undefined,
                    address: a.address!.trim(),
                  })),
                cc: (env?.cc ?? [])
                  .filter((a) => Boolean(a.address))
                  .map((a) => ({
                    name: a.name?.trim() || undefined,
                    address: a.address!.trim(),
                  })),
                date: safeIsoDate(env?.date),
                snippet: "",
                read,
                starred,
                hasAttachments: true,
                attachmentCount: 0,
                size,
              },
            });
          }
        }

        if (startSeq === 1 || presentUids.length > 0) {
          syncedWindows.push({
            remoteMailbox: target.path,
            folder: target.folder,
            minUid: startSeq === 1 ? null : minSeenUid,
            presentUids,
          });
        }

        // Download full source for unseen UIDs (newest first)
        if (toDownloadUids.length > 0) {
          toDownloadUids.sort((a, b) => b - a);
          const uidSeq = toDownloadUids.join(",");
          for await (const msg of client.fetch(
            uidSeq,
            { uid: true, flags: true, source: true },
            { uid: true },
          )) {
            if (!msg.source) continue;
            const uidStr = String(msg.uid);
            const flags = msg.flags ?? new Set<string>();
            const parsed = await parseRawEmail(msg.source);
            const nonInlineAttachments = parsed.attachments.filter((a) => !a.meta.inline);

            mailboxDownloaded.push({
              summary: {
                id: `imap:${target.path}:${uidStr}`,
                accountId,
                folder: target.folder,
                remoteUid: uidStr,
                remoteMailbox: target.path,
                messageId: parsed.messageId,
                subject: parsed.subject,
                from: parsed.from,
                replyTo: parsed.replyTo.length > 0 ? parsed.replyTo : undefined,
                to: parsed.to,
                cc: parsed.cc.length > 0 ? parsed.cc : undefined,
                date: parsed.date,
                snippet: parsed.snippet,
                read: target.folder === "drafts" ? true : flags.has("\\Seen"),
                starred: flags.has("\\Flagged"),
                hasAttachments: nonInlineAttachments.length > 0,
                attachmentCount: nonInlineAttachments.length,
                size: msg.source.length,
              },
              parsed,
              raw: msg.source,
            });
          }
        }

        // Guarantee newest-first order (descending UID) within each mailbox even if
        // the IMAP server yields FETCH responses in ascending order.
        mailboxDownloaded.sort((a, b) => {
          const uidA = Number.parseInt(a.summary.remoteUid ?? "0", 10) || 0;
          const uidB = Number.parseInt(b.summary.remoteUid ?? "0", 10) || 0;
          return uidB - uidA;
        });
        downloaded.push(...mailboxDownloaded);
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => client.close());
  }

  return { downloaded, flagUpdates, syncedWindows, systemMailboxes };
}

export async function fetchImapRawMessage(
  config: ImapConfig,
  mailbox: string,
  uid: string,
): Promise<Buffer | null> {
  const numericUid = parsePositiveUid(uid);
  if (numericUid === null) return null;

  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      const msg = await client.fetchOne(String(numericUid), { source: true }, { uid: true });
      if (msg && typeof msg !== "boolean" && msg.source) {
        return msg.source;
      }
      return null;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function updateImapFlagsBatch(
  config: ImapConfig,
  mailbox: string,
  uids: readonly string[],
  patch: { read?: boolean; starred?: boolean },
): Promise<void> {
  if (patch.read === undefined && patch.starred === undefined) return;
  const numericUids: number[] = [];
  for (const uid of uids) {
    const parsed = parsePositiveUid(uid);
    if (parsed !== null) {
      numericUids.push(parsed);
    }
  }
  if (numericUids.length === 0) return;

  const uidRange = formatUidRange(numericUids);
  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      if (patch.read === true) {
        await client.messageFlagsAdd(uidRange, ["\\Seen"], { uid: true });
      } else if (patch.read === false) {
        await client.messageFlagsRemove(uidRange, ["\\Seen"], { uid: true });
      }
      if (patch.starred === true) {
        await client.messageFlagsAdd(uidRange, ["\\Flagged"], { uid: true });
      } else if (patch.starred === false) {
        await client.messageFlagsRemove(uidRange, ["\\Flagged"], { uid: true });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function updateImapFlags(
  config: ImapConfig,
  mailbox: string,
  uid: string,
  patch: { read?: boolean; starred?: boolean },
): Promise<void> {
  await updateImapFlagsBatch(config, mailbox, [uid], patch);
}

function resolveMoveTargetFromList(
  list: ListResponse[],
  target: "archive" | "spam" | "trash",
): string | null {
  const resolved = resolveSystemMailboxes(list);
  if (target === "archive") return resolved.archive;
  if (target === "spam") return resolved.spam;
  return resolved.trash;
}

export async function moveImapMessagesBatch(
  config: ImapConfig,
  fromMailbox: string,
  uids: readonly string[],
  target: ImapMoveTarget,
  options?: { cachedTargetPath?: string },
): Promise<ImapBatchMoveResult | null> {
  const numericUids: number[] = [];
  for (const uid of uids) {
    const parsed = parsePositiveUid(uid);
    if (parsed !== null) {
      numericUids.push(parsed);
    }
  }
  if (numericUids.length === 0) return null;

  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    let targetPath: string | null = null;
    let usedCachedTarget = false;
    if (typeof target === "object") {
      targetPath = target.mailbox.trim() || null;
    } else if (target === "inbox") {
      targetPath = "INBOX";
    } else if (options?.cachedTargetPath?.trim()) {
      targetPath = options.cachedTargetPath.trim();
      usedCachedTarget = true;
    } else {
      const mailboxes = await client.list();
      targetPath = resolveMoveTargetFromList(mailboxes, target);
    }

    if (!targetPath) {
      if (target === "archive" || target === "spam") {
        throw new Error(`Remote ${target} mailbox is not available on this IMAP server`);
      }
      return null;
    }
    if (
      targetPath === fromMailbox ||
      (targetPath.toUpperCase() === "INBOX" && fromMailbox.toUpperCase() === "INBOX")
    ) {
      const uidMap = new Map<string, string>();
      for (const numUid of numericUids) {
        uidMap.set(String(numUid), String(numUid));
      }
      return { mailbox: fromMailbox, uidMap };
    }

    const uidRange = formatUidRange(numericUids);
    const executeMove = async (destPath: string) => {
      const lock = await client.getMailboxLock(fromMailbox);
      try {
        return await client.messageMove(uidRange, destPath, { uid: true });
      } finally {
        lock.release();
      }
    };

    let result: Awaited<ReturnType<typeof executeMove>> | false = false;
    try {
      result = await executeMove(targetPath);
    } catch (err) {
      if (usedCachedTarget && typeof target === "string" && target !== "inbox") {
        const mailboxes = await client.list();
        const freshPath = resolveMoveTargetFromList(mailboxes, target);
        if (!freshPath) {
          if (target === "archive" || target === "spam") {
            throw new Error(`Remote ${target} mailbox is not available on this IMAP server`);
          }
          return null;
        }
        if (freshPath !== targetPath) {
          targetPath = freshPath;
          if (
            targetPath === fromMailbox ||
            (targetPath.toUpperCase() === "INBOX" && fromMailbox.toUpperCase() === "INBOX")
          ) {
            const uidMap = new Map<string, string>();
            for (const numUid of numericUids) {
              uidMap.set(String(numUid), String(numUid));
            }
            return { mailbox: fromMailbox, uidMap };
          }
          result = await executeMove(targetPath);
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    if (!result && usedCachedTarget && typeof target === "string" && target !== "inbox") {
      const mailboxes = await client.list();
      const freshPath = resolveMoveTargetFromList(mailboxes, target);
      if (freshPath && freshPath !== targetPath) {
        targetPath = freshPath;
        result = await executeMove(targetPath);
      }
    }

    if (!result) {
      if (target !== "trash") {
        throw new Error(`Failed to move message to "${targetPath}" on IMAP server`);
      }
      return null;
    }

    const uidMap = new Map<string, string>();
    if (result.uidMap instanceof Map) {
      for (const numUid of numericUids) {
        const mapped = result.uidMap.get(numUid);
        if (typeof mapped === "number" && Number.isSafeInteger(mapped) && mapped > 0) {
          uidMap.set(String(numUid), String(mapped));
        }
      }
      if (uidMap.size === 0 && numericUids.length === 1 && result.uidMap.size === 1) {
        const onlyValue = result.uidMap.values().next().value;
        if (typeof onlyValue === "number" && Number.isSafeInteger(onlyValue) && onlyValue > 0) {
          uidMap.set(String(numericUids[0]), String(onlyValue));
        }
      }
    }

    return { mailbox: targetPath, uidMap };
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function moveImapMessage(
  config: ImapConfig,
  fromMailbox: string,
  uid: string,
  target: ImapMoveTarget,
  options?: { cachedTargetPath?: string },
): Promise<ImapMoveResult | null> {
  const numericUid = parsePositiveUid(uid);
  if (numericUid === null) return null;
  const res = await moveImapMessagesBatch(config, fromMailbox, [String(numericUid)], target, options);
  if (!res) return null;
  const newUid = res.uidMap.get(String(numericUid));
  return newUid !== undefined ? { mailbox: res.mailbox, newUid } : { mailbox: res.mailbox };
}

export async function deleteImapMessagesBatch(
  config: ImapConfig,
  mailbox: string,
  uids: readonly string[],
): Promise<void> {
  const numericUids: number[] = [];
  for (const uid of uids) {
    const parsed = parsePositiveUid(uid);
    if (parsed !== null) {
      numericUids.push(parsed);
    }
  }
  if (numericUids.length === 0) return;

  const uidRange = formatUidRange(numericUids);

  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      const deleted = await client.messageDelete(uidRange, { uid: true });
      if (!deleted) {
        throw new Error(`Failed to delete IMAP messages (${uidRange}) from "${mailbox}"`);
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function deleteImapMessagePermanently(
  config: ImapConfig,
  mailbox: string,
  uid: string,
): Promise<void> {
  await deleteImapMessagesBatch(config, mailbox, [uid]);
}

async function emptyImapSpecialMailbox(
  config: ImapConfig,
  folder: "trash" | "spam",
  options?: { cachedTargetPath?: string },
): Promise<ImapEmptyTrashResult> {
  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    const cached = options?.cachedTargetPath?.trim();
    let targetPath: string | null = null;
    let usedCachedTarget = false;
    if (cached && cached.toUpperCase() !== "INBOX") {
      targetPath = cached;
      usedCachedTarget = true;
    } else {
      const mailboxes = await client.list();
      const resolved = resolveSystemMailboxes(mailboxes);
      targetPath = folder === "trash" ? resolved.trash : resolved.spam;
    }

    if (!targetPath || targetPath.toUpperCase() === "INBOX") {
      return { mailbox: null, deletedCount: 0 };
    }

    const emptyPath = async (path: string): Promise<ImapEmptyTrashResult> => {
      const lock = await client.getMailboxLock(path);
      try {
        const mailboxInfo = client.mailbox;
        const exists =
          mailboxInfo && typeof mailboxInfo !== "boolean" && typeof mailboxInfo.exists === "number"
            ? mailboxInfo.exists
            : 0;
        if (exists <= 0) {
          return { mailbox: path, deletedCount: 0 };
        }

        const deleted = await client.messageDelete("1:*");
        if (!deleted) {
          throw new Error(`Failed to empty IMAP ${folder} mailbox "${path}"`);
        }

        return { mailbox: path, deletedCount: exists };
      } finally {
        lock.release();
      }
    };

    try {
      return await emptyPath(targetPath);
    } catch (err) {
      if (!usedCachedTarget) throw err;
      const mailboxes = await client.list();
      const resolved = resolveSystemMailboxes(mailboxes);
      const freshPath = folder === "trash" ? resolved.trash : resolved.spam;
      if (!freshPath || freshPath.toUpperCase() === "INBOX") {
        return { mailbox: null, deletedCount: 0 };
      }
      if (freshPath === targetPath) {
        throw err;
      }
      return await emptyPath(freshPath);
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

export async function emptyImapTrashMailbox(
  config: ImapConfig,
  options?: { cachedTargetPath?: string },
): Promise<ImapEmptyTrashResult> {
  return emptyImapSpecialMailbox(config, "trash", options);
}

export async function emptyImapSpamMailbox(
  config: ImapConfig,
  options?: { cachedTargetPath?: string },
): Promise<ImapEmptyTrashResult> {
  return emptyImapSpecialMailbox(config, "spam", options);
}

export async function appendImapDraft(
  config: ImapConfig,
  raw: Buffer,
  options?: {
    replace?: { mailbox: string; uid: string };
    date?: Date;
    starred?: boolean;
  },
): Promise<ImapAppendDraftResult | null> {
  const client = createImapClient(config);
  client.on("error", () => {});
  await client.connect();
  try {
    const mailboxes = await client.list();
    const resolved = resolveSystemMailboxes(mailboxes);
    const targetPath = resolved.drafts;
    if (!targetPath || targetPath.toUpperCase() === "INBOX") {
      return null;
    }

    const flags = options?.starred
      ? ["\\Draft", "\\Seen", "\\Flagged"]
      : ["\\Draft", "\\Seen"];

    let appendedUid: string | undefined;
    let replacedDeleted: boolean | undefined;
    const replaceMailbox = options?.replace?.mailbox;
    const replaceNumericUid = options?.replace ? parsePositiveUid(options.replace.uid) : null;

    const lock = await client.getMailboxLock(targetPath);
    try {
      const appendRes = await client.append(targetPath, raw, flags, options?.date);
      if (!appendRes) {
        throw new Error(`Failed to save draft to "${targetPath}" on IMAP server`);
      }
      if (
        typeof appendRes.uid === "number" &&
        Number.isSafeInteger(appendRes.uid) &&
        appendRes.uid > 0
      ) {
        appendedUid = String(appendRes.uid);
      }

      if (
        replaceMailbox === targetPath &&
        replaceNumericUid !== null &&
        String(replaceNumericUid) !== appendedUid
      ) {
        try {
          const deleted = await client.messageDelete(String(replaceNumericUid), { uid: true });
          replacedDeleted = Boolean(deleted);
        } catch {
          // Best-effort cleanup of replaced remote draft after the new draft is already stored.
          replacedDeleted = false;
        }
      }
    } finally {
      lock.release();
    }

    if (replaceMailbox && replaceMailbox !== targetPath && replaceNumericUid !== null) {
      try {
        const oldLock = await client.getMailboxLock(replaceMailbox);
        try {
          const deleted = await client.messageDelete(String(replaceNumericUid), { uid: true });
          replacedDeleted = Boolean(deleted);
        } finally {
          oldLock.release();
        }
      } catch {
        // Best-effort cleanup of replaced remote draft after the new draft is already stored.
        replacedDeleted = false;
      }
    }

    const result: ImapAppendDraftResult = { mailbox: targetPath };
    if (appendedUid !== undefined) {
      result.uid = appendedUid;
    }
    if (replacedDeleted !== undefined) {
      result.replacedDeleted = replacedDeleted;
    }
    return result;
  } finally {
    await client.logout().catch(() => client.close());
  }
}
