import { normalizeAccountEmailInput, splitEmailAddress } from "../shared/format";
import {
  defaultPortFor,
  detectConfigForEmail,
  extractEmailDomain,
  findPresetById,
  guessCustomConfigForEmail,
  resolveConfigFromPreset,
  type IncomingReceiveProtocol,
  type ReceiveProtocol,
  type SecurityMode,
} from "../shared/presets";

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

export function resolveSmtpConfigForNone(email: string): {
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: SecurityMode;
} {
  const resolved = detectConfigForEmail(email, "imap") ?? guessCustomConfigForEmail(email, "none");
  return {
    smtpHost: resolved.smtpHost,
    smtpPort: String(resolved.smtpPort),
    smtpSecurity: resolved.smtpSecurity,
  };
}

export interface ProtocolSwitchPreNoneState {
  presetId: string;
  allowCustomFromPrefix: boolean;
  allowCustomFromPrefixTouchedInNone: boolean;
  receiveProtocol: IncomingReceiveProtocol;
  receiveHost: string;
  receivePort: string;
  receiveSecurity: SecurityMode;
}

export interface ProtocolSwitchState {
  presetId: string;
  email: string;
  receiveProtocol: ReceiveProtocol;
  receiveHost: string;
  receivePort: string;
  receiveSecurity: SecurityMode;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: SecurityMode;
  allowCustomFromPrefix: boolean;
  isEditing: boolean;
  receiveHostDirty: boolean;
  smtpHostDirty: boolean;
  preNoneState: ProtocolSwitchPreNoneState | null;
}

export interface ProtocolSwitchResult {
  presetId: string;
  receiveProtocol: ReceiveProtocol;
  receiveHost: string;
  receivePort: string;
  receiveSecurity: SecurityMode;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: SecurityMode;
  allowCustomFromPrefix: boolean;
  preNoneState: ProtocolSwitchPreNoneState | null;
  pop3Unsupported: boolean;
}

export function resolveProtocolSwitch(
  state: ProtocolSwitchState,
  targetProtocol: ReceiveProtocol,
): ProtocolSwitchResult {
  if (targetProtocol === state.receiveProtocol) {
    return {
      presetId: state.presetId,
      receiveProtocol: state.receiveProtocol,
      receiveHost: state.receiveHost,
      receivePort: state.receivePort,
      receiveSecurity: state.receiveSecurity,
      smtpHost: state.smtpHost,
      smtpPort: state.smtpPort,
      smtpSecurity: state.smtpSecurity,
      allowCustomFromPrefix: state.allowCustomFromPrefix,
      preNoneState: state.preNoneState,
      pop3Unsupported: false,
    };
  }

  if (targetProtocol === "none") {
    const preNoneState: ProtocolSwitchPreNoneState =
      state.receiveProtocol === "imap" || state.receiveProtocol === "pop3"
        ? {
            presetId: state.presetId,
            allowCustomFromPrefix: state.allowCustomFromPrefix,
            allowCustomFromPrefixTouchedInNone: false,
            receiveProtocol: state.receiveProtocol,
            receiveHost: state.receiveHost,
            receivePort: state.receivePort,
            receiveSecurity: state.receiveSecurity,
          }
        : state.preNoneState ?? {
            presetId: state.presetId,
            allowCustomFromPrefix: state.allowCustomFromPrefix,
            allowCustomFromPrefixTouchedInNone: false,
            receiveProtocol: "imap",
            receiveHost: state.receiveHost,
            receivePort: state.receivePort,
            receiveSecurity: state.receiveSecurity,
          };

    const nextParts = splitEmailAddress(normalizeAccountEmailInput(state.email, "none"));
    const nextAllowCustomFromPrefix =
      !state.isEditing || !nextParts?.localPart ? true : state.allowCustomFromPrefix;

    let nextSmtpHost = state.smtpHost;
    let nextSmtpPort = state.smtpPort;
    let nextSmtpSecurity = state.smtpSecurity;

    if (!state.smtpHostDirty) {
      if (!state.isEditing) {
        const resolvedSmtp = resolveSmtpConfigForNone(state.email);
        nextSmtpHost = resolvedSmtp.smtpHost;
        nextSmtpPort = resolvedSmtp.smtpPort;
        nextSmtpSecurity = resolvedSmtp.smtpSecurity;
      } else if (!state.smtpHost.trim()) {
        const resolvedSmtp = resolveSmtpConfigForNone(state.email);
        nextSmtpHost = resolvedSmtp.smtpHost;
        if (!state.smtpPort.trim()) {
          nextSmtpPort = resolvedSmtp.smtpPort;
          nextSmtpSecurity = resolvedSmtp.smtpSecurity;
        }
      }
    }

    return {
      presetId: "custom",
      receiveProtocol: "none",
      receiveHost: "",
      receivePort: "0",
      receiveSecurity: "none",
      smtpHost: nextSmtpHost,
      smtpPort: nextSmtpPort,
      smtpSecurity: nextSmtpSecurity,
      allowCustomFromPrefix: nextAllowCustomFromPrefix,
      preNoneState,
      pop3Unsupported: false,
    };
  }

  const fromNone = state.receiveProtocol === "none";
  const preNone = fromNone ? state.preNoneState : null;
  const restoredAllowCustomFromPrefix =
    fromNone && preNone && !preNone.allowCustomFromPrefixTouchedInNone
      ? preNone.allowCustomFromPrefix
      : state.allowCustomFromPrefix;

  const detected = detectConfigForEmail(state.email, targetProtocol);
  const candidatePresetId = fromNone
    ? !state.isEditing
      ? detected?.presetId ?? preNone?.presetId ?? state.presetId
      : preNone?.presetId ??
        (state.presetId !== "custom" ? state.presetId : detected?.presetId ?? "custom")
    : state.presetId;

  const preset = findPresetById(candidatePresetId);
  if (preset && !fromNone && targetProtocol === "pop3" && !preset.pop3) {
    return {
      presetId: state.presetId,
      receiveProtocol: "imap",
      receiveHost: state.receiveHost,
      receivePort: state.receivePort,
      receiveSecurity: state.receiveSecurity,
      smtpHost: state.smtpHost,
      smtpPort: state.smtpPort,
      smtpSecurity: state.smtpSecurity,
      allowCustomFromPrefix: state.allowCustomFromPrefix,
      preNoneState: null,
      pop3Unsupported: true,
    };
  }

  if (preset) {
    const resolved = resolveConfigFromPreset(
      preset,
      targetProtocol,
      extractEmailDomain(state.email),
    );
    const pop3Unsupported = targetProtocol === "pop3" && resolved.receiveProtocol !== "pop3";
    const shouldRestorePresetSmtp =
      fromNone && !state.smtpHostDirty && (!state.isEditing || !state.smtpHost.trim());

    return {
      presetId: resolved.presetId,
      receiveProtocol: resolved.receiveProtocol,
      receiveHost: resolved.receiveHost,
      receivePort: String(resolved.receivePort),
      receiveSecurity: resolved.receiveSecurity,
      smtpHost: shouldRestorePresetSmtp ? resolved.smtpHost : state.smtpHost,
      smtpPort: shouldRestorePresetSmtp ? String(resolved.smtpPort) : state.smtpPort,
      smtpSecurity: shouldRestorePresetSmtp ? resolved.smtpSecurity : state.smtpSecurity,
      allowCustomFromPrefix: restoredAllowCustomFromPrefix,
      preNoneState: null,
      pop3Unsupported,
    };
  }

  const canRestoreCustomReceive =
    fromNone &&
    Boolean(preNone?.receiveHost.trim()) &&
    (state.isEditing || state.receiveHostDirty);

  const baseReceiveHost = canRestoreCustomReceive ? preNone!.receiveHost : state.receiveHost;
  const baseReceiveSecurity = canRestoreCustomReceive
    ? preNone!.receiveSecurity
    : state.receiveSecurity;
  const nextSecurity: SecurityMode = baseReceiveSecurity === "none" ? "tls" : baseReceiveSecurity;

  let nextReceiveHost = baseReceiveHost;
  const nextReceivePort =
    canRestoreCustomReceive &&
    preNone!.receiveProtocol === targetProtocol &&
    preNone!.receivePort.trim()
      ? preNone!.receivePort
      : String(defaultPortFor(targetProtocol, nextSecurity));

  if (!nextReceiveHost.trim()) {
    const guessed = guessCustomConfigForEmail(state.email, targetProtocol);
    nextReceiveHost = guessed.receiveHost;
  } else if (nextReceiveHost.startsWith("imap.") && targetProtocol === "pop3") {
    nextReceiveHost = `pop.${nextReceiveHost.slice(5)}`;
  } else if (nextReceiveHost.startsWith("pop.") && targetProtocol === "imap") {
    nextReceiveHost = `imap.${nextReceiveHost.slice(4)}`;
  }

  let nextSmtpHost = state.smtpHost;
  let nextSmtpPort = state.smtpPort;
  let nextSmtpSecurity = state.smtpSecurity;
  if (fromNone && !state.smtpHostDirty && (!state.isEditing || !state.smtpHost.trim())) {
    const guessed = guessCustomConfigForEmail(state.email, targetProtocol);
    if (!nextSmtpHost.trim()) {
      nextSmtpHost = guessed.smtpHost;
      if (!nextSmtpPort.trim()) {
        nextSmtpPort = String(guessed.smtpPort);
        nextSmtpSecurity = guessed.smtpSecurity;
      }
    }
  }

  return {
    presetId: "custom",
    receiveProtocol: targetProtocol,
    receiveHost: nextReceiveHost,
    receivePort: nextReceivePort,
    receiveSecurity: nextSecurity,
    smtpHost: nextSmtpHost,
    smtpPort: nextSmtpPort,
    smtpSecurity: nextSmtpSecurity,
    allowCustomFromPrefix: restoredAllowCustomFromPrefix,
    preNoneState: null,
    pop3Unsupported: false,
  };
}
