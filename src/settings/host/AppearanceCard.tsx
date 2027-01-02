// Host appearance card: name, identity color, badge display, and live sidebar badge preview.
// Mirrors upstream `vendor/ait/apps/mobile/src/screens/settings/host-appearance-section.tsx`.
// Persisted per-device via `Storage` (never written to `daemon.config`).

import { computed, effect, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { HostBadgeChip } from "@/hosts";
import { tooltipBubble } from "@/ui";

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

/** The color this Host's badge wears: a dot for each, the chosen one ringed. */
function BadgeColors(props: {
  readonly value: HostColor;
  readonly disabled: boolean;
  readonly onChange: (color: HostColor) => void;
}) {
  return (
    <View
      role="radiogroup"
      accessibilityLabel={`Badge color, ${HOST_COLOR_LABELS[props.value]}`}
      class="shrink flex-row flex-wrap items-center justify-end gap-1"
    >
      <Each of={HOST_COLOR_NAMES} key={(color) => color}>
        {(color) => (
          <View
            role="radio"
            accessibilityLabel={HOST_COLOR_LABELS[color()]}
            accessibilityState={{ checked: props.value === color(), disabled: props.disabled }}
            tooltip={tooltipBubble(HOST_COLOR_LABELS[color()])}
            disabled={props.disabled}
            onPress={() => props.onChange(color())}
            class={`size-6 items-center justify-center rounded-full ${props.value === color() ? "bg-ait-selected" : "hover:bg-ait-hover"}`}
          >
            <View class={`size-3 rounded-full ${HOST_COLOR_DOT_CLASS[color()]}`} />
          </View>
        )}
      </Each>
    </View>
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
      <Text class="text-sm font-semibold text-foreground">Name and badge</Text>
      <SettingsCard class="px-5 py-1">
        <SettingsRow
          title="Name"
          description={host()?.name ?? props.serverId}
          trailing={<HostName serverId={props.serverId} />}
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
        <If when={badgeDisplay() !== "hidden"}>
          <SettingsDivider />
          <SettingsRow
            title="Badge color"
            trailing={
              <BadgeColors
                value={appearance().color}
                disabled={saving()}
                onChange={(next) => void saveColor(next)}
              />
            }
          />
        </If>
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
