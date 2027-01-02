// Host appearance card: name, identity color, badge display, and live sidebar badge preview.
// Mirrors upstream `vendor/ait/apps/mobile/src/screens/settings/host-appearance-section.tsx`.
// Persisted per-device via `Storage` (never written to `daemon.config`).

import { computed, effect, signal, Text, token, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { HostBadgeChip } from "@/hosts";

import { SettingsCard, SettingsDivider, SettingsRow } from "../settings-ui";
import {
  HOST_BADGE_DISPLAYS,
  HOST_BADGE_LABELS,
  HOST_COLOR_DOT_CLASS,
  HOST_COLOR_LABELS,
  HOST_COLOR_NAMES,
  type HostBadgeDisplay,
  type HostColor,
  hostAppearanceStore,
  resolveHostBadgeDisplay,
} from "./appearance";
import { HostName } from "./HostName";
import { ChoiceSelect } from "./select";

function ColorSwatch(props: { readonly color: HostColor }) {
  return (
    <View
      class={`size-3 rounded-full border border-border ${HOST_COLOR_DOT_CLASS[props.color]}`}
    />
  );
}

export function AppearanceCard(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const host = computed(() => store.hosts().find((one) => one.id === props.serverId));
  const appearances = hostAppearanceStore();
  const saveError = signal<string | null>(null);
  const saving = signal(false);

  effect(() => {
    void appearances.load();
  });

  const appearance = computed(() => appearances.get(props.serverId));
  const badgeDisplay = computed(() =>
    resolveHostBadgeDisplay(appearance(), host()?.isLocal === true),
  );

  const colorOptions = HOST_COLOR_NAMES.map((color) => ({
    value: color,
    label: HOST_COLOR_LABELS[color],
  }));
  const badgeOptions = HOST_BADGE_DISPLAYS.map((display) => ({
    value: display,
    label: HOST_BADGE_LABELS[display],
  }));

  const saveColor = async (color: HostColor) => {
    saving.set(true);
    saveError.set(null);
    try {
      await appearances.setColor(props.serverId, color);
    } catch {
      saveError.set("Unable to save changes.");
    } finally {
      saving.set(false);
    }
  };

  const saveBadgeDisplay = async (display: HostBadgeDisplay) => {
    saving.set(true);
    saveError.set(null);
    try {
      await appearances.setBadgeDisplay(props.serverId, display);
    } catch {
      saveError.set("Unable to save changes.");
    } finally {
      saving.set(false);
    }
  };

  return (
    <View class="gap-2">
      <Text class="text-sm font-semibold text-foreground">Appearance</Text>
      <SettingsCard class="px-5 py-1">
        <SettingsRow
          title="Name"
          description={host()?.name ?? props.serverId}
          trailing={<HostName serverId={props.serverId} />}
        />
        <SettingsDivider />
        <SettingsRow
          title="Color"
          trailing={
            <View class="flex-row items-center gap-2">
              <ColorSwatch color={appearance().color} />
              <View class="w-[152px]">
                <ChoiceSelect
                  label={`Color, ${HOST_COLOR_LABELS[appearance().color]}`}
                  value={appearance().color}
                  disabled={saving()}
                  options={colorOptions}
                  onChange={(next) => void saveColor(next as HostColor)}
                />
              </View>
            </View>
          }
        />
        <SettingsDivider />
        <SettingsRow
          title="Host badge"
          trailing={
            <View class="w-[152px]">
              <ChoiceSelect
                label={`Host badge, ${HOST_BADGE_LABELS[badgeDisplay()]}`}
                value={badgeDisplay()}
                disabled={saving()}
                options={badgeOptions}
                onChange={(next) => void saveBadgeDisplay(next as HostBadgeDisplay)}
              />
            </View>
          }
        />
        <SettingsDivider />
        <View
          class="flex-col items-start gap-1 py-3"
          testID="host-appearance-preview"
        >
          <Text class="line-clamp-1 text-sm text-muted-foreground">Example workspace</Text>
          <If
            when={badgeDisplay() !== "hidden"}
            else={<Text class="text-xs text-muted-foreground">Hidden</Text>}
          >
            <HostBadgeChip
              serverId={props.serverId}
              label={host()?.name?.trim() || props.serverId}
              isLocal={host()?.isLocal === true}
              color={appearance().color}
              display={badgeDisplay()}
            />
          </If>
        </View>
      </SettingsCard>
      <If when={saveError()}>
        {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
      </If>
    </View>
  );
}
