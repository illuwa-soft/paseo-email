export type ReceiveProtocol = "imap" | "pop3" | "none";
export type IncomingReceiveProtocol = "imap" | "pop3";
export type SecurityMode = "tls" | "starttls" | "none";

export interface ProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly color: string;
  readonly domains: readonly string[];
  readonly defaultProtocol: IncomingReceiveProtocol;
  readonly imap: {
    readonly host: string;
    readonly port: number;
    readonly security: SecurityMode;
  };
  readonly pop3?: {
    readonly host: string;
    readonly port: number;
    readonly security: SecurityMode;
  };
  readonly smtp: {
    readonly host: string;
    readonly port: number;
    readonly security: SecurityMode;
  };
  readonly needsAppPassword?: boolean;
  readonly imapIdRequired?: boolean;
}

export const ACCOUNT_COLORS = [
  "#2563EB",
  "#0EA5E9",
  "#10B981",
  "#F59E0B",
  "#EC4899",
  "#8B5CF6",
  "#EF4444",
  "#14B8A6",
] as const;

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "qq",
    name: "QQ 邮箱",
    shortName: "QQ",
    color: "#2563EB",
    domains: ["qq.com", "foxmail.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.qq.com", port: 993, security: "tls" },
    pop3: { host: "pop.qq.com", port: 995, security: "tls" },
    smtp: { host: "smtp.qq.com", port: 465, security: "tls" },
    needsAppPassword: true,
  },
  {
    id: "163",
    name: "163 邮箱",
    shortName: "163",
    color: "#DC2626",
    domains: ["163.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.163.com", port: 993, security: "tls" },
    pop3: { host: "pop.163.com", port: 995, security: "tls" },
    smtp: { host: "smtp.163.com", port: 465, security: "tls" },
    needsAppPassword: true,
    imapIdRequired: true,
  },
  {
    id: "126",
    name: "126 邮箱",
    shortName: "126",
    color: "#059669",
    domains: ["126.com", "yeah.net"],
    defaultProtocol: "imap",
    imap: { host: "imap.126.com", port: 993, security: "tls" },
    pop3: { host: "pop.126.com", port: 995, security: "tls" },
    smtp: { host: "smtp.126.com", port: 465, security: "tls" },
    needsAppPassword: true,
    imapIdRequired: true,
  },
  {
    id: "gmail",
    name: "Gmail",
    shortName: "Gmail",
    color: "#EA4335",
    domains: ["gmail.com", "googlemail.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.gmail.com", port: 993, security: "tls" },
    pop3: { host: "pop.gmail.com", port: 995, security: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, security: "tls" },
    needsAppPassword: true,
  },
  {
    id: "outlook",
    name: "Outlook",
    shortName: "Outlook",
    color: "#0284C7",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
    defaultProtocol: "imap",
    imap: { host: "outlook.office365.com", port: 993, security: "tls" },
    pop3: { host: "outlook.office365.com", port: 995, security: "tls" },
    smtp: { host: "smtp.office365.com", port: 587, security: "starttls" },
    needsAppPassword: true,
  },
  {
    id: "icloud",
    name: "iCloud",
    shortName: "iCloud",
    color: "#3B82F6",
    domains: ["icloud.com", "me.com", "mac.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.mail.me.com", port: 993, security: "tls" },
    smtp: { host: "smtp.mail.me.com", port: 587, security: "starttls" },
    needsAppPassword: true,
  },
  {
    id: "aliyun",
    name: "阿里邮箱",
    shortName: "Aliyun",
    color: "#F97316",
    domains: ["aliyun.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.aliyun.com", port: 993, security: "tls" },
    pop3: { host: "pop3.aliyun.com", port: 995, security: "tls" },
    smtp: { host: "smtp.aliyun.com", port: 465, security: "tls" },
  },
  {
    id: "exmail",
    name: "腾讯企业邮",
    shortName: "Exmail",
    color: "#0EA5E9",
    domains: ["exmail.qq.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.exmail.qq.com", port: 993, security: "tls" },
    pop3: { host: "pop.exmail.qq.com", port: 995, security: "tls" },
    smtp: { host: "smtp.exmail.qq.com", port: 465, security: "tls" },
    needsAppPassword: true,
  },
  {
    id: "sina",
    name: "新浪邮箱",
    shortName: "Sina",
    color: "#E11D48",
    domains: ["sina.com", "sina.cn"],
    defaultProtocol: "imap",
    imap: { host: "imap.sina.com", port: 993, security: "tls" },
    pop3: { host: "pop.sina.com", port: 995, security: "tls" },
    smtp: { host: "smtp.sina.com", port: 465, security: "tls" },
    needsAppPassword: true,
  },
  {
    id: "fastmail",
    name: "Fastmail",
    shortName: "Fastmail",
    color: "#6366F1",
    domains: ["fastmail.com", "fastmail.fm"],
    defaultProtocol: "imap",
    imap: { host: "imap.fastmail.com", port: 993, security: "tls" },
    pop3: { host: "pop.fastmail.com", port: 995, security: "tls" },
    smtp: { host: "smtp.fastmail.com", port: 465, security: "tls" },
    needsAppPassword: true,
  },
  {
    id: "yahoo",
    name: "Yahoo",
    shortName: "Yahoo",
    color: "#7C3AED",
    domains: ["yahoo.com"],
    defaultProtocol: "imap",
    imap: { host: "imap.mail.yahoo.com", port: 993, security: "tls" },
    pop3: { host: "pop.mail.yahoo.com", port: 995, security: "tls" },
    smtp: { host: "smtp.mail.yahoo.com", port: 465, security: "tls" },
    needsAppPassword: true,
  },
];

export interface ResolvedServerConfig {
  presetId: string;
  receiveProtocol: ReceiveProtocol;
  receiveHost: string;
  receivePort: number;
  receiveSecurity: SecurityMode;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: SecurityMode;
  needsAppPassword: boolean;
  color: string;
}

export function findPresetById(id: string | undefined | null): ProviderPreset | undefined {
  if (!id) return undefined;
  return PROVIDER_PRESETS.find((p) => p.id === id);
}

export function extractEmailDomain(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at < 0) {
    return trimmed.includes(".") && !/\s/.test(trimmed) ? trimmed : "";
  }
  if (at === trimmed.length - 1) return "";
  return trimmed.slice(at + 1);
}

export function resolveConfigFromPreset(
  preset: ProviderPreset,
  protocol: ReceiveProtocol = preset.defaultProtocol,
  domain?: string,
): ResolvedServerConfig {
  const effectiveRequested: IncomingReceiveProtocol =
    protocol === "none" ? preset.defaultProtocol : protocol;
  // Handle yeah.net which shares the 126 preset family but has its own hostnames.
  if (preset.id === "126" && domain?.trim().toLowerCase() === "yeah.net") {
    const usePop = effectiveRequested === "pop3";
    return {
      presetId: preset.id,
      receiveProtocol: effectiveRequested,
      receiveHost: usePop ? "pop.yeah.net" : "imap.yeah.net",
      receivePort: usePop ? 995 : 993,
      receiveSecurity: "tls",
      smtpHost: "smtp.yeah.net",
      smtpPort: 465,
      smtpSecurity: "tls",
      needsAppPassword: true,
      color: preset.color,
    };
  }

  const receive = effectiveRequested === "pop3" && preset.pop3 ? preset.pop3 : preset.imap;
  const effectiveProtocol: IncomingReceiveProtocol =
    effectiveRequested === "pop3" && preset.pop3 ? "pop3" : "imap";

  return {
    presetId: preset.id,
    receiveProtocol: effectiveProtocol,
    receiveHost: receive.host,
    receivePort: receive.port,
    receiveSecurity: receive.security,
    smtpHost: preset.smtp.host,
    smtpPort: preset.smtp.port,
    smtpSecurity: preset.smtp.security,
    needsAppPassword: Boolean(preset.needsAppPassword),
    color: preset.color,
  };
}

export function detectConfigForEmail(
  email: string,
  preferredProtocol: ReceiveProtocol = "imap",
): ResolvedServerConfig | null {
  const domain = extractEmailDomain(email);
  if (!domain) return null;

  for (const preset of PROVIDER_PRESETS) {
    if (preset.domains.includes(domain)) {
      return resolveConfigFromPreset(preset, preferredProtocol, domain);
    }
  }

  return null;
}

export function guessCustomConfigForEmail(
  email: string,
  protocol: ReceiveProtocol = "imap",
): ResolvedServerConfig {
  const domain = extractEmailDomain(email);
  if (protocol === "none") {
    return {
      presetId: "custom",
      receiveProtocol: "none",
      receiveHost: "",
      receivePort: 0,
      receiveSecurity: "none",
      smtpHost: domain ? `smtp.${domain}` : "",
      smtpPort: 465,
      smtpSecurity: "tls",
      needsAppPassword: false,
      color: ACCOUNT_COLORS[0],
    };
  }
  const receivePrefix = protocol === "pop3" ? "pop" : "imap";
  return {
    presetId: "custom",
    receiveProtocol: protocol,
    receiveHost: domain ? `${receivePrefix}.${domain}` : "",
    receivePort: protocol === "pop3" ? 995 : 993,
    receiveSecurity: "tls",
    smtpHost: domain ? `smtp.${domain}` : "",
    smtpPort: 465,
    smtpSecurity: "tls",
    needsAppPassword: false,
    color: ACCOUNT_COLORS[0],
  };
}

export function defaultPortFor(protocol: ReceiveProtocol | "smtp", security: SecurityMode): number {
  if (protocol === "none") {
    return 0;
  }
  if (protocol === "imap") {
    return security === "tls" ? 993 : 143;
  }
  if (protocol === "pop3") {
    return security === "tls" ? 995 : 110;
  }
  return security === "tls" ? 465 : security === "starttls" ? 587 : 25;
}

export type FriendlyErrorCode =
  | "auth_failed"
  | "app_password_required"
  | "unsafe_login"
  | "connection_refused"
  | "timeout"
  | "dns_not_found"
  | "tls_error"
  | "sender_rejected"
  | "unknown";

export function classifyMailError(raw: string, presetId?: string): FriendlyErrorCode {
  const lower = raw.toLowerCase();
  if (lower.includes("unsafe login")) return "unsafe_login";
  if (
    lower.includes("sender address rejected") ||
    lower.includes("mail from must equal") ||
    lower.includes("not owned by user") ||
    lower.includes("not allowed to send") ||
    lower.includes("sender is not allowed") ||
    lower.includes("sendasdenied") ||
    lower.includes("domain is not verified") ||
    ((lower.includes("553 ") || lower.includes("550 ")) &&
      (lower.includes("sender") || lower.includes("mail from") || lower.includes("from address")))
  ) {
    return "sender_rejected";
  }
  if (
    lower.includes("application-specific password") ||
    lower.includes("app password") ||
    lower.includes("授权码") ||
    lower.includes("invalid login") ||
    lower.includes("authenticationfailed") ||
    lower.includes("authentication failed") ||
    (lower.includes("auth") && lower.includes("fail")) ||
    lower.includes("535 ") ||
    (lower.includes("err") && lower.includes("pass"))
  ) {
    const preset = findPresetById(presetId);
    return preset?.needsAppPassword ? "app_password_required" : "auth_failed";
  }
  if (lower.includes("enotfound") || lower.includes("eai_again")) return "dns_not_found";
  if (lower.includes("econnrefused")) return "connection_refused";
  if (lower.includes("etimedout") || lower.includes("timeout") || lower.includes("timed out")) {
    return "timeout";
  }
  if (
    lower.includes("wrong version number") ||
    lower.includes("tls") ||
    lower.includes("ssl") ||
    lower.includes("certificate")
  ) {
    return "tls_error";
  }
  return "unknown";
}
