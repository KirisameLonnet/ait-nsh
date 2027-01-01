import type { ViewProps } from "nsh";
import { cleanup, computed, effect, platform, signal, split, Text, token, View } from "nsh";
import { isAvailable as desktopAvailable, Tray, type TrayTitleRun } from "nsh/desktop";

import {
  AitStoreContext,
  DaemonClientContext,
  type UsageReport,
  type UsageWindow,
} from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  Separator,
  SpringPress,
} from "@/ui";

import {
  formatDurationCountdown,
  formatWindowMetric,
  usageWindowPercent,
} from "./UsageSettingsPage";

// ============================================================================
// Pinned Usage Selector Helper
// ============================================================================

export interface PinnedUsageItem {
  readonly key: string;
  readonly serverId: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly window: UsageWindow;
}

export function collectPinnedUsageItems(reports: readonly UsageReport[]): readonly PinnedUsageItem[] {
  const items: PinnedUsageItem[] = [];
  for (const report of reports) {
    for (const win of report.windows) {
      if (win.pinned) {
        items.push({
          key: `${report.serverId}:${report.providerId}:${win.id}`,
          serverId: report.serverId,
          providerId: report.providerId,
          providerName: report.providerName,
          window: win,
        });
      }
    }
  }
  return items;
}

function usageToneDotClass(pct: number, hasDepletionWarning: boolean): string {
  if (pct >= 90 || hasDepletionWarning) return "bg-destructive";
  if (pct >= 75) return "bg-warning";
  return "bg-success";
}

function usageToneBarClass(pct: number, hasDepletionWarning: boolean): string {
  if (pct >= 90 || hasDepletionWarning) return "bg-destructive";
  if (pct >= 75) return "bg-warning";
  return "bg-primary";
}

// ============================================================================
// Shared Usage Popover Body (Detailed Windows, Countdowns & Reset Times)
// ============================================================================

function UsageDetailPopoverBody(props: {
  readonly items: readonly PinnedUsageItem[];
  readonly showRemaining: boolean;
  readonly onToggleDisplayMode: () => void;
  readonly onOpenSettings: (serverId: string) => void;
}) {
  const now = computed(() => Date.now());

  return (
    <View class="gap-3.5 p-1">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs font-semibold text-foreground">Quota Windows</Text>
        <Button size="sm" variant="ghost" onPress={props.onToggleDisplayMode}>
          {props.showRemaining ? "Show used" : "Show left"}
        </Button>
      </View>

      <View class="gap-3">
        <Each of={props.items} key={(it) => it.key}>
          {(item) => {
            const pct = computed(() => Math.round(usageWindowPercent(item().window)));
            const displayPct = computed(() => (props.showRemaining ? 100 - pct() : pct()));
            const warning = computed(() => item().window.runsOutAt != null);

            return (
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="truncate text-xs font-medium text-foreground">
                    {item().providerName} · {item().window.label}
                  </Text>
                  <Text class="shrink-0 text-xs text-muted-foreground">
                    {formatWindowMetric(item().window, props.showRemaining)}
                  </Text>
                </View>

                <Progress
                  value={displayPct()}
                  trackClass="h-1.5 rounded-full bg-border"
                  indicatorClass={`h-1.5 rounded-full ${usageToneBarClass(pct(), warning())}`}
                />

                <View class="flex-row items-center justify-between gap-2">
                  <If when={item().window.resetsAt}>
                    {(resetsAt) => (
                      <Text class="text-xs text-muted-foreground">
                        Resets in {formatDurationCountdown(resetsAt(), now())}
                      </Text>
                    )}
                  </If>
                  <If when={item().window.runsOutAt}>
                    {(runsOutAt) => (
                      <Text class="text-xs text-warning">
                        Runs out in {formatDurationCountdown(runsOutAt(), now())}
                      </Text>
                    )}
                  </If>
                </View>
              </View>
            );
          }}
        </Each>
      </View>

      <Separator />

      <Button
        size="sm"
        variant="outline"
        onPress={() => {
          const firstServer = props.items[0]?.serverId;
          if (firstServer) props.onOpenSettings(firstServer);
        }}
      >
        Open Usage Settings
      </Button>
    </View>
  );
}

// ============================================================================
// StatusBarUsageItems (Ultra-Minimal Slim Bar / Single Number + Popover)
// ============================================================================

export interface StatusBarUsageItemsProps extends ViewProps {
  readonly serverId?: string | null;
  readonly onPressItem?: (item: PinnedUsageItem) => void;
}

/**
 * Quiet desktop status bar widget: shows only a tiny status dot, slim 28pt bar,
 * and a single `%` figure. All labels, reset countdowns, and depletion warnings
 * live inside the click `<Popover>`.
 */
export function StatusBarUsageItems(props: StatusBarUsageItemsProps) {
  const [own, rest] = split(props, ["serverId", "onPressItem", "class"]);
  const store = AitStoreContext();
  const showRemainingSig = signal(false);
  const openSig = signal(false);

  const pinnedItems = computed(() => {
    const sid = own.serverId ?? store.activeServerId();
    if (!sid) return [];
    return collectPinnedUsageItems(store.usageReports(sid));
  });

  const primaryItem = computed(() => pinnedItems()[0]);
  const primaryPct = computed(() => {
    const it = primaryItem();
    return it ? Math.round(usageWindowPercent(it.window)) : 0;
  });
  const primaryWarning = computed(() => primaryItem()?.window.runsOutAt != null);

  return (
    <If when={pinnedItems().length > 0}>
      <View {...rest} class={`flex-row items-center ${own.class ?? ""}`.trim()}>
        <Popover open={openSig()} onOpenChange={(o) => openSig.set(o)}>
          <PopoverTrigger>
            <SpringPress
              compact
              accessibilityLabel={`Quota usage ${primaryPct()}%`}
              class="flex-row items-center gap-2 rounded px-1.5 py-0.5 hover:bg-ait-hover active:bg-ait-hover"
            >
              <View
                class={`h-1.5 w-1.5 rounded-full ${usageToneDotClass(primaryPct(), primaryWarning())}`}
              />
              <View class="w-7">
                <Progress
                  value={primaryPct()}
                  trackClass="h-1 rounded-full bg-border"
                  indicatorClass={`h-1 rounded-full ${usageToneBarClass(primaryPct(), primaryWarning())}`}
                />
              </View>
              <Text class="text-xs font-medium text-muted-foreground">{primaryPct()}%</Text>
            </SpringPress>
          </PopoverTrigger>

          <PopoverContent side="top" align="end" width={290}>
            <UsageDetailPopoverBody
              items={pinnedItems()}
              showRemaining={showRemainingSig()}
              onToggleDisplayMode={() => showRemainingSig.update((v) => !v)}
              onOpenSettings={(sid) => {
                openSig.set(false);
                const first = pinnedItems()[0];
                if (own.onPressItem && first) {
                  own.onPressItem(first);
                } else {
                  store.openSettings("usage", sid);
                }
              }}
            />
          </PopoverContent>
        </Popover>
      </View>
    </If>
  );
}

// ============================================================================
// UsageSidebarItem (Ultra-Minimal Slim Bar + Popover)
// ============================================================================

export interface UsageSidebarItemProps extends ViewProps {
  readonly serverId?: string | null;
  readonly onOpenUsage?: (serverId: string) => void;
}

/**
 * Quiet sidebar footer widget: renders only a slim progress strip and single `%`
 * badge so the sidebar stays airy; clicking reveals full quota details in a `<Popover>`.
 */
export function UsageSidebarItem(props: UsageSidebarItemProps) {
  const [own, rest] = split(props, ["serverId", "onOpenUsage", "class"]);
  const store = AitStoreContext();
  const showRemainingSig = signal(false);
  const openSig = signal(false);

  const targetServerId = computed(
    () =>
      own.serverId ??
      store.settings().usageSidebarHostId ??
      store.activeServerId() ??
      store.hosts()[0]?.id ??
      "",
  );
  const pinnedItems = computed(() => {
    const sid = targetServerId();
    return sid ? collectPinnedUsageItems(store.usageReports(sid)) : [];
  });

  const primary = computed(() => pinnedItems()[0]);
  const pct = computed(() => {
    const it = primary();
    return it ? Math.round(usageWindowPercent(it.window)) : 0;
  });
  const hasWarning = computed(() => primary()?.window.runsOutAt != null);

  return (
    <If when={pinnedItems().length > 0}>
      <View {...rest} class={own.class}>
        <Popover open={openSig()} onOpenChange={(o) => openSig.set(o)}>
          <PopoverTrigger>
            <SpringPress
              compact
              accessibilityLabel={`Pinned quota ${pct()}%`}
              class={`flex-row items-center gap-2.5 rounded-md px-3 py-2 hover:bg-ait-hover active:bg-ait-hover ${
                isMobileLayout() ? "bg-transparent" : "bg-ait-card-header"
              }`}
            >
              <View
                class={`h-1.5 w-1.5 shrink-0 rounded-full ${usageToneDotClass(pct(), hasWarning())}`}
              />
              <View class="min-w-0 flex-1">
                <Progress
                  value={pct()}
                  trackClass="h-1 rounded-full bg-border"
                  indicatorClass={`h-1 rounded-full ${usageToneBarClass(pct(), hasWarning())}`}
                />
              </View>
              <Text class="shrink-0 text-xs font-medium text-muted-foreground">{pct()}%</Text>
            </SpringPress>
          </PopoverTrigger>

          <PopoverContent side="top" align="start" width={290}>
            <UsageDetailPopoverBody
              items={pinnedItems()}
              showRemaining={showRemainingSig()}
              onToggleDisplayMode={() => showRemainingSig.update((v) => !v)}
              onOpenSettings={(sid) => {
                openSig.set(false);
                if (own.onOpenUsage) {
                  own.onOpenUsage(sid);
                } else {
                  store.openSettings("usage", sid);
                }
              }}
            />
          </PopoverContent>
        </Popover>
      </View>
    </If>
  );
}

// ============================================================================
// macOS Tray Usage Publisher (`nsh/desktop` Tray)
// ============================================================================

export interface UsageTrayPublisherProps {
  readonly enabled?: boolean;
  readonly serverId?: string | null;
}

/**
 * Headless reactive bridge that publishes pinned usage into the macOS menu bar
 * via `nsh/desktop` `Tray.set` (single compact `%` readout; details inside tray menu).
 */
export function UsageTrayPublisher(props: UsageTrayPublisherProps) {
  const store = AitStoreContext();
  const client = DaemonClientContext();

  effect(() => {
    const enabled = props.enabled !== false;
    const supported = desktopAvailable && platform.os === "macos";
    if (!enabled || !supported) {
      if (supported) Tray.set(null);
      return;
    }

    const sid = props.serverId ?? store.activeServerId() ?? store.hosts()[0]?.id ?? "";
    const pinned = sid ? collectPinnedUsageItems(store.usageReports(sid)) : [];

    const primary = pinned[0];
    const titleRuns: TrayTitleRun[] = primary
      ? (() => {
          const pct = Math.round(usageWindowPercent(primary.window));
          const color =
            pct >= 90
              ? token("destructive")
              : pct >= 75
                ? token("warning")
                : token("foreground");
          return [{ text: `${pct}%`, color }];
        })()
      : [];

    Tray.set({
      tooltip: primary
        ? `${primary.providerName} · ${primary.window.label}`
        : "Ait Usage Monitor",
      title: titleRuns,
      menu: [
        ...pinned.map((item) => ({
          label: `${item.providerName} · ${item.window.label}: ${Math.round(usageWindowPercent(item.window))}%`,
          onPress: () => store.openSettings("usage", item.serverId),
        })),
        pinned.length > 0 ? { type: "separator" as const } : null,
        {
          label: "Refresh Usage",
          onPress: () => {
            if (sid) void client.refreshUsage(sid);
          },
        },
        {
          label: "Open Usage Settings",
          onPress: () => store.openSettings("usage", sid || undefined),
        },
      ],
      onClick: () => {
        store.openSettings("usage", sid || undefined);
      },
    });
  });

  cleanup(() => {
    if (desktopAvailable && platform.os === "macos") {
      Tray.set(null);
    }
  });

  return <View class="hidden" />;
}
