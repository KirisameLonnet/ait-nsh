// Host appearance card: name, identity color, badge display, and live sidebar badge preview.
// Mirrors upstream `vendor/ait/apps/mobile/src/screens/settings/host-appearance-section.tsx`.
// Persisted per-device via `Storage` (never written to `daemon.config`).

import { computed, effect, signal, Text, token, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { HostBadgeChip } from "@/hosts";
import { FolderGit2Icon, Icon, tooltipBubble } from "@/ui";

import { isNarrow, SettingsGroup, SettingsRow, settingsCardPadX } from "../settings-ui";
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
            class={`size-6 items-center justify-center rounded-full ${props.value === color() ? "bg-ait-selected" : "hover:bg-foreground/6"}`}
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
      <SettingsGroup title="Name and badge">
        <SettingsRow
          title="Name"
          description={host()?.name ?? props.serverId}
          trailing={<HostName serverId={props.serverId} />}
        />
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
          <If
            when={isNarrow()}
            else={
              <>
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
                <SettingsRow
                  title="Preview"
                  trailing={
                    <View
                      testID="host-appearance-preview"
                      class="max-w-[420px] flex-row items-center gap-2 overflow-hidden rounded-lg bg-ait-secondary px-3 py-1.5"
                    >
                      <View class="shrink-0">
                        <Icon icon={FolderGit2Icon} size={13} tint={token("muted-foreground")} />
                      </View>
                      <Text class="min-w-0 shrink truncate text-xs font-medium text-foreground">
                        Example workspace
                      </Text>
                      <View class="min-w-0 shrink">
                        <HostBadgeChip
                          serverId={props.serverId}
                          label={host()?.name?.trim() || props.serverId}
                          isLocal={host()?.isLocal === true}
                          color={appearance().color}
                          display={badgeDisplay()}
                        />
                      </View>
                    </View>
                  }
                />
              </>
            }
          >
            <View class="gap-2 py-2.5">
              <Text class="text-sm font-medium text-foreground">Badge color</Text>
              <View class="items-start">
                <BadgeColors
                  value={appearance().color}
                  disabled={saving()}
                  onChange={(next) => void saveColor(next)}
                />
              </View>
            </View>
            <View class="gap-2 py-2.5">
              <Text class="text-sm font-medium text-foreground">Preview</Text>
              <View
                testID="host-appearance-preview"
                class="flex-row items-center gap-2 self-start overflow-hidden rounded-lg bg-ait-secondary px-3 py-1.5"
              >
                <View class="shrink-0">
                  <Icon icon={FolderGit2Icon} size={13} tint={token("muted-foreground")} />
                </View>
                <Text class="min-w-0 shrink truncate text-xs font-medium text-foreground">
                  Example workspace
                </Text>
                <View class="min-w-0 shrink">
                  <HostBadgeChip
                    serverId={props.serverId}
                    label={host()?.name?.trim() || props.serverId}
                    isLocal={host()?.isLocal === true}
                    color={appearance().color}
                    display={badgeDisplay()}
                  />
                </View>
              </View>
            </View>
          </If>
        </If>
      </SettingsGroup>
      <If when={saveError()}>
        {(message) => (
          <Text class={`${settingsCardPadX()} text-xs text-destructive`}>{message()}</Text>
        )}
      </If>
    </View>
  );
}
