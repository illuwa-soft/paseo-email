import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { HtmlFrame, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import {
  getAttachmentRpc,
  type AttachmentMeta,
  type MessageDetail,
} from "../shared/contracts";
import {
  avatarColorForAddress,
  formatAddressFull,
  formatAddressShort,
  formatFileSize,
  formatFullDate,
  getInitials,
} from "../shared/format";
import { buildEmailHtmlDocument } from "../shared/html-doc";
import { useEmailTranslation } from "./i18n";
import { openExternal, triggerWebDownload } from "./web";

interface ToolbarButtonProps {
  icon: string;
  label: string;
  color?: string;
  disabled?: boolean;
  theme: PluginHostProps["theme"];
  onPress: () => void;
}

function ToolbarButton({
  icon,
  label,
  color,
  disabled,
  theme,
  onPress,
}: ToolbarButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.toolBtn,
        pressed && !disabled && { backgroundColor: theme.colors.surface2 },
        disabled && { opacity: 0.5 },
      ]}
    >
      <Icon name={icon} size={17} color={color ?? theme.colors.foregroundMuted} />
    </Pressable>
  );
}

interface MailDetailProps {
  message: MessageDetail | null;
  loading: boolean;
  error?: Error | null;
  onRetry?: () => void;
  deleting?: boolean;
  theme: PluginHostProps["theme"];
  compact: boolean;
  autoLoadImages: boolean;
  onBack?: () => void;
  onReply: (message: MessageDetail, all: boolean) => void;
  onForward: (message: MessageDetail) => void;
  onEditDraft: (message: MessageDetail) => void;
  onToggleStar: (message: MessageDetail) => void;
  onToggleRead: (message: MessageDetail) => void;
  onMoveTrash: (message: MessageDetail) => void;
  onRestore: (message: MessageDetail) => void;
  onDeleteForever: (message: MessageDetail) => void;
}

export function MailDetail({
  message,
  loading,
  error,
  onRetry,
  deleting,
  theme,
  compact,
  autoLoadImages,
  onBack,
  onReply,
  onForward,
  onEditDraft,
  onToggleStar,
  onToggleRead,
  onMoveTrash,
  onRestore,
  onDeleteForever,
}: MailDetailProps) {
  const { t, locale } = useEmailTranslation();
  const toast = useToast();
  const getAttachment = useRpc(getAttachmentRpc);

  const [allowImages, setAllowImages] = useState(autoLoadImages);
  const [preferPlain, setPreferPlain] = useState(false);
  const [confirmDeleteForever, setConfirmDeleteForever] = useState(false);

  const messageKey = message ? `${message.accountId}:${message.id}` : null;

  useEffect(() => {
    setPreferPlain(false);
    setConfirmDeleteForever(false);
  }, [messageKey]);

  useEffect(() => {
    setAllowImages(autoLoadImages);
  }, [messageKey, autoLoadImages]);

  const handleFrameMessage = useCallback((payload: unknown) => {
    if (
      payload &&
      typeof payload === "object" &&
      "type" in payload &&
      (payload as { type?: unknown }).type === "paseo-email:open-link" &&
      "url" in payload &&
      typeof (payload as { url?: unknown }).url === "string"
    ) {
      void openExternal((payload as { url: string }).url).catch(() => {});
    }
  }, []);

  const downloadMutation = useMutation({
    mutationFn: async (att: AttachmentMeta) => {
      if (!message) return;
      const saveToDownloads = Platform.OS !== "web";
      const res = await getAttachment({
        accountId: message.accountId,
        messageId: message.id,
        attachmentId: att.id,
        saveToDownloads,
      });
      if (res.contentBase64 && Platform.OS === "web") {
        triggerWebDownload(res.filename, res.contentType, res.contentBase64);
      }
      return res;
    },
    onSuccess: (res) => {
      if (res?.savedPath) {
        toast.show(`${t("mail.savedToHostDownloads")}: ${res.filename}`, { variant: "success" });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const htmlDocument = useMemo(() => {
    if (!message?.html) return null;
    return buildEmailHtmlDocument(message.html, theme.colors);
  }, [message?.html, theme.colors]);

  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeXl = theme.fontSize?.xl ?? 19;

  if (loading && !message) {
    return (
      <View style={[styles.emptyWrap, { backgroundColor: theme.colors.surface0 }]}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}>
          {t("app.loading")}
        </Text>
      </View>
    );
  }

  if (error && !message) {
    return (
      <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
        {compact && onBack ? (
          <View style={[styles.toolbar, { borderBottomColor: theme.colors.border }]}>
            <Pressable accessibilityRole="button" onPress={onBack} style={styles.backBtn}>
              <Icon name="ChevronLeft" size={18} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.accent, fontSize: fontSizeBase, fontWeight: "500" }}>
                {t("app.back")}
              </Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.emptyWrap}>
          <Icon name="AlertCircle" size={28} color={theme.colors.statusDanger} />
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: fontSizeBase,
              fontWeight: "600",
              textAlign: "center",
            }}
          >
            {t("mail.loadError")}
          </Text>
          {error.message ? (
            <Text
              style={{
                color: theme.colors.foregroundMuted,
                fontSize: fontSizeSm,
                textAlign: "center",
              }}
            >
              {error.message}
            </Text>
          ) : null}
          {onRetry ? (
            <Pressable
              accessibilityRole="button"
              onPress={onRetry}
              style={[styles.pillAction, { backgroundColor: theme.colors.accent, marginTop: 4 }]}
            >
              <Icon name="RefreshCw" size={13} color={theme.colors.accentForeground} />
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: fontSizeSm,
                  fontWeight: "600",
                }}
              >
                {t("app.retry")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }

  if (!message) {
    return (
      <View style={[styles.emptyWrap, { backgroundColor: theme.colors.surface0 }]}>
        <Icon name="Mail" size={34} color={theme.colors.border} />
      </View>
    );
  }

  const isTrash = message.folder === "trash";
  const isDraft = message.folder === "drafts";
  const hasHtml = Boolean(htmlDocument) && typeof HtmlFrame === "function";

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      {/* Minimal action toolbar */}
      <View style={[styles.toolbar, { borderBottomColor: theme.colors.border }]}>
        <View style={styles.toolbarGroup}>
          {compact && onBack ? (
            <Pressable
              accessibilityRole="button"
              onPress={onBack}
              style={styles.backBtn}
            >
              <Icon name="ChevronLeft" size={18} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.accent, fontSize: fontSizeBase, fontWeight: "500" }}>
                {t("app.back")}
              </Text>
            </Pressable>
          ) : null}

          {isDraft ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => onEditDraft(message)}
              style={[styles.pillAction, { backgroundColor: theme.colors.accent }]}
            >
              <Icon name="SquarePen" size={13} color={theme.colors.accentForeground} />
              <Text style={{ fontSize: fontSizeSm, fontWeight: "600", color: theme.colors.accentForeground }}>
                {t("mail.draftEdited")}
              </Text>
            </Pressable>
          ) : (
            <>
              <ToolbarButton
                icon="Reply"
                label={t("mail.reply")}
                theme={theme}
                onPress={() => onReply(message, false)}
              />
              {(message.to.length > 1 || (message.cc && message.cc.length > 0)) && (
                <ToolbarButton
                  icon="ReplyAll"
                  label={t("mail.replyAll")}
                  theme={theme}
                  onPress={() => onReply(message, true)}
                />
              )}
              <ToolbarButton
                icon="Forward"
                label={t("mail.forward")}
                theme={theme}
                onPress={() => onForward(message)}
              />
            </>
          )}
        </View>

        <View style={styles.toolbarGroup}>
          {hasHtml && (
            <Pressable
              accessibilityRole="button"
              onPress={() => setPreferPlain((v) => !v)}
              style={[styles.subtlePill, { backgroundColor: theme.colors.surface1 }]}
            >
              <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                {preferPlain ? t("mail.richView") : t("mail.plainText")}
              </Text>
            </Pressable>
          )}
          <ToolbarButton
            icon="Star"
            label={message.starred ? t("mail.unstar") : t("mail.star")}
            color={message.starred ? theme.colors.statusWarning : theme.colors.foregroundMuted}
            theme={theme}
            onPress={() => onToggleStar(message)}
          />
          {!isDraft && (
            <ToolbarButton
              icon={message.read ? "Mail" : "MailOpen"}
              label={message.read ? t("mail.markUnread") : t("mail.markRead")}
              theme={theme}
              onPress={() => onToggleRead(message)}
            />
          )}
          {isTrash ? (
            <>
              <ToolbarButton
                icon="RotateCcw"
                label={t("mail.restore")}
                theme={theme}
                onPress={() => onRestore(message)}
              />
              {confirmDeleteForever ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mail.confirmDeleteForever")}
                  disabled={deleting}
                  onPress={() => onDeleteForever(message)}
                  style={[
                    styles.pillAction,
                    {
                      backgroundColor: theme.colors.statusDanger,
                      opacity: deleting ? 0.5 : 1,
                    },
                  ]}
                >
                  <Icon name="Trash2" size={13} color={theme.colors.accentForeground} />
                  <Text
                    style={{
                      fontSize: fontSizeSm,
                      fontWeight: "600",
                      color: theme.colors.accentForeground,
                    }}
                  >
                    {t("mail.confirmDeleteForever")}
                  </Text>
                </Pressable>
              ) : (
                <ToolbarButton
                  icon="Trash2"
                  label={t("mail.deleteForever")}
                  color={theme.colors.statusDanger}
                  disabled={deleting}
                  theme={theme}
                  onPress={() => setConfirmDeleteForever(true)}
                />
              )}
            </>
          ) : (
            <ToolbarButton
              icon="Trash2"
              label={t("mail.trash")}
              disabled={isDraft && deleting}
              theme={theme}
              onPress={() => (isDraft ? onDeleteForever(message) : onMoveTrash(message))}
            />
          )}
        </View>
      </View>

      {/* Scrollable email body */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ padding: compact ? 16 : 28, gap: 18 }}
      >
        {/* Subject */}
        <Text
          selectable
          style={{
            color: theme.colors.foreground,
            fontSize: fontSizeXl,
            fontWeight: "700",
            lineHeight: fontSizeXl * 1.32,
          }}
        >
          {message.subject || t("mail.noSubject")}
        </Text>

        {/* Sender / Recipient Header */}
        <View style={styles.senderRow}>
          <View
            style={[
              styles.avatar,
              { backgroundColor: avatarColorForAddress(message.from.address) },
            ]}
          >
            <Text style={styles.avatarText}>{getInitials(message.from)}</Text>
          </View>

          <View style={styles.senderMeta}>
            <View style={styles.senderTopLine}>
              <Text
                selectable
                numberOfLines={1}
                style={{
                  color: theme.colors.foreground,
                  fontSize: fontSizeBase,
                  fontWeight: "600",
                  flex: 1,
                }}
              >
                {formatAddressShort(message.from)}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}>
                {formatFullDate(message.date, locale)}
              </Text>
            </View>
            <Text
              selectable
              numberOfLines={1}
              style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}
            >
              {message.from.address}
            </Text>
            {message.to.length > 0 && (
              <Text
                selectable
                numberOfLines={2}
                style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm, marginTop: 2 }}
              >
                {t("mail.to")}: {message.to.map(formatAddressFull).join(", ")}
              </Text>
            )}
            {message.cc && message.cc.length > 0 && (
              <Text
                selectable
                numberOfLines={2}
                style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}
              >
                {t("mail.cc")}: {message.cc.map(formatAddressFull).join(", ")}
              </Text>
            )}
          </View>
        </View>

        {/* Attachments */}
        {message.attachments.length > 0 && (
          <View style={styles.attGrid}>
            {message.attachments.map((att) => (
              <Pressable
                key={att.id}
                accessibilityRole="button"
                onPress={() => downloadMutation.mutate(att)}
                style={[
                  styles.attPill,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Icon name="Paperclip" size={13} color={theme.colors.accent} />
                <Text
                  numberOfLines={1}
                  style={{ color: theme.colors.foreground, fontSize: fontSizeSm, maxWidth: 190 }}
                >
                  {att.filename}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {formatFileSize(att.size)}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* Remote images pill (only when blocked) */}
        {hasHtml && !preferPlain && message.hasExternalImages && !allowImages && (
          <View style={styles.imagePromptRow}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setAllowImages(true)}
              style={[
                styles.subtlePill,
                {
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                },
              ]}
            >
              <Icon name="Image" size={13} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.foreground, fontSize: fontSizeSm, fontWeight: "500" }}>
                {t("mail.loadImages")}
              </Text>
            </Pressable>
          </View>
        )}

        <View style={[styles.hairline, { backgroundColor: theme.colors.border }]} />

        {/* Body */}
        {hasHtml && !preferPlain && htmlDocument ? (
          <HtmlFrame
            key={`${message.accountId}:${message.id}-${allowImages ? "img" : "noimg"}`}
            html={htmlDocument}
            csp={
              allowImages && message.externalImageOrigins.length > 0
                ? { resourceDomains: message.externalImageOrigins }
                : undefined
            }
            autoHeight={{ min: 120, max: 4000 }}
            onMessage={handleFrameMessage}
          />
        ) : (
          <Text
            selectable
            style={{
              color: theme.colors.foreground,
              fontSize: fontSizeBase,
              lineHeight: fontSizeBase * 1.65,
            }}
          >
            {message.text || ""}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
  },
  emptyWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toolbarGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  backBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    paddingRight: 10,
    paddingVertical: 4,
  },
  toolBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  pillAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  subtlePill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  scroll: {
    flex: 1,
  },
  senderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
  },
  senderMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  senderTopLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  attGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  attPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  imagePromptRow: {
    flexDirection: "row",
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
});
