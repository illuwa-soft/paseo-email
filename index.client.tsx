import type { PluginClientContext } from "@getpaseo/plugin/client";
import { EmailScreen } from "./client/EmailScreen";
import { emailTranslations } from "./client/i18n";
import { EmailSettingsPage, EmailSettingsScreen } from "./client/SettingsScreen";
import { EmailSidebarItem } from "./client/SidebarEntry";

export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addScreen({
    id: "email",
    title: emailTranslations.message("app.title"),
    Component: EmailScreen,
  });

  const removeSettingsPage = client.addScreen({
    id: "settings",
    title: emailTranslations.message("settings.title"),
    Component: EmailSettingsPage,
  });

  const removeSidebar = client.addSidebarHeaderItem({
    id: "email",
    title: emailTranslations.message("app.title"),
    Component: EmailSidebarItem,
  });

  const removeSettings = client.addSettingsScreen({
    id: "email-settings",
    title: emailTranslations.message("app.title"),
    icon: "Mail",
    Component: EmailSettingsScreen,
  });

  const removeOpenCmd = client.addCommandCenterItem({
    id: "open-email",
    title: emailTranslations.message("cmd.openEmail"),
    icon: "Mail",
    context: "global",
    keywords: ["email", "mail", "inbox", "邮件", "邮箱"],
    onSelect({ openScreen }) {
      openScreen({ screenId: "email" });
    },
  });

  const removeComposeCmd = client.addCommandCenterItem({
    id: "compose-email",
    title: emailTranslations.message("cmd.composeEmail"),
    icon: "SquarePen",
    context: "global",
    keywords: ["email", "compose", "send", "mail", "写邮件", "发邮件"],
    onSelect({ openScreen }) {
      openScreen({
        screenId: "email",
        params: { compose: "1", nonce: String(Date.now()) },
      });
    },
  });

  const removeSettingsCmd = client.addCommandCenterItem({
    id: "open-email-settings",
    title: emailTranslations.message("cmd.openSettings"),
    icon: "Settings",
    context: "global",
    keywords: ["email", "settings", "polling", "sync", "notification", "邮件", "设置", "轮询", "通知"],
    onSelect({ openScreen }) {
      openScreen({ screenId: "settings" });
    },
  });

  const removeSlash = client.addSlashCommand({
    name: "email",
    description: emailTranslations.message("cmd.slashDesc"),
    argumentHint: "[to@example.com]",
    context: "workspace",
    onSubmit({ args, openScreen }) {
      const target = args.trim();
      if (target) {
        openScreen({
          screenId: "email",
          params: { compose: "1", to: target, nonce: String(Date.now()) },
        });
      } else {
        openScreen({ screenId: "email" });
      }
    },
  });

  return () => {
    removeSlash();
    removeSettingsCmd();
    removeComposeCmd();
    removeOpenCmd();
    removeSettings();
    removeSidebar();
    removeSettingsPage();
    removeScreen();
  };
}
