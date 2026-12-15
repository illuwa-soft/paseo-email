import {
  type PluginScreenProps,
  useRpc,
  useSettings,
  useSubscription,
} from "@getpaseo/plugin/client";
import { FlatList, Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  deleteMessageRpc,
  emailEventsSub,
  EmailSettings,
  emptyTrashRpc,
  getMessageRpc,
  listMessagesRpc,
  listStateRpc,
  syncAccountsRpc,
  updateMessageRpc,
  type AccountPublic,
  type FolderId,
  type MessageDetail,
  type MessageSummary,
} from "../shared/contracts";
import {
  buildForwardSubject,
  buildQuotedBody,
  buildReplySubject,
  formatAddressFull,
  formatAddressShort,
  formatShortDate,
} from "../shared/format";
import { AccountModal } from "./AccountModal";
import { ComposeModal, type ComposeSeed } from "./ComposeModal";
import { useEmailTranslation } from "./i18n";
import { MailDetail } from "./MailDetail";

const STATE_KEY = ["email", "state"];
const MESSAGES_KEY = ["email", "messages"];
const DETAIL_KEY = ["email", "detail"];
const MAX_PAGE_LIMIT = 2000;

interface FolderDef {
  id: FolderId;
  icon: string;
  color: string;
}

const FOLDERS: readonly FolderDef[] = [
  { id: "inbox", icon: "Inbox", color: "#2563EB" },
  { id: "starred", icon: "Star", color: "#F59E0B" },
  { id: "sent", icon: "Send", color: "#10B981" },
  { id: "drafts", icon: "FileEdit", color: "#8B5CF6" },
  { id: "trash", icon: "Trash2", color: "#6B7280" },
];

export function EmailScreen({ theme, layout, params, openScreen }: PluginScreenProps) {
  const { t, locale } = useEmailTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const fetchState = useRpc(listStateRpc);
  const fetchMessages = useRpc(listMessagesRpc);
  const fetchMessageDetail = useRpc(getMessageRpc);
  const syncAccounts = useRpc(syncAccountsRpc);
  const updateMessage = useRpc(updateMessageRpc);
  const deleteMessage = useRpc(deleteMessageRpc);
  const emptyTrash = useRpc(emptyTrashRpc);

  const settings = useSettings(EmailSettings);
  const autoLoadImages =
    settings.status === "ready" ? Boolean(settings.values.autoLoadImages) : false;

  const [folder, setFolder] = useState<FolderId>("inbox");
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [pageLimit, setPageLimit] = useState(100);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [selectedMessageRef, setSelectedMessageRef] = useState<{
    accountId: string;
    id: string;
  } | null>(null);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountPublic | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeSeed, setComposeSeed] = useState<ComposeSeed | null>(null);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setPageLimit(100);
  }, [folder, selectedAccountId, debouncedSearch]);

  useEffect(() => {
    setConfirmEmptyTrash(false);
  }, [folder, selectedAccountId]);

  const stateQuery = useQuery({
    queryKey: STATE_KEY,
    queryFn: () => fetchState({}),
    refetchOnWindowFocus: true,
  });

  const messagesQuery = useQuery({
    queryKey: [...MESSAGES_KEY, folder, selectedAccountId, debouncedSearch, pageLimit],
    queryFn: () =>
      fetchMessages({
        folder,
        accountId: selectedAccountId,
        query: debouncedSearch.trim() || undefined,
        limit: pageLimit,
      }),
    enabled: (stateQuery.data?.accounts.length ?? 0) > 0,
    placeholderData: keepPreviousData,
  });

  const detailQuery = useQuery({
    queryKey: [...DETAIL_KEY, selectedMessageRef?.accountId, selectedMessageRef?.id],
    queryFn: () =>
      fetchMessageDetail({
        accountId: selectedMessageRef!.accountId,
        id: selectedMessageRef!.id,
      }),
    enabled: Boolean(selectedMessageRef),
  });

  const invalidateAll = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: STATE_KEY });
    void queryClient.invalidateQueries({ queryKey: MESSAGES_KEY });
    if (selectedMessageRef) {
      void queryClient.invalidateQueries({
        queryKey: [...DETAIL_KEY, selectedMessageRef.accountId, selectedMessageRef.id],
      });
    }
  }, [queryClient, selectedMessageRef]);

  // Real-time daemon updates (sync progress, new mail, flag changes)
  useSubscription(emailEventsSub, {}, (event) => {
    void queryClient.invalidateQueries({ queryKey: STATE_KEY });
    if (event.type === "updated" || event.type === "newMail" || event.type === "syncEnd") {
      void queryClient.invalidateQueries({ queryKey: MESSAGES_KEY });
    }
    if (event.type === "updated" && selectedMessageRef) {
      void queryClient.invalidateQueries({
        queryKey: [...DETAIL_KEY, selectedMessageRef.accountId, selectedMessageRef.id],
      });
    }
  });

  const syncMutation = useMutation({
    mutationFn: () => syncAccounts({ accountId: selectedAccountId ?? undefined }),
    onSuccess: (res) => {
      invalidateAll();
      if (res.errors.length > 0) {
        toast.error(res.errors[0].error);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const updateMutation = useMutation({
    mutationFn: updateMessage,
    onSuccess: () => {
      invalidateAll();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const { mutate: mutateUpdateMessage } = updateMutation;

  const lastDeepLinkKeyRef = useRef<string | null>(null);

  // Handle deep-link screen params (compose / notification tap)
  useEffect(() => {
    const isCompose = params.compose === "1";
    const isNotificationTap = Boolean(params.accountId && params.messageId);
    if (!isCompose && !isNotificationTap) {
      lastDeepLinkKeyRef.current = null;
      return;
    }
    if (!stateQuery.data) return;

    const deepLinkKey = JSON.stringify([
      params.compose ?? "",
      params.to ?? "",
      params.subject ?? "",
      params.accountId ?? "",
      params.messageId ?? "",
      params.nonce ?? "",
    ]);
    if (lastDeepLinkKeyRef.current === deepLinkKey) return;
    lastDeepLinkKeyRef.current = deepLinkKey;

    if (isCompose) {
      if (stateQuery.data.accounts.length === 0) return;
      setComposeSeed({
        mode: "new",
        accountId: selectedAccountId ?? undefined,
        to: params.to ?? "",
        subject: params.subject ?? "",
      });
      setComposeOpen(true);
    } else if (params.accountId && params.messageId) {
      const accountExists = stateQuery.data.accounts.some((a) => a.id === params.accountId);
      if (!accountExists) return;
      setFolder("inbox");
      setSelectedAccountId((prev) => (prev && prev !== params.accountId ? null : prev));
      setSelectedMessageRef({ accountId: params.accountId, id: params.messageId });
      mutateUpdateMessage({ accountId: params.accountId, id: params.messageId, read: true });
    }
  }, [
    params.compose,
    params.to,
    params.subject,
    params.accountId,
    params.messageId,
    params.nonce,
    stateQuery.data,
    selectedAccountId,
    mutateUpdateMessage,
  ]);

  const deleteMutation = useMutation({
    mutationFn: deleteMessage,
    onSuccess: (_res, vars) => {
      if (selectedMessageRef?.id === vars.id && selectedMessageRef?.accountId === vars.accountId) {
        setSelectedMessageRef(null);
      }
      invalidateAll();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const emptyTrashMutation = useMutation({
    mutationFn: () => emptyTrash({ accountId: selectedAccountId }),
    onSuccess: () => {
      setConfirmEmptyTrash(false);
      setSelectedMessageRef(null);
      invalidateAll();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const accounts = stateQuery.data?.accounts ?? [];
  const counts = messagesQuery.data?.counts ?? stateQuery.data?.counts ?? {
    inboxUnread: 0,
    inboxTotal: 0,
    starred: 0,
    sent: 0,
    drafts: 0,
    trash: 0,
  };
  const messages = messagesQuery.data?.messages ?? [];
  const isSyncing =
    syncMutation.isPending || (stateQuery.data?.syncingAccountIds.length ?? 0) > 0;

  const accountColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of accounts) {
      map.set(acc.id, acc.color);
    }
    return map;
  }, [accounts]);

  const openDraftInComposer = useCallback(
    async (summary: MessageSummary) => {
      try {
        const { message } = await fetchMessageDetail({
          accountId: summary.accountId,
          id: summary.id,
        });
        setComposeSeed({
          mode: "draft",
          accountId: message.accountId,
          draftId: message.id,
          to: message.to.map((a) => a.address).join(", "),
          cc: (message.cc ?? []).map((a) => a.address).join(", "),
          bcc: (message.bcc ?? []).map((a) => a.address).join(", "),
          subject: message.subject,
          text: message.text,
          inReplyTo: message.inReplyTo,
          references: message.references,
          existingAttachments: message.attachments,
        });
        setComposeOpen(true);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [fetchMessageDetail, toast],
  );

  const handleSelectMessage = useCallback(
    (msg: MessageSummary) => {
      if (msg.folder === "drafts") {
        void openDraftInComposer(msg);
        return;
      }
      setSelectedMessageRef({ accountId: msg.accountId, id: msg.id });
      if (!msg.read) {
        updateMutation.mutate({ accountId: msg.accountId, id: msg.id, read: true });
      }
    },
    [openDraftInComposer, updateMutation],
  );

  const handleReply = useCallback(
    (msg: MessageDetail, all: boolean) => {
      const account = accounts.find((a) => a.id === msg.accountId);
      const selfAddr = account?.email.toLowerCase();
      const isFromSelf =
        msg.folder === "sent" ||
        (Boolean(selfAddr) && msg.from.address.toLowerCase() === selfAddr);
      const rawTo =
        isFromSelf && msg.to.length > 0
          ? msg.to.map((r) => r.address)
          : [msg.from.address];
      const toSeen = new Set<string>();
      const toList: string[] = [];
      for (const addr of rawTo) {
        const lower = addr.toLowerCase();
        if (!toSeen.has(lower)) {
          toSeen.add(lower);
          toList.push(addr);
        }
      }
      const ccList: string[] = [];

      if (all) {
        const seen = new Set<string>(toSeen);
        if (selfAddr) {
          seen.add(selfAddr);
        }
        for (const recipient of [...msg.to, ...(msg.cc ?? [])]) {
          const lower = recipient.address.toLowerCase();
          if (!seen.has(lower)) {
            seen.add(lower);
            ccList.push(recipient.address);
          }
        }
      }

      const refs = [...(msg.references ?? [])];
      if (msg.messageId && !refs.includes(msg.messageId)) {
        refs.push(msg.messageId);
      }

      setComposeSeed({
        mode: all ? "replyAll" : "reply",
        accountId: msg.accountId,
        to: toList.join(", "),
        cc: ccList.join(", "),
        subject: buildReplySubject(msg.subject),
        text: buildQuotedBody(msg.text, msg.from, msg.date, locale),
        inReplyTo: msg.messageId,
        references: refs.length > 0 ? refs : undefined,
      });
      setComposeOpen(true);
    },
    [accounts, locale],
  );

  const handleForward = useCallback(
    (msg: MessageDetail) => {
      const header = [
        "----------",
        `${t("mail.from")}: ${formatAddressFull(msg.from)}`,
        `${t("mail.to")}: ${msg.to.map(formatAddressFull).join(", ")}`,
        "",
        msg.text,
      ].join("\n");

      setComposeSeed({
        mode: "forward",
        accountId: msg.accountId,
        subject: buildForwardSubject(msg.subject),
        text: `\n\n${header}`,
      });
      setComposeOpen(true);
    },
    [t],
  );

  const handleEditDraft = useCallback((msg: MessageDetail) => {
    setComposeSeed({
      mode: "draft",
      accountId: msg.accountId,
      draftId: msg.id,
      to: msg.to.map((a) => a.address).join(", "),
      cc: (msg.cc ?? []).map((a) => a.address).join(", "),
      bcc: (msg.bcc ?? []).map((a) => a.address).join(", "),
      subject: msg.subject,
      text: msg.text,
      inReplyTo: msg.inReplyTo,
      references: msg.references,
      existingAttachments: msg.attachments,
    });
    setComposeOpen(true);
  }, []);

  const folderLabel = (id: FolderId): string => {
    switch (id) {
      case "inbox":
        return t("folders.inbox");
      case "starred":
        return t("folders.starred");
      case "sent":
        return t("folders.sent");
      case "drafts":
        return t("folders.drafts");
      case "trash":
        return t("folders.trash");
    }
  };

  const folderBadgeCount = (id: FolderId): number => {
    switch (id) {
      case "inbox":
        return counts.inboxUnread;
      case "starred":
        return counts.starred;
      case "drafts":
        return counts.drafts;
      case "trash":
        return counts.trash;
      default:
        return 0;
    }
  };

  const activeFolderDef = FOLDERS.find((f) => f.id === folder) ?? FOLDERS[0];
  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;
  const fontSizeLg = theme.fontSize?.lg ?? 17;

  // Initial loading state
  if (stateQuery.isLoading && !stateQuery.data) {
    return (
      <View style={[styles.onboardingWrap, { backgroundColor: theme.colors.surface0 }]}>
        <Icon name="Mail" size={28} color={theme.colors.foregroundMuted} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeBase }}>
          {t("app.loading")}
        </Text>
      </View>
    );
  }

  // Initial error state
  if (stateQuery.isError && !stateQuery.data) {
    return (
      <View style={[styles.onboardingWrap, { backgroundColor: theme.colors.surface0 }]}>
        <Icon name="AlertCircle" size={30} color={theme.colors.statusDanger} />
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: fontSizeBase,
            fontWeight: "600",
            textAlign: "center",
          }}
        >
          {stateQuery.error instanceof Error
            ? stateQuery.error.message
            : String(stateQuery.error)}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void stateQuery.refetch()}
          style={[styles.onboardingBtn, { backgroundColor: theme.colors.accent }]}
        >
          <Icon name="RefreshCw" size={15} color={theme.colors.accentForeground} />
          <Text
            style={{
              color: theme.colors.accentForeground,
              fontSize: fontSizeBase,
              fontWeight: "600",
            }}
          >
            {t("app.retry")}
          </Text>
        </Pressable>
      </View>
    );
  }

  // First-time empty state (minimal, zero explanatory wall of text)
  if (accounts.length === 0) {
    return (
      <View style={[styles.onboardingWrap, { backgroundColor: theme.colors.surface0 }]}>
        <View style={[styles.onboardingIcon, { backgroundColor: theme.colors.surface1 }]}>
          <Icon name="Mail" size={32} color={theme.colors.accent} />
        </View>
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: theme.fontSize?.xl ?? 20,
            fontWeight: "700",
          }}
        >
          {t("app.title")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setEditingAccount(null);
            setAccountModalOpen(true);
          }}
          style={[styles.onboardingBtn, { backgroundColor: theme.colors.accent }]}
        >
          <Icon name="Plus" size={16} color={theme.colors.accentForeground} />
          <Text
            style={{
              color: theme.colors.accentForeground,
              fontSize: fontSizeBase,
              fontWeight: "600",
            }}
          >
            {t("app.addAccount")}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={() => openScreen({ screenId: "settings" })}
          style={[
            styles.onboardingSecondaryBtn,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
          ]}
        >
          <Icon name="Settings" size={15} color={theme.colors.foregroundMuted} />
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: fontSizeSm + 1,
              fontWeight: "500",
            }}
          >
            {t("app.settings")}
          </Text>
        </Pressable>

        <AccountModal
          open={accountModalOpen}
          onOpenChange={setAccountModalOpen}
          editingAccount={editingAccount}
          theme={theme}
          compact={layout.compact}
          onSaved={() => invalidateAll()}
          onDeleted={() => invalidateAll()}
        />
      </View>
    );
  }

  const renderMailRow = ({ item }: { item: MessageSummary }) => {
    const selected =
      selectedMessageRef?.id === item.id && selectedMessageRef?.accountId === item.accountId;
    const senderText =
      item.folder === "sent" || item.folder === "drafts"
        ? item.to.length > 0
          ? item.to.map(formatAddressShort).join(", ")
          : t("compose.toPlaceholder")
        : formatAddressShort(item.from);

    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => handleSelectMessage(item)}
        style={[
          styles.mailRow,
          {
            backgroundColor: selected ? theme.colors.surface2 : "transparent",
          },
        ]}
      >
        <View style={styles.unreadCol}>
          {!item.read && item.folder === "inbox" ? (
            <View style={[styles.unreadDot, { backgroundColor: theme.colors.accent }]} />
          ) : accounts.length > 1 && !selectedAccountId ? (
            <View
              style={[
                styles.accountTinyDot,
                { backgroundColor: accountColorMap.get(item.accountId) ?? theme.colors.border },
              ]}
            />
          ) : null}
        </View>

        <View style={styles.mailRowBody}>
          <View style={styles.mailRowTop}>
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: fontSizeBase,
                fontWeight: !item.read ? "700" : "500",
                color: theme.colors.foreground,
              }}
            >
              {senderText}
            </Text>
            <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
              {formatShortDate(item.date, locale)}
            </Text>
          </View>

          <View style={styles.mailRowMid}>
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: fontSizeSm + 1,
                fontWeight: !item.read ? "600" : "400",
                color: theme.colors.foreground,
              }}
            >
              {item.subject || t("mail.noSubject")}
            </Text>
            {item.hasAttachments && (
              <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={item.starred ? t("mail.unstar") : t("mail.star")}
              hitSlop={8}
              onPress={(e) => {
                e.stopPropagation?.();
                updateMutation.mutate({
                  accountId: item.accountId,
                  id: item.id,
                  starred: !item.starred,
                });
              }}
            >
              <Icon
                name="Star"
                size={13}
                color={item.starred ? "#F59E0B" : theme.colors.border}
              />
            </Pressable>
          </View>

          {item.snippet ? (
            <Text
              numberOfLines={1}
              style={{ fontSize: fontSizeSm, color: theme.colors.foregroundMuted }}
            >
              {item.snippet}
            </Text>
          ) : null}
        </View>
      </Pressable>
    );
  };

  const renderLeftRail = () => (
    <View
      style={[
        styles.rail,
        { backgroundColor: theme.colors.surface1, borderRightColor: theme.colors.border },
      ]}
    >
      <ScrollView style={styles.railScroll} contentContainerStyle={{ padding: 10, gap: 2 }}>
        {FOLDERS.map((item) => {
          const active = folder === item.id;
          const badge = folderBadgeCount(item.id);
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              onPress={() => {
                setFolder(item.id);
                setSelectedMessageRef(null);
              }}
              style={[
                styles.railItem,
                active && { backgroundColor: theme.colors.surface2 },
              ]}
            >
              <Icon
                name={item.icon}
                size={16}
                color={item.id === "trash" ? theme.colors.foregroundMuted : item.color}
              />
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  fontSize: fontSizeBase,
                  fontWeight: active ? "600" : "400",
                  color: theme.colors.foreground,
                }}
              >
                {folderLabel(item.id)}
              </Text>
              {badge > 0 && (
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: item.id === "inbox" ? "600" : "400",
                    color: item.id === "inbox" ? theme.colors.accent : theme.colors.foregroundMuted,
                  }}
                >
                  {badge}
                </Text>
              )}
            </Pressable>
          );
        })}

        <View style={[styles.railDivider, { backgroundColor: theme.colors.border }]} />

        {accounts.length > 1 && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setSelectedAccountId(null);
              setSelectedMessageRef(null);
            }}
            style={[
              styles.railItem,
              selectedAccountId === null && { backgroundColor: theme.colors.surface2 },
            ]}
          >
            <Icon name="Layers" size={14} color={theme.colors.foregroundMuted} />
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                fontSize: fontSizeSm + 1,
                fontWeight: selectedAccountId === null ? "600" : "400",
                color: theme.colors.foreground,
              }}
            >
              {t("app.allAccounts")}
            </Text>
          </Pressable>
        )}

        {accounts.map((acc) => {
          const active = selectedAccountId === acc.id;
          return (
            <Pressable
              key={acc.id}
              accessibilityRole="button"
              onPress={() => {
                setSelectedAccountId(active && accounts.length > 1 ? null : acc.id);
                setSelectedMessageRef(null);
              }}
              style={[
                styles.railItem,
                active && { backgroundColor: theme.colors.surface2 },
              ]}
            >
              <View style={[styles.accountDot, { backgroundColor: acc.color }]} />
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  fontSize: fontSizeSm + 1,
                  fontWeight: active ? "600" : "400",
                  color: theme.colors.foreground,
                }}
              >
                {acc.name}
              </Text>
              {acc.lastError ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("account.syncError")}
                  hitSlop={6}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    setEditingAccount(acc);
                    setAccountModalOpen(true);
                  }}
                >
                  <Icon name="AlertCircle" size={13} color={theme.colors.statusWarning} />
                </Pressable>
              ) : acc.unreadCount > 0 ? (
                <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                  {acc.unreadCount}
                </Text>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("account.editTitle")}
                hitSlop={6}
                onPress={(e) => {
                  e.stopPropagation?.();
                  setEditingAccount(acc);
                  setAccountModalOpen(true);
                }}
              >
                <Icon name="SlidersHorizontal" size={12} color={theme.colors.foregroundMuted} />
              </Pressable>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Bottom actions */}
      <View style={[styles.railFooter, { borderTopColor: theme.colors.border }]}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setEditingAccount(null);
            setAccountModalOpen(true);
          }}
          style={styles.railItem}
        >
          <Icon name="Plus" size={15} color={theme.colors.foregroundMuted} />
          <Text style={{ fontSize: fontSizeSm + 1, color: theme.colors.foregroundMuted }}>
            {t("app.addAccount")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.settings")}
          onPress={() => openScreen({ screenId: "settings" })}
          style={styles.railItem}
        >
          <Icon name="Settings" size={15} color={theme.colors.foregroundMuted} />
          <Text style={{ fontSize: fontSizeSm + 1, color: theme.colors.foregroundMuted }}>
            {t("app.settings")}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  const renderListColumn = () => (
    <View
      style={[
        styles.listCol,
        !layout.compact && {
          width: 340,
          borderRightWidth: StyleSheet.hairlineWidth,
          borderRightColor: theme.colors.border,
        },
        layout.compact && { flex: 1 },
        { backgroundColor: theme.colors.surface0 },
      ]}
    >
      {/* Top header */}
      <View style={styles.listHeader}>
        <View style={styles.listTitleRow}>
          <Icon
            name={activeFolderDef.icon}
            size={18}
            color={activeFolderDef.id === "trash" ? theme.colors.foregroundMuted : activeFolderDef.color}
          />
          <Text
            numberOfLines={1}
            style={{ fontSize: fontSizeLg, fontWeight: "700", color: theme.colors.foreground }}
          >
            {folderLabel(folder)}
          </Text>
        </View>

        <View style={styles.listActions}>
          {folder === "trash" && messages.length > 0 && (
            <Pressable
              accessibilityRole="button"
              disabled={emptyTrashMutation.isPending}
              onPress={() => {
                if (!confirmEmptyTrash) {
                  setConfirmEmptyTrash(true);
                  return;
                }
                emptyTrashMutation.mutate();
              }}
              style={[
                styles.smallBtn,
                {
                  backgroundColor: confirmEmptyTrash
                    ? theme.colors.statusDanger
                    : theme.colors.surface1,
                  opacity: emptyTrashMutation.isPending ? 0.5 : 1,
                },
              ]}
            >
              <Text
                style={{
                  fontSize: fontSizeSm,
                  color: confirmEmptyTrash
                    ? theme.colors.accentForeground
                    : theme.colors.statusDanger,
                  fontWeight: confirmEmptyTrash ? "600" : "500",
                }}
              >
                {confirmEmptyTrash ? t("app.confirmEmpty") : t("app.emptyTrash")}
              </Text>
            </Pressable>
          )}

          {layout.compact && (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("app.settings")}
                onPress={() => openScreen({ screenId: "settings" })}
                style={[styles.iconBtn, { backgroundColor: theme.colors.surface1 }]}
              >
                <Icon name="Settings" size={15} color={theme.colors.foregroundMuted} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("app.addAccount")}
                onPress={() => {
                  setEditingAccount(null);
                  setAccountModalOpen(true);
                }}
                style={[styles.iconBtn, { backgroundColor: theme.colors.surface1 }]}
              >
                <Icon name="UserPlus" size={16} color={theme.colors.foregroundMuted} />
              </Pressable>
            </>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("app.refresh")}
            disabled={isSyncing}
            onPress={() => syncMutation.mutate()}
            style={[
              styles.iconBtn,
              { backgroundColor: theme.colors.surface1, opacity: isSyncing ? 0.5 : 1 },
            ]}
          >
            <Icon name="RefreshCw" size={15} color={theme.colors.foregroundMuted} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("app.compose")}
            onPress={() => {
              setComposeSeed({ mode: "new", accountId: selectedAccountId ?? accounts[0]?.id });
              setComposeOpen(true);
            }}
            style={[styles.composeBtn, { backgroundColor: theme.colors.accent }]}
          >
            <Icon name="SquarePen" size={15} color={theme.colors.accentForeground} />
          </Pressable>
        </View>
      </View>

      {/* Compact folder + account horizontal bar */}
      {layout.compact && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.compactPills}
        >
          {FOLDERS.map((item) => {
            const active = folder === item.id;
            const badge = folderBadgeCount(item.id);
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                onPress={() => {
                  setFolder(item.id);
                  setSelectedMessageRef(null);
                }}
                style={[
                  styles.compactPill,
                  {
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Icon
                  name={item.icon}
                  size={13}
                  color={item.id === "trash" ? theme.colors.foregroundMuted : item.color}
                />
                <Text
                  style={{
                    fontSize: fontSizeSm,
                    fontWeight: active ? "600" : "400",
                    color: theme.colors.foreground,
                  }}
                >
                  {folderLabel(item.id)}
                  {badge > 0 ? ` ${badge}` : ""}
                </Text>
              </Pressable>
            );
          })}
          {accounts.map((acc) => {
            const active = selectedAccountId === acc.id;
            return (
              <Pressable
                key={acc.id}
                accessibilityRole="button"
                onPress={() => {
                  setSelectedAccountId(active ? null : acc.id);
                  setSelectedMessageRef(null);
                }}
                onLongPress={() => {
                  setEditingAccount(acc);
                  setAccountModalOpen(true);
                }}
                style={[
                  styles.compactPill,
                  {
                    backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                    borderColor: active ? acc.color : theme.colors.border,
                  },
                ]}
              >
                <View style={[styles.accountDot, { backgroundColor: acc.color }]} />
                <Text style={{ fontSize: fontSizeSm, color: theme.colors.foreground }}>
                  {acc.name}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    acc.lastError ? t("account.syncError") : t("account.editTitle")
                  }
                  hitSlop={6}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    setEditingAccount(acc);
                    setAccountModalOpen(true);
                  }}
                  style={styles.compactAccountAction}
                >
                  <Icon
                    name={acc.lastError ? "AlertCircle" : "SlidersHorizontal"}
                    size={12}
                    color={
                      acc.lastError ? theme.colors.statusWarning : theme.colors.foregroundMuted
                    }
                  />
                </Pressable>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {/* Search bar */}
      <View style={styles.searchWrap}>
        <View
          style={[
            styles.searchBox,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
          ]}
        >
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={t("app.search")}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[styles.searchInput, { color: theme.colors.foreground, fontSize: fontSizeSm + 1 }]}
          />
          {searchQuery.length > 0 && (
            <Pressable accessibilityRole="button" onPress={() => setSearchQuery("")}>
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          )}
        </View>
      </View>

      {/* Mail list */}
      <FlatList
        data={messages}
        keyExtractor={(item) => `${item.accountId}:${item.id}`}
        renderItem={renderMailRow}
        contentContainerStyle={messages.length === 0 ? styles.emptyListContainer : styles.listContent}
        ListEmptyComponent={
          <View style={styles.emptyListInner}>
            <Icon name={activeFolderDef.icon} size={26} color={theme.colors.border} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}>
              {isSyncing ? t("app.loading") : t("mail.noMessages")}
            </Text>
          </View>
        }
        ListFooterComponent={
          pageLimit < MAX_PAGE_LIMIT && messages.length < (messagesQuery.data?.total ?? 0) ? (
            <View style={styles.loadMoreWrap}>
              <Pressable
                accessibilityRole="button"
                disabled={messagesQuery.isFetching}
                onPress={() => setPageLimit((n) => Math.min(n + 100, MAX_PAGE_LIMIT))}
                style={[
                  styles.loadMoreBtn,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor: theme.colors.border,
                    opacity: messagesQuery.isFetching ? 0.5 : 1,
                  },
                ]}
              >
                <Text
                  style={{ fontSize: fontSizeSm, fontWeight: "500", color: theme.colors.accent }}
                >
                  {messagesQuery.isFetching ? t("app.loading") : t("app.loadMore")}
                </Text>
              </Pressable>
            </View>
          ) : null
        }
      />
    </View>
  );

  const detailView = (
    <MailDetail
      message={detailQuery.data?.message ?? null}
      loading={detailQuery.isLoading}
      error={
        detailQuery.error instanceof Error
          ? detailQuery.error
          : detailQuery.error
            ? new Error(String(detailQuery.error))
            : null
      }
      onRetry={() => void detailQuery.refetch()}
      deleting={deleteMutation.isPending}
      theme={theme}
      compact={layout.compact}
      autoLoadImages={autoLoadImages}
      onBack={layout.compact ? () => setSelectedMessageRef(null) : undefined}
      onReply={handleReply}
      onForward={handleForward}
      onEditDraft={handleEditDraft}
      onToggleStar={(msg) =>
        updateMutation.mutate({ accountId: msg.accountId, id: msg.id, starred: !msg.starred })
      }
      onToggleRead={(msg) =>
        updateMutation.mutate({ accountId: msg.accountId, id: msg.id, read: !msg.read })
      }
      onMoveTrash={(msg) => {
        updateMutation.mutate({ accountId: msg.accountId, id: msg.id, folder: "trash" });
        setSelectedMessageRef(null);
      }}
      onRestore={(msg) => {
        updateMutation.mutate({ accountId: msg.accountId, id: msg.id, folder: "inbox" });
        setSelectedMessageRef(null);
      }}
      onDeleteForever={(msg) =>
        deleteMutation.mutate({ accountId: msg.accountId, id: msg.id })
      }
    />
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.surface0 }]}>
      {layout.compact ? (
        selectedMessageRef ? detailView : renderListColumn()
      ) : (
        <View style={styles.splitRow}>
          {renderLeftRail()}
          {renderListColumn()}
          {detailView}
        </View>
      )}

      <AccountModal
        open={accountModalOpen}
        onOpenChange={setAccountModalOpen}
        editingAccount={editingAccount}
        theme={theme}
        compact={layout.compact}
        onSaved={() => invalidateAll()}
        onDeleted={(removedId) => {
          if (selectedAccountId === removedId) setSelectedAccountId(null);
          if (selectedMessageRef?.accountId === removedId) setSelectedMessageRef(null);
          invalidateAll();
        }}
      />

      <ComposeModal
        open={composeOpen}
        onOpenChange={setComposeOpen}
        accounts={accounts}
        seed={composeSeed}
        theme={theme}
        compact={layout.compact}
        onDone={() => invalidateAll()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  splitRow: {
    flex: 1,
    flexDirection: "row",
  },
  onboardingWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    padding: 24,
  },
  onboardingIcon: {
    width: 64,
    height: 64,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  onboardingBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 999,
    marginTop: 4,
  },
  onboardingSecondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rail: {
    width: 206,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  railScroll: {
    flex: 1,
  },
  railItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
  },
  railDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
    marginHorizontal: 8,
  },
  railFooter: {
    padding: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  accountDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  accountTinyDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    opacity: 0.75,
  },
  listCol: {
    minWidth: 0,
  },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
    gap: 8,
  },
  listTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  listActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  smallBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  iconBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  composeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  compactPills: {
    paddingHorizontal: 12,
    paddingBottom: 8,
    gap: 6,
  },
  compactPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  compactAccountAction: {
    marginLeft: 2,
    padding: 1,
  },
  loadMoreWrap: {
    alignItems: "center",
    paddingVertical: 12,
  },
  loadMoreBtn: {
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchWrap: {
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 1,
  },
  listContent: {
    paddingVertical: 4,
    gap: 2,
  },
  emptyListContainer: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyListInner: {
    alignItems: "center",
    gap: 8,
    padding: 32,
  },
  mailRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    marginHorizontal: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 10,
    gap: 8,
  },
  unreadCol: {
    width: 8,
    paddingTop: 6,
    alignItems: "center",
  },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  mailRowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  mailRowTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  mailRowMid: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
});
