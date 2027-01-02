import { PANE_ROW } from "@/theme/surface-gate";
import type { ViewProps } from "nsh";
import { cleanup, computed, effect, platform, signal, split, Text, token, View } from "nsh";
import { isAvailable as desktopAvailable, Menu, Tray, Window } from "nsh/desktop";
import { buildUsageTrayOptions } from "@/desktop/tray";

import {
  AitStoreContext,
  DaemonClientContext,
  type UsageReport,
  type UsageWindow,
} from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  hasProviderIcon,
  Icon,
  OverflowText,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  ProviderIcon,
  SparklesIcon,
  SpringPress,
} from "@/ui";

import {
  formatDurationCountdown,
  formatWindowMetric,
  usageWindowPercent,
} from "./UsageSettingsPage";

// ============================================================================
// Pinned Usage Selection & Provider Grouping Helpers
// ============================================================================

export interface PinnedUsageItem {
  readonly key: string;
  readonly serverId: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly planBadge?: string;
  readonly window: UsageWindow;
}

export interface PinnedUsageWindowEntry {
  readonly item: PinnedUsageItem;
  /** Shortened label without repeating the provider name (or single model group). */
  readonly displayLabel: string;
  /** The two halves of `displayLabel`, when it names a model group: the group gives way, the window never. */
  readonly modelGroup?: string;
  readonly windowName?: string;
}

export interface PinnedUsageProviderGroup {
  readonly key: string;
  readonly serverId: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly planBadge?: string;
  readonly windows: readonly PinnedUsageWindowEntry[];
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
          planBadge: report.planBadge,
          window: win,
        });
      }
    }
  }
  return items;
}

/** Resolves a `UsageReport.providerId` to a known `ProviderIcon` mark ID when available. */
export function resolveUsageProviderIconId(providerId: string | undefined): string | null {
  const raw = providerId?.trim().toLowerCase();
  if (!raw) return null;
  if (hasProviderIcon(raw)) return raw;
  if (raw === "anthropic" || raw.startsWith("claude")) return "claude";
  if (raw === "openai" || raw.startsWith("codex")) return "codex";
  if (raw.includes("copilot")) return "copilot";
  if (raw.includes("antigravity")) return "antigravity";
  if (raw.includes("opencode")) return "opencode";
  return null;
}

function stripLeadingProviderPrefix(label: string, providerName: string): string {
  const trimmed = label.trim();
  const provider = providerName.trim();
  if (!trimmed || !provider) return trimmed;
  const lowerLabel = trimmed.toLowerCase();
  const lowerProvider = provider.toLowerCase();
  if (!lowerLabel.startsWith(lowerProvider)) return trimmed;
  const rest = trimmed.slice(provider.length);
  const sep = /^\s*(?:·|-|–|—|:|\/)\s*/.exec(rest);
  if (!sep) return trimmed;
  const stripped = rest.slice(sep[0].length).trim();
  return stripped.length > 0 ? stripped : trimmed;
}

function splitModelGroupAndWindow(label: string): {
  readonly modelGroup: string | null;
  readonly windowName: string;
} {
  const parts = label
    .split(/\s*·\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length >= 2) {
    return {
      modelGroup: parts[0]!,
      windowName: parts.slice(1).join(" · "),
    };
  }
  return { modelGroup: null, windowName: label.trim() };
}

/**
 * Groups pinned usage windows by provider and simplifies window labels:
 * - Never repeats the provider name already shown in the group header.
 * - Shows a model-group prefix only when the provider group spans multiple model groups.
 */
export function groupPinnedUsageByProvider(
  items: readonly PinnedUsageItem[],
): readonly PinnedUsageProviderGroup[] {
  const byKey = new Map<
    string,
    {
      key: string;
      serverId: string;
      providerId: string;
      providerName: string;
      planBadge?: string;
      items: PinnedUsageItem[];
    }
  >();

  for (const item of items) {
    const key = `${item.serverId}:${item.providerId}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = {
        key,
        serverId: item.serverId,
        providerId: item.providerId,
        providerName: item.providerName,
        planBadge: item.planBadge,
        items: [],
      };
      byKey.set(key, bucket);
    } else if (!bucket.planBadge && item.planBadge) {
      bucket.planBadge = item.planBadge;
    }
    bucket.items.push(item);
  }

  const groups: PinnedUsageProviderGroup[] = [];
  for (const bucket of byKey.values()) {
    const parsed = bucket.items.map((item) => {
      const noProvider = stripLeadingProviderPrefix(item.window.label, bucket.providerName);
      return { item, ...splitModelGroupAndWindow(noProvider), raw: noProvider };
    });

    const distinctModelGroups = new Set(
      parsed.map((entry) => entry.modelGroup?.toLowerCase()).filter((g): g is string => Boolean(g)),
    );
    const showModelGroup = distinctModelGroups.size > 1;

    const windows: PinnedUsageWindowEntry[] = parsed.map((entry) => ({
      item: entry.item,
      ...(showModelGroup && entry.modelGroup && entry.windowName
        ? { modelGroup: entry.modelGroup, windowName: entry.windowName }
        : {}),
      displayLabel:
        showModelGroup && entry.modelGroup
          ? `${entry.modelGroup} · ${entry.windowName}`
          : entry.windowName || entry.raw,
    }));

    groups.push({
      key: bucket.key,
      serverId: bucket.serverId,
      providerId: bucket.providerId,
      providerName: bucket.providerName,
      planBadge: bucket.planBadge,
      windows,
    });
  }

  return groups;
}

export type UsageTone = "normal" | "warning" | "critical";

export function usageTone(pct: number, hasDepletionWarning: boolean): UsageTone {
  if (pct >= 90 || hasDepletionWarning) return "critical";
  if (pct >= 75) return "warning";
  return "normal";
}

function usageToneProgressTone(tone: UsageTone): "primary" | "warning" | "destructive" {
  if (tone === "critical") return "destructive";
  if (tone === "warning") return "warning";
  return "primary";
}

function usageToneTextClass(tone: UsageTone): string {
  if (tone === "critical") return "text-destructive";
  if (tone === "warning") return "text-warning";
  return "text-muted-foreground";
}

function usageToneLogoTint(tone: UsageTone): string {
  if (tone === "critical") return token("destructive");
  if (tone === "warning") return token("warning");
  return token("muted-foreground");
}

export function UsageProviderMark(props: {
  readonly providerId: string;
  readonly size: number;
  readonly tint: string;
}) {
  const iconId = () => resolveUsageProviderIconId(props.providerId);
  return (
    <View
      class="shrink-0 items-center justify-center"
      style={{ width: props.size, height: props.size }}
    >
      <If
        when={iconId()}
        else={<Icon icon={SparklesIcon} size={props.size} tint={props.tint} />}
      >
        {(id) => <ProviderIcon providerId={id()} size={props.size} tint={props.tint} />}
      </If>
    </View>
  );
}

const TABULAR_NUMS = { fontVariant: ["tabular-nums"] as ("tabular-nums")[] };

// ============================================================================
// Shared Usage Popover Body (Grouped by Provider, Zero Overflow, Borderless)
// ============================================================================

export function UsageDetailPopoverBody(props: {
  readonly items: readonly PinnedUsageItem[];
  readonly showRemaining: boolean;
  readonly nowMs?: number;
  readonly onToggleDisplayMode: () => void;
  readonly onOpenSettings: (serverId: string) => void;
}) {
  const now = computed(() => props.nowMs ?? Date.now());
  const groups = computed(() => groupPinnedUsageByProvider(props.items));

  return (
    <View testID="quota-popover-body" class="w-full min-w-0 gap-4 px-1 py-0.5">
      {/* Header row: title left, Show left/used flush with right numbers column */}
      <View class="min-w-0 flex-row items-center justify-between gap-2">
        <Text class="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
          Quota Windows
        </Text>
        <SpringPress
          compact
          testID="quota-toggle-display"
          accessibilityLabel={props.showRemaining ? "Show used" : "Show left"}
          onPress={props.onToggleDisplayMode}
          class="shrink-0 rounded-md px-1.5 py-0.5 hover:bg-foreground/6 active:bg-foreground/16"
        >
          <Text class="text-xs font-medium text-muted-foreground">
            {props.showRemaining ? "Show used" : "Show left"}
          </Text>
        </SpringPress>
      </View>

      {/* Provider groups */}
      <View class="min-w-0 gap-4">
        <Each of={groups()} key={(g) => g.key}>
          {(group) => (
            <View testID={`quota-group-${group().providerId}`} class="min-w-0 gap-2.5">
              {/* Group header: provider logo + name (+ optional plan) */}
              <View class="min-w-0 flex-row items-center gap-2">
                <UsageProviderMark
                  providerId={group().providerId}
                  size={14}
                  tint={token("foreground")}
                />
                <View class="min-w-0 flex-1">
                  <OverflowText
                    text={group().providerName}
                    align="start"
                    shrink
                    trigger="hover"
                    fadeWidth={14}
                    surfaceToken="popover"
                    class="text-xs font-semibold text-foreground"
                  />
                </View>
                <If when={group().planBadge}>
                  {(plan) => (
                    <Text class="shrink-0 text-xs text-muted-foreground">{plan()}</Text>
                  )}
                </If>
              </View>

              {/* Windows inside provider group */}
              <View class="min-w-0 gap-2.5">
                <Each of={group().windows} key={(entry) => entry.item.key}>
                  {(entry) => {
                    const win = () => entry().item.window;
                    const pct = computed(() => Math.round(usageWindowPercent(win())));
                    const displayPct = computed(() =>
                      props.showRemaining ? 100 - pct() : pct(),
                    );
                    const warning = computed(() => win().runsOutAt != null);
                    const tone = computed(() => usageTone(pct(), warning()));

                    return (
                      <View class="min-w-0 gap-1.5">
                        <View class="min-w-0 flex-row items-center justify-between gap-3">
                          <View class="min-w-0 flex-1 flex-row items-center">
                            <View class="min-w-0 shrink">
                              <OverflowText
                                text={entry().modelGroup ?? entry().displayLabel}
                                align="start"
                                shrink
                                trigger="hover"
                                fadeWidth={14}
                                surfaceToken="popover"
                                class="text-xs text-foreground"
                              />
                            </View>
                            <If when={entry().windowName}>
                              {(name) => (
                                <Text class="shrink-0 whitespace-nowrap text-xs text-foreground">{` · ${name()}`}</Text>
                              )}
                            </If>
                          </View>
                          <Text
                            class={`shrink-0 text-xs font-medium ${usageToneTextClass(tone())}`}
                            style={TABULAR_NUMS}
                          >
                            {formatWindowMetric(win(), props.showRemaining)}
                          </Text>
                        </View>

                        <Progress
                          value={displayPct()}
                          height={6}
                          tone={() => usageToneProgressTone(tone())}
                          trackClass="rounded-full bg-foreground/15"
                          indicatorClass="rounded-full"
                        />

                        <If when={win().resetsAt != null || win().runsOutAt != null}>
                          <View class="min-w-0 flex-row flex-wrap items-center gap-x-3 gap-y-1">
                            <If when={win().resetsAt}>
                              {(resetsAt) => (
                                <Text
                                  class="min-w-0 max-w-full shrink text-xs text-muted-foreground"
                                  style={TABULAR_NUMS}
                                >
                                  Resets in {formatDurationCountdown(resetsAt(), now())}
                                </Text>
                              )}
                            </If>
                            <If when={win().runsOutAt}>
                              {(runsOutAt) => (
                                <Text
                                  class="min-w-0 max-w-full shrink text-xs text-warning"
                                  style={TABULAR_NUMS}
                                >
                                  Runs out in {formatDurationCountdown(runsOutAt(), now())}
                                </Text>
                              )}
                            </If>
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          )}
        </Each>
      </View>

      {/* Quiet borderless footer action */}
      <Button
        size="sm"
        variant="ghost"
        class="w-full"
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
 * Quiet desktop status bar widget: shows provider mark, slim 28pt bar,
 * and a single tabular `%` figure. Full grouped quota details live inside the click `<Popover>`.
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
  const primaryTone = computed(() =>
    usageTone(primaryPct(), primaryItem()?.window.runsOutAt != null),
  );

  return (
    <If when={pinnedItems().length > 0}>
      <View {...rest} class={`flex-row items-center ${own.class ?? ""}`.trim()}>
        <Popover open={openSig()} onOpenChange={(o) => openSig.set(o)}>
          <PopoverTrigger>
            <SpringPress
              compact
              accessibilityLabel={`Quota usage ${primaryPct()}%`}
              class="flex-row items-center gap-2 rounded px-1.5 py-0.5 hover:bg-foreground/6 active:bg-foreground/16"
            >
              <UsageProviderMark
                providerId={primaryItem()?.providerId ?? ""}
                size={12}
                tint={usageToneLogoTint(primaryTone())}
              />
              <View class="w-7">
                <Progress
                  value={primaryPct()}
                  height={6}
                  tone={() => usageToneProgressTone(primaryTone())}
                  trackClass="rounded-full bg-foreground/20"
                  indicatorClass="rounded-full"
                />
              </View>
              <Text
                class={`text-xs font-medium ${usageToneTextClass(primaryTone())}`}
                style={TABULAR_NUMS}
              >
                {primaryPct()}%
              </Text>
            </SpringPress>
          </PopoverTrigger>

          <PopoverContent side="top" align="end" sideOffset={10} width={isMobileLayout() ? 276 : 300}>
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
// UsageSidebarItem (Ultra-Minimal Slim Bar + Provider Logo + Popover)
// ============================================================================

export interface UsageSidebarItemProps extends ViewProps {
  readonly serverId?: string | null;
  readonly onOpenUsage?: (serverId: string) => void;
}

/**
 * Quiet sidebar footer widget: renders provider logo, slim progress strip, and single tabular `%`
 * readout; clicking reveals provider-grouped quota details in a `<Popover>`.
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
  const tone = computed(() => usageTone(pct(), primary()?.window.runsOutAt != null));

  return (
    <If when={pinnedItems().length > 0}>
      <View {...rest} class={own.class}>
        <Popover open={openSig()} onOpenChange={(o) => openSig.set(o)}>
          <PopoverTrigger>
            <SpringPress
              compact
              testID="sidebar-usage-trigger"
              accessibilityLabel={`Pinned quota ${pct()}%`}
              class={`flex-row items-center gap-2.5 rounded-md px-3 py-2 ${
                openSig() ? PANE_ROW.selected : `bg-transparent ${PANE_ROW.hover}`
              } ${PANE_ROW.pressed}`}
            >
              <UsageProviderMark
                providerId={primary()?.providerId ?? ""}
                size={13}
                tint={usageToneLogoTint(tone())}
              />
              <View class="min-w-0 flex-1">
                <Progress
                  value={pct()}
                  height={6}
                  tone={() => usageToneProgressTone(tone())}
                  trackClass="rounded-full bg-foreground/20"
                  indicatorClass="rounded-full"
                />
              </View>
              <Text
                class={`shrink-0 text-xs font-medium ${usageToneTextClass(tone())}`}
                style={TABULAR_NUMS}
              >
                {pct()}%
              </Text>
            </SpringPress>
          </PopoverTrigger>

          <PopoverContent side="top" align="start" sideOffset={10} width={isMobileLayout() ? 276 : 300}>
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

// Every window renders the shell; the tray belongs to the app and stays until the last one goes.
let trayOwners = 0;

/**
 * Headless reactive bridge that publishes pinned usage into the macOS menu bar
 * via `nsh/desktop` `Tray.set` (single compact `%` readout; details inside tray menu).
 */
export function UsageTrayPublisher(props: UsageTrayPublisherProps) {
  const store = AitStoreContext();
  const client = DaemonClientContext();
  trayOwners += 1;

  effect(() => {
    const enabled = props.enabled !== false;
    const supported = desktopAvailable && platform.os === "macos";
    if (!enabled || !supported) {
      if (supported) Tray.set(null);
      return;
    }

    const sid = props.serverId ?? store.activeServerId() ?? store.hosts()[0]?.id ?? "";
    const pinned = sid ? collectPinnedUsageItems(store.usageReports(sid)) : [];

    Tray.set(
      buildUsageTrayOptions({
        pinned: pinned.map((item) => ({
          serverId: item.serverId,
          providerName: item.providerName,
          windowLabel: item.window.label,
          percent: usageWindowPercent(item.window),
        })),
        foregroundColor: token("foreground"),
        warningColor: token("warning"),
        destructiveColor: token("destructive"),
        onOpenUsage: (targetServerId) => store.openSettings("usage", targetServerId),
        onRefresh: () => {
          if (sid) void client.refreshUsage(sid);
        },
        onOpenApp: () => Window.get("main")?.focus(),
        onQuit: () => Menu.perform("quit"),
      }),
    );
  });

  cleanup(() => {
    trayOwners -= 1;
    if (trayOwners === 0 && desktopAvailable && platform.os === "macos") {
      Tray.set(null);
    }
  });

  return <View class="hidden" />;
}
