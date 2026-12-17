import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { HtmlFrame, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import {
  getAttachmentRpc,
  type AttachmentMeta,
  type MailFormat,
  type MessageDetail,
} from "../shared/contracts";
import {
  formatAddressFull,
  formatAddressShort,
  formatFileSize,
  formatFullDate,
} from "../shared/format";
import { prepareEmailHtmlDocument } from "../shared/html-doc";
import { useEmailTranslation } from "./i18n";
import { openExternal, triggerWebDownload } from "./web";

interface HeaderActionButtonProps {
  icon: string;
  label: string;
  showLabel?: boolean;
  color?: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  theme: PluginHostProps["theme"];
  onPress: () => void;
}

function HeaderActionButton({
  icon,
  label,
  showLabel = true,
  color,
  active,
  danger,
  disabled,
  theme,
  onPress,
}: HeaderActionButtonProps) {
  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fgColor = danger
    ? theme.colors.statusDanger
    : active
      ? theme.colors.accent
      : (color ?? theme.colors.foreground);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.headerActionBtn,
        {
          backgroundColor:
            pressed || active ? theme.colors.surface2 : theme.colors.surface0,
          borderColor: danger
            ? theme.colors.statusDanger
            : active
              ? theme.colors.accent
              : theme.colors.border,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <Icon name={icon} size={13} color={fgColor} />
      {showLabel && (
        <Text
          numberOfLines={1}
          style={{
            fontSize: fontSizeSm - 1,
            fontWeight: active || danger ? "600" : "500",
            color: fgColor,
          }}
        >
          {label}
        </Text>
      )}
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
  defaultFormat: MailFormat;
  blockTrackers: boolean;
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
  defaultFormat,
  blockTrackers,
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
  const [preferPlain, setPreferPlain] = useState(defaultFormat === "txt");
  const [confirmDeleteForever, setConfirmDeleteForever] = useState(false);
  const [attachmentsExpanded, setAttachmentsExpanded] = useState(true);
  const [recipientsExpanded, setRecipientsExpanded] = useState(false);

  const messageKey = message ? `${message.accountId}:${message.id}` : null;

  useEffect(() => {
    setConfirmDeleteForever(false);
    setAttachmentsExpanded(true);
    setRecipientsExpanded(false);
  }, [messageKey]);

  useEffect(() => {
    setPreferPlain(defaultFormat === "txt");
  }, [messageKey, defaultFormat]);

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

  const preparedHtml = useMemo(() => {
    if (!message?.html) return null;
    return prepareEmailHtmlDocument(message.html, theme.colors, {
      showImages: allowImages,
      blockTrackers,
    });
  }, [message?.html, theme.colors, allowImages, blockTrackers]);

  const htmlDocument = preparedHtml?.html ?? null;
  const blockedTrackerCount = preparedHtml?.blockedTotal ?? 0;
  const hasAnyImages = preparedHtml?.hasImages ?? false;
  const effectiveExternalImageOrigins = preparedHtml?.externalImageOrigins ?? [];

  const totalAttachmentSize = useMemo(() => {
    if (!message || message.attachments.length === 0) return 0;
    return message.attachments.reduce((acc, att) => acc + att.size, 0);
  }, [message]);

  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeLg = theme.fontSize?.lg ?? 16;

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
          <View
            style={[
              styles.compactTopBar,
              { backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              onPress={onBack}
              style={[
                styles.headerActionBtn,
                { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
              ]}
            >
              <Icon name="ChevronLeft" size={14} color={theme.colors.accent} />
              <Text style={{ color: theme.colors.foreground, fontSize: fontSizeSm, fontWeight: "500" }}>
                {t("app.back")}
              </Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.emptyWrap}>
          <Icon name="AlertCircle" size={26} color={theme.colors.statusDanger} />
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
              style={[styles.primaryAction, { backgroundColor: theme.colors.accent, marginTop: 4 }]}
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
        <Icon name="MailOpen" size={32} color={theme.colors.border} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}>
          {t("app.selectMessagePrompt")}
        </Text>
      </View>
    );
  }

  const isTrash = message.folder === "trash";
  const isDraft = message.folder === "drafts";
  const hasHtml = Boolean(htmlDocument) && Boolean(HtmlFrame);
  const effectivePlain = !hasHtml || preferPlain;
  const showActionLabels = !compact;
  const toText = message.to.map(formatAddressFull).join(", ");
  const ccText = message.cc ? message.cc.map(formatAddressFull).join(", ") : "";
  const sizeText =
    typeof message.size === "number" && Number.isFinite(message.size) && message.size >= 0
      ? formatFileSize(message.size)
      : "—";
  const toExpandable = message.to.length > 2 || toText.length > 60;
  const ccExpandable = Boolean(message.cc && (message.cc.length > 2 || ccText.length > 60));

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      {/* Thunderbird Message Header Pane (structured metadata + inline action bar) */}
      <View
        style={[
          styles.headerPane,
          {
            backgroundColor: theme.colors.surface1,
            borderBottomColor: theme.colors.border,
            paddingHorizontal: compact ? 12 : 16,
            paddingVertical: compact ? 10 : 12,
          },
        ]}
      >
        {/* Top Row: Back (compact) / Thunderbird Action Buttons */}
        <View style={styles.headerTopRow}>
          {compact && onBack ? (
            <Pressable
              accessibilityRole="button"
              onPress={onBack}
              style={[
                styles.headerActionBtn,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Icon name="ChevronLeft" size={14} color={theme.colors.accent} />
              <Text
                style={{ color: theme.colors.foreground, fontSize: fontSizeSm, fontWeight: "500" }}
              >
                {t("app.back")}
              </Text>
            </Pressable>
          ) : null}

          {/* Thunderbird bordered button bar */}
          <View style={styles.actionBar}>
            {isDraft ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => onEditDraft(message)}
                style={[styles.primaryAction, { backgroundColor: theme.colors.accent }]}
              >
                <Icon name="SquarePen" size={13} color={theme.colors.accentForeground} />
                <Text
                  style={{
                    fontSize: fontSizeSm - 1,
                    fontWeight: "600",
                    color: theme.colors.accentForeground,
                  }}
                >
                  {t("mail.draftEdited")}
                </Text>
              </Pressable>
            ) : (
              <>
                <HeaderActionButton
                  icon="Reply"
                  label={t("mail.reply")}
                  showLabel={showActionLabels}
                  theme={theme}
                  onPress={() => onReply(message, false)}
                />
                {(message.to.length > 1 || (message.cc && message.cc.length > 0)) && (
                  <HeaderActionButton
                    icon="ReplyAll"
                    label={t("mail.replyAll")}
                    showLabel={showActionLabels}
                    theme={theme}
                    onPress={() => onReply(message, true)}
                  />
                )}
                <HeaderActionButton
                  icon="Forward"
                  label={t("mail.forward")}
                  showLabel={showActionLabels}
                  theme={theme}
                  onPress={() => onForward(message)}
                />
              </>
            )}

            <HeaderActionButton
              icon="Star"
              label={message.starred ? t("mail.unstar") : t("mail.star")}
              showLabel={showActionLabels}
              color={message.starred ? "#D97706" : undefined}
              theme={theme}
              onPress={() => onToggleStar(message)}
            />

            {!isDraft && (
              <HeaderActionButton
                icon={message.read ? "Mail" : "MailOpen"}
                label={message.read ? t("mail.markUnread") : t("mail.markRead")}
                showLabel={showActionLabels}
                theme={theme}
                onPress={() => onToggleRead(message)}
              />
            )}

            {isTrash ? (
              <>
                <HeaderActionButton
                  icon="RotateCcw"
                  label={t("mail.restore")}
                  showLabel={showActionLabels}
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
                      styles.primaryAction,
                      {
                        backgroundColor: theme.colors.statusDanger,
                        opacity: deleting ? 0.5 : 1,
                      },
                    ]}
                  >
                    <Icon name="Trash2" size={13} color={theme.colors.accentForeground} />
                    <Text
                      style={{
                        fontSize: fontSizeSm - 1,
                        fontWeight: "600",
                        color: theme.colors.accentForeground,
                      }}
                    >
                      {t("mail.confirmDeleteForever")}
                    </Text>
                  </Pressable>
                ) : (
                  <HeaderActionButton
                    icon="Trash2"
                    label={t("mail.deleteForever")}
                    showLabel={showActionLabels}
                    danger
                    disabled={deleting}
                    theme={theme}
                    onPress={() => setConfirmDeleteForever(true)}
                  />
                )}
              </>
            ) : (
              <HeaderActionButton
                icon="Trash2"
                label={t("mail.trash")}
                showLabel={showActionLabels}
                danger={isDraft}
                disabled={isDraft && deleting}
                theme={theme}
                onPress={() => (isDraft ? onDeleteForever(message) : onMoveTrash(message))}
              />
            )}
          </View>
        </View>

        {/* Full-width wrapping Subject row */}
        <View style={styles.subjectRow}>
          <Text
            selectable
            style={{
              color: theme.colors.foreground,
              fontSize: fontSizeLg,
              fontWeight: "700",
              lineHeight: Math.round(fontSizeLg * 1.3),
              flexShrink: 1,
            }}
          >
            {message.subject || t("mail.noSubject")}
          </Text>
        </View>

        {/* Structured Header Metadata Grid (From / To / Cc / Date / Size) */}
        <View style={[styles.metaGrid, { borderTopColor: theme.colors.border }]}>
          <View style={styles.metaRow}>
            <Text style={[styles.metaLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}>
              {t("mail.from")}
            </Text>
            <View style={styles.metaValueRow}>
              <View
                style={[
                  styles.addressChip,
                  { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
                ]}
              >
                <Text
                  selectable
                  numberOfLines={1}
                  style={{
                    color: theme.colors.foreground,
                    fontSize: fontSizeSm,
                    fontWeight: "600",
                    flexShrink: 1,
                    minWidth: 0,
                  }}
                >
                  {formatAddressShort(message.from)}
                </Text>
                {message.from.address &&
                  message.from.address.toLowerCase() !==
                    formatAddressShort(message.from).toLowerCase() && (
                    <Text
                      selectable
                      numberOfLines={1}
                      style={{
                        color: theme.colors.foregroundMuted,
                        fontSize: fontSizeSm - 1,
                        flexShrink: 1,
                        minWidth: 0,
                      }}
                    >
                      {`<${message.from.address}>`}
                    </Text>
                  )}
              </View>
            </View>
          </View>

          {message.to.length > 0 && (
            <Pressable
              accessibilityRole={toExpandable ? "button" : undefined}
              disabled={!toExpandable}
              onPress={() => setRecipientsExpanded((v) => !v)}
              style={[styles.metaRow, styles.metaRowTop]}
            >
              <Text
                style={[styles.metaLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}
              >
                {t("mail.to")}
              </Text>
              <Text
                selectable
                numberOfLines={recipientsExpanded ? undefined : 2}
                style={{
                  color: theme.colors.foreground,
                  fontSize: fontSizeSm,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {toText}
              </Text>
              {toExpandable && (
                <View style={styles.metaChevron}>
                  <Icon
                    name={recipientsExpanded ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                </View>
              )}
            </Pressable>
          )}

          {message.cc && message.cc.length > 0 && (
            <Pressable
              accessibilityRole={ccExpandable ? "button" : undefined}
              disabled={!ccExpandable}
              onPress={() => setRecipientsExpanded((v) => !v)}
              style={[styles.metaRow, styles.metaRowTop]}
            >
              <Text
                style={[styles.metaLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}
              >
                {t("mail.cc")}
              </Text>
              <Text
                selectable
                numberOfLines={recipientsExpanded ? undefined : 2}
                style={{
                  color: theme.colors.foregroundMuted,
                  fontSize: fontSizeSm,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {ccText}
              </Text>
              {ccExpandable && (
                <View style={styles.metaChevron}>
                  <Icon
                    name={recipientsExpanded ? "ChevronDown" : "ChevronRight"}
                    size={13}
                    color={theme.colors.foregroundMuted}
                  />
                </View>
              )}
            </Pressable>
          )}

          <View style={styles.metaRow}>
            <Text
              style={[styles.metaLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}
            >
              {t("mail.date")}
            </Text>
            <Text
              selectable
              style={{
                color: theme.colors.foreground,
                fontSize: fontSizeSm,
                flex: 1,
                minWidth: 0,
              }}
            >
              {formatFullDate(message.date, locale)}
            </Text>
          </View>

          <View style={styles.metaRow}>
            <Text
              style={[styles.metaLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}
            >
              {t("mail.size")}
            </Text>
            <Text
              selectable
              style={{
                color: theme.colors.foreground,
                fontSize: fontSizeSm,
                flex: 1,
                minWidth: 0,
              }}
            >
              {sizeText}
            </Text>
          </View>

          {/* Mail format switcher at the bottom of meta (right above message body) */}
          <View style={styles.metaRow}>
            <Text
              style={[styles.metaLabel, { color: theme.colors.foregroundMuted, fontSize: fontSizeSm }]}
            >
              {t("mail.format")}
            </Text>
            <View style={styles.metaValueRow}>
              <View
                style={[
                  styles.formatSegment,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mail.formatHtml")}
                  disabled={!hasHtml}
                  onPress={() => setPreferPlain(false)}
                  style={[
                    styles.formatSegmentBtn,
                    !effectivePlain && { backgroundColor: theme.colors.surface2 },
                    !hasHtml && { opacity: 0.45 },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: fontSizeSm - 1,
                      fontWeight: !effectivePlain ? "600" : "500",
                      color: !effectivePlain
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted,
                    }}
                  >
                    {t("mail.formatHtml")}
                  </Text>
                </Pressable>
                <View
                  style={[styles.formatSegmentDivider, { backgroundColor: theme.colors.border }]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mail.formatTxt")}
                  onPress={() => setPreferPlain(true)}
                  style={[
                    styles.formatSegmentBtn,
                    effectivePlain && { backgroundColor: theme.colors.surface2 },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: fontSizeSm - 1,
                      fontWeight: effectivePlain ? "600" : "500",
                      color: effectivePlain
                        ? theme.colors.accent
                        : theme.colors.foregroundMuted,
                    }}
                  >
                    {t("mail.formatTxt")}
                  </Text>
                </Pressable>
              </View>

              {!effectivePlain && blockTrackers && blockedTrackerCount > 0 && (
                <View
                  style={[
                    styles.trackerBadge,
                    {
                      backgroundColor: theme.colors.surface0,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Icon name="ShieldCheck" size={12} color={theme.colors.accent} />
                  <Text
                    style={{
                      color: theme.colors.foregroundMuted,
                      fontSize: fontSizeSm - 1,
                    }}
                  >
                    {blockedTrackerCount === 1
                      ? t("mail.trackerBlockedSingle")
                      : t("mail.trackersBlocked", { count: blockedTrackerCount })}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>
      </View>

      {/* HTML Hidden Images Notice Bar */}
      {!effectivePlain && hasAnyImages && !allowImages && (
        <View
          style={[
            styles.remoteBar,
            {
              backgroundColor: theme.colors.surface2,
              borderBottomColor: theme.colors.border,
              borderLeftColor: theme.colors.statusWarning,
            },
          ]}
        >
          <Icon name="ShieldAlert" size={15} color={theme.colors.statusWarning} />
          <Text
            style={{
              flexShrink: 1,
              color: theme.colors.foreground,
              fontSize: fontSizeSm,
            }}
          >
            {t("mail.remoteBlockedBanner")}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mail.loadImages")}
            hitSlop={6}
            onPress={() => setAllowImages(true)}
            style={({ pressed }) => [
              styles.remoteImagesLink,
              { opacity: pressed ? 0.55 : 1 },
            ]}
          >
            <Text
              style={{
                color: theme.colors.accent,
                fontSize: fontSizeSm,
                textDecorationLine: "underline",
              }}
            >
              {t("mail.loadImages")}
            </Text>
          </Pressable>
        </View>
      )}

      {/* Scrollable Email Body Canvas */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ padding: compact ? 14 : 20 }}
      >
        {!effectivePlain && htmlDocument ? (
          <HtmlFrame
            key={`${message.accountId}:${message.id}-${allowImages ? "img" : "noimg"}-${blockTrackers ? "notrk" : "trk"}`}
            html={htmlDocument}
            csp={
              allowImages && effectiveExternalImageOrigins.length > 0
                ? { resourceDomains: effectiveExternalImageOrigins }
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
              lineHeight: fontSizeBase * 1.6,
            }}
          >
            {message.text || ""}
          </Text>
        )}
      </ScrollView>

      {/* Classic Thunderbird Bottom Attachment Pane */}
      {message.attachments.length > 0 && (
        <View
          style={[
            styles.attachmentPane,
            { backgroundColor: theme.colors.surface1, borderTopColor: theme.colors.border },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            onPress={() => setAttachmentsExpanded((v) => !v)}
            style={styles.attachmentHeader}
          >
            <Icon
              name={attachmentsExpanded ? "ChevronDown" : "ChevronRight"}
              size={14}
              color={theme.colors.foregroundMuted}
            />
            <Icon name="Paperclip" size={13} color={theme.colors.accent} />
            <Text style={{ fontSize: fontSizeSm, fontWeight: "600", color: theme.colors.foreground }}>
              {message.attachments.length === 1
                ? t("mail.attachmentSingle")
                : `${message.attachments.length} ${t("mail.attachmentsLabel")}`}
            </Text>
            <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
              ({formatFileSize(totalAttachmentSize)})
            </Text>
          </Pressable>

          {attachmentsExpanded && (
            <View style={styles.attGrid}>
              {message.attachments.map((att) => (
                <Pressable
                  key={att.id}
                  accessibilityRole="button"
                  disabled={downloadMutation.isPending}
                  onPress={() => {
                    if (downloadMutation.isPending) return;
                    downloadMutation.mutate(att);
                  }}
                  style={({ pressed }) => [
                    styles.attTile,
                    {
                      backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
                      borderColor: theme.colors.border,
                      opacity: downloadMutation.isPending ? 0.6 : 1,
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
                  <Icon name="Download" size={12} color={theme.colors.foregroundMuted} />
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  emptyWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
  },
  compactTopBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  headerPane: {
    borderBottomWidth: 1,
    gap: 8,
  },
  headerTopRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: 8,
  },
  subjectRow: {
    width: "100%",
    minWidth: 0,
  },
  actionBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  headerActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 4,
    borderWidth: 1,
  },
  formatSegment: {
    flexDirection: "row",
    alignItems: "center",
    height: 24,
    borderRadius: 4,
    borderWidth: 1,
    overflow: "hidden",
  },
  formatSegmentBtn: {
    height: "100%",
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  formatSegmentDivider: {
    width: StyleSheet.hairlineWidth,
    height: "100%",
  },
  trackerBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 24,
    paddingHorizontal: 7,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  primaryAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 4,
  },
  metaGrid: {
    paddingTop: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  metaRowTop: {
    alignItems: "flex-start",
  },
  metaChevron: {
    paddingTop: 2,
  },
  metaLabel: {
    width: 52,
    textAlign: "right",
    fontWeight: "600",
  },
  metaValueRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  addressChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "100%",
  },
  remoteBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderLeftWidth: 3,
  },
  remoteImagesLink: {
    paddingVertical: 1,
  },
  scroll: {
    flex: 1,
  },
  attachmentPane: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 8,
  },
  attachmentHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  attGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  attTile: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 4,
    borderWidth: 1,
  },
});
