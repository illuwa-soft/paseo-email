import { findPresetById, type ReceiveProtocol } from "../shared/presets";

const PUBLIC_PROVIDER_IDS = [
  "qq",
  "163",
  "126",
  "gmail",
  "outlook",
  "icloud",
  "sina",
  "yahoo",
] as const;

const PUBLIC_PROVIDER_SMTP_HOSTS = new Set<string>([
  ...PUBLIC_PROVIDER_IDS.map((id) => findPresetById(id)?.smtp.host.toLowerCase()).filter(
    (host): host is string => Boolean(host),
  ),
  "smtp.yeah.net",
]);

export function isPublicProviderSmtpHost(smtpHost: string): boolean {
  const trimmed = smtpHost.trim().toLowerCase();
  if (!trimmed) return false;
  return PUBLIC_PROVIDER_SMTP_HOSTS.has(trimmed);
}

export function formatServerConfigSummary(options: {
  receiveProtocol: ReceiveProtocol;
  smtpHost: string;
  smtpPort: string;
  allowCustomFromPrefix: boolean;
  smtpOnlyLabel: string;
  customPrefixLabel: string;
}): string {
  const smtpHost = options.smtpHost.trim();
  const smtpPort = options.smtpPort.trim();
  if (options.receiveProtocol === "none") {
    if (!smtpHost) return options.smtpOnlyLabel;
    return smtpPort ? `${options.smtpOnlyLabel} · ${smtpHost}:${smtpPort}` : `${options.smtpOnlyLabel} · ${smtpHost}`;
  }
  const receiveLabel = options.receiveProtocol.toUpperCase();
  const outgoingLabel = options.allowCustomFromPrefix ? options.customPrefixLabel : "SMTP";
  return `${receiveLabel} + ${outgoingLabel}`;
}

export type TestFailureTarget = "receive" | "smtp" | "both" | null;

export function classifyTestFailureTarget(
  isSmtpOnly: boolean,
  receiveOk: boolean,
  smtpOk: boolean,
): TestFailureTarget {
  if (isSmtpOnly) {
    return smtpOk ? null : "smtp";
  }
  if (receiveOk && smtpOk) return null;
  if (!receiveOk && smtpOk) return "receive";
  if (receiveOk && !smtpOk) return "smtp";
  return "both";
}
