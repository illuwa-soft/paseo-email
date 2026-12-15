import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { EmailSettings } from "../shared/contracts";
import { useEmailTranslation } from "./i18n";

export function EmailSettingsScreen(_props: PluginSurfaceProps) {
  const { t } = useEmailTranslation();
  const toast = useToast();
  const settings = useSettings(EmailSettings);

  if (settings.status !== "ready") {
    return null;
  }

  const { values, revision } = settings;

  const saveSettings = (nextValues: typeof values) => {
    void settings.save(nextValues, revision).catch((err: unknown) => {
      toast.error(err instanceof Error ? err.message : t("settings.saveError"));
    });
  };

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t("settings.sectionSync")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.syncInterval")}
            value={String(values.syncIntervalMinutes)}
            options={[
              { label: t("settings.syncManual"), value: "0" },
              { label: t("settings.sync1m"), value: "1" },
              { label: t("settings.sync5m"), value: "5" },
              { label: t("settings.sync15m"), value: "15" },
              { label: t("settings.sync30m"), value: "30" },
            ]}
            disabled={settings.saving}
            onValueChange={(val) => {
              saveSettings({ ...values, syncIntervalMinutes: Number.parseInt(val, 10) || 0 });
            }}
          />
          <SettingsSwitch
            label={t("settings.notifyNewMail")}
            value={values.notifyNewMail}
            disabled={settings.saving}
            onValueChange={(next) => {
              saveSettings({ ...values, notifyNewMail: next });
            }}
          />
          <SettingsSwitch
            label={t("settings.autoLoadImages")}
            value={values.autoLoadImages}
            disabled={settings.saving}
            onValueChange={(next) => {
              saveSettings({ ...values, autoLoadImages: next });
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
