import type { EmailAddress, ExportFormat, ReceiveProtocol } from "./contracts";

const EMAIL_LOCAL_PART_RE = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;
const EMAIL_DOMAIN_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function splitEmailAddress(raw: string): { localPart: string; domain: string } | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;
  const at = trimmed.indexOf("@");
  if (at < 0 || at !== trimmed.lastIndexOf("@")) return null;
  const localPart = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1).toLowerCase();
  if (!domain) return null;
  return { localPart, domain };
}

export function isValidEmailDomain(domain: string): boolean {
  const trimmed = domain.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return false;
  return EMAIL_DOMAIN_RE.test(trimmed);
}

export function isValidEmailLocalPart(localPart: string): boolean {
  if (!localPart || localPart.length > 64) return false;
  if (/[\r\n\s]/.test(localPart)) return false;
  if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) {
    return false;
  }
  return EMAIL_LOCAL_PART_RE.test(localPart);
}

export function isValidCustomFromAddress(address: string, allowedDomain: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || trimmed.length > 254) return false;
  const parts = splitEmailAddress(trimmed);
  if (!parts) return false;
  const normalizedAllowed = allowedDomain.trim().toLowerCase();
  if (!normalizedAllowed || parts.domain !== normalizedAllowed) return false;
  return isValidEmailLocalPart(parts.localPart) && isValidEmailDomain(parts.domain);
}

export function normalizeAccountEmailInput(
  raw: string,
  receiveProtocol: ReceiveProtocol,
): string {
  const trimmed = raw.trim();
  if (receiveProtocol === "none") {
    if (!trimmed.includes("@") && isValidEmailDomain(trimmed)) {
      return `@${trimmed.toLowerCase()}`;
    }
    const parts = splitEmailAddress(trimmed);
    if (parts && isValidEmailDomain(parts.domain)) {
      return `${parts.localPart}@${parts.domain}`;
    }
  }
  return trimmed;
}

export function formatAccountDisplayLabel(account: {
  name?: string;
  email: string;
}): string {
  const trimmedName = account.name?.trim();
  if (trimmedName) return trimmedName;
  const trimmedEmail = account.email.trim();
  return trimmedEmail.startsWith("@") ? trimmedEmail.slice(1) : trimmedEmail;
}

export function formatAccountEmailLabel(email: string): string {
  const trimmed = email.trim();
  return trimmed.startsWith("@") ? `*${trimmed}` : trimmed;
}

export function stripMatchingDomainFromPrefix(raw: string, domain: string): string {
  const normalizedDomain = domain.trim().toLowerCase();
  if (!normalizedDomain) return raw;
  const trimmed = raw.trim();
  const parts = splitEmailAddress(trimmed);
  if (parts && parts.domain === normalizedDomain) {
    return parts.localPart;
  }
  return raw;
}

export function resolveComposePrefixForAccount(
  account: { id: string; email: string; allowCustomFromPrefix?: boolean },
  savedPrefixes: Readonly<Record<string, string>>,
): string {
  if (
    account.allowCustomFromPrefix &&
    Object.prototype.hasOwnProperty.call(savedPrefixes, account.id)
  ) {
    return savedPrefixes[account.id];
  }
  return splitEmailAddress(account.email)?.localPart ?? "";
}

export interface SmartReplyFromResult {
  accountId: string;
  fromAddress?: string;
}

export function resolveSmartReplyFrom(
  msg: {
    accountId: string;
    folder: string;
    from: EmailAddress;
    to: readonly EmailAddress[];
    cc?: readonly EmailAddress[];
  },
  accounts: readonly {
    id: string;
    email: string;
    allowCustomFromPrefix?: boolean;
  }[],
): SmartReplyFromResult {
  const owning = accounts.find((a) => a.id === msg.accountId);
  const owningParts = owning ? splitEmailAddress(owning.email) : null;

  const findMatchForAccount = (
    acc: { id: string; email: string; allowCustomFromPrefix?: boolean },
    candidates: readonly EmailAddress[],
  ): string | null => {
    if (!acc.allowCustomFromPrefix) return null;
    const accParts = splitEmailAddress(acc.email);
    if (!accParts || !isValidEmailDomain(accParts.domain)) return null;
    for (const candidate of candidates) {
      const addr = candidate.address.trim();
      if (isValidCustomFromAddress(addr, accParts.domain)) {
        return addr;
      }
    }
    return null;
  };

  // Replying to our own sent message: preserve the custom sender address used when sending it.
  if (msg.folder === "sent") {
    const sentFrom = msg.from.address.trim();
    if (owning && owningParts && isValidCustomFromAddress(sentFrom, owningParts.domain)) {
      return {
        accountId: owning.id,
        fromAddress:
          owning.allowCustomFromPrefix || sentFrom.toLowerCase() === owning.email.toLowerCase()
            ? sentFrom
            : undefined,
      };
    }
    return { accountId: msg.accountId };
  }

  const toCandidates = msg.to ?? [];
  const ccCandidates = msg.cc ?? [];

  // 1. Prefer matching the owning account's own custom-prefix domain (e.g., catch-all inbox).
  if (owning?.allowCustomFromPrefix) {
    const matched =
      findMatchForAccount(owning, toCandidates) ?? findMatchForAccount(owning, ccCandidates);
    if (matched) {
      return { accountId: owning.id, fromAddress: matched };
    }
  }

  // 2. If the message was forwarded into another inbox (e.g., *@mail-1.com -> Gmail),
  // match any configured custom-prefix account whose domain appears in To/Cc,
  // unless the owning account's exact email was directly addressed in To.
  const owningEmailLower = owningParts?.localPart ? owning!.email.trim().toLowerCase() : null;
  const toHasExactOwning = Boolean(
    owningEmailLower &&
      toCandidates.some((c) => c.address.trim().toLowerCase() === owningEmailLower),
  );

  if (!toHasExactOwning) {
    for (const acc of accounts) {
      if (acc.id === msg.accountId || !acc.allowCustomFromPrefix) continue;
      const matched = findMatchForAccount(acc, toCandidates);
      if (matched) {
        return { accountId: acc.id, fromAddress: matched };
      }
    }
    for (const acc of accounts) {
      if (acc.id === msg.accountId || !acc.allowCustomFromPrefix) continue;
      const matched = findMatchForAccount(acc, ccCandidates);
      if (matched) {
        return { accountId: acc.id, fromAddress: matched };
      }
    }
  }

  return { accountId: msg.accountId };
}

export function formatAddressShort(addr: EmailAddress): string {
  const name = addr.name?.trim();
  if (name) return name;
  const email = addr.address.trim();
  if (email.startsWith("@")) return formatAccountEmailLabel(email);
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

export function formatAddressFull(addr: EmailAddress): string {
  const displayAddress = formatAccountEmailLabel(addr.address);
  const name = addr.name?.trim();
  if (
    name &&
    name.toLowerCase() !== addr.address.trim().toLowerCase() &&
    name.toLowerCase() !== displayAddress.toLowerCase()
  ) {
    return `${name} <${displayAddress}>`;
  }
  return displayAddress;
}

export function parseRecipientInput(raw: string): string[] {
  const recipients: string[] = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes && (ch === "," || ch === ";" || ch === "\n" || ch === "\r")) {
      const trimmed = current.trim();
      if (trimmed) recipients.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }

  const trimmed = current.trim();
  if (trimmed) recipients.push(trimmed);
  return recipients;
}

export function getInitials(addr: EmailAddress): string {
  const label = (addr.name?.trim() || addr.address.trim()).replace(/^["'<]+/, "");
  if (!label) return "?";
  // CJK characters: take the first 1 character
  if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(label[0])) {
    return label[0];
  }
  const parts = label.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return label.slice(0, 2).toUpperCase();
}

export function formatShortDate(iso: string, locale: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86_400_000);

  if (diffDays === 0) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  if (diffDays === 1) {
    return locale.toLowerCase().startsWith("zh") ? "昨天" : "Yesterday";
  }

  if (date.getFullYear() === now.getFullYear()) {
    const m = date.getMonth() + 1;
    const d = date.getDate();
    return `${m}/${d}`;
  }

  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

export function formatFullDate(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function makeSnippet(text: string, maxLen = 120): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (maxLen <= 0) return "";
  if (cleaned.length <= maxLen) return cleaned;
  let end = maxLen - 1;
  if (end > 0) {
    const lastCode = cleaned.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return `${cleaned.slice(0, end)}…`;
}

export function buildReplySubject(subject: string): string {
  const trimmed = subject.trim();
  if (/^(re|回复)\s*[:：]/i.test(trimmed)) return trimmed;
  return `Re: ${trimmed}`;
}

export function resolveReplyRecipients(
  msg: {
    folder: string;
    from: EmailAddress;
    replyTo?: EmailAddress[];
    to: EmailAddress[];
    cc?: EmailAddress[];
  },
  options: { selfAddress?: string; selfAddresses?: readonly string[]; all: boolean },
): { to: string[]; cc: string[] } {
  const selfSet = new Set<string>();
  const addSelf = (addr?: string) => {
    const normalized = addr?.trim().toLowerCase();
    if (normalized) selfSet.add(normalized);
  };
  addSelf(options.selfAddress);
  for (const addr of options.selfAddresses ?? []) {
    addSelf(addr);
  }

  const isFromSelf =
    msg.folder === "sent" || selfSet.has(msg.from.address.trim().toLowerCase());
  const replyTargets =
    msg.replyTo && msg.replyTo.length > 0
      ? msg.replyTo.map((r) => r.address)
      : [msg.from.address];
  const rawTo =
    isFromSelf && msg.to.length > 0
      ? msg.to.map((r) => r.address)
      : replyTargets;

  const toSeen = new Set<string>();
  const to: string[] = [];
  for (const addr of rawTo) {
    const trimmed = addr.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (!toSeen.has(lower)) {
      toSeen.add(lower);
      to.push(trimmed);
    }
  }

  const cc: string[] = [];
  if (options.all) {
    const seen = new Set<string>(toSeen);
    for (const selfAddr of selfSet) {
      seen.add(selfAddr);
    }
    for (const recipient of [...msg.to, ...(msg.cc ?? [])]) {
      const trimmed = recipient.address.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        cc.push(trimmed);
      }
    }
  }

  return { to, cc };
}

export function buildForwardSubject(subject: string): string {
  const trimmed = subject.trim();
  if (/^(fwd|fw|转发)\s*[:：]/i.test(trimmed)) return trimmed;
  return `Fwd: ${trimmed}`;
}

export function buildQuotedBody(
  originalText: string,
  sender: EmailAddress,
  dateIso: string,
  locale: string,
): string {
  const header = `${formatFullDate(dateIso, locale)} — ${formatAddressFull(sender)}:`;
  const quoted = originalText
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  return `\n\n${header}\n${quoted}`;
}

export function avatarColorForAddress(address: string): string {
  const palette = [
    "#2563EB",
    "#0891B2",
    "#059669",
    "#D97706",
    "#DC2626",
    "#7C3AED",
    "#DB2777",
    "#4F46E5",
  ];
  let hash = 0;
  for (let i = 0; i < address.length; i++) {
    hash = (hash * 31 + address.charCodeAt(i)) | 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

function sanitizeExportStem(subject: string, dateIso?: string): string {
  const cleaned = subject
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();

  let stem = cleaned;
  const maxStemLen = 80;
  if (stem.length > maxStemLen) {
    let end = maxStemLen;
    const lastCode = stem.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
    stem = stem.slice(0, end).replace(/[\s.]+$/g, "");
  }

  if (!stem || stem === "." || stem === "..") {
    const parsedDate = dateIso ? new Date(dateIso) : null;
    if (parsedDate && !Number.isNaN(parsedDate.getTime())) {
      const y = parsedDate.getFullYear();
      const m = String(parsedDate.getMonth() + 1).padStart(2, "0");
      const d = String(parsedDate.getDate()).padStart(2, "0");
      stem = `email-${y}${m}${d}`;
    } else {
      stem = "email";
    }
  }

  return stem;
}

export function buildPrintDocumentTitle(subject: string, dateIso?: string): string {
  return sanitizeExportStem(subject, dateIso);
}

export function buildExportFilename(
  subject: string,
  dateIso: string | undefined,
  format: ExportFormat = "eml",
): string {
  return `${sanitizeExportStem(subject, dateIso)}.${format}`;
}
