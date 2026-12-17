import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  deleteAccountRpc,
  saveAccountRpc,
  testAccountRpc,
  type AccountPublic,
} from "../shared/contracts";
import {
  isValidEmailDomain,
  isValidEmailLocalPart,
  normalizeAccountEmailInput,
  splitEmailAddress,
} from "../shared/format";
import {
  defaultPortFor,
  detectConfigForEmail,
  extractEmailDomain,
  findPresetById,
  guessCustomConfigForEmail,
  PROVIDER_PRESETS,
  resolveConfigFromPreset,
  type FriendlyErrorCode,
  type ReceiveProtocol,
  type SecurityMode,
} from "../shared/presets";
import { useEmailTranslation } from "./i18n";

interface AccountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingAccount: AccountPublic | null;
  theme: PluginHostProps["theme"];
  compact: boolean;
  onSaved: (account: AccountPublic) => void;
  onDeleted: (accountId: string) => void;
}

const FEATURED_PRESET_IDS = [
  "qq",
  "163",
  "126",
  "gmail",
  "outlook",
  "icloud",
  "aliyun",
  "exmail",
  "fastmail",
] as const;

export function AccountModal({
  open,
  onOpenChange,
  editingAccount,
  theme,
  compact,
  onSaved,
  onDeleted,
}: AccountModalProps) {
  const { t } = useEmailTranslation();
  const toast = useToast();
  const testAccount = useRpc(testAccountRpc);
  const saveAccount = useRpc(saveAccountRpc);
  const deleteAccount = useRpc(deleteAccountRpc);

  const [presetId, setPresetId] = useState<string>("qq");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [receiveProtocol, setReceiveProtocol] = useState<ReceiveProtocol>("imap");
  const [receiveHost, setReceiveHost] = useState("imap.qq.com");
  const [receivePort, setReceivePort] = useState("993");
  const [receiveSecurity, setReceiveSecurity] = useState<SecurityMode>("tls");
  const [smtpHost, setSmtpHost] = useState("smtp.qq.com");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSecurity, setSmtpSecurity] = useState<SecurityMode>("tls");
  const [allowCustomFromPrefix, setAllowCustomFromPrefix] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const receiveHostDirtyRef = useRef(false);
  const smtpHostDirtyRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setErrorText(null);
    setConfirmDelete(false);
    setPassword("");
    receiveHostDirtyRef.current = false;
    smtpHostDirtyRef.current = false;

    if (editingAccount) {
      setPresetId(editingAccount.presetId);
      setEmail(
        editingAccount.receiveProtocol === "none" && editingAccount.email.startsWith("@")
          ? editingAccount.email.slice(1)
          : editingAccount.email,
      );
      setName(editingAccount.name);
      setUsername(
        editingAccount.receiveProtocol === "none"
          ? editingAccount.username
          : editingAccount.username === editingAccount.email
            ? ""
            : editingAccount.username,
      );
      setReceiveProtocol(editingAccount.receiveProtocol);
      setReceiveHost(editingAccount.receiveHost);
      setReceivePort(editingAccount.receivePort > 0 ? String(editingAccount.receivePort) : "");
      setReceiveSecurity(editingAccount.receiveSecurity);
      setSmtpHost(editingAccount.smtpHost);
      setSmtpPort(String(editingAccount.smtpPort));
      setSmtpSecurity(editingAccount.smtpSecurity);
      const isEditingDomainOnlySmtp =
        editingAccount.receiveProtocol === "none" &&
        !splitEmailAddress(editingAccount.email)?.localPart;
      setAllowCustomFromPrefix(
        isEditingDomainOnlySmtp ? true : Boolean(editingAccount.allowCustomFromPrefix),
      );
      setShowAdvanced(
        editingAccount.presetId === "custom" || editingAccount.receiveProtocol === "none",
      );
    } else {
      const initial = findPresetById("qq")!;
      const cfg = resolveConfigFromPreset(initial, "imap");
      setPresetId(cfg.presetId);
      setEmail("");
      setName("");
      setUsername("");
      setReceiveProtocol(cfg.receiveProtocol);
      setReceiveHost(cfg.receiveHost);
      setReceivePort(String(cfg.receivePort));
      setReceiveSecurity(cfg.receiveSecurity);
      setSmtpHost(cfg.smtpHost);
      setSmtpPort(String(cfg.smtpPort));
      setSmtpSecurity(cfg.smtpSecurity);
      setAllowCustomFromPrefix(false);
      setShowAdvanced(false);
    }
  }, [open, editingAccount]);

  const applyPreset = (id: string, nextProtocol?: ReceiveProtocol) => {
    setErrorText(null);
    receiveHostDirtyRef.current = false;
    smtpHostDirtyRef.current = false;
    if (id === "smtp_only") {
      setPresetId("custom");
      const guessed = guessCustomConfigForEmail(email, "none");
      setReceiveProtocol("none");
      setReceiveHost("");
      setReceivePort("0");
      setReceiveSecurity("none");
      setSmtpHost(guessed.smtpHost);
      setSmtpPort(String(guessed.smtpPort));
      setSmtpSecurity(guessed.smtpSecurity);
      setAllowCustomFromPrefix(true);
      setShowAdvanced(true);
      return;
    }
    setPresetId(id);
    const proto = nextProtocol ?? (receiveProtocol === "none" ? "imap" : receiveProtocol);
    if (id === "custom") {
      const guessed = guessCustomConfigForEmail(email, proto);
      setReceiveProtocol(guessed.receiveProtocol);
      setReceiveHost(guessed.receiveHost);
      setReceivePort(guessed.receivePort > 0 ? String(guessed.receivePort) : "");
      setReceiveSecurity(guessed.receiveSecurity);
      setSmtpHost(guessed.smtpHost);
      setSmtpPort(String(guessed.smtpPort));
      setSmtpSecurity(guessed.smtpSecurity);
      setAllowCustomFromPrefix(false);
      setShowAdvanced(true);
      return;
    }

    const preset = findPresetById(id);
    if (!preset) return;
    const cfg = resolveConfigFromPreset(preset, proto);
    setReceiveProtocol(cfg.receiveProtocol);
    setReceiveHost(cfg.receiveHost);
    setReceivePort(String(cfg.receivePort));
    setReceiveSecurity(cfg.receiveSecurity);
    setSmtpHost(cfg.smtpHost);
    setSmtpPort(String(cfg.smtpPort));
    setSmtpSecurity(cfg.smtpSecurity);
    setAllowCustomFromPrefix(false);
  };

  const handleEmailChange = (val: string) => {
    setEmail(val);
    setErrorText(null);
    if (receiveProtocol === "none") {
      if (!editingAccount) {
        const guessed = guessCustomConfigForEmail(val, "none");
        if (!smtpHostDirtyRef.current) setSmtpHost(guessed.smtpHost);
      }
      return;
    }
    if (editingAccount) return;
    const detected = detectConfigForEmail(val, receiveProtocol);
    if (detected) {
      receiveHostDirtyRef.current = false;
      smtpHostDirtyRef.current = false;
      setPresetId(detected.presetId);
      setReceiveProtocol(detected.receiveProtocol);
      setReceiveHost(detected.receiveHost);
      setReceivePort(String(detected.receivePort));
      setReceiveSecurity(detected.receiveSecurity);
      setSmtpHost(detected.smtpHost);
      setSmtpPort(String(detected.smtpPort));
      setSmtpSecurity(detected.smtpSecurity);
    } else if (presetId === "custom") {
      const guessed = guessCustomConfigForEmail(val, receiveProtocol);
      if (!receiveHostDirtyRef.current) setReceiveHost(guessed.receiveHost);
      if (!smtpHostDirtyRef.current) setSmtpHost(guessed.smtpHost);
    }
  };

  const handleProtocolSwitch = (proto: ReceiveProtocol) => {
    if (proto === "none") {
      setReceiveProtocol("none");
      setReceiveHost("");
      setReceivePort("0");
      setReceiveSecurity("none");
      setPresetId("custom");
      const nextParts = splitEmailAddress(normalizeAccountEmailInput(email, "none"));
      if (!editingAccount || !nextParts?.localPart) {
        setAllowCustomFromPrefix(true);
      }
      if (!smtpHostDirtyRef.current && !smtpHost.trim()) {
        const guessed = guessCustomConfigForEmail(email, "none");
        setSmtpHost(guessed.smtpHost);
      }
      return;
    }
    const preset = findPresetById(presetId);
    if (preset && proto === "pop3" && !preset.pop3) {
      setReceiveProtocol("imap");
      toast.show(t("account.pop3Unsupported"), { variant: "info" });
      return;
    }
    if (preset) {
      const resolved = resolveConfigFromPreset(preset, proto, extractEmailDomain(email));
      if (proto === "pop3" && resolved.receiveProtocol !== "pop3") {
        toast.show(t("account.pop3Unsupported"), { variant: "info" });
      }
      setReceiveProtocol(resolved.receiveProtocol);
      setReceiveHost(resolved.receiveHost);
      setReceivePort(String(resolved.receivePort));
      setReceiveSecurity(resolved.receiveSecurity);
    } else {
      const nextSecurity: SecurityMode = receiveSecurity === "none" ? "tls" : receiveSecurity;
      setReceiveProtocol(proto);
      setReceiveSecurity(nextSecurity);
      setReceivePort(String(defaultPortFor(proto, nextSecurity)));
      if (!receiveHost.trim()) {
        const guessed = guessCustomConfigForEmail(email, proto);
        setReceiveHost(guessed.receiveHost);
      } else if (receiveHost.startsWith("imap.") && proto === "pop3") {
        setReceiveHost(`pop.${receiveHost.slice(5)}`);
      } else if (receiveHost.startsWith("pop.") && proto === "imap") {
        setReceiveHost(`imap.${receiveHost.slice(4)}`);
      }
    }
  };

  const mapErrorCode = (code?: string, raw?: string): string => {
    switch (code as FriendlyErrorCode | undefined) {
      case "app_password_required":
        return t("account.errAppPassword");
      case "auth_failed":
        return t("account.errAuth");
      case "unsafe_login":
        return t("account.errUnsafeLogin");
      case "connection_refused":
        return t("account.errConnectionRefused");
      case "timeout":
        return t("account.errTimeout");
      case "dns_not_found":
        return t("account.errDns");
      case "tls_error":
        return t("account.errTls");
      case "sender_rejected":
        return t("account.errSenderRejected");
      default:
        return raw || t("account.testFailed");
    }
  };

  const connectMutation = useMutation({
    mutationFn: async () => {
      const parsePort = (raw: string, fallback: number): number => {
        const trimmed = raw.trim();
        if (!trimmed) return fallback;
        if (!/^\d+$/.test(trimmed)) {
          throw new Error(t("account.invalidPort"));
        }
        const port = Number(trimmed);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error(t("account.invalidPort"));
        }
        return port;
      };

      const isSmtpOnly = receiveProtocol === "none";
      const normalizedEmail = normalizeAccountEmailInput(email, receiveProtocol);
      const normalizedParts = splitEmailAddress(normalizedEmail);
      const effectiveAllowCustomFromPrefix =
        isSmtpOnly && !normalizedParts?.localPart ? true : allowCustomFromPrefix;
      const parsedReceivePort = isSmtpOnly
        ? 0
        : parsePort(receivePort, defaultPortFor(receiveProtocol, receiveSecurity));
      const parsedSmtpPort = parsePort(smtpPort, defaultPortFor("smtp", smtpSecurity));

      const payload = {
        id: editingAccount?.id,
        name: name.trim() || undefined,
        email: normalizedEmail,
        password: password || undefined,
        presetId: isSmtpOnly ? "custom" : presetId,
        receiveProtocol,
        receiveHost: isSmtpOnly ? "" : receiveHost.trim(),
        receivePort: parsedReceivePort,
        receiveSecurity: isSmtpOnly ? ("none" as const) : receiveSecurity,
        smtpHost: smtpHost.trim(),
        smtpPort: parsedSmtpPort,
        smtpSecurity,
        username: username.trim() || undefined,
        allowCustomFromPrefix: effectiveAllowCustomFromPrefix,
      };

      const testRes = await testAccount(payload);
      if (!testRes.ok) {
        throw new Error(mapErrorCode(testRes.errorCode, testRes.error));
      }

      const saved = await saveAccount({ ...payload, skipVerify: true });
      return saved.account;
    },
    onSuccess: (account) => {
      toast.show(editingAccount ? t("account.updatedToast") : t("account.connectedToast"), {
        variant: "success",
      });
      onSaved(account);
      onOpenChange(false);
    },
    onError: (err) => {
      setErrorText(err instanceof Error ? err.message : String(err));
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (accountId: string) => {
      await deleteAccount({ accountId });
      return accountId;
    },
    onSuccess: (accountId) => {
      toast.show(t("account.removedToast"), { variant: "info" });
      onDeleted(accountId);
      onOpenChange(false);
    },
    onError: (err) => {
      setErrorText(err instanceof Error ? err.message : String(err));
    },
  });

  const isSmtpOnly = receiveProtocol === "none";
  const normalizedPreviewEmail = normalizeAccountEmailInput(email, receiveProtocol);
  const previewParts = splitEmailAddress(normalizedPreviewEmail);
  const isDomainOnlySmtp = isSmtpOnly && Boolean(previewParts && !previewParts.localPart);
  const effectiveAllowCustomFromPrefix = isDomainOnlySmtp ? true : allowCustomFromPrefix;

  const isEmailOrDomainValid = isSmtpOnly
    ? Boolean(
        previewParts &&
          normalizedPreviewEmail.length <= 254 &&
          isValidEmailDomain(previewParts.domain) &&
          (!previewParts.localPart || isValidEmailLocalPart(previewParts.localPart)),
      )
    : Boolean(
        previewParts &&
          normalizedPreviewEmail.length <= 254 &&
          isValidEmailLocalPart(previewParts.localPart) &&
          isValidEmailDomain(previewParts.domain),
      );
  const hasSmtpUsername =
    !isSmtpOnly || Boolean(username.trim().length > 0 || previewParts?.localPart);

  const activePreset = findPresetById(presetId);
  const canSubmit =
    isEmailOrDomainValid &&
    hasSmtpUsername &&
    (Boolean(editingAccount) || password.length > 0) &&
    (isSmtpOnly || receiveHost.trim().length > 0) &&
    smtpHost.trim().length > 0 &&
    !connectMutation.isPending &&
    !removeMutation.isPending;

  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeSm = theme.fontSize?.sm ?? 12;

  const renderSecurityPills = (
    value: SecurityMode,
    onChange: (next: SecurityMode) => void,
    kind: ReceiveProtocol | "smtp",
    setPortStr: (p: string) => void,
  ) => {
    const items: Array<{ key: SecurityMode; label: string }> = [
      { key: "tls", label: "TLS" },
      { key: "starttls", label: "STARTTLS" },
      { key: "none", label: t("account.securityNone") },
    ];
    return (
      <View
        style={[
          styles.segmentRow,
          { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border },
        ]}
      >
        {items.map((item) => {
          const active = value === item.key;
          return (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              onPress={() => {
                onChange(item.key);
                setPortStr(String(defaultPortFor(kind, item.key)));
              }}
              style={[
                styles.segmentBtn,
                active && { backgroundColor: theme.colors.surface0 },
              ]}
            >
              <Text
                style={{
                  fontSize: fontSizeSm - 1,
                  fontWeight: active ? "600" : "400",
                  color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                }}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={editingAccount ? t("account.editTitle") : t("account.addTitle")}
      icon={<Icon name="Mail" size={16} color={theme.colors.accent} />}
    >
      <Modal.Content contentContainerStyle={{ padding: compact ? 14 : 18, gap: 14 }}>
        {/* Provider quick-pick tiles */}
        {!editingAccount && (
          <View style={styles.sectionBlock}>
            <Text style={[styles.sectionLabel, { color: theme.colors.foregroundMuted }]}>
              {t("account.providerSection")}
            </Text>
            <View style={styles.presetGrid}>
              {FEATURED_PRESET_IDS.map((id) => {
                const preset = PROVIDER_PRESETS.find((p) => p.id === id);
                if (!preset) return null;
                const selected = presetId === preset.id;
                return (
                  <Pressable
                    key={preset.id}
                    accessibilityRole="button"
                    onPress={() => applyPreset(preset.id)}
                    style={[
                      styles.presetTile,
                      {
                        backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                        borderColor: selected ? theme.colors.accent : theme.colors.border,
                      },
                    ]}
                  >
                    <View style={[styles.presetDot, { backgroundColor: preset.color }]} />
                    <Text
                      style={{
                        fontSize: fontSizeSm,
                        fontWeight: selected ? "600" : "500",
                        color: theme.colors.foreground,
                      }}
                    >
                      {preset.name}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                accessibilityRole="button"
                onPress={() => applyPreset("custom")}
                style={[
                  styles.presetTile,
                  {
                    backgroundColor:
                      presetId === "custom" && !isSmtpOnly
                        ? theme.colors.surface2
                        : theme.colors.surface0,
                    borderColor:
                      presetId === "custom" && !isSmtpOnly
                        ? theme.colors.accent
                        : theme.colors.border,
                  },
                ]}
              >
                <Icon name="Server" size={12} color={theme.colors.foregroundMuted} />
                <Text
                  style={{
                    fontSize: fontSizeSm,
                    fontWeight: presetId === "custom" && !isSmtpOnly ? "600" : "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {t("account.custom")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => applyPreset("smtp_only")}
                style={[
                  styles.presetTile,
                  {
                    backgroundColor: isSmtpOnly ? theme.colors.surface2 : theme.colors.surface0,
                    borderColor: isSmtpOnly ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Icon name="Send" size={12} color={theme.colors.accent} />
                <Text
                  style={{
                    fontSize: fontSizeSm,
                    fontWeight: isSmtpOnly ? "600" : "500",
                    color: theme.colors.foreground,
                  }}
                >
                  {t("account.smtpOnly")}
                </Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* Primary credentials box */}
        <View style={styles.sectionBlock}>
          <Text style={[styles.sectionLabel, { color: theme.colors.foregroundMuted }]}>
            {t("account.identitySection")}
          </Text>
          <View
            style={[
              styles.panelBox,
              { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
            ]}
          >
            <View style={styles.fieldRow}>
              <Text
                style={[
                  styles.fieldLabel,
                  { color: theme.colors.foregroundMuted, fontSize: fontSizeSm },
                ]}
              >
                {isSmtpOnly ? t("account.domainOrEmail") : t("account.email")}
              </Text>
              <TextInput
                value={email}
                onChangeText={handleEmailChange}
                placeholder={
                  isSmtpOnly
                    ? t("account.domainOrEmailPlaceholder")
                    : t("account.emailPlaceholder")
                }
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                style={[
                  styles.boxInput,
                  {
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                    fontSize: fontSizeBase,
                  },
                ]}
              />
            </View>

            {isSmtpOnly && (
              <View style={styles.fieldRow}>
                <Text
                  style={[
                    styles.fieldLabel,
                    { color: theme.colors.foregroundMuted, fontSize: fontSizeSm },
                  ]}
                >
                  {t("account.smtpUsernameRequired")}
                </Text>
                <TextInput
                  value={username}
                  onChangeText={(val) => {
                    setUsername(val);
                    setErrorText(null);
                  }}
                  placeholder={t("account.smtpUsernamePlaceholder")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.boxInput,
                    {
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.surface0,
                      borderColor: theme.colors.border,
                      fontSize: fontSizeBase,
                    },
                  ]}
                />
              </View>
            )}

            <View style={styles.fieldRow}>
              <View style={styles.labelRow}>
                <Text
                  style={[
                    styles.fieldLabel,
                    { color: theme.colors.foregroundMuted, fontSize: fontSizeSm },
                  ]}
                >
                  {t("account.password")}
                </Text>
                {activePreset?.needsAppPassword && (
                  <View
                    style={[
                      styles.badge,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text style={{ fontSize: 11, color: theme.colors.accent, fontWeight: "600" }}>
                      {t("account.appPasswordTag")}
                    </Text>
                  </View>
                )}
              </View>
              <TextInput
                value={password}
                onChangeText={(val) => {
                  setPassword(val);
                  setErrorText(null);
                }}
                placeholder={
                  editingAccount
                    ? t("account.passwordKeepPlaceholder")
                    : t("account.passwordPlaceholder")
                }
                placeholderTextColor={theme.colors.foregroundMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.boxInput,
                  {
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                    fontSize: fontSizeBase,
                  },
                ]}
              />
            </View>
          </View>
        </View>

        {/* Custom sender prefix toggle */}
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{
            checked: effectiveAllowCustomFromPrefix,
            disabled: isDomainOnlySmtp,
          }}
          disabled={isDomainOnlySmtp}
          onPress={() => {
            if (isDomainOnlySmtp) return;
            setAllowCustomFromPrefix((v) => !v);
          }}
          style={[
            styles.toggleCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              opacity: isDomainOnlySmtp ? 0.65 : 1,
            },
          ]}
        >
          <View style={styles.toggleTextCol}>
            <Text style={{ fontSize: fontSizeSm, color: theme.colors.foreground, fontWeight: "600" }}>
              {t("account.allowCustomFromPrefix")}
            </Text>
            <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
              {isDomainOnlySmtp
                ? t("account.allowCustomFromPrefixDomainOnlyHint")
                : t("account.allowCustomFromPrefixHint")}
            </Text>
          </View>
          <View
            style={[
              styles.switchTrack,
              {
                backgroundColor: effectiveAllowCustomFromPrefix
                  ? theme.colors.accent
                  : theme.colors.surface2,
                borderColor: effectiveAllowCustomFromPrefix
                  ? theme.colors.accent
                  : theme.colors.border,
              },
            ]}
          >
            <View
              style={[
                styles.switchThumb,
                {
                  backgroundColor: theme.colors.surface0,
                  alignSelf: effectiveAllowCustomFromPrefix ? "flex-end" : "flex-start",
                },
              ]}
            />
          </View>
        </Pressable>

        {/* Collapsible Manual Server Configuration */}
        <View style={styles.sectionBlock}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowAdvanced((v) => !v)}
            style={[
              styles.advancedBar,
              { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
            ]}
          >
            <Icon
              name={showAdvanced ? "ChevronDown" : "ChevronRight"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
            <Text style={{ fontSize: fontSizeSm, color: theme.colors.foreground, fontWeight: "600" }}>
              {t("account.advanced")}
            </Text>
            {!showAdvanced && (isSmtpOnly ? smtpHost : receiveHost) ? (
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11,
                  color: theme.colors.foregroundMuted,
                  marginLeft: "auto",
                  flexShrink: 1,
                }}
              >
                {isSmtpOnly
                  ? `SMTP · ${smtpHost}:${smtpPort}`
                  : `${receiveProtocol.toUpperCase()} · ${receiveHost}:${receivePort}`}
              </Text>
            ) : null}
          </Pressable>

          {showAdvanced && (
            <View
              style={[
                styles.panelBox,
                {
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                  marginTop: 6,
                },
              ]}
            >
              {/* Protocol switcher: IMAP / POP3 / SMTP Only */}
              <View style={styles.inlineRow}>
                <Text
                  style={{
                    fontSize: fontSizeSm,
                    color: theme.colors.foregroundMuted,
                    fontWeight: "600",
                    minWidth: 72,
                  }}
                >
                  {t("account.protocol")}
                </Text>
                <View
                  style={[
                    styles.segmentRow,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                      flex: 1,
                    },
                  ]}
                >
                  {(["imap", "pop3", "none"] as const).map((proto) => {
                    const active = receiveProtocol === proto;
                    const unsupported = proto === "pop3" && Boolean(activePreset && !activePreset.pop3);
                    const label =
                      proto === "none" ? t("account.smtpOnlyTag") : proto.toUpperCase();
                    return (
                      <Pressable
                        key={proto}
                        accessibilityRole="button"
                        disabled={unsupported}
                        onPress={() => handleProtocolSwitch(proto)}
                        style={[
                          styles.segmentBtn,
                          active && { backgroundColor: theme.colors.surface0 },
                          unsupported && { opacity: 0.45 },
                        ]}
                      >
                        <Text
                          style={{
                            fontSize: fontSizeSm - 1,
                            fontWeight: active ? "600" : "400",
                            color: active ? theme.colors.foreground : theme.colors.foregroundMuted,
                          }}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {!isSmtpOnly && (
                <>
                  <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

                  {/* Incoming server */}
                  <View style={{ gap: 6 }}>
                    <Text
                      style={{
                        fontSize: fontSizeSm,
                        color: theme.colors.foreground,
                        fontWeight: "600",
                      }}
                    >
                      {t("account.receiveServer")} ({receiveProtocol.toUpperCase()})
                    </Text>
                    <View style={styles.hostPortRow}>
                      <TextInput
                        value={receiveHost}
                        onChangeText={(val) => {
                          receiveHostDirtyRef.current = true;
                          setReceiveHost(val);
                        }}
                        placeholder={t("account.host")}
                        placeholderTextColor={theme.colors.foregroundMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={[
                          styles.boxInput,
                          {
                            flex: 1,
                            color: theme.colors.foreground,
                            backgroundColor: theme.colors.surface0,
                            borderColor: theme.colors.border,
                            fontSize: fontSizeSm,
                          },
                        ]}
                      />
                      <TextInput
                        value={receivePort}
                        onChangeText={setReceivePort}
                        placeholder={t("account.port")}
                        placeholderTextColor={theme.colors.foregroundMuted}
                        keyboardType="numeric"
                        style={[
                          styles.boxInput,
                          {
                            width: 72,
                            color: theme.colors.foreground,
                            backgroundColor: theme.colors.surface0,
                            borderColor: theme.colors.border,
                            fontSize: fontSizeSm,
                          },
                        ]}
                      />
                    </View>
                    {renderSecurityPills(
                      receiveSecurity,
                      setReceiveSecurity,
                      receiveProtocol,
                      setReceivePort,
                    )}
                  </View>
                </>
              )}

              <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

              {/* Outgoing SMTP server */}
              <View style={{ gap: 6 }}>
                <Text
                  style={{
                    fontSize: fontSizeSm,
                    color: theme.colors.foreground,
                    fontWeight: "600",
                  }}
                >
                  {t("account.smtpServer")}
                </Text>
                <View style={styles.hostPortRow}>
                  <TextInput
                    value={smtpHost}
                    onChangeText={(val) => {
                      smtpHostDirtyRef.current = true;
                      setSmtpHost(val);
                    }}
                    placeholder={t("account.host")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.boxInput,
                      {
                        flex: 1,
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: theme.colors.border,
                        fontSize: fontSizeSm,
                      },
                    ]}
                  />
                  <TextInput
                    value={smtpPort}
                    onChangeText={setSmtpPort}
                    placeholder={t("account.port")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                    keyboardType="numeric"
                    style={[
                      styles.boxInput,
                      {
                        width: 72,
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: theme.colors.border,
                        fontSize: fontSizeSm,
                      },
                    ]}
                  />
                </View>
                {renderSecurityPills(smtpSecurity, setSmtpSecurity, "smtp", setSmtpPort)}
              </View>

              <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

              {/* Display Name & Username */}
              <View style={styles.hostPortRow}>
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={t("account.displayName")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={[
                    styles.boxInput,
                    {
                      flex: 1,
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.surface0,
                      borderColor: theme.colors.border,
                      fontSize: fontSizeSm,
                    },
                  ]}
                />
                {!isSmtpOnly && (
                  <TextInput
                    value={username}
                    onChangeText={setUsername}
                    placeholder={t("account.username")}
                    placeholderTextColor={theme.colors.foregroundMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.boxInput,
                      {
                        flex: 1,
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: theme.colors.border,
                        fontSize: fontSizeSm,
                      },
                    ]}
                  />
                )}
              </View>
            </View>
          )}
        </View>

        {/* Single-line error banner */}
        {errorText ? (
          <View
            style={[
              styles.errorBox,
              { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusDanger },
            ]}
          >
            <Icon name="AlertCircle" size={14} color={theme.colors.statusDanger} />
            <Text style={{ color: theme.colors.statusDanger, fontSize: fontSizeSm, flex: 1 }}>
              {errorText}
            </Text>
          </View>
        ) : editingAccount?.lastError ? (
          <View
            style={[
              styles.errorBox,
              { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusWarning },
            ]}
          >
            <Icon name="AlertTriangle" size={14} color={theme.colors.statusWarning} />
            <Text style={{ color: theme.colors.statusWarning, fontSize: fontSizeSm, flex: 1 }}>
              {`${t("account.syncError")}: ${editingAccount.lastError}`}
            </Text>
          </View>
        ) : null}

        {/* Footer actions */}
        <View style={[styles.footer, { borderTopColor: theme.colors.border }]}>
          {editingAccount ? (
            <Pressable
              accessibilityRole="button"
              disabled={removeMutation.isPending || connectMutation.isPending}
              onPress={() => {
                if (removeMutation.isPending || connectMutation.isPending) return;
                if (!confirmDelete) {
                  setConfirmDelete(true);
                } else {
                  removeMutation.mutate(editingAccount.id);
                }
              }}
              style={[
                styles.secondaryBtn,
                {
                  backgroundColor: confirmDelete
                    ? theme.colors.statusDanger
                    : theme.colors.surface0,
                  borderColor: theme.colors.statusDanger,
                  opacity: removeMutation.isPending || connectMutation.isPending ? 0.5 : 1,
                },
              ]}
            >
              <Text
                style={{
                  fontSize: fontSizeSm,
                  fontWeight: "600",
                  color: confirmDelete ? theme.colors.accentForeground : theme.colors.statusDanger,
                }}
              >
                {confirmDelete ? t("app.confirmDelete") : t("app.delete")}
              </Text>
            </Pressable>
          ) : (
            <View />
          )}

          <View style={styles.footerRight}>
            <Pressable
              accessibilityRole="button"
              onPress={() => onOpenChange(false)}
              style={[
                styles.secondaryBtn,
                { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
              ]}
            >
              <Text style={{ fontSize: fontSizeSm + 1, color: theme.colors.foreground }}>
                {t("app.cancel")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!canSubmit}
              onPress={() => connectMutation.mutate()}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: theme.colors.accent,
                  opacity: canSubmit ? 1 : 0.45,
                },
              ]}
            >
              <Text
                style={{
                  fontSize: fontSizeSm + 1,
                  fontWeight: "600",
                  color: theme.colors.accentForeground,
                }}
              >
                {connectMutation.isPending
                  ? t("account.connecting")
                  : editingAccount
                    ? t("app.save")
                    : t("account.connect")}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sectionBlock: {
    gap: 6,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  presetGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  presetTile: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 5,
    borderWidth: 1,
  },
  presetDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  panelBox: {
    borderRadius: 5,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  fieldRow: {
    gap: 5,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  fieldLabel: {
    fontWeight: "600",
  },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  advancedBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 5,
    borderWidth: 1,
  },
  toggleCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 5,
    borderWidth: 1,
  },
  toggleTextCol: {
    flex: 1,
    gap: 2,
  },
  switchTrack: {
    width: 34,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    padding: 2,
    justifyContent: "center",
  },
  switchThumb: {
    width: 14,
    height: 14,
    borderRadius: 7,
  },
  inlineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  hostPortRow: {
    flexDirection: "row",
    gap: 8,
  },
  boxInput: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 4,
    borderWidth: 1,
  },
  segmentRow: {
    flexDirection: "row",
    borderRadius: 4,
    borderWidth: 1,
    padding: 2,
    gap: 2,
  },
  segmentBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 5,
    borderRadius: 3,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 5,
    borderWidth: 1,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  secondaryBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 4,
    borderWidth: 1,
  },
  primaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 4,
  },
});
