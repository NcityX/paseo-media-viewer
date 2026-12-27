import { useMessages } from "./i18n";
import { useState } from "react";
import { useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { tailscaleSettings, normalizeBaseUrl, type Settings } from "../shared/settings";

export function MediaSettings() {
  const t = useMessages();
  const state = useSettings(tailscaleSettings);
  if (state.status === "loading") return <SettingsRow label={t("loadingSettings")} />;
  if (state.status !== "ready")
    return (
      <SettingsAction
        label={t("settingsFailed")}
        actionLabel={state.status === "invalid" ? t("reset") : t("retry")}
        onPress={() => void (state.status === "invalid" ? state.reset() : state.reload())}
      />
    );
  return (
    <Form
      key={state.revision}
      values={state.values}
      saving={state.saving}
      error={state.saveError}
      save={(values) => void state.save(values, state.revision)}
    />
  );
}

function Form({
  values,
  save,
  saving,
  error,
}: {
  values: Settings;
  save(values: Settings): void;
  saving: boolean;
  error?: string | null;
}) {
  const t = useMessages();
  const [draft, set] = useState({ ...values, keepDays: String(values.keepDays) });
  const { enabled, baseUrl, publishDir, keepDays } = draft;
  const badUrl = (enabled || !!baseUrl) && !normalizeBaseUrl(baseUrl);
  const badPath = !/^(~?\/)[^/]/.test(publishDir) || /(^|\/)\.{1,2}(\/|$)|[\r\n]/.test(publishDir);
  const badDays = !/^([1-9]|[12]\d|30)$/.test(keepDays);
  const toggle = (
    key: "enabled" | "injectSafeMedia" | "enforceTailscaleLinks",
    label: string,
    hint: string,
  ) => (
    <SettingsSwitch
      label={label}
      hint={hint}
      value={draft[key]}
      disabled={saving}
      onValueChange={(value) => set((old) => ({ ...old, [key]: value }))}
    />
  );
  return (
    <SettingsSection title={t("hostSharing")}>
      <SettingsCard>
        {toggle(
          "enabled",
          t("tailscale"),
          t("sharingHint"),
        )}
        <SettingsInput
          label={t("baseUrl")}
          initialValue={baseUrl}
          disabled={saving}
          error={badUrl ? t("invalidUrl") : undefined}
          onChangeText={(baseUrl) => set((old) => ({ ...old, baseUrl }))}
        />
        <SettingsInput
          label={t("folder")}
          initialValue={publishDir}
          disabled={saving}
          error={badPath ? t("invalidPath") : undefined}
          onChangeText={(publishDir) => set((old) => ({ ...old, publishDir }))}
        />
        <SettingsInput
          label={t("days")}
          hint={t("daysHint")}
          initialValue={keepDays}
          disabled={saving}
          error={badDays ? t("invalidDays") : undefined}
          onChangeText={(keepDays) => set((old) => ({ ...old, keepDays }))}
        />
        {toggle(
          "injectSafeMedia",
          t("inject"),
          t("injectHint"),
        )}
        {toggle(
          "enforceTailscaleLinks",
          t("guard"),
          t("guardHint"),
        )}
        <SettingsAction
          label={t("host")}
          hint={t("guide")}
          error={error ? t("saveFailed") : undefined}
          actionLabel={saving ? t("saving") : t("save")}
          disabled={saving || badUrl || badPath || badDays}
          onPress={() => save({ ...draft, baseUrl: normalizeBaseUrl(baseUrl), keepDays: Number(keepDays) })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
