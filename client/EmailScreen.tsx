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
  type FolderCounts,
  type FolderId,
  type LayoutMode,
  type MessageDetail,
  type MessageListStyle,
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

type SortField = "date" | "subject" | "correspondent" | "starred" | "unread";
type SortDir = "asc" | "desc";
type DisplayPrefPatch = Partial<{ layoutMode: LayoutMode; messageListStyle: MessageListStyle }>;

function parseDateMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

interface FolderDef {
  id: FolderId;
  icon: string;
  color: string;
}

const FOLDERS: readonly FolderDef[] = [
  { id: "inbox", icon: "Inbox", color: "#0A84FF" },
  { id: "starred", icon: "Star", color: "#D97706" },
  { id: "sent", icon: "Send", color: "#059669" },
  { id: "drafts", icon: "FileEdit", color: "#7C3AED" },
  { id: "trash", icon: "Trash2", color: "#6B7280" },
];

const EMPTY_COUNTS: FolderCounts = {
  inboxUnread: 0,
  inboxTotal: 0,
  starred: 0,
  sent: 0,
  drafts: 0,
  trash: 0,
};

function badgeForFolder(counts: FolderCounts, id: FolderId): number {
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
}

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

  // Thunderbird layout & view controls
  const [layoutModeOverride, setLayoutModeOverride] = useState<LayoutMode | null>(null);
  const [listStyleOverride, setListStyleOverride] = useState<MessageListStyle | null>(null);
  const [prefSaveTick, setPrefSaveTick] = useState(0);
  const pendingPrefPatchRef = useRef<DisplayPrefPatch | null>(null);
  const savingPrefRef = useRef(false);
  const awaitingSaveRef = useRef<{ revision: string; patch: DisplayPrefPatch } | null>(null);
  const mountedRef = useRef(true);
  const [quickFilterOpen, setQuickFilterOpen] = useState(false);
  const [quickFilterText, setQuickFilterText] = useState("");
  const [filterUnread, setFilterUnread] = useState(false);
  const [filterStarred, setFilterStarred] = useState(false);
  const [filterAttachment, setFilterAttachment] = useState(false);
  const [sort, setSort] = useState<{ field: SortField; dir: SortDir }>({
    field: "date",
    dir: "desc",
  });
  const { field: sortField, dir: sortDir } = sort;

  // Collapsible folder tree state
  const [unifiedExpanded, setUnifiedExpanded] = useState(true);
  const [collapsedAccountIds, setCollapsedAccountIds] = useState<Record<string, boolean>>({});

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountPublic | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeSeed, setComposeSeed] = useState<ComposeSeed | null>(null);

  const persistedLayoutMode = settings.status === "ready" ? settings.values.layoutMode : null;
  const persistedListStyle = settings.status === "ready" ? settings.values.messageListStyle : null;

  const layoutMode: LayoutMode = layoutModeOverride ?? persistedLayoutMode ?? "vertical";
  const listStyle: MessageListStyle = listStyleOverride ?? persistedListStyle ?? "cards";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const persistDisplayPreference = useCallback(
    (patch: DisplayPrefPatch) => {
      if (settings.status !== "ready") return;
      const nextPatch: DisplayPrefPatch = {};
      if (patch.layoutMode && patch.layoutMode !== layoutMode) {
        nextPatch.layoutMode = patch.layoutMode;
      }
      if (patch.messageListStyle && patch.messageListStyle !== listStyle) {
        nextPatch.messageListStyle = patch.messageListStyle;
      }
      if (!nextPatch.layoutMode && !nextPatch.messageListStyle) return;

      if (nextPatch.layoutMode) setLayoutModeOverride(nextPatch.layoutMode);
      if (nextPatch.messageListStyle) setListStyleOverride(nextPatch.messageListStyle);
      pendingPrefPatchRef.current = { ...pendingPrefPatchRef.current, ...nextPatch };
      setPrefSaveTick((n) => n + 1);
    },
    [settings.status, layoutMode, listStyle],
  );

  useEffect(() => {
    if (settings.status !== "ready") return;

    const awaiting = awaitingSaveRef.current;
    if (awaiting) {
      const valuesMatched =
        (!awaiting.patch.layoutMode || settings.values.layoutMode === awaiting.patch.layoutMode) &&
        (!awaiting.patch.messageListStyle ||
          settings.values.messageListStyle === awaiting.patch.messageListStyle);
      if (settings.revision === awaiting.revision && !valuesMatched) {
        return;
      }
      awaitingSaveRef.current = null;
      if (awaiting.patch.layoutMode && !pendingPrefPatchRef.current?.layoutMode) {
        setLayoutModeOverride((curr) => (curr === awaiting.patch.layoutMode ? null : curr));
      }
      if (awaiting.patch.messageListStyle && !pendingPrefPatchRef.current?.messageListStyle) {
        setListStyleOverride((curr) => (curr === awaiting.patch.messageListStyle ? null : curr));
      }
    }

    if (settings.saving || savingPrefRef.current || !pendingPrefPatchRef.current) {
      return;
    }

    const batch = pendingPrefPatchRef.current;
    pendingPrefPatchRef.current = null;

    const effectiveBatch: DisplayPrefPatch = {};
    if (batch.layoutMode && batch.layoutMode !== settings.values.layoutMode) {
      effectiveBatch.layoutMode = batch.layoutMode;
    }
    if (batch.messageListStyle && batch.messageListStyle !== settings.values.messageListStyle) {
      effectiveBatch.messageListStyle = batch.messageListStyle;
    }

    if (!effectiveBatch.layoutMode && !effectiveBatch.messageListStyle) {
      if (batch.layoutMode) {
        setLayoutModeOverride((curr) => (curr === batch.layoutMode ? null : curr));
      }
      if (batch.messageListStyle) {
        setListStyleOverride((curr) => (curr === batch.messageListStyle ? null : curr));
      }
      return;
    }

    const submittedRevision = settings.revision;
    savingPrefRef.current = true;
    void (async () => {
      let ok = false;
      try {
        ok = await settings.save({ ...settings.values, ...effectiveBatch }, submittedRevision);
      } catch {
        ok = false;
      } finally {
        savingPrefRef.current = false;
      }

      if (!mountedRef.current) return;

      if (!ok) {
        if (effectiveBatch.layoutMode && !pendingPrefPatchRef.current?.layoutMode) {
          setLayoutModeOverride((curr) => (curr === effectiveBatch.layoutMode ? null : curr));
        }
        if (effectiveBatch.messageListStyle && !pendingPrefPatchRef.current?.messageListStyle) {
          setListStyleOverride((curr) => (curr === effectiveBatch.messageListStyle ? null : curr));
        }
        toast.error(t("settings.saveError"));
        if (pendingPrefPatchRef.current) {
          setPrefSaveTick((n) => n + 1);
        }
        return;
      }

      awaitingSaveRef.current = { revision: submittedRevision, patch: effectiveBatch };
      setPrefSaveTick((n) => n + 1);
    })();
  }, [settings, prefSaveTick, t, toast]);

  useEffect(() => {
    if (
      persistedLayoutMode !== null &&
      !savingPrefRef.current &&
      !awaitingSaveRef.current &&
      !pendingPrefPatchRef.current?.layoutMode
    ) {
      setLayoutModeOverride(null);
    }
  }, [persistedLayoutMode]);

  useEffect(() => {
    if (
      persistedListStyle !== null &&
      !savingPrefRef.current &&
      !awaitingSaveRef.current &&
      !pendingPrefPatchRef.current?.messageListStyle
    ) {
      setListStyleOverride(null);
    }
  }, [persistedListStyle]);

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
  const globalCounts = stateQuery.data?.counts ?? EMPTY_COUNTS;
  const activeAccount = useMemo(
    () => (selectedAccountId ? accounts.find((a) => a.id === selectedAccountId) ?? null : null),
    [accounts, selectedAccountId],
  );
  const activeCounts = useMemo<FolderCounts>(() => {
    if (selectedAccountId === null) {
      return stateQuery.data?.counts ?? messagesQuery.data?.counts ?? EMPTY_COUNTS;
    }
    if (activeAccount?.folderCounts) {
      return activeAccount.folderCounts;
    }
    return messagesQuery.data?.counts ?? globalCounts;
  }, [
    selectedAccountId,
    stateQuery.data?.counts,
    activeAccount,
    messagesQuery.data?.counts,
    globalCounts,
  ]);
  const rawMessages = messagesQuery.data?.messages ?? [];
  const totalInFolder = messagesQuery.data?.total ?? rawMessages.length;
  const isSyncing =
    syncMutation.isPending || (stateQuery.data?.syncingAccountIds.length ?? 0) > 0;
  const accountsWithError = useMemo(() => accounts.filter((a) => Boolean(a.lastError)), [accounts]);

  const accountColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const acc of accounts) {
      map.set(acc.id, acc.color);
    }
    return map;
  }, [accounts]);

  const hasQuickFilter =
    quickFilterText.trim().length > 0 || filterUnread || filterStarred || filterAttachment;

  const getCorrespondentText = useCallback(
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

  const visibleMessages = useMemo(() => {
    const q = quickFilterText.trim().toLowerCase();
    let list = rawMessages;
    if (hasQuickFilter) {
      list = rawMessages.filter((msg) => {
        if (filterUnread && msg.read) return false;
        if (filterStarred && !msg.starred) return false;
        if (filterAttachment && !msg.hasAttachments) return false;
        if (q) {
          const hay = [
            msg.subject,
            msg.snippet,
            msg.from.name ?? "",
            msg.from.address,
            ...msg.to.map((r) => `${r.name ?? ""} ${r.address}`),
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    if (sortField === "date" && sortDir === "desc") {
      return list;
    }

    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case "date":
          cmp = parseDateMs(a.date) - parseDateMs(b.date);
          break;
        case "subject":
          cmp = (a.subject || "").localeCompare(b.subject || "");
          break;
        case "correspondent":
          cmp = getCorrespondentText(a).localeCompare(getCorrespondentText(b));
          break;
        case "starred":
          cmp = Number(a.starred) - Number(b.starred);
          break;
        case "unread":
          cmp = Number(!a.read) - Number(!b.read);
          break;
      }
      if (cmp !== 0) return cmp * dir;
      return parseDateMs(b.date) - parseDateMs(a.date);
    });
  }, [
    rawMessages,
    hasQuickFilter,
    quickFilterText,
    filterUnread,
    filterStarred,
    filterAttachment,
    sortField,
    sortDir,
    getCorrespondentText,
  ]);

  const toggleSort = useCallback((field: SortField) => {
    setSort((prev) => {
      if (prev.field === field) {
        return { field, dir: prev.dir === "desc" ? "asc" : "desc" };
      }
      return {
        field,
        dir: field === "date" || field === "starred" || field === "unread" ? "desc" : "asc",
      };
    });
  }, []);

  const clearQuickFilters = useCallback(() => {
    setQuickFilterText("");
    setFilterUnread(false);
    setFilterStarred(false);
    setFilterAttachment(false);
  }, []);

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

  const sortFieldLabel = (field: SortField): string => {
    switch (field) {
      case "date":
        return t("app.colDate");
      case "subject":
        return t("app.colSubject");
      case "correspondent":
        return t("app.colCorrespondents");
      case "starred":
        return t("app.filterStarred");
      case "unread":
        return t("app.filterUnread");
    }
  };

  const activeFolderDef = FOLDERS.find((f) => f.id === folder) ?? FOLDERS[0];
  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;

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
        <View
          style={[
            styles.onboardingCard,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
          ]}
        >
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
            style={[styles.tbPrimaryBtn, { backgroundColor: theme.colors.accent }]}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.accentForeground} />
            <Text
              style={{
                color: theme.colors.accentForeground,
                fontSize: fontSizeSm + 1,
                fontWeight: "600",
              }}
            >
              {t("app.retry")}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // First-time empty state: Thunderbird Account Hub card
  if (accounts.length === 0) {
    return (
      <View style={[styles.onboardingWrap, { backgroundColor: theme.colors.surface0 }]}>
        <View
          style={[
            styles.onboardingCard,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
          ]}
        >
          <View
            style={[
              styles.onboardingIcon,
              { backgroundColor: theme.colors.surface2, borderColor: theme.colors.border },
            ]}
          >
            <Icon name="Mail" size={28} color={theme.colors.accent} />
          </View>
          <Text
            style={{
              color: theme.colors.foreground,
              fontSize: theme.fontSize?.xl ?? 20,
              fontWeight: "700",
              textAlign: "center",
            }}
          >
            {t("app.title")}
          </Text>
          <Text
            style={{
              color: theme.colors.foregroundMuted,
              fontSize: fontSizeSm + 1,
              textAlign: "center",
              lineHeight: (fontSizeSm + 1) * 1.45,
            }}
          >
            {t("app.welcomeSubtitle")}
          </Text>

          <View style={styles.onboardingActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setEditingAccount(null);
                setAccountModalOpen(true);
              }}
              style={[styles.tbPrimaryBtn, { backgroundColor: theme.colors.accent }]}
            >
              <Icon name="Plus" size={15} color={theme.colors.accentForeground} />
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: fontSizeSm + 1,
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
                styles.tbBtn,
                { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
              ]}
            >
              <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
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
          </View>
        </View>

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

  const isClassic = !layout.compact && layoutMode === "classic";
  const useTableRows = !layout.compact && listStyle === "table";
  const showCorrespondentCol = isClassic;
  const displayPrefsReady = settings.status === "ready";

  const renderUnifiedToolbar = () => (
    <View
      style={[
        styles.unifiedToolbar,
        {
          backgroundColor: theme.colors.surface1,
          borderBottomColor: theme.colors.border,
          paddingHorizontal: layout.compact ? 10 : 12,
        },
      ]}
    >
      {/* Left primary Thunderbird actions */}
      <View style={styles.toolbarGroup}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.getMessages")}
          disabled={isSyncing}
          onPress={() => syncMutation.mutate()}
          style={({ pressed }) => [
            styles.tbBtn,
            {
              backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
              borderColor: theme.colors.border,
              opacity: isSyncing ? 0.55 : 1,
            },
          ]}
        >
          <Icon name="RefreshCw" size={14} color={theme.colors.accent} />
          {!layout.compact && (
            <Text style={{ fontSize: fontSizeSm, fontWeight: "500", color: theme.colors.foreground }}>
              {t("app.getMessages")}
            </Text>
          )}
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.compose")}
          onPress={() => {
            setComposeSeed({ mode: "new", accountId: selectedAccountId ?? accounts[0]?.id });
            setComposeOpen(true);
          }}
          style={({ pressed }) => [
            styles.tbPrimaryBtn,
            {
              backgroundColor: theme.colors.accent,
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <Icon name="SquarePen" size={14} color={theme.colors.accentForeground} />
          <Text
            style={{
              fontSize: fontSizeSm,
              fontWeight: "600",
              color: theme.colors.accentForeground,
            }}
          >
            {t("app.compose")}
          </Text>
        </Pressable>
      </View>

      {/* Center global search bar */}
      {!layout.compact && (
        <View style={styles.toolbarSearchWrap}>
          <View
            style={[
              styles.tbSearchBox,
              { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
            ]}
          >
            <Icon name="Search" size={13} color={theme.colors.foregroundMuted} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={t("app.search")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={[styles.searchInput, { color: theme.colors.foreground, fontSize: fontSizeSm }]}
            />
            {searchQuery.length > 0 && (
              <Pressable accessibilityRole="button" onPress={() => setSearchQuery("")}>
                <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
              </Pressable>
            )}
          </View>
        </View>
      )}

      {/* Right view controls & tools */}
      <View style={styles.toolbarGroup}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.quickFilter")}
          onPress={() => setQuickFilterOpen((v) => !v)}
          style={[
            styles.tbBtn,
            {
              backgroundColor:
                quickFilterOpen || hasQuickFilter ? theme.colors.surface2 : theme.colors.surface0,
              borderColor:
                quickFilterOpen || hasQuickFilter ? theme.colors.accent : theme.colors.border,
            },
          ]}
        >
          <Icon
            name="Filter"
            size={13}
            color={
              quickFilterOpen || hasQuickFilter
                ? theme.colors.accent
                : theme.colors.foregroundMuted
            }
          />
          {!layout.compact && (
            <Text
              style={{
                fontSize: fontSizeSm,
                fontWeight: quickFilterOpen || hasQuickFilter ? "600" : "500",
                color:
                  quickFilterOpen || hasQuickFilter
                    ? theme.colors.accent
                    : theme.colors.foreground,
              }}
            >
              {t("app.quickFilter")}
            </Text>
          )}
        </Pressable>

        {!layout.compact && (
          <>
            {/* Classic vs Vertical layout switcher */}
            <View
              style={[
                styles.segmentedGroup,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: displayPrefsReady ? 1 : 0.5,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("app.layoutClassic")}
                disabled={!displayPrefsReady}
                onPress={() => persistDisplayPreference({ layoutMode: "classic" })}
                style={[
                  styles.segmentIconBtn,
                  layoutMode === "classic" && { backgroundColor: theme.colors.surface2 },
                ]}
              >
                <Icon
                  name="Rows2"
                  size={14}
                  color={
                    layoutMode === "classic" ? theme.colors.accent : theme.colors.foregroundMuted
                  }
                />
              </Pressable>
              <View style={[styles.segDivider, { backgroundColor: theme.colors.border }]} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("app.layoutVertical")}
                disabled={!displayPrefsReady}
                onPress={() => persistDisplayPreference({ layoutMode: "vertical" })}
                style={[
                  styles.segmentIconBtn,
                  layoutMode === "vertical" && { backgroundColor: theme.colors.surface2 },
                ]}
              >
                <Icon
                  name="Columns3"
                  size={14}
                  color={
                    layoutMode === "vertical" ? theme.colors.accent : theme.colors.foregroundMuted
                  }
                />
              </Pressable>
            </View>

            {/* Table vs Cards list style switcher */}
            <View
              style={[
                styles.segmentedGroup,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: displayPrefsReady ? 1 : 0.5,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("app.viewTable")}
                disabled={!displayPrefsReady}
                onPress={() => persistDisplayPreference({ messageListStyle: "table" })}
                style={[
                  styles.segmentIconBtn,
                  listStyle === "table" && { backgroundColor: theme.colors.surface2 },
                ]}
              >
                <Icon
                  name="List"
                  size={14}
                  color={listStyle === "table" ? theme.colors.accent : theme.colors.foregroundMuted}
                />
              </Pressable>
              <View style={[styles.segDivider, { backgroundColor: theme.colors.border }]} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("app.viewCards")}
                disabled={!displayPrefsReady}
                onPress={() => persistDisplayPreference({ messageListStyle: "cards" })}
                style={[
                  styles.segmentIconBtn,
                  listStyle === "cards" && { backgroundColor: theme.colors.surface2 },
                ]}
              >
                <Icon
                  name="LayoutList"
                  size={14}
                  color={listStyle === "cards" ? theme.colors.accent : theme.colors.foregroundMuted}
                />
              </Pressable>
            </View>
          </>
        )}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.addAccount")}
          onPress={() => {
            setEditingAccount(null);
            setAccountModalOpen(true);
          }}
          style={[
            styles.tbIconBtn,
            { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
          ]}
        >
          <Icon name="UserPlus" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>

        {layout.compact && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("app.settings")}
            onPress={() => openScreen({ screenId: "settings" })}
            style={[
              styles.tbIconBtn,
              { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
            ]}
          >
            <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        )}
      </View>
    </View>
  );

  const renderFolderTreeRow = (
    item: FolderDef,
    targetAccountId: string | null,
    badge: number,
    indented: boolean,
  ) => {
    const isUnifiedScope = targetAccountId === null;
    const active =
      folder === item.id &&
      (accounts.length === 1
        ? true
        : isUnifiedScope
          ? selectedAccountId === null
          : selectedAccountId === targetAccountId);
    const hasUnread = item.id === "inbox" && badge > 0;

    return (
      <Pressable
        key={`${targetAccountId ?? "unified"}:${item.id}`}
        accessibilityRole="button"
        onPress={() => {
          setFolder(item.id);
          setSelectedAccountId(accounts.length === 1 ? null : targetAccountId);
          setSelectedMessageRef(null);
        }}
        style={[
          styles.treeRow,
          indented && styles.treeRowIndented,
          active && {
            backgroundColor: theme.colors.surface2,
            borderLeftColor: theme.colors.accent,
          },
        ]}
      >
        <Icon
          name={item.icon}
          size={14}
          color={
            active
              ? theme.colors.accent
              : item.id === "trash"
                ? theme.colors.foregroundMuted
                : item.color
          }
        />
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontSize: fontSizeSm + 1,
            fontWeight: hasUnread || active ? "700" : "400",
            color: theme.colors.foreground,
          }}
        >
          {folderLabel(item.id)}
        </Text>
        {badge > 0 && (
          <View
            style={[
              styles.countBadge,
              {
                backgroundColor: hasUnread ? theme.colors.accent : theme.colors.surface2,
              },
            ]}
          >
            <Text
              style={{
                fontSize: 10,
                fontWeight: "700",
                color: hasUnread ? theme.colors.accentForeground : theme.colors.foregroundMuted,
              }}
            >
              {badge}
            </Text>
          </View>
        )}
      </Pressable>
    );
  };

  const renderFolderPane = () => (
    <View
      style={[
        styles.folderPane,
        { backgroundColor: theme.colors.surface1, borderRightColor: theme.colors.border },
      ]}
    >
      {/* Folder Pane Header */}
      <View style={[styles.paneSubHeader, { borderBottomColor: theme.colors.border }]}>
        <Text
          style={{
            fontSize: 11,
            fontWeight: "700",
            letterSpacing: 0.4,
            textTransform: "uppercase",
            color: theme.colors.foregroundMuted,
            flex: 1,
          }}
        >
          {t("app.folderPaneTitle")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.addAccount")}
          hitSlop={6}
          onPress={() => {
            setEditingAccount(null);
            setAccountModalOpen(true);
          }}
        >
          <Icon name="Plus" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>

      <ScrollView style={styles.railScroll} contentContainerStyle={{ paddingVertical: 6 }}>
        {/* Unified Folders node when multiple accounts exist */}
        {accounts.length > 1 && (
          <View style={styles.treeSection}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setUnifiedExpanded((v) => !v)}
              style={styles.treeHeaderRow}
            >
              <Icon
                name={unifiedExpanded ? "ChevronDown" : "ChevronRight"}
                size={13}
                color={theme.colors.foregroundMuted}
              />
              <Icon name="Layers" size={14} color={theme.colors.accent} />
              <Text
                numberOfLines={1}
                style={{
                  flex: 1,
                  fontSize: fontSizeSm + 1,
                  fontWeight: "700",
                  color: theme.colors.foreground,
                }}
              >
                {t("app.allAccounts")}
              </Text>
              {!unifiedExpanded && globalCounts.inboxUnread > 0 && (
                <View style={[styles.countBadge, { backgroundColor: theme.colors.accent }]}>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: "700",
                      color: theme.colors.accentForeground,
                    }}
                  >
                    {globalCounts.inboxUnread}
                  </Text>
                </View>
              )}
            </Pressable>

            {unifiedExpanded &&
              FOLDERS.map((item) =>
                renderFolderTreeRow(item, null, badgeForFolder(globalCounts, item.id), true),
              )}
          </View>
        )}

        {/* Account Folder Trees */}
        {accounts.map((acc) => {
          const isCollapsed = Boolean(collapsedAccountIds[acc.id]);
          const accCounts = acc.folderCounts ?? {
            ...EMPTY_COUNTS,
            inboxUnread: acc.unreadCount,
          };

          return (
            <View key={acc.id} style={styles.treeSection}>
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  setCollapsedAccountIds((prev) => ({
                    ...prev,
                    [acc.id]: !prev[acc.id],
                  }))
                }
                style={styles.treeHeaderRow}
              >
                <Icon
                  name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                  size={13}
                  color={theme.colors.foregroundMuted}
                />
                <View style={[styles.accountDot, { backgroundColor: acc.color }]} />
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    fontSize: fontSizeSm + 1,
                    fontWeight: "700",
                    color: theme.colors.foreground,
                  }}
                >
                  {acc.name || acc.email}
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
                ) : isCollapsed && accCounts.inboxUnread > 0 ? (
                  <View style={[styles.countBadge, { backgroundColor: theme.colors.accent }]}>
                    <Text
                      style={{
                        fontSize: 10,
                        fontWeight: "700",
                        color: theme.colors.accentForeground,
                      }}
                    >
                      {accCounts.inboxUnread}
                    </Text>
                  </View>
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

              {!isCollapsed &&
                FOLDERS.map((item) =>
                  renderFolderTreeRow(item, acc.id, badgeForFolder(accCounts, item.id), true),
                )}
            </View>
          );
        })}
      </ScrollView>

      {/* Folder Pane Footer: Settings */}
      <View style={[styles.folderPaneFooter, { borderTopColor: theme.colors.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("app.settings")}
          onPress={() => openScreen({ screenId: "settings" })}
          style={({ pressed }) => [
            styles.folderFooterBtn,
            pressed && { backgroundColor: theme.colors.surface2 },
          ]}
        >
          <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: "500",
              color: theme.colors.foreground,
            }}
          >
            {t("app.settings")}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  const renderTableRow = ({ item, index }: { item: MessageSummary; index: number }) => {
    const selected =
      selectedMessageRef?.id === item.id && selectedMessageRef?.accountId === item.accountId;
    const correspondent = showCorrespondentCol ? getCorrespondentText(item) : "";
    const isUnread = !item.read;
    const isZebra = index % 2 === 1;

    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => handleSelectMessage(item)}
        style={[
          styles.tableRow,
          {
            backgroundColor: selected
              ? theme.colors.surface2
              : isZebra
                ? theme.colors.surface1
                : theme.colors.surface0,
            borderBottomColor: theme.colors.border,
            borderLeftColor: selected ? theme.colors.accent : "transparent",
          },
        ]}
      >
        {/* Star cell */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.starred ? t("mail.unstar") : t("mail.star")}
          hitSlop={6}
          onPress={(e) => {
            e.stopPropagation?.();
            updateMutation.mutate({
              accountId: item.accountId,
              id: item.id,
              starred: !item.starred,
            });
          }}
          style={styles.colStar}
        >
          <Icon
            name="Star"
            size={13}
            color={item.starred ? "#D97706" : theme.colors.border}
          />
        </Pressable>

        {/* Read / Unread dot toggle (classic Thunderbird click-to-toggle) */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.read ? t("mail.markUnread") : t("mail.markRead")}
          hitSlop={6}
          onPress={(e) => {
            e.stopPropagation?.();
            updateMutation.mutate({
              accountId: item.accountId,
              id: item.id,
              read: !item.read,
            });
          }}
          style={styles.colRead}
        >
          <View
            style={[
              styles.readDot,
              {
                backgroundColor: isUnread ? theme.colors.statusSuccess : "transparent",
                borderColor: isUnread ? theme.colors.statusSuccess : theme.colors.border,
              },
            ]}
          />
        </Pressable>

        {/* Attachment cell */}
        <View style={styles.colAttach}>
          {item.hasAttachments ? (
            <Icon name="Paperclip" size={12} color={theme.colors.foregroundMuted} />
          ) : null}
        </View>

        {/* Subject cell */}
        <View style={styles.colSubject}>
          {accounts.length > 1 && !selectedAccountId && (
            <View
              style={[
                styles.accountTinyDot,
                { backgroundColor: accountColorMap.get(item.accountId) ?? theme.colors.border },
              ]}
            />
          )}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "400",
              color: theme.colors.foreground,
            }}
          >
            {item.subject || t("mail.noSubject")}
          </Text>
        </View>

        {/* Correspondents cell (shown in Classic layout; hidden in narrower Vertical layout) */}
        {showCorrespondentCol && (
          <View style={styles.colCorrespondent}>
            <Text
              numberOfLines={1}
              style={{
                fontSize: fontSizeSm + 1,
                fontWeight: isUnread ? "600" : "400",
                color: isUnread ? theme.colors.foreground : theme.colors.foregroundMuted,
              }}
            >
              {correspondent}
            </Text>
          </View>
        )}

        {/* Date cell */}
        <View style={[styles.colDate, !showCorrespondentCol && styles.colDateCompact]}>
          <Text
            numberOfLines={1}
            style={{
              fontSize: fontSizeSm,
              fontWeight: isUnread ? "600" : "400",
              color: isUnread ? theme.colors.foreground : theme.colors.foregroundMuted,
            }}
          >
            {formatShortDate(item.date, locale)}
          </Text>
        </View>
      </Pressable>
    );
  };

  const renderCardRow = ({ item }: { item: MessageSummary }) => {
    const selected =
      selectedMessageRef?.id === item.id && selectedMessageRef?.accountId === item.accountId;
    const correspondent = getCorrespondentText(item);
    const isUnread = !item.read;

    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => handleSelectMessage(item)}
        style={[
          styles.cardRow,
          {
            backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
            borderColor: selected ? theme.colors.accent : theme.colors.border,
            borderLeftColor: selected
              ? theme.colors.accent
              : isUnread
                ? theme.colors.statusSuccess
                : theme.colors.border,
            borderLeftWidth: selected || isUnread ? 3 : 1,
          },
        ]}
      >
        <View style={styles.cardTopLine}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.read ? t("mail.markUnread") : t("mail.markRead")}
            hitSlop={8}
            onPress={(e) => {
              e.stopPropagation?.();
              updateMutation.mutate({
                accountId: item.accountId,
                id: item.id,
                read: !item.read,
              });
            }}
          >
            <View
              style={[
                styles.readDot,
                {
                  backgroundColor: isUnread ? theme.colors.statusSuccess : "transparent",
                  borderColor: isUnread ? theme.colors.statusSuccess : theme.colors.border,
                },
              ]}
            />
          </Pressable>
          {accounts.length > 1 && !selectedAccountId && (
            <View
              style={[
                styles.accountTinyDot,
                { backgroundColor: accountColorMap.get(item.accountId) ?? theme.colors.border },
              ]}
            />
          )}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "500",
              color: theme.colors.foreground,
            }}
          >
            {correspondent}
          </Text>
          <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
            {formatShortDate(item.date, locale)}
          </Text>
        </View>

        <View style={styles.cardMidLine}>
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              fontSize: fontSizeSm + 1,
              fontWeight: isUnread ? "700" : "400",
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
            <Icon name="Star" size={13} color={item.starred ? "#D97706" : theme.colors.border} />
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
      </Pressable>
    );
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return null;
    return (
      <Icon
        name={sortDir === "asc" ? "ChevronUp" : "ChevronDown"}
        size={12}
        color={theme.colors.accent}
      />
    );
  };

  const renderMessageListPane = () => {
    const showInboxUnread = folder === "inbox" && !debouncedSearch;
    const folderSummary =
      showInboxUnread && activeCounts.inboxUnread > 0
        ? `${totalInFolder} ${t("app.messagesCount")} · ${activeCounts.inboxUnread} ${t("app.unreadCountLabel")}`
        : `${totalInFolder} ${t("app.messagesCount")}`;
    const activeSortHiddenInTable =
      useTableRows && !showCorrespondentCol && sortField === "correspondent";
    const canLoadMore = pageLimit < MAX_PAGE_LIMIT && rawMessages.length < totalInFolder;

    return (
      <View
        style={[
          styles.listPane,
          !layout.compact &&
            (isClassic
              ? {
                  flex: 0.44,
                  minHeight: 190,
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.border,
                }
              : {
                  width: useTableRows ? 420 : 370,
                  borderRightWidth: 1,
                  borderRightColor: theme.colors.border,
                }),
          layout.compact && { flex: 1 },
          { backgroundColor: theme.colors.surface0 },
        ]}
      >
        {/* Folder Context Header Bar */}
        <View
          style={[
            styles.listHeaderBar,
            { backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border },
          ]}
        >
          <View style={styles.listTitleRow}>
            <Icon
              name={activeFolderDef.icon}
              size={15}
              color={
                activeFolderDef.id === "trash"
                  ? theme.colors.foregroundMuted
                  : activeFolderDef.color
              }
            />
            <Text
              numberOfLines={1}
              style={{ fontSize: fontSizeBase, fontWeight: "700", color: theme.colors.foreground }}
            >
              {folderLabel(folder)}
            </Text>
            {activeAccount && accounts.length > 1 && (
              <Text
                numberOfLines={1}
                style={{ fontSize: fontSizeSm, color: theme.colors.foregroundMuted }}
              >
                · {activeAccount.name || activeAccount.email}
              </Text>
            )}
            <Text
              numberOfLines={1}
              style={{ fontSize: 11, color: theme.colors.foregroundMuted, marginLeft: 4 }}
            >
              ({folderSummary})
            </Text>
          </View>

          <View style={styles.listActions}>
            {folder === "trash" && rawMessages.length > 0 && (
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
                  styles.smallTbBtn,
                  {
                    backgroundColor: confirmEmptyTrash
                      ? theme.colors.statusDanger
                      : theme.colors.surface0,
                    borderColor: confirmEmptyTrash
                      ? theme.colors.statusDanger
                      : theme.colors.border,
                    opacity: emptyTrashMutation.isPending ? 0.5 : 1,
                  },
                ]}
              >
                <Icon
                  name="Trash2"
                  size={12}
                  color={
                    confirmEmptyTrash ? theme.colors.accentForeground : theme.colors.statusDanger
                  }
                />
                <Text
                  style={{
                    fontSize: 11,
                    color: confirmEmptyTrash
                      ? theme.colors.accentForeground
                      : theme.colors.statusDanger,
                    fontWeight: "600",
                  }}
                >
                  {confirmEmptyTrash ? t("app.confirmEmpty") : t("app.emptyTrash")}
                </Text>
              </Pressable>
            )}

            {(!useTableRows || activeSortHiddenInTable) && (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => toggleSort(sortField)}
                  style={[
                    styles.smallTbBtn,
                    { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
                  ]}
                >
                  <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                    {sortFieldLabel(sortField)}
                  </Text>
                  <Icon
                    name={sortDir === "asc" ? "ChevronUp" : "ChevronDown"}
                    size={12}
                    color={theme.colors.accent}
                  />
                </Pressable>
                {sortField !== "date" && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("app.colDate")}
                    onPress={() => setSort({ field: "date", dir: "desc" })}
                    style={[
                      styles.smallTbBtn,
                      { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
                    ]}
                  >
                    <Icon name="X" size={11} color={theme.colors.foregroundMuted} />
                  </Pressable>
                )}
              </>
            )}
          </View>
        </View>

        {/* Compact Folder + Account Strip + Global Search */}
        {layout.compact && (
          <>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={[
                styles.compactStrip,
                { backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border },
              ]}
            >
              {FOLDERS.map((item) => {
                const active = folder === item.id;
                const badge = badgeForFolder(activeCounts, item.id);
                return (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    onPress={() => {
                      setFolder(item.id);
                      setSelectedMessageRef(null);
                    }}
                    style={[
                      styles.compactTab,
                      {
                        backgroundColor: active ? theme.colors.surface0 : "transparent",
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
                        fontWeight: active ? "700" : "500",
                        color: theme.colors.foreground,
                      }}
                    >
                      {folderLabel(item.id)}
                      {badge > 0 ? ` (${badge})` : ""}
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
                      styles.compactTab,
                      {
                        backgroundColor: active ? theme.colors.surface0 : "transparent",
                        borderColor: active ? acc.color : theme.colors.border,
                      },
                    ]}
                  >
                    <View style={[styles.accountDot, { backgroundColor: acc.color }]} />
                    <Text style={{ fontSize: fontSizeSm, color: theme.colors.foreground }}>
                      {acc.name || acc.email}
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

            <View
              style={[
                styles.compactSearchBar,
                { backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border },
              ]}
            >
              <View
                style={[
                  styles.tbSearchBox,
                  { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
                ]}
              >
                <Icon name="Search" size={13} color={theme.colors.foregroundMuted} />
                <TextInput
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  placeholder={t("app.search")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={[
                    styles.searchInput,
                    { color: theme.colors.foreground, fontSize: fontSizeSm },
                  ]}
                />
                {searchQuery.length > 0 && (
                  <Pressable accessibilityRole="button" onPress={() => setSearchQuery("")}>
                    <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
                  </Pressable>
                )}
              </View>
            </View>
          </>
        )}

        {/* Thunderbird Quick Filter Bar */}
        {quickFilterOpen && (
          <View
            style={[
              styles.quickFilterBar,
              { backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border },
            ]}
          >
            <View
              style={[
                styles.quickFilterInputBox,
                { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
              ]}
            >
              <Icon name="Filter" size={12} color={theme.colors.foregroundMuted} />
              <TextInput
                value={quickFilterText}
                onChangeText={setQuickFilterText}
                placeholder={t("app.filterPlaceholder")}
                placeholderTextColor={theme.colors.foregroundMuted}
                style={[styles.searchInput, { color: theme.colors.foreground, fontSize: fontSizeSm }]}
              />
              {quickFilterText.length > 0 && (
                <Pressable accessibilityRole="button" onPress={() => setQuickFilterText("")}>
                  <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
                </Pressable>
              )}
            </View>

            <View style={styles.quickFilterToggles}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setFilterUnread((v) => !v)}
                style={[
                  styles.filterToggleBtn,
                  {
                    backgroundColor: filterUnread ? theme.colors.accent : theme.colors.surface0,
                    borderColor: filterUnread ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Icon
                  name="Mail"
                  size={12}
                  color={filterUnread ? theme.colors.accentForeground : theme.colors.foregroundMuted}
                />
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: filterUnread ? "600" : "500",
                    color: filterUnread ? theme.colors.accentForeground : theme.colors.foreground,
                  }}
                >
                  {t("app.filterUnread")}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                onPress={() => setFilterStarred((v) => !v)}
                style={[
                  styles.filterToggleBtn,
                  {
                    backgroundColor: filterStarred ? theme.colors.accent : theme.colors.surface0,
                    borderColor: filterStarred ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Icon
                  name="Star"
                  size={12}
                  color={filterStarred ? theme.colors.accentForeground : "#D97706"}
                />
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: filterStarred ? "600" : "500",
                    color: filterStarred ? theme.colors.accentForeground : theme.colors.foreground,
                  }}
                >
                  {t("app.filterStarred")}
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                onPress={() => setFilterAttachment((v) => !v)}
                style={[
                  styles.filterToggleBtn,
                  {
                    backgroundColor: filterAttachment ? theme.colors.accent : theme.colors.surface0,
                    borderColor: filterAttachment ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Icon
                  name="Paperclip"
                  size={12}
                  color={
                    filterAttachment ? theme.colors.accentForeground : theme.colors.foregroundMuted
                  }
                />
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: filterAttachment ? "600" : "500",
                    color: filterAttachment
                      ? theme.colors.accentForeground
                      : theme.colors.foreground,
                  }}
                >
                  {t("app.filterAttachment")}
                </Text>
              </Pressable>

              {hasQuickFilter && (
                <>
                  <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                    {rawMessages.length < totalInFolder
                      ? `${visibleMessages.length}/${rawMessages.length} (${totalInFolder})`
                      : `${visibleMessages.length}/${rawMessages.length}`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={clearQuickFilters}
                    style={[
                      styles.filterToggleBtn,
                      { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border },
                    ]}
                  >
                    <Icon name="X" size={11} color={theme.colors.foregroundMuted} />
                    <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                      {t("app.filterClear")}
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          </View>
        )}

        {/* Thunderbird Table Column Headers */}
        {useTableRows && (
          <View
            style={[
              styles.tableHeader,
              { backgroundColor: theme.colors.surface1, borderBottomColor: theme.colors.border },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => toggleSort("starred")}
              style={styles.colStar}
            >
              <Icon
                name="Star"
                size={12}
                color={sortField === "starred" ? theme.colors.accent : theme.colors.foregroundMuted}
              />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => toggleSort("unread")}
              style={styles.colRead}
            >
              <Icon
                name="Mail"
                size={12}
                color={sortField === "unread" ? theme.colors.accent : theme.colors.foregroundMuted}
              />
            </Pressable>
            <View style={styles.colAttach}>
              <Icon name="Paperclip" size={11} color={theme.colors.foregroundMuted} />
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => toggleSort("subject")}
              style={[styles.colSubject, styles.colHeaderBtn]}
            >
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color:
                    sortField === "subject" ? theme.colors.foreground : theme.colors.foregroundMuted,
                }}
              >
                {t("app.colSubject")}
              </Text>
              {renderSortIcon("subject")}
            </Pressable>
            {showCorrespondentCol && (
              <Pressable
                accessibilityRole="button"
                onPress={() => toggleSort("correspondent")}
                style={[styles.colCorrespondent, styles.colHeaderBtn]}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 11,
                    fontWeight: "600",
                    color:
                      sortField === "correspondent"
                        ? theme.colors.foreground
                        : theme.colors.foregroundMuted,
                  }}
                >
                  {t("app.colCorrespondents")}
                </Text>
                {renderSortIcon("correspondent")}
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              onPress={() => toggleSort("date")}
              style={[
                styles.colDate,
                !showCorrespondentCol && styles.colDateCompact,
                styles.colHeaderBtnRight,
              ]}
            >
              {renderSortIcon("date")}
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color:
                    sortField === "date" ? theme.colors.foreground : theme.colors.foregroundMuted,
                }}
              >
                {t("app.colDate")}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Message List */}
        <FlatList
          data={visibleMessages}
          keyExtractor={(item) => `${item.accountId}:${item.id}`}
          renderItem={useTableRows ? renderTableRow : renderCardRow}
          contentContainerStyle={
            visibleMessages.length === 0
              ? styles.emptyListContainer
              : useTableRows
                ? undefined
                : styles.cardsContent
          }
          ListEmptyComponent={
            <View style={styles.emptyListInner}>
              <Icon
                name={hasQuickFilter ? "Filter" : activeFolderDef.icon}
                size={24}
                color={theme.colors.border}
              />
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSizeSm }}>
                {isSyncing
                  ? t("app.loading")
                  : hasQuickFilter
                    ? t("mail.noFilterMatches")
                    : t("mail.noMessages")}
              </Text>
              {(hasQuickFilter || canLoadMore) && (
                <View style={styles.emptyActionsRow}>
                  {hasQuickFilter && (
                    <Pressable
                      accessibilityRole="button"
                      onPress={clearQuickFilters}
                      style={[
                        styles.smallTbBtn,
                        {
                          backgroundColor: theme.colors.surface1,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Text style={{ fontSize: fontSizeSm, color: theme.colors.accent }}>
                        {t("app.filterClear")}
                      </Text>
                    </Pressable>
                  )}
                  {canLoadMore && (
                    <Pressable
                      accessibilityRole="button"
                      disabled={messagesQuery.isFetching}
                      onPress={() => setPageLimit((n) => Math.min(n + 100, MAX_PAGE_LIMIT))}
                      style={[
                        styles.smallTbBtn,
                        {
                          backgroundColor: theme.colors.surface1,
                          borderColor: theme.colors.border,
                          opacity: messagesQuery.isFetching ? 0.5 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontSize: fontSizeSm,
                          fontWeight: "500",
                          color: theme.colors.accent,
                        }}
                      >
                        {messagesQuery.isFetching ? t("app.loading") : t("app.loadMore")}
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}
            </View>
          }
          ListFooterComponent={
            visibleMessages.length > 0 && canLoadMore ? (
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
  };

  const renderStatusBar = () => {
    const lastSyncAt = stateQuery.data?.lastSyncAt;
    const statusColor = isSyncing
      ? theme.colors.accent
      : accountsWithError.length > 0
        ? theme.colors.statusWarning
        : theme.colors.statusSuccess;
    const statusText = isSyncing
      ? t("app.syncing")
      : accountsWithError.length > 0
        ? `${t("app.syncIssue")}: ${accountsWithError[0].name || accountsWithError[0].email}`
        : lastSyncAt
          ? `${t("app.lastSynced")} ${formatShortDate(lastSyncAt, locale)}`
          : t("app.onlineReady");

    return (
      <View
        style={[
          styles.statusBar,
          { backgroundColor: theme.colors.surface1, borderTopColor: theme.colors.border },
        ]}
      >
        <View style={styles.statusLeft}>
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text numberOfLines={1} style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
            {statusText}
          </Text>
        </View>
        <View style={styles.statusRight}>
          {hasQuickFilter && (
            <Text style={{ fontSize: 11, color: theme.colors.accent, fontWeight: "600" }}>
              {t("app.statusShown")}: {visibleMessages.length}
            </Text>
          )}
          {folder === "inbox" && !debouncedSearch && (
            <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
              {t("app.statusUnread")}: {activeCounts.inboxUnread}
            </Text>
          )}
          <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
            {t("app.statusTotal")}: {totalInFolder}
          </Text>
        </View>
      </View>
    );
  };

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
      {(!layout.compact || !selectedMessageRef) && renderUnifiedToolbar()}

      {layout.compact ? (
        selectedMessageRef ? detailView : renderMessageListPane()
      ) : (
        <View style={styles.workspaceRow}>
          {renderFolderPane()}
          <View
            style={
              layoutMode === "classic" ? styles.classicContentCol : styles.verticalContentRow
            }
          >
            {renderMessageListPane()}
            <View style={layoutMode === "classic" ? styles.classicDetailWrap : styles.verticalDetailWrap}>
              {detailView}
            </View>
          </View>
        </View>
      )}

      {(!layout.compact || !selectedMessageRef) && renderStatusBar()}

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
  workspaceRow: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  classicContentCol: {
    flex: 1,
    flexDirection: "column",
    minWidth: 0,
    minHeight: 0,
  },
  verticalContentRow: {
    flex: 1,
    flexDirection: "row",
    minWidth: 0,
    minHeight: 0,
  },
  classicDetailWrap: {
    flex: 0.56,
    minHeight: 200,
  },
  verticalDetailWrap: {
    flex: 1,
    minWidth: 0,
  },
  unifiedToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 7,
    gap: 10,
    borderBottomWidth: 1,
  },
  toolbarGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  toolbarSearchWrap: {
    flex: 1,
    maxWidth: 420,
    minWidth: 160,
  },
  tbSearchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    height: 30,
    borderRadius: 5,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 0,
  },
  tbBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 5,
    borderWidth: 1,
  },
  tbPrimaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 5,
  },
  tbIconBtn: {
    width: 30,
    height: 30,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentedGroup: {
    flexDirection: "row",
    alignItems: "center",
    height: 30,
    borderRadius: 5,
    borderWidth: 1,
    overflow: "hidden",
  },
  segmentIconBtn: {
    width: 30,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  segDivider: {
    width: StyleSheet.hairlineWidth,
    height: "100%",
  },
  onboardingWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  onboardingCard: {
    width: "100%",
    maxWidth: 420,
    alignItems: "center",
    gap: 12,
    padding: 28,
    borderRadius: 8,
    borderWidth: 1,
  },
  onboardingIcon: {
    width: 56,
    height: 56,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  onboardingActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 6,
  },
  folderPane: {
    width: 232,
    borderRightWidth: 1,
  },
  paneSubHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    height: 32,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  railScroll: {
    flex: 1,
  },
  folderPaneFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  folderFooterBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 5,
  },
  treeSection: {
    marginBottom: 6,
  },
  treeHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  treeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
  },
  treeRowIndented: {
    paddingLeft: 24,
  },
  countBadge: {
    minWidth: 20,
    height: 17,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  accountDot: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  accountTinyDot: {
    width: 6,
    height: 6,
    borderRadius: 2,
  },
  listPane: {
    minWidth: 0,
    minHeight: 0,
  },
  listHeaderBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    minHeight: 34,
    paddingVertical: 5,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  listActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  smallTbBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 4,
    borderWidth: 1,
  },
  compactStrip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  compactTab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 5,
    borderWidth: 1,
  },
  compactSearchBar: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  quickFilterBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  quickFilterInputBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    height: 26,
    minWidth: 150,
    flex: 1,
    borderRadius: 4,
    borderWidth: 1,
  },
  quickFilterToggles: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
  },
  filterToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    height: 26,
    borderRadius: 4,
    borderWidth: 1,
  },
  tableHeader: {
    flexDirection: "row",
    alignItems: "center",
    height: 28,
    paddingHorizontal: 6,
    borderBottomWidth: 1,
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
  },
  tableRow: {
    flexDirection: "row",
    alignItems: "center",
    height: 34,
    paddingHorizontal: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderLeftWidth: 3,
  },
  colStar: {
    width: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  colRead: {
    width: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  colAttach: {
    width: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  colSubject: {
    flex: 1.55,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: 10,
  },
  colCorrespondent: {
    flex: 1,
    minWidth: 0,
    paddingRight: 10,
  },
  colDate: {
    width: 86,
    alignItems: "flex-end",
    paddingRight: 6,
  },
  colDateCompact: {
    width: 72,
  },
  colHeaderBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  colHeaderBtnRight: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 4,
  },
  readDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    borderWidth: 1.2,
  },
  cardsContent: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    gap: 5,
  },
  cardRow: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 5,
    borderWidth: 1,
    gap: 3,
  },
  cardTopLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  cardMidLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  emptyListContainer: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  emptyListInner: {
    alignItems: "center",
    gap: 8,
    padding: 28,
  },
  emptyActionsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  loadMoreWrap: {
    alignItems: "center",
    paddingVertical: 10,
  },
  loadMoreBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 5,
    borderWidth: 1,
  },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 26,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    gap: 12,
  },
  statusLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  statusRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
});
