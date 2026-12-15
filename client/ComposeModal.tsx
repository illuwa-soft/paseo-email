import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  saveDraftRpc,
  sendEmailRpc,
  type AccountPublic,
  type AttachmentMeta,
} from "../shared/contracts";
import { formatFileSize, parseRecipientInput } from "../shared/format";
import { useEmailTranslation } from "./i18n";
import { canPickFiles, pickAttachmentFiles, type PickedAttachmentFile } from "./web";

export interface ComposeSeed {
  mode: "new" | "reply" | "replyAll" | "forward" | "draft";
  accountId?: string;
  draftId?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  text?: string;
  inReplyTo?: string;
  references?: string[];
  existingAttachments?: AttachmentMeta[];
}

interface ComposeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: readonly AccountPublic[];
  seed: ComposeSeed | null;
  theme: PluginHostProps["theme"];
  compact: boolean;
  onDone: () => void;
}

export function ComposeModal({
  open,
  onOpenChange,
  accounts,
  seed,
  theme,
  compact,
  onDone,
}: ComposeModalProps) {
  const { t } = useEmailTranslation();
  const toast = useToast();
  const sendEmail = useRpc(sendEmailRpc);
  const saveDraft = useRpc(saveDraftRpc);

  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  const [accountId, setAccountId] = useState("");
  const [toText, setToText] = useState("");
  const [ccText, setCcText] = useState("");
  const [bccText, setBccText] = useState("");
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [existingAttachments, setExistingAttachments] = useState<AttachmentMeta[]>([]);
  const [attachments, setAttachments] = useState<PickedAttachmentFile[]>([]);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorText(null);
    const currentAccounts = accountsRef.current;
    const defaultAccountId =
      seed?.accountId && currentAccounts.some((a) => a.id === seed.accountId)
        ? seed.accountId
        : currentAccounts[0]?.id ?? "";
    setAccountId(defaultAccountId);
    setToText(seed?.to ?? "");
    setCcText(seed?.cc ?? "");
    setBccText(seed?.bcc ?? "");
    setShowCcBcc(Boolean(seed?.cc || seed?.bcc));
    setSubject(seed?.subject ?? "");
    setBody(seed?.text ?? "");
    setExistingAttachments(seed?.existingAttachments ?? []);
    setAttachments([]);
  }, [open, seed]);

  useEffect(() => {
    if (open && !accountId && accounts.length > 0) {
      setAccountId(accounts[0].id);
    }
  }, [open, accounts, accountId]);

  const sendMutation = useMutation({
    mutationFn: async () => {
      const to = parseRecipientInput(toText);
      if (to.length === 0) {
        throw new Error(t("compose.missingRecipient"));
      }
      const cc = parseRecipientInput(ccText);
      const bcc = parseRecipientInput(bccText);
      return sendEmail({
        accountId,
        to,
        cc: cc.length > 0 ? cc : undefined,
        bcc: bcc.length > 0 ? bcc : undefined,
        subject: subject.trim(),
        text: body,
        inReplyTo: seed?.inReplyTo,
        references: seed?.references,
        draftId: seed?.draftId,
        draftAccountId: seed?.draftId ? seed.accountId : undefined,
        draftAttachmentIds:
          existingAttachments.length > 0 ? existingAttachments.map((a) => a.id) : undefined,
        attachments:
          attachments.length > 0
            ? attachments.map((att) => ({
                filename: att.filename,
                contentType: att.contentType,
                contentBase64: att.contentBase64,
              }))
            : undefined,
      });
    },
    onSuccess: () => {
      toast.show(t("compose.sentToast"), { variant: "success" });
      onDone();
      onOpenChange(false);
    },
    onError: (err) => {
      setErrorText(err instanceof Error ? err.message : String(err));
    },
  });

  const draftMutation = useMutation({
    mutationFn: async () => {
      return saveDraft({
        id: seed?.draftId,
        accountId,
        previousAccountId: seed?.draftId ? seed.accountId : undefined,
        to: parseRecipientInput(toText),
        cc: parseRecipientInput(ccText),
        bcc: parseRecipientInput(bccText),
        subject: subject.trim(),
        text: body,
        inReplyTo: seed?.inReplyTo,
        references: seed?.references,
        keepAttachmentIds: existingAttachments.map((a) => a.id),
        attachments:
          attachments.length > 0
            ? attachments.map((att) => ({
                filename: att.filename,
                contentType: att.contentType,
                contentBase64: att.contentBase64,
              }))
            : undefined,
      });
    },
    onSuccess: () => {
      toast.show(t("compose.draftSavedToast"), { variant: "info" });
      onDone();
      onOpenChange(false);
    },
    onError: (err) => {
      setErrorText(err instanceof Error ? err.message : String(err));
    },
  });

  const isBusy = sendMutation.isPending || draftMutation.isPending;

  const handlePickFiles = async () => {
    if (isBusy) return;
    const picked = await pickAttachmentFiles({
      maxBytes: 15 * 1024 * 1024,
      onSkipped: (names) =>
        toast.show(`${t("compose.fileTooLarge")}: ${names.join(", ")}`, { variant: "warning" }),
    });
    if (picked.length > 0) {
      setAttachments((prev) => [...prev, ...picked]);
    }
  };

  const title =
    seed?.mode === "reply" || seed?.mode === "replyAll"
      ? t("compose.replyTitle")
      : seed?.mode === "forward"
        ? t("compose.forwardTitle")
        : seed?.mode === "draft"
          ? t("compose.draftTitle")
          : t("compose.newTitle");

  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeSm = theme.fontSize?.sm ?? 12;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      icon={<Icon name="SquarePen" size={17} color={theme.colors.accent} />}
    >
      <Modal.Content contentContainerStyle={{ padding: compact ? 14 : 20, gap: 12 }}>
        {/* Account switcher when multiple accounts */}
        {accounts.length > 1 && (
          <View style={styles.accountRow}>
            {accounts.map((acc) => {
              const selected = acc.id === accountId;
              return (
                <Pressable
                  key={acc.id}
                  accessibilityRole="button"
                  onPress={() => setAccountId(acc.id)}
                  style={[
                    styles.accountPill,
                    {
                      backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1,
                      borderColor: selected ? theme.colors.accent : theme.colors.border,
                    },
                  ]}
                >
                  <View style={[styles.dot, { backgroundColor: acc.color }]} />
                  <Text
                    numberOfLines={1}
                    style={{
                      fontSize: fontSizeSm,
                      fontWeight: selected ? "600" : "400",
                      color: theme.colors.foreground,
                    }}
                  >
                    {acc.email}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {/* Header fields */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
          ]}
        >
          <View style={styles.lineRow}>
            <Text style={[styles.lineLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}>
              {t("mail.to")}
            </Text>
            <TextInput
              value={toText}
              onChangeText={(v) => {
                setToText(v);
                setErrorText(null);
              }}
              placeholder={t("compose.toPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              style={[styles.lineInput, { color: theme.colors.foreground, fontSize: fontSizeBase }]}
            />
            {!showCcBcc && (
              <Pressable accessibilityRole="button" onPress={() => setShowCcBcc(true)}>
                <Text style={{ fontSize: fontSizeSm, color: theme.colors.foregroundMuted }}>
                  {t("compose.ccBccToggle")}
                </Text>
              </Pressable>
            )}
          </View>

          {showCcBcc && (
            <>
              <View style={[styles.hairline, { backgroundColor: theme.colors.border }]} />
              <View style={styles.lineRow}>
                <Text style={[styles.lineLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}>
                  {t("mail.cc")}
                </Text>
                <TextInput
                  value={ccText}
                  onChangeText={setCcText}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  style={[styles.lineInput, { color: theme.colors.foreground, fontSize: fontSizeBase }]}
                />
              </View>
              <View style={[styles.hairline, { backgroundColor: theme.colors.border }]} />
              <View style={styles.lineRow}>
                <Text style={[styles.lineLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}>
                  {t("mail.bcc")}
                </Text>
                <TextInput
                  value={bccText}
                  onChangeText={setBccText}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="email-address"
                  style={[styles.lineInput, { color: theme.colors.foreground, fontSize: fontSizeBase }]}
                />
              </View>
            </>
          )}

          <View style={[styles.hairline, { backgroundColor: theme.colors.border }]} />

          <View style={styles.lineRow}>
            <TextInput
              value={subject}
              onChangeText={setSubject}
              placeholder={t("compose.subjectPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={[
                styles.lineInput,
                { color: theme.colors.foreground, fontSize: fontSizeBase, fontWeight: "600" },
              ]}
            />
          </View>
        </View>

        {/* Body editor */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
          ]}
        >
          <TextInput
            value={body}
            onChangeText={setBody}
            placeholder={t("compose.bodyPlaceholder")}
            placeholderTextColor={theme.colors.foregroundMuted}
            multiline
            textAlignVertical="top"
            style={[
              styles.bodyInput,
              { color: theme.colors.foreground, fontSize: fontSizeBase },
            ]}
          />
        </View>

        {/* Attachments */}
        {(existingAttachments.length > 0 || attachments.length > 0) && (
          <View style={styles.attRow}>
            {existingAttachments.map((att) => (
              <View
                key={`existing-${att.id}`}
                style={[
                  styles.attChip,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                ]}
              >
                <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
                <Text
                  numberOfLines={1}
                  style={{ fontSize: fontSizeSm, color: theme.colors.foreground, maxWidth: 160 }}
                >
                  {att.filename}
                </Text>
                <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                  {formatFileSize(att.size)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={isBusy}
                  onPress={() => {
                    if (isBusy) return;
                    setExistingAttachments((prev) => prev.filter((item) => item.id !== att.id));
                  }}
                  style={{ opacity: isBusy ? 0.5 : 1 }}
                >
                  <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
                </Pressable>
              </View>
            ))}
            {attachments.map((att, index) => (
              <View
                key={`${att.filename}-${index}`}
                style={[
                  styles.attChip,
                  { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
                ]}
              >
                <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
                <Text
                  numberOfLines={1}
                  style={{ fontSize: fontSizeSm, color: theme.colors.foreground, maxWidth: 160 }}
                >
                  {att.filename}
                </Text>
                <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                  {formatFileSize(att.size)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={isBusy}
                  onPress={() => {
                    if (isBusy) return;
                    setAttachments((prev) => prev.filter((_, i) => i !== index));
                  }}
                  style={{ opacity: isBusy ? 0.5 : 1 }}
                >
                  <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
                </Pressable>
              </View>
            ))}
          </View>
        )}

        {errorText ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: fontSizeSm }}>{errorText}</Text>
        ) : null}

        {/* Footer */}
        <View style={styles.footer}>
          <View style={styles.footerLeft}>
            {canPickFiles() && (
              <Pressable
                accessibilityRole="button"
                disabled={isBusy}
                onPress={() => void handlePickFiles()}
                style={[
                  styles.iconPill,
                  { backgroundColor: theme.colors.surface2, opacity: isBusy ? 0.5 : 1 },
                ]}
              >
                <Icon name="Paperclip" size={14} color={theme.colors.foreground} />
                <Text style={{ fontSize: fontSizeSm, color: theme.colors.foreground }}>
                  {t("compose.attach")}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              disabled={!accountId || isBusy}
              onPress={() => {
                if (!accountId || isBusy) return;
                draftMutation.mutate();
              }}
              style={[
                styles.iconPill,
                {
                  backgroundColor: theme.colors.surface2,
                  opacity: !accountId || isBusy ? 0.5 : 1,
                },
              ]}
            >
              <Text style={{ fontSize: fontSizeSm, color: theme.colors.foreground }}>
                {t("compose.saveDraft")}
              </Text>
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            disabled={!accountId || isBusy}
            onPress={() => {
              if (!accountId || isBusy) return;
              sendMutation.mutate();
            }}
            style={[
              styles.sendBtn,
              {
                backgroundColor: theme.colors.accent,
                opacity: !accountId || isBusy ? 0.5 : 1,
              },
            ]}
          >
            <Icon name="Send" size={14} color={theme.colors.accentForeground} />
            <Text style={{ fontSize: fontSizeBase, fontWeight: "600", color: theme.colors.accentForeground }}>
              {sendMutation.isPending ? t("compose.sending") : t("compose.send")}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

const styles = StyleSheet.create({
  accountRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  accountPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
  lineRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 9,
    gap: 10,
  },
  lineLabel: {
    minWidth: 42,
    fontWeight: "500",
  },
  lineInput: {
    flex: 1,
    paddingVertical: 2,
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  bodyInput: {
    minHeight: 200,
    padding: 14,
    lineHeight: 22,
  },
  attRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  attChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 2,
  },
  footerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  iconPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  sendBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 999,
  },
});
