import type { EmailAddress, ExportFormat } from "./contracts";

export function formatAddressShort(addr: EmailAddress): string {
  const name = addr.name?.trim();
  if (name) return name;
  const email = addr.address.trim();
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

export function formatAddressFull(addr: EmailAddress): string {
  const name = addr.name?.trim();
  if (name && name.toLowerCase() !== addr.address.trim().toLowerCase()) {
    return `${name} <${addr.address}>`;
  }
  return addr.address;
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
  options: { selfAddress?: string; all: boolean },
): { to: string[]; cc: string[] } {
  const selfAddr = options.selfAddress?.trim().toLowerCase() || undefined;
  const isFromSelf =
    msg.folder === "sent" ||
    (Boolean(selfAddr) && msg.from.address.toLowerCase() === selfAddr);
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
    if (selfAddr) {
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

export function buildExportFilename(
  subject: string,
  dateIso: string | undefined,
  format: ExportFormat,
): string {
  const ext = format === "pdf" ? ".pdf" : ".eml";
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

  return `${stem}${ext}`;
}
