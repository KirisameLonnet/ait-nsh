// Shared host identity color dot and badge component used by AppearanceCard preview,
// sidebar workspace rows, HostPicker, and headers so preview never drifts from real UI.

import { computed, Text, token, View } from "nsh";

import { Icon, type IconNode } from "@/ui";

import {
  HOST_COLOR_DOT_CLASS,
  HOST_COLOR_TEXT_CLASS,
  type HostBadgeDisplay,
  type HostColor,
  hostAppearanceStore,
  resolveHostBadgeDisplay,
} from "./appearance";

const ServerIcon: IconNode = [
  ["rect", { width: "20", height: "8", x: "2", y: "2", rx: "2", ry: "2" }],
  ["rect", { width: "20", height: "8", x: "2", y: "14", rx: "2", ry: "2" }],
  ["path", { d: "M6 6h.01" }],
  ["path", { d: "M6 18h.01" }],
];

export function HostColorDot(props: {
  readonly serverId: string;
  readonly color?: HostColor;
  readonly size?: number;
}) {
  const color = computed<HostColor>(
    () => props.color ?? hostAppearanceStore().get(props.serverId).color,
  );
  const diameter = computed(() => props.size ?? 8);
  return (
    <If when={color() !== "none"}>
      <View
        class={`shrink-0 rounded-full ${HOST_COLOR_DOT_CLASS[color()]}`}
        style={{ width: diameter(), height: diameter() }}
      />
    </If>
  );
}

export function HostBadgeChip(props: {
  readonly serverId: string;
  readonly label: string;
  readonly isLocal?: boolean;
  readonly color?: HostColor;
  readonly display?: HostBadgeDisplay;
}) {
  const appearance = computed(() => hostAppearanceStore().get(props.serverId));
  const color = computed<HostColor>(() => props.color ?? appearance().color);
  const display = computed<HostBadgeDisplay>(
    () => props.display ?? resolveHostBadgeDisplay(appearance(), props.isLocal === true),
  );
  const text = computed(() => props.label.trim() || props.serverId);

  return (
    <If when={display() !== "hidden"}>
      <View class="min-w-0 flex-row items-center gap-1">
        <View class={`size-1.5 shrink-0 rounded-full ${HOST_COLOR_DOT_CLASS[color()]}`} />
        <Icon icon={ServerIcon} size={11} tint={token("muted-foreground")} />
        <If when={display() === "name"}>
          <Text class={`truncate text-xs font-medium ${HOST_COLOR_TEXT_CLASS[color()]}`}>
            {text()}
          </Text>
        </If>
      </View>
    </If>
  );
}
