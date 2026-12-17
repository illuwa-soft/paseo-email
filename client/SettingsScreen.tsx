import {
  type PluginHostProps,
  type PluginScreenProps,
  type PluginSurfaceProps,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  Icon,
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { EmailSettings } from "../shared/contracts";
import { useEmailTranslation } from "./i18n";

const PRESET_INTERVALS = [0, 1, 3, 5, 10, 15, 30, 60] as const;
const PRESET_SET = new Set<number>(PRESET_INTERVALS);

function parseCustomMinutes(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 120) return null;
  return parsed;
}

interface EmailSettingsFormProps {
  theme: PluginHostProps["theme"];
}

export function EmailSettingsForm({ theme }: EmailSettingsFormProps) {
  const { t } = useEmailTranslation();
  const toast = useToast();
  const settings = useSettings(EmailSettings);

  const [customMode, setCustomMode] = useState(false);
  const [customInput, setCustomInput] = useState("10");
  const [customError, setCustomError] = useState<string | null>(null);

  const readyMinutes = settings.status === "ready" ? settings.values.syncIntervalMinutes : null;

  useEffect(() => {
    if (readyMinutes === null) return;
    if (!PRESET_SET.has(readyMinutes)) {
      setCustomMode(true);
      setCustomInput(String(readyMinutes));
      setCustomError(null);
    } else {
      setCustomMode(false);
      setCustomError(null);
    }
  }, [readyMinutes]);

  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeBase = theme.fontSize?.base ?? 14;

  if (settings.status === "loading") {
    return (
      <View style={styles.stateWrap}>
        <Loading />
      </View>
    );
  }

  if (settings.status === "error") {
    return (
      <View
        style={[
          styles.stateCard,
          { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
        ]}
      >
        <Icon name="AlertCircle" size={24} color={theme.colors.statusDanger} />
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: fontSizeBase,
            fontWeight: "600",
            textAlign: "center",
          }}
        >
          {t("settings.loadError")}
        </Text>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: fontSizeSm,
            textAlign: "center",
          }}
        >
          {settings.error}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void settings.reload()}
          style={[styles.primaryBtn, { backgroundColor: theme.colors.accent }]}
        >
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
      </View>
    );
  }

  if (settings.status === "invalid") {
    return (
      <View
        style={[
          styles.stateCard,
          { backgroundColor: theme.colors.surface1, borderColor: theme.colors.border },
        ]}
      >
        <Icon name="AlertTriangle" size={24} color={theme.colors.statusWarning} />
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: fontSizeBase,
            fontWeight: "600",
            textAlign: "center",
          }}
        >
          {t("settings.invalidError")}
        </Text>
        <Text
          style={{
            color: theme.colors.foregroundMuted,
            fontSize: fontSizeSm,
            textAlign: "center",
          }}
        >
          {settings.error}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={settings.saving}
          onPress={async () => {
            const ok = await settings.reset();
            if (ok) {
              setCustomMode(false);
              setCustomError(null);
              toast.show(t("settings.resetSuccess"), { variant: "success" });
            } else {
              toast.error(t("settings.saveError"));
            }
          }}
          style={[
            styles.primaryBtn,
            { backgroundColor: theme.colors.accent, opacity: settings.saving ? 0.5 : 1 },
          ]}
        >
          <Text
            style={{
              color: theme.colors.accentForeground,
              fontSize: fontSizeSm,
              fontWeight: "600",
            }}
          >
            {t("settings.resetAction")}
          </Text>
        </Pressable>
      </View>
    );
  }

  const { values, revision } = settings;

  const persist = async (nextValues: typeof values) => {
    const ok = await settings.save(nextValues, revision);
    if (!ok) {
      toast.error(t("settings.saveError"));
      return false;
    }
    toast.show(t("settings.savedToast"), { variant: "success" });
    return true;
  };

  const isCustomActive = customMode || !PRESET_SET.has(values.syncIntervalMinutes);
  const selectValue = isCustomActive ? "custom" : String(values.syncIntervalMinutes);

  const handleSelectInterval = (val: string) => {
    if (settings.saving) return;
    if (val === "custom") {
      setCustomMode(true);
      setCustomInput(values.syncIntervalMinutes > 0 ? String(values.syncIntervalMinutes) : "10");
      setCustomError(null);
      return;
    }
    const parsed = Number.parseInt(val, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 120) return;
    setCustomMode(false);
    setCustomError(null);
    if (parsed !== values.syncIntervalMinutes) {
      void persist({ ...values, syncIntervalMinutes: parsed });
    }
  };

  const handleApplyCustomInterval = async () => {
    if (settings.saving) return;
    const parsed = parseCustomMinutes(customInput);
    if (parsed === null) {
      setCustomError(t("settings.syncCustomInvalid"));
      return;
    }
    setCustomError(null);
    if (parsed === values.syncIntervalMinutes) {
      if (PRESET_SET.has(parsed)) {
        setCustomMode(false);
      }
      return;
    }
    const ok = await persist({ ...values, syncIntervalMinutes: parsed });
    if (ok && PRESET_SET.has(parsed)) {
      setCustomMode(false);
    }
  };

  const handleReset = async () => {
    if (settings.saving) return;
    const ok = await settings.reset();
    if (ok) {
      setCustomMode(false);
      setCustomError(null);
      toast.show(t("settings.resetSuccess"), { variant: "success" });
    } else {
      toast.error(t("settings.saveError"));
    }
  };

  const notifyHint =
    values.syncIntervalMinutes === 0 && values.notifyNewMail
      ? t("settings.notifyManualWarning")
      : t("settings.notifyNewMailHint");

  return (
    <View style={styles.formWrap}>
      {settings.saveError ? (
        <View
          style={[
            styles.errorBanner,
            { backgroundColor: theme.colors.surface1, borderColor: theme.colors.statusDanger },
          ]}
        >
          <Icon name="AlertCircle" size={15} color={theme.colors.statusDanger} />
          <Text style={{ flex: 1, fontSize: fontSizeSm, color: theme.colors.statusDanger }}>
            {settings.saveError}
          </Text>
        </View>
      ) : null}

      <SettingsSection title={t("settings.sectionLayout")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.layoutMode")}
            hint={t("settings.layoutModeHint")}
            value={values.layoutMode}
            options={[
              { label: t("settings.layoutClassic"), value: "classic" },
              { label: t("settings.layoutVertical"), value: "vertical" },
            ]}
            disabled={settings.saving}
            onValueChange={(next) => {
              if ((next === "classic" || next === "vertical") && next !== values.layoutMode) {
                void persist({ ...values, layoutMode: next });
              }
            }}
          />

          <SettingsSelect
            label={t("settings.messageListStyle")}
            hint={t("settings.messageListStyleHint")}
            value={values.messageListStyle}
            options={[
              { label: t("settings.listTable"), value: "table" },
              { label: t("settings.listCards"), value: "cards" },
            ]}
            disabled={settings.saving}
            onValueChange={(next) => {
              if ((next === "table" || next === "cards") && next !== values.messageListStyle) {
                void persist({ ...values, messageListStyle: next });
              }
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionSync")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.syncInterval")}
            hint={t("settings.syncIntervalHint")}
            value={selectValue}
            options={[
              { label: t("settings.syncManual"), value: "0" },
              { label: t("settings.sync1m"), value: "1" },
              { label: t("settings.sync3m"), value: "3" },
              { label: t("settings.sync5m"), value: "5" },
              { label: t("settings.sync10m"), value: "10" },
              { label: t("settings.sync15m"), value: "15" },
              { label: t("settings.sync30m"), value: "30" },
              { label: t("settings.sync60m"), value: "60" },
              { label: t("settings.syncCustom"), value: "custom" },
            ]}
            disabled={settings.saving}
            onValueChange={handleSelectInterval}
          />

          {isCustomActive && (
            <SettingsRow
              label={t("settings.syncCustomLabel")}
              hint={t("settings.syncCustomHint")}
              error={customError}
            >
              <View style={styles.customInputRow}>
                <TextInput
                  value={customInput}
                  onChangeText={(text) => {
                    setCustomInput(text);
                    if (customError) setCustomError(null);
                  }}
                  onSubmitEditing={() => void handleApplyCustomInterval()}
                  keyboardType="number-pad"
                  placeholder={t("settings.syncCustomPlaceholder")}
                  placeholderTextColor={theme.colors.foregroundMuted}
                  editable={!settings.saving}
                  style={[
                    styles.customInput,
                    {
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.surface0,
                      borderColor: customError ? theme.colors.statusDanger : theme.colors.border,
                      fontSize: fontSizeBase,
                    },
                  ]}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={settings.saving}
                  onPress={() => void handleApplyCustomInterval()}
                  style={[
                    styles.applyBtn,
                    {
                      backgroundColor: theme.colors.accent,
                      opacity: settings.saving ? 0.5 : 1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: theme.colors.accentForeground,
                      fontSize: fontSizeSm,
                      fontWeight: "600",
                    }}
                  >
                    {t("settings.apply")}
                  </Text>
                </Pressable>
              </View>
            </SettingsRow>
          )}

          <SettingsSwitch
            label={t("settings.notifyNewMail")}
            hint={notifyHint}
            value={values.notifyNewMail}
            disabled={settings.saving}
            onValueChange={(next) => {
              void persist({ ...values, notifyNewMail: next });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionReading")}>
        <SettingsCard>
          <SettingsSelect
            label={t("settings.defaultFormat")}
            hint={t("settings.defaultFormatHint")}
            value={values.defaultFormat}
            options={[
              { label: t("settings.formatHtml"), value: "html" },
              { label: t("settings.formatTxt"), value: "txt" },
              { label: t("settings.formatEml"), value: "eml" },
            ]}
            disabled={settings.saving}
            onValueChange={(next) => {
              if (settings.saving) return;
              if (
                (next === "html" || next === "txt" || next === "eml") &&
                next !== values.defaultFormat
              ) {
                void persist({ ...values, defaultFormat: next });
              }
            }}
          />

          <SettingsSwitch
            label={t("settings.blockTrackers")}
            hint={t("settings.blockTrackersHint")}
            value={values.blockTrackers}
            disabled={settings.saving}
            onValueChange={(next) => {
              if (settings.saving) return;
              void persist({ ...values, blockTrackers: next });
            }}
          />

          <SettingsSwitch
            label={t("settings.autoLoadImages")}
            hint={t("settings.autoLoadImagesHint")}
            value={values.autoLoadImages}
            disabled={settings.saving}
            onValueChange={(next) => {
              void persist({ ...values, autoLoadImages: next });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settings.sectionReset")}>
        <SettingsCard>
          <SettingsAction
            label={t("settings.resetLabel")}
            hint={t("settings.resetHint")}
            actionLabel={t("settings.resetAction")}
            disabled={settings.saving}
            onPress={() => {
              void handleReset();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

/** Mounted inside Paseo's Settings > Plugins > Email panel. */
export function EmailSettingsScreen({ theme }: PluginSurfaceProps) {
  return <EmailSettingsForm theme={theme} />;
}

/** Dedicated full-page Email Settings screen navigable directly from the Email app. */
export function EmailSettingsPage({ theme, layout, openScreen }: PluginScreenProps) {
  const { t } = useEmailTranslation();
  const fontSizeSm = theme.fontSize?.sm ?? 12;
  const fontSizeLg = theme.fontSize?.lg ?? 17;

  return (
    <View style={[styles.pageRoot, { backgroundColor: theme.colors.surface0 }]}>
      <View
        style={[
          styles.pageHeader,
          {
            backgroundColor: theme.colors.surface1,
            borderBottomColor: theme.colors.border,
            paddingHorizontal: layout.compact ? 12 : 20,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("settings.backToEmail")}
          onPress={() => openScreen({ screenId: "email" })}
          style={({ pressed }) => [
            styles.backBtn,
            {
              backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface0,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Icon name="ArrowLeft" size={14} color={theme.colors.accent} />
          <Text style={{ color: theme.colors.foreground, fontSize: fontSizeSm, fontWeight: "500" }}>
            {t("settings.backToEmail")}
          </Text>
        </Pressable>

        <View style={styles.pageTitleWrap}>
          <Icon name="Settings" size={16} color={theme.colors.accent} />
          <Text
            numberOfLines={1}
            style={{ color: theme.colors.foreground, fontSize: fontSizeLg, fontWeight: "700" }}
          >
            {t("settings.title")}
          </Text>
        </View>
      </View>

      <ScrollView
        style={styles.pageScroll}
        contentContainerStyle={[
          styles.pageScrollContent,
          { padding: layout.compact ? 14 : 22 },
        ]}
      >
        <View style={styles.pageInner}>
          <EmailSettingsForm theme={theme} />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  pageRoot: {
    flex: 1,
  },
  pageHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
  },
  backBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 4,
    borderWidth: 1,
  },
  pageTitleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  pageScroll: {
    flex: 1,
  },
  pageScrollContent: {
    alignItems: "center",
  },
  pageInner: {
    width: "100%",
    maxWidth: 720,
  },
  formWrap: {
    gap: 18,
  },
  stateWrap: {
    paddingVertical: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  stateCard: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    padding: 24,
    borderRadius: 6,
    borderWidth: 1,
  },
  primaryBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 4,
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 5,
    borderWidth: 1,
  },
  customInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  customInput: {
    width: 84,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 4,
    borderWidth: 1,
    textAlign: "center",
  },
  applyBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
  },
});
