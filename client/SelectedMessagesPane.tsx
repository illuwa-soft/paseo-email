import type { PluginHostProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ExportFormat, FolderId, MessageSummary, StoredFolder } from "../shared/contracts";
import { formatAddressShort, formatShortDate } from "../shared/format";
import { useEmailTranslation } from "./i18n";
import type { MoveFolderOption } from "./MailDetail";
import { useRowHover } from "./MessageListRow";

interface ActionBtnProps {
  icon: string;
  trailingIcon?: string;
  label: string;
  showLabel?: boolean;
  color?: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  theme: PluginHostProps["theme"];
  onPress: () => void;
}

function BatchActionButton({
  icon,
  trailingIcon,
  label,
  showLabel = true,
  color,
  active,
  danger,
  disabled,
  theme,
  onPress,
}: ActionBtnProps) {
  const [hovered, setHovered] = useState(false);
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
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionBtn,
        {
          backgroundColor:
            pressed || hovered || active ? theme.colors.surface2 : theme.colors.surface0,
          borderColor: danger
            ? theme.colors.statusDanger
            : active
              ? theme.colors.accent
              : hovered
                ? theme.colors.foregroundMuted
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
      {trailingIcon ? <Icon name={trailingIcon} size={11} color={fgColor} /> : null}
    </Pressable>
  );
}

interface SelectedItemRowProps {
  item: MessageSummary;
  correspondent: string;
  accountColor?: string;
  showAccountDot: boolean;
  locale: string;
  theme: PluginHostProps["theme"];
  onOpen: (item: MessageSummary) => void;
  onDeselect: (item: MessageSummary) => void;
}

const SelectedItemRow = memo(function SelectedItemRow({
  item,
  correspondent,
  accountColor,
  showAccountDot,
  locale,
  theme,
  onOpen,
  onDeselect,
}: SelectedItemRowProps) {
  const { t } = useEmailTranslation();
  const [removeHovered, setRemoveHovered] = useState(false);
  const {
    hovered,
    handlePointerEnter,
    handlePointerLeave,
    handleChildHoverIn,
    handleChildHoverOut,
  } = useRowHover();

  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const isUnread = !item.read;

  return (
    <View
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      style={[
        styles.itemCard,
        {
          backgroundColor: hovered ? theme.colors.surface1 : theme.colors.surface0,
          borderColor: hovered ? theme.colors.foregroundMuted : theme.colors.border,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        onHoverIn={handleChildHoverIn}
        onHoverOut={handleChildHoverOut}
        onPress={() => onOpen(item)}
        style={({ pressed }) => [
          styles.itemBody,
          { opacity: pressed ? 0.85 : 1 },
        ]}
      >
        <View style={styles.itemTopRow}>
          {showAccountDot && (
            <View
              style={[
                styles.accountDot,
                { backgroundColor: accountColor ?? theme.colors.border },
              ]}
            />
          )}
          {isUnread && (
            <View
              style={[
                styles.unreadDot,
                { backgroundColor: theme.colors.statusSuccess },
              ]}
            />
          )}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "600",
              color: theme.colors.foreground,
            }}
          >
            {correspondent}
          </Text>
          {item.starred && <Icon name="Star" size={12} color="#D97706" />}
          {item.hasAttachments && (
            <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
          )}
          <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
            {formatShortDate(item.date, locale)}
          </Text>
        </View>

        <Text
          numberOfLines={1}
          style={{
            fontSize: fontSizeSm + 1,
            fontWeight: isUnread ? "700" : "400",
            color: theme.colors.foreground,
          }}
        >
          {item.subject || t("mail.noSubject")}
        </Text>

        {item.snippet ? (
          <Text
            numberOfLines={2}
            style={{
              fontSize: fontSizeSm,
              color: theme.colors.foregroundMuted,
              lineHeight: Math.round(fontSizeSm * 1.4),
            }}
          >
            {item.snippet}
          </Text>
        ) : null}
      </Pressable>

      <View style={styles.removeBtnWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mail.removeSelection")}
          hitSlop={6}
          onHoverIn={() => {
            setRemoveHovered(true);
            handleChildHoverIn();
          }}
          onHoverOut={() => {
            setRemoveHovered(false);
            handleChildHoverOut();
          }}
          onPress={(e) => {
            e.stopPropagation?.();
            onDeselect(item);
          }}
          style={({ pressed }) => [
            styles.removeBtn,
            {
              backgroundColor:
                pressed || removeHovered ? theme.colors.surface2 : "transparent",
            },
          ]}
        >
          <Icon
            name="X"
            size={13}
            color={removeHovered ? theme.colors.foreground : theme.colors.foregroundMuted}
          />
        </Pressable>
      </View>
    </View>
  );
});

export interface SelectedMessagesPaneProps {
  messages: MessageSummary[];
  visibleCheckedCount: number;
  totalVisibleCount: number;
  folder: FolderId;
  showAccountDot: boolean;
  accountColorMap: Map<string, string>;
  busy: boolean;
  theme: PluginHostProps["theme"];
  compact: boolean;
  onBack?: () => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onDeselect: (item: MessageSummary) => void;
  onOpenMessage: (item: MessageSummary) => void;
  onBatchStar: (starred: boolean) => void;
  onBatchRead: (read: boolean) => void;
  onBatchMoveTrash: () => void;
  onBatchRestore: () => void;
  onBatchDeleteForever: () => void;
  onBatchArchive?: () => void;
  onBatchMarkSpam?: () => void;
  onBatchNotSpam?: () => void;
  moveOptions?: MoveFolderOption[];
  onBatchMoveToFolder?: (target: {
    folder: StoredFolder;
    remoteMailbox?: string;
    label: string;
  }) => void;
  allowIncomingFolderActions?: boolean;
  onBatchExport: (format: ExportFormat) => void;
  exporting?: boolean;
}

export function SelectedMessagesPane({
  messages,
  visibleCheckedCount,
  totalVisibleCount,
  folder,
  showAccountDot,
  accountColorMap,
  busy,
  theme,
  compact,
  onBack,
  onSelectAll,
  onClearSelection,
  onDeselect,
  onOpenMessage,
  onBatchStar,
  onBatchRead,
  onBatchMoveTrash,
  onBatchRestore,
  onBatchDeleteForever,
  onBatchArchive,
  onBatchMarkSpam,
  onBatchNotSpam,
  moveOptions,
  onBatchMoveToFolder,
  allowIncomingFolderActions = true,
  onBatchExport,
  exporting = false,
}: SelectedMessagesPaneProps) {
  const { t, locale } = useEmailTranslation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [moveMenuOpen, setMoveMenuOpen] = useState(false);
  const [actionBarWidth, setActionBarWidth] = useState(0);
  const [exportBtnX, setExportBtnX] = useState(0);
  const [moveBtnX, setMoveBtnX] = useState(0);

  const selectionSignature = useMemo(
    () => messages.map((m) => `${m.accountId}:${m.id}:${m.folder}`).join(","),
    [messages],
  );

  useEffect(() => {
    setConfirmDelete(false);
    setExportMenuOpen(false);
    setMoveMenuOpen(false);
  }, [selectionSignature, folder]);

  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;
  const isTrash = folder === "trash";
  const isSpam = folder === "spam";
  const isArchive = folder === "archive";
  const isPermanentDeleteView = isTrash || isSpam;
  const hasActionableMoveOptions = (moveOptions ?? []).some((opt) => !opt.isCurrent);
  const effectiveMoveMenuOpen = moveMenuOpen && hasActionableMoveOptions;
  const anyActionMenuOpen = exportMenuOpen || effectiveMoveMenuOpen;
  const builtinMoveOptions = (moveOptions ?? []).filter((opt) => !opt.isCustom);
  const customMoveOptions = (moveOptions ?? []).filter((opt) => opt.isCustom);
  const allStarred = messages.length > 0 && messages.every((m) => m.starred);
  const nonDrafts = messages.filter((m) => m.folder !== "drafts");
  const hasUnread = nonDrafts.some((m) => !m.read);
  const hasRead = nonDrafts.some((m) => m.read);
  const allDrafts = messages.length > 0 && nonDrafts.length === 0;
  const hasDrafts = messages.length > 0 && nonDrafts.length < messages.length;
  const showActionLabels = !compact;

  const getCorrespondent = useCallback(
    (item: MessageSummary): string => {
      if (item.folder === "sent" || item.folder === "drafts") {
        return item.to.length > 0
          ? item.to.map(formatAddressShort).join(", ")
          : t("compose.toPlaceholder");
      }
      return formatAddressShort(item.from);
    },
    [t],
  );

  const keyExtractor = useCallback((item: MessageSummary) => `${item.accountId}:${item.id}`, []);

  const renderItem = useCallback(
    ({ item }: { item: MessageSummary }) => (
      <SelectedItemRow
        item={item}
        correspondent={getCorrespondent(item)}
        accountColor={accountColorMap.get(item.accountId)}
        showAccountDot={showAccountDot}
        locale={locale}
        theme={theme}
        onOpen={onOpenMessage}
        onDeselect={onDeselect}
      />
    ),
    [
      getCorrespondent,
      accountColorMap,
      showAccountDot,
      locale,
      theme,
      onOpenMessage,
      onDeselect,
    ],
  );

  const listExtraData = useMemo(
    () => ({ accountColorMap, showAccountDot, locale, theme }),
    [accountColorMap, showAccountDot, locale, theme],
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      <View
        style={[
          styles.headerPane,
          {
            backgroundColor: theme.colors.surface1,
            borderBottomColor: theme.colors.border,
            paddingHorizontal: compact ? 12 : 16,
            paddingVertical: compact ? 10 : 12,
            zIndex: anyActionMenuOpen ? 30 : 1,
          },
        ]}
      >
        <View style={styles.titleRow}>
          {compact && onBack ? (
            <Pressable
              accessibilityRole="button"
              onPress={onBack}
              style={[
                styles.actionBtn,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Icon name="ChevronLeft" size={14} color={theme.colors.accent} />
              <Text
                style={{
                  color: theme.colors.foreground,
                  fontSize: fontSizeSm,
                  fontWeight: "500",
                }}
              >
                {t("app.back")}
              </Text>
            </Pressable>
          ) : null}

          <View style={styles.titleLeft}>
            <Icon name="CheckSquare" size={16} color={theme.colors.accent} />
            <Text
              numberOfLines={1}
              style={{
                color: theme.colors.foreground,
                fontSize: fontSizeBase,
                fontWeight: "700",
              }}
            >
              {t("mail.selectedHeading")}
            </Text>
            <View style={[styles.countPill, { backgroundColor: theme.colors.accent }]}>
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "700",
                  color: theme.colors.accentForeground,
                }}
              >
                {messages.length}
              </Text>
            </View>
          </View>

          <View style={styles.titleRight}>
            {visibleCheckedCount < totalVisibleCount && (
              <BatchActionButton
                icon="CheckCheck"
                label={t("mail.selectAll")}
                showLabel
                disabled={busy}
                theme={theme}
                onPress={onSelectAll}
              />
            )}
            <BatchActionButton
              icon="X"
              label={t("mail.clearSelection")}
              showLabel
              disabled={busy}
              theme={theme}
              onPress={onClearSelection}
            />
          </View>
        </View>

        <View
          onLayout={(e) => setActionBarWidth(e.nativeEvent.layout.width)}
          style={[styles.actionBar, { zIndex: anyActionMenuOpen ? 30 : 1 }]}
        >
          <BatchActionButton
            icon="Star"
            label={allStarred ? t("mail.unstar") : t("mail.star")}
            showLabel={showActionLabels}
            color={allStarred ? "#D97706" : undefined}
            disabled={busy}
            theme={theme}
            onPress={() => onBatchStar(!allStarred)}
          />

          {hasUnread && (
            <BatchActionButton
              icon="MailOpen"
              label={t("mail.markRead")}
              showLabel={showActionLabels}
              disabled={busy}
              theme={theme}
              onPress={() => onBatchRead(true)}
            />
          )}

          {hasRead && (
            <BatchActionButton
              icon="Mail"
              label={t("mail.markUnread")}
              showLabel={showActionLabels}
              disabled={busy}
              theme={theme}
              onPress={() => onBatchRead(false)}
            />
          )}

          <View
            onLayout={(e) => setExportBtnX(e.nativeEvent.layout.x)}
            style={styles.exportWrap}
          >
            <BatchActionButton
              icon="Download"
              trailingIcon="ChevronDown"
              label={exporting ? t("mail.exporting") : t("mail.export")}
              showLabel={showActionLabels}
              active={exportMenuOpen}
              disabled={busy || exporting || messages.length === 0}
              theme={theme}
              onPress={() => {
                setMoveMenuOpen(false);
                setExportMenuOpen((v) => !v);
              }}
            />
            {exportMenuOpen && (
              <View
                style={[
                  styles.exportDropdown,
                  actionBarWidth > 0 && exportBtnX + 180 > actionBarWidth
                    ? styles.exportDropdownRight
                    : styles.exportDropdownLeft,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mail.exportPdf")}
                  onPress={() => {
                    setExportMenuOpen(false);
                    onBatchExport("pdf");
                  }}
                  style={({ pressed }) => [
                    styles.exportMenuItem,
                    pressed && { backgroundColor: theme.colors.surface2 },
                  ]}
                >
                  <Icon name="FileText" size={14} color={theme.colors.accent} />
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: fontSizeSm,
                      fontWeight: "500",
                      color: theme.colors.foreground,
                    }}
                  >
                    {t("mail.exportPdf")}
                  </Text>
                  <Text style={{ fontSize: 10, color: theme.colors.foregroundMuted }}>.pdf</Text>
                </Pressable>
                <View
                  style={[styles.exportMenuDivider, { backgroundColor: theme.colors.border }]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mail.exportEml")}
                  onPress={() => {
                    setExportMenuOpen(false);
                    onBatchExport("eml");
                  }}
                  style={({ pressed }) => [
                    styles.exportMenuItem,
                    pressed && { backgroundColor: theme.colors.surface2 },
                  ]}
                >
                  <Icon name="FileCode2" size={14} color={theme.colors.accent} />
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      fontSize: fontSizeSm,
                      fontWeight: "500",
                      color: theme.colors.foreground,
                    }}
                  >
                    {t("mail.exportEml")}
                  </Text>
                  <Text style={{ fontSize: 10, color: theme.colors.foregroundMuted }}>.eml</Text>
                </Pressable>
              </View>
            )}
          </View>

          {!allDrafts &&
            allowIncomingFolderActions &&
            !isArchive &&
            !isPermanentDeleteView &&
            onBatchArchive && (
              <BatchActionButton
                icon="Archive"
                label={t("mail.archive")}
                showLabel={showActionLabels}
                disabled={busy}
                theme={theme}
                onPress={onBatchArchive}
              />
            )}

          {!allDrafts && allowIncomingFolderActions && !isPermanentDeleteView && onBatchMarkSpam && (
            <BatchActionButton
              icon="ShieldAlert"
              label={t("mail.markSpam")}
              showLabel={showActionLabels}
              disabled={busy}
              theme={theme}
              onPress={onBatchMarkSpam}
            />
          )}

          {!allDrafts && onBatchMoveToFolder && hasActionableMoveOptions && (
            <View
              onLayout={(e) => setMoveBtnX(e.nativeEvent.layout.x)}
              style={styles.exportWrap}
            >
              <BatchActionButton
                icon="FolderInput"
                trailingIcon="ChevronDown"
                label={t("mail.moveTo")}
                showLabel={showActionLabels}
                active={effectiveMoveMenuOpen}
                disabled={busy || nonDrafts.length === 0}
                theme={theme}
                onPress={() => {
                  setExportMenuOpen(false);
                  setMoveMenuOpen((v) => !v);
                }}
              />
              {effectiveMoveMenuOpen && (
                <View
                  style={[
                    styles.exportDropdown,
                    styles.moveDropdown,
                    actionBarWidth > 0 && moveBtnX + 210 > actionBarWidth
                      ? styles.exportDropdownRight
                      : styles.exportDropdownLeft,
                    {
                      backgroundColor: theme.colors.surface0,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <ScrollView style={styles.moveDropdownScroll}>
                    {builtinMoveOptions.map((opt) => (
                      <Pressable
                        key={`${opt.folder}:${opt.remoteMailbox ?? ""}`}
                        accessibilityRole="button"
                        disabled={busy || opt.isCurrent}
                        onPress={() => {
                          if (busy || opt.isCurrent) return;
                          setMoveMenuOpen(false);
                          onBatchMoveToFolder({
                            folder: opt.folder,
                            remoteMailbox: opt.remoteMailbox,
                            label: opt.label,
                          });
                        }}
                        style={({ pressed }) => [
                          styles.exportMenuItem,
                          pressed && !opt.isCurrent && { backgroundColor: theme.colors.surface2 },
                          opt.isCurrent && { opacity: 0.5 },
                        ]}
                      >
                        <Icon
                          name={opt.icon}
                          size={14}
                          color={opt.color ?? theme.colors.foregroundMuted}
                        />
                        <Text
                          numberOfLines={1}
                          style={{
                            flex: 1,
                            fontSize: fontSizeSm,
                            fontWeight: opt.isCurrent ? "600" : "500",
                            color: theme.colors.foreground,
                          }}
                        >
                          {opt.label}
                        </Text>
                        {opt.isCurrent ? (
                          <Icon name="Check" size={12} color={theme.colors.accent} />
                        ) : null}
                      </Pressable>
                    ))}
                    {customMoveOptions.length > 0 && (
                      <>
                        <View
                          style={[
                            styles.exportMenuDivider,
                            { backgroundColor: theme.colors.border },
                          ]}
                        />
                        <Text
                          style={[
                            styles.moveGroupLabel,
                            { color: theme.colors.foregroundMuted },
                          ]}
                        >
                          {t("mail.subscribedFoldersGroup")}
                        </Text>
                        {customMoveOptions.map((opt) => (
                          <Pressable
                            key={`custom:${opt.remoteMailbox ?? opt.label}`}
                            accessibilityRole="button"
                            disabled={busy || opt.isCurrent}
                            onPress={() => {
                              if (busy || opt.isCurrent) return;
                              setMoveMenuOpen(false);
                              onBatchMoveToFolder({
                                folder: opt.folder,
                                remoteMailbox: opt.remoteMailbox,
                                label: opt.label,
                              });
                            }}
                            style={({ pressed }) => [
                              styles.exportMenuItem,
                              pressed &&
                                !opt.isCurrent && { backgroundColor: theme.colors.surface2 },
                              opt.isCurrent && { opacity: 0.5 },
                            ]}
                          >
                            <Icon
                              name={opt.icon}
                              size={14}
                              color={opt.color ?? theme.colors.accent}
                            />
                            <Text
                              numberOfLines={1}
                              style={{
                                flex: 1,
                                fontSize: fontSizeSm,
                                fontWeight: opt.isCurrent ? "600" : "500",
                                color: theme.colors.foreground,
                              }}
                            >
                              {opt.label}
                            </Text>
                            {opt.isCurrent ? (
                              <Icon name="Check" size={12} color={theme.colors.accent} />
                            ) : null}
                          </Pressable>
                        ))}
                      </>
                    )}
                  </ScrollView>
                </View>
              )}
            </View>
          )}

          {isPermanentDeleteView ? (
            <>
              <BatchActionButton
                icon="RotateCcw"
                label={isSpam ? t("mail.notSpam") : t("mail.restore")}
                showLabel={showActionLabels}
                disabled={busy}
                theme={theme}
                onPress={() => (isSpam && onBatchNotSpam ? onBatchNotSpam() : onBatchRestore())}
              />
              {confirmDelete ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mail.confirmDeleteForever")}
                  disabled={busy}
                  onPress={() => {
                    setConfirmDelete(false);
                    onBatchDeleteForever();
                  }}
                  style={[
                    styles.primaryDangerBtn,
                    {
                      backgroundColor: theme.colors.statusDanger,
                      opacity: busy ? 0.5 : 1,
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
                <BatchActionButton
                  icon="Trash2"
                  label={t("mail.deleteForever")}
                  showLabel={showActionLabels}
                  danger
                  disabled={busy}
                  theme={theme}
                  onPress={() => setConfirmDelete(true)}
                />
              )}
            </>
          ) : hasDrafts ? (
            confirmDelete ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  allDrafts ? t("mail.confirmDeleteForever") : t("mail.confirmDeleteWithDrafts")
                }
                disabled={busy}
                onPress={() => {
                  setConfirmDelete(false);
                  onBatchMoveTrash();
                }}
                style={[
                  styles.primaryDangerBtn,
                  {
                    backgroundColor: theme.colors.statusDanger,
                    opacity: busy ? 0.5 : 1,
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
                  {allDrafts ? t("mail.confirmDeleteForever") : t("mail.confirmDeleteWithDrafts")}
                </Text>
              </Pressable>
            ) : (
              <BatchActionButton
                icon="Trash2"
                label={allDrafts ? t("mail.deleteForever") : t("mail.trash")}
                showLabel={showActionLabels}
                danger
                disabled={busy}
                theme={theme}
                onPress={() => setConfirmDelete(true)}
              />
            )
          ) : (
            <BatchActionButton
              icon="Trash2"
              label={t("mail.trash")}
              showLabel={showActionLabels}
              disabled={busy}
              theme={theme}
              onPress={onBatchMoveTrash}
            />
          )}
        </View>
      </View>

      {anyActionMenuOpen && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.cancel")}
          onPress={() => {
            setExportMenuOpen(false);
            setMoveMenuOpen(false);
          }}
          style={styles.exportBackdrop}
        />
      )}

      <FlatList
        data={messages}
        extraData={listExtraData}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        style={styles.scroll}
        contentContainerStyle={[
          styles.listContent,
          { padding: compact ? 10 : 14 },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    position: "relative",
  },
  headerPane: {
    borderBottomWidth: 1,
    gap: 10,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  titleLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexShrink: 1,
    minWidth: 0,
  },
  titleRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  countPill: {
    minWidth: 22,
    height: 19,
    paddingHorizontal: 6,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  actionBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    height: 27,
    borderRadius: 4,
    borderWidth: 1,
  },
  exportWrap: {
    position: "relative",
    zIndex: 40,
  },
  exportBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 20,
  },
  exportDropdown: {
    position: "absolute",
    top: 31,
    minWidth: 172,
    borderRadius: 6,
    borderWidth: 1,
    paddingVertical: 4,
    zIndex: 50,
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  exportDropdownLeft: {
    left: 0,
  },
  exportDropdownRight: {
    right: 0,
  },
  exportMenuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  exportMenuDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 2,
  },
  moveDropdown: {
    minWidth: 196,
  },
  moveDropdownScroll: {
    maxHeight: 260,
  },
  moveGroupLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.3,
    textTransform: "uppercase",
    paddingHorizontal: 10,
    paddingTop: 5,
    paddingBottom: 3,
  },
  primaryDangerBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    height: 27,
    borderRadius: 4,
  },
  scroll: {
    flex: 1,
  },
  listContent: {
    gap: 8,
  },
  itemCard: {
    flexDirection: "row",
    alignItems: "stretch",
    borderRadius: 6,
    borderWidth: 1,
  },
  itemBody: {
    flex: 1,
    minWidth: 0,
    paddingLeft: 12,
    paddingVertical: 10,
    paddingRight: 8,
    gap: 3,
  },
  removeBtnWrap: {
    paddingTop: 8,
    paddingRight: 10,
    justifyContent: "flex-start",
  },
  itemTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  accountDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    flexShrink: 0,
  },
  removeBtn: {
    width: 24,
    height: 24,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
});
