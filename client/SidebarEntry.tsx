import {
  type PluginSidebarItemProps,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StyleSheet, Text, View } from "react-native";
import { emailEventsSub, listStateRpc } from "../shared/contracts";
import { useEmailTranslation } from "./i18n";

const STATE_KEY = ["email", "state"];

export function EmailSidebarItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  const { t } = useEmailTranslation();
  const queryClient = useQueryClient();
  const fetchState = useRpc(listStateRpc);

  const stateQuery = useQuery({
    queryKey: STATE_KEY,
    queryFn: () => fetchState({}),
    staleTime: 15_000,
  });

  type EmailStateData = Awaited<ReturnType<typeof fetchState>>;

  useSubscription(emailEventsSub, {}, (event) => {
    if (typeof event.unreadCount === "number") {
      const nextUnread = event.unreadCount;
      let updated = false;
      queryClient.setQueryData<EmailStateData>(STATE_KEY, (prev) => {
        if (!prev) return prev;
        updated = true;
        if (prev.counts.inboxUnread === nextUnread) return prev;
        return {
          ...prev,
          counts: {
            ...prev.counts,
            inboxUnread: nextUnread,
          },
        };
      });
      if (!updated && (event.type === "updated" || event.type === "newMail")) {
        void queryClient.invalidateQueries({ queryKey: STATE_KEY });
      }
      return;
    }

    if (event.type === "updated" || event.type === "newMail") {
      void queryClient.invalidateQueries({ queryKey: STATE_KEY });
    }
  });

  const unread = stateQuery.data?.counts.inboxUnread ?? 0;

  return (
    <SidebarRow
      icon="Mail"
      label={t("app.title")}
      active={currentScreen?.screenId === "email" || currentScreen?.screenId === "settings"}
      onPress={() => openScreen({ screenId: "email" })}
      trailing={
        unread > 0 ? (
          <View style={[styles.badge, { backgroundColor: theme.colors.accent }]}>
            <Text style={[styles.badgeText, { color: theme.colors.accentForeground }]}>
              {unread > 99 ? "99+" : unread}
            </Text>
          </View>
        ) : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
});
