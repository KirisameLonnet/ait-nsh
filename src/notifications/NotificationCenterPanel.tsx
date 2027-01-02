// Notification Center panel (`kind: "notifications"`): opens in the right dock on desktop and as a
// full-page tab on phone. Groups items by Today / Earlier, supports source filtering, click-to-jump,
// single-item removal, mark-all-read, and clear.

import { computed, Scroll, signal, Text, token, View } from "nsh";

import {
  AitStoreContext,
  type PanelRegistration,
  type PanelRenderContext,
} from "@/contracts";
import { PANE_ROW } from "@/theme";
import {
  Button,
  CloseIcon,
  createScrollEdgeBounds,
  Icon,
  IconButton,
  InfoIcon,
  ScrollEdgeFade,
  tooltipBubble,
} from "@/ui";

import { getNotificationSource, listNotificationSources } from "./sources";
import { defaultNotificationStore, type NotificationStore } from "./store";
import type { NotificationLevel, NotificationRecord } from "./types";

export interface NotificationDayGroups {
  readonly today: readonly NotificationRecord[];
  readonly earlier: readonly NotificationRecord[];
}

/** Splits records into `today` (since local midnight) and `earlier`, preserving newest-first order. */
export function groupNotificationsByDay(
  items: readonly NotificationRecord[],
  nowMs = Date.now(),
): NotificationDayGroups {
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  const today: NotificationRecord[] = [];
  const earlier: NotificationRecord[] = [];
  for (const item of items) {
    if (item.updatedAt >= startOfToday) today.push(item);
    else earlier.push(item);
  }
  return { today, earlier };
}

/** Formats a short human timestamp for a notification row. */
export function formatNotificationTime(timestampMs: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, nowMs - timestampMs);
  if (diffMs < 60_000) return "Just now";
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}m ago`;

  const target = new Date(timestampMs);
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
  ).getTime();
  if (timestampMs >= startOfToday) {
    const hh = String(target.getHours()).padStart(2, "0");
    const mm = String(target.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
  if (timestampMs >= startOfToday - 86_400_000) return "Yesterday";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[target.getMonth()] ?? ""} ${target.getDate()}`;
}

function levelIconTint(level: NotificationLevel): string {
  switch (level) {
    case "error":
      return token("destructive");
    case "warning":
    case "attention":
      return token("warning");
    case "success":
      return token("success");
    case "info":
      return token("info");
  }
}

export interface NotificationCenterPanelProps {
  readonly ctx?: PanelRenderContext;
  readonly store?: NotificationStore;
  readonly now?: () => number;
}

export function NotificationCenterPanel(props: NotificationCenterPanelProps) {
  const appStore = AitStoreContext();
  const centerStore = props.store ?? defaultNotificationStore;
  const now = props.now ?? (() => Date.now());
  const selectedSource = signal<string>("all");
  const listBounds = createScrollEdgeBounds();

  const allRecords = computed(() => centerStore.records());
  const unread = computed(() => centerStore.unreadCount());

  const filterOptions = computed(() => {
    const present = new Set(allRecords().map((item) => item.source));
    const active = selectedSource();
    const sources = listNotificationSources().filter(
      (spec) => present.has(spec.id) || spec.id === active,
    );
    // Include any unregistered dynamic source present in history.
    const registeredIds = new Set(sources.map((s) => s.id));
    const extras: { readonly id: string; readonly label: string }[] = [];
    for (const id of present) {
      if (!registeredIds.has(id)) extras.push({ id, label: id });
    }
    return [
      { id: "all", label: "All" },
      ...sources.map((s) => ({ id: s.id, label: s.label })),
      ...extras,
    ];
  });

  const filteredRecords = computed(() => {
    const source = selectedSource();
    const list = allRecords();
    if (source === "all") return list;
    return list.filter((item) => item.source === source);
  });

  const groups = computed(() => groupNotificationsByDay(filteredRecords(), now()));

  const workspaceLabelFor = (record: NotificationRecord): string | undefined => {
    if (record.scope?.workspaceName) return record.scope.workspaceName;
    if (record.scope?.workspaceId) {
      const ws = appStore.workspaceById(record.scope.workspaceId, record.scope.serverId);
      if (ws?.title) return ws.title;
    }
    if (record.scope?.serverId) {
      const host = appStore.hosts().find((h) => h.id === record.scope?.serverId);
      if (host?.name) return host.name;
    }
    return undefined;
  };

  return (
    <View class="min-h-0 flex-1 flex-col bg-background" testID="notification-center-panel">
      {/* Header */}
      <View class="flex-row items-center justify-between gap-2 px-4 pt-3 pb-2">
        <View class="flex-row items-center gap-2">
          <Text class="text-sm font-semibold text-foreground">Notifications</Text>
          <If when={unread() > 0}>
            <Text class="text-xs text-muted-foreground" testID="notification-center-unread">
              {unread()}
            </Text>
          </If>
        </View>
        <View class="flex-row items-center gap-1">
          <If when={unread() > 0}>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => centerStore.markAllRead()}
              testID="notification-mark-all-read"
            >
              Read all
            </Button>
          </If>
          <If when={allRecords().length > 0}>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                const src = selectedSource();
                if (src === "all") centerStore.clear();
                else centerStore.clear({ source: src });
              }}
              testID="notification-clear-all"
            >
              Clear
            </Button>
          </If>
        </View>
      </View>

      {/* Source filter strip */}
      <If when={filterOptions().length > 1}>
        <View class="px-4 pb-2">
          <Scroll horizontal fadingEdgeLength={{ start: 0, end: 20 }}>
            <View class="flex-row items-center gap-1.5">
              <Each of={filterOptions()} key={(opt) => opt.id}>
                {(opt) => {
                  const active = () => selectedSource() === opt().id;
                  return (
                    <View
                      role="button"
                      accessibilityLabel={`Filter by ${opt().label}`}
                      accessibilityState={{ selected: active() }}
                      onPress={() => selectedSource.set(opt().id)}
                      class={`rounded-md px-2.5 py-1 ${
                        active() ? PANE_ROW.selected : PANE_ROW.hover
                      }`}
                    >
                      <Text
                        class={`text-xs ${
                          active()
                            ? "font-medium text-foreground"
                            : "text-muted-foreground"
                        }`}
                      >
                        {opt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Body: grouped list or single-line empty state */}
      <If
        when={filteredRecords().length > 0}
        else={
          <View class="flex-1 items-center justify-center px-6" testID="notification-center-empty">
            <Text class="text-sm text-muted-foreground">
              {selectedSource() === "all"
                ? "No notifications yet."
                : "No matching notifications."}
            </Text>
          </View>
        }
      >
        <View class="relative min-h-0 flex-1 overflow-hidden">
          <Scroll
            class="min-h-0 flex-1"
            contentStyle={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 16 }}
            onScroll={listBounds.onScroll}
            onLayout={listBounds.onLayout}
          >
            <If when={groups().today.length > 0}>
              <View class="gap-1">
                <Text class="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                  Today
                </Text>
                <Each of={groups().today} key={(item) => item.id}>
                  {(item) => (
                    <NotificationRow
                      record={item()}
                      workspaceName={workspaceLabelFor(item())}
                      timeLabel={formatNotificationTime(item().updatedAt, now())}
                      onOpen={() => centerStore.open(item().id)}
                      onRemove={() => centerStore.remove(item().id)}
                    />
                  )}
                </Each>
              </View>
            </If>

            <If when={groups().earlier.length > 0}>
              <View class="gap-1">
                <Text
                  class={`px-2 pb-1 text-xs font-medium text-muted-foreground ${
                    groups().today.length > 0 ? "pt-5" : "pt-2"
                  }`}
                >
                  Earlier
                </Text>
                <Each of={groups().earlier} key={(item) => item.id}>
                  {(item) => (
                    <NotificationRow
                      record={item()}
                      workspaceName={workspaceLabelFor(item())}
                      timeLabel={formatNotificationTime(item().updatedAt, now())}
                      onOpen={() => centerStore.open(item().id)}
                      onRemove={() => centerStore.remove(item().id)}
                    />
                  )}
                </Each>
              </View>
            </If>
          </Scroll>
          <ScrollEdgeFade edge="top" surfaceToken="background" active={!listBounds.atTop()} />
          <ScrollEdgeFade edge="bottom" surfaceToken="background" active={!listBounds.atBottom()} />
        </View>
      </If>
    </View>
  );
}

function NotificationRow(props: {
  readonly record: NotificationRecord;
  readonly workspaceName?: string;
  readonly timeLabel: string;
  readonly onOpen: () => void;
  readonly onRemove: () => void;
}) {
  const sourceSpec = () => getNotificationSource(props.record.source);
  const icon = () => sourceSpec()?.icon ?? InfoIcon;
  const metaText = () =>
    [props.workspaceName, props.timeLabel].filter(Boolean).join(" · ");

  return (
    <View
      testID={`notification-item-${props.record.id}`}
      class="flex-row items-start gap-2.5 rounded-lg px-2.5 py-2.5 hover:bg-ait-hover"
    >
      <View
        role="button"
        accessibilityLabel={`${props.record.title}${props.record.body ? `. ${props.record.body}` : ""}`}
        onPress={props.onOpen}
        class="min-w-0 flex-1 flex-row items-start gap-2.5"
      >
        <View class="pt-0.5">
          <Icon icon={icon()} size={15} tint={levelIconTint(props.record.level)} />
        </View>
        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-1.5">
            <If when={!props.record.read}>
              <View
                testID={`notification-unread-dot-${props.record.id}`}
                class="size-1.5 shrink-0 rounded-full bg-primary"
              />
            </If>
            <Text
              class={`min-w-0 flex-1 truncate text-sm ${
                props.record.read ? "text-foreground" : "font-medium text-foreground"
              }`}
            >
              {props.record.title}
            </Text>
          </View>
          <If when={props.record.body}>
            {(body) => (
              <Text class="line-clamp-2 text-xs text-muted-foreground">{body()}</Text>
            )}
          </If>
          <Text class="truncate text-xs text-muted-foreground">{metaText()}</Text>
        </View>
      </View>
      <IconButton
        size="sm"
        variant="ghost"
        icon={CloseIcon}
        accessibilityLabel={`Dismiss ${props.record.title}`}
        tooltip={tooltipBubble("Dismiss")}
        testID={`notification-remove-${props.record.id}`}
        onPress={props.onRemove}
      />
    </View>
  );
}

/** Standard panel registration for `PanelRegistry` (`allowedZones: ["right", "center"]`). */
export const notificationsPanelRegistration: PanelRegistration<"notifications"> = {
  kind: "notifications",
  allowedZones: ["right", "center"],
  singleton: true,
  closable: true,
  title: () => "Notifications",
  render: (ctx) => <NotificationCenterPanel ctx={ctx} />,
};
