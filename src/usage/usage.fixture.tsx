import { mount, Scroll, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type LoadState,
  type UsageHistoryPoint,
  type UsageReport,
} from "@/contracts";
import { setSettingsPaneWidth } from "@/settings/settings-ui";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { UsageSettingsPage } from "./UsageSettingsPage";

initThemeBus(BUILTIN_THEME_PRESETS);

const NOW = Date.UTC(2027, 0, 2, 13, 0, 0);

function makeDemoHistory(): UsageHistoryPoint[] {
  const models: readonly { providerId: string; modelId: string; weight: number }[] = [
    { providerId: "claude", modelId: "claude-sonnet-4.5", weight: 10 },
    { providerId: "codex", modelId: "gpt-5-codex", weight: 7.5 },
    { providerId: "claude", modelId: "claude-opus-4.5", weight: 5.2 },
    { providerId: "antigravity", modelId: "gemini-3-pro", weight: 4.1 },
    { providerId: "codex", modelId: "gpt-5-mini", weight: 3.0 },
    { providerId: "antigravity", modelId: "gemini-3-flash", weight: 2.3 },
    { providerId: "claude", modelId: "claude-haiku-4", weight: 1.7 },
    { providerId: "copilot", modelId: "copilot-chat", weight: 1.2 },
    { providerId: "opencode", modelId: "qwen-coder-32b", weight: 0.9 },
    { providerId: "pi", modelId: "deepseek-v3", weight: 0.6 },
  ];
  const out: UsageHistoryPoint[] = [];
  // 30-day span ending 2027-01-02 with intentional missing days to verify zero-filling.
  const missingOffsets = new Set([3, 4, 11, 18, 24]);
  const endDay = Date.UTC(2027, 0, 2);
  for (let d = 29; d >= 0; d -= 1) {
    if (missingOffsets.has(d)) continue;
    const iso = new Date(endDay - d * 86_400_000).toISOString().slice(0, 10);
    const wave = 0.65 + 0.55 * Math.sin(d * 0.48 + 0.7);
    const count = d === 0 ? 4 : d % 5 === 0 ? models.length : 4;
    for (let m = 0; m < count; m += 1) {
      const spec = models[m]!;
      const inputTokens = Math.round(18_000 * spec.weight * wave);
      const outputTokens = Math.round(6_200 * spec.weight * wave);
      out.push({
        date: iso,
        providerId: spec.providerId,
        modelId: spec.modelId,
        inputTokens,
        outputTokens,
        costUsd: Number(((inputTokens + outputTokens) * 0.000004).toFixed(2)),
      });
    }
  }
  return out;
}

const DEMO_HISTORY = makeDemoHistory();

function makeDemoReports(serverId: string): UsageReport[] {
  return [
    {
      serverId,
      providerId: "claude",
      providerName: "Claude",
      status: "available",
      accountLabel: "developer.ops@example.com",
      planBadge: "Max",
      updatedAt: NOW - 120_000,
      windows: [
        {
          id: "5h",
          label: "5-hour session",
          used: 84,
          limit: 100,
          unit: "percent",
          resetsAt: NOW + 2 * 3_600_000 + 25 * 60_000,
          runsOutAt: NOW + 55 * 60_000,
          shortfallPct: 18,
          pinned: true,
        },
        {
          id: "7d",
          label: "7-day all models",
          used: 41,
          limit: 100,
          unit: "percent",
          resetsAt: NOW + 4 * 86_400_000 + 6 * 3_600_000,
          pinned: false,
        },
      ],
      balance: {
        id: "extra",
        label: "Extra usage",
        currency: "USD",
        remaining: 34.5,
        total: 50,
      },
      balances: [
        {
          id: "extra",
          label: "Extra usage",
          currency: "USD",
          remaining: 34.5,
          total: 50,
        },
      ],
      history: DEMO_HISTORY.filter((h) => h.providerId === "claude"),
    },
    {
      serverId,
      providerId: "codex",
      providerName: "Codex",
      status: "available",
      accountLabel: "team.lead@example.com",
      planBadge: "Pro",
      updatedAt: NOW - 45_000,
      windows: [
        {
          id: "5h",
          label: "5-hour limit",
          used: 44,
          limit: 100,
          unit: "percent",
          resetsAt: NOW + 3 * 3_600_000 + 10 * 60_000,
          pinned: false,
        },
        {
          id: "weekly",
          label: "Weekly limit",
          used: 62,
          limit: 100,
          unit: "percent",
          resetsAt: NOW + 3 * 86_400_000 + 12 * 3_600_000,
          pinned: false,
        },
      ],
      history: DEMO_HISTORY.filter((h) => h.providerId === "codex"),
    },
    {
      serverId,
      providerId: "antigravity",
      providerName: "Antigravity",
      status: "error",
      stale: true,
      error: "Upstream timeout (504)",
      accountLabel: "build.bot@example.com",
      planBadge: "Team",
      updatedAt: NOW - 14 * 60_000,
      windows: [
        {
          id: "daily",
          label: "Daily quota",
          used: 28,
          limit: 100,
          unit: "percent",
          resetsAt: NOW + 9 * 3_600_000,
          pinned: false,
        },
        {
          id: "monthly",
          label: "Monthly quota",
          used: 0,
          limit: 100,
          unknown: true,
          unit: "percent",
          pinned: false,
        },
      ],
      history: DEMO_HISTORY.filter((h) => h.providerId === "antigravity"),
    },
    {
      serverId,
      providerId: "copilot",
      providerName: "Copilot",
      status: "unavailable",
      problem: { kind: "rejected", status: 401, refreshedBy: "gh auth login" },
      updatedAt: NOW - 300_000,
      windows: [],
      history: DEMO_HISTORY.filter((h) => h.providerId === "copilot"),
    },
    {
      serverId,
      providerId: "pi",
      providerName: "Pi",
      status: "unavailable",
      accountLabel: "ci.runner@example.com",
      problem: {
        kind: "expired",
        expiresAt: "2027-01-01T18:00:00Z",
        refreshedBy: "pi login",
      },
      updatedAt: NOW - 600_000,
      windows: [],
      history: DEMO_HISTORY.filter((h) => h.providerId === "pi"),
    },
    {
      serverId,
      providerId: "opencode",
      providerName: "OpenCode",
      status: "unavailable",
      problem: { kind: "no_quota", detail: "This provider does not report plan quotas" },
      updatedAt: NOW - 180_000,
      windows: [],
      history: DEMO_HISTORY.filter((h) => h.providerId === "opencode"),
    },
    {
      serverId,
      providerId: "deepseek",
      providerName: "DeepSeek",
      status: "error",
      error: "Quota endpoint timed out",
      updatedAt: NOW - 180_000,
      windows: [],
      history: [],
    },
  ];
}

const baseStore = createMockAitStore();
const baseClient = createMockDaemonClient();

const secondHost = {
  id: "host-secondary",
  name: "Build Box",
  isLocal: false,
  preferredKind: "directTcp" as const,
  endpoints: [
    {
      id: "ep-2",
      kind: "directTcp" as const,
      label: "tcp",
      host: "127.0.0.1",
      port: 9999,
      active: true,
    },
  ],
};
baseStore.upsertHost(secondHost, {
  serverId: secondHost.id,
  status: "online",
  features: baseStore.hostSnapshot(baseStore.hosts()[0]!.id)!.features,
});

const usageStateSig = signal<LoadState>({ status: "ready" });
const reportsSig = signal<readonly UsageReport[]>(makeDemoReports(secondHost.id));
const failRefreshSig = signal(false);
const cleanShotSig = signal(false);
void Storage.getItem("shots.clean").then((v) => {
  if (v === "1") cleanShotSig.set(true);
});

const store: AitStorePort = {
  ...baseStore,
  usageReports: (serverId) => (serverId === secondHost.id ? reportsSig() : []),
  toggleUsageWindowPin(serverId, providerId, windowId) {
    if (serverId !== secondHost.id) return;
    reportsSig.update((all) =>
      all.map((report) =>
        report.providerId !== providerId
          ? report
          : {
              ...report,
              windows: report.windows.map((w) =>
                w.id === windowId ? { ...w, pinned: !w.pinned } : w,
              ),
            },
      ),
    );
  },
  resourceState: (name) => (name === "usage" ? usageStateSig() : undefined),
  reloadResource: (name) => {
    if (name === "usage") usageStateSig.set({ status: "ready" });
  },
};

const client = {
  ...baseClient,
  async refreshUsage() {
    if (failRefreshSig()) throw new Error("quota endpoint down");
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={client}>
          <View class="flex-1 bg-background">
            <Scroll testID="usage-scroll" class="flex-1">
              <View
                class="w-full max-w-[1120px] self-center px-6 py-5"
                onLayout={(event) => setSettingsPaneWidth(Math.round(event.bounds.size.width))}
              >
                <If when={!cleanShotSig()}>
                  <View class="flex-row flex-wrap gap-2 pb-4">
                    <View role="button" onPress={() => failRefreshSig.set(true)}>
                      <Text class="text-xs text-muted-foreground">fail-refresh</Text>
                    </View>
                    <View
                      role="button"
                      onPress={() => {
                        reportsSig.set([]);
                        usageStateSig.set({ status: "offline" });
                      }}
                    >
                      <Text class="text-xs text-muted-foreground">set-offline</Text>
                    </View>
                    <View
                      role="button"
                      onPress={() => {
                        reportsSig.set([]);
                        usageStateSig.set({ status: "loading" });
                      }}
                    >
                      <Text class="text-xs text-muted-foreground">set-loading</Text>
                    </View>
                    <View
                      role="button"
                      onPress={() => {
                        reportsSig.set(makeDemoReports(secondHost.id));
                        usageStateSig.set({ status: "loading" });
                      }}
                    >
                      <Text class="text-xs text-muted-foreground">set-stale-loading</Text>
                    </View>
                    <View
                      role="button"
                      onPress={() => {
                        failRefreshSig.set(false);
                        reportsSig.set(makeDemoReports(secondHost.id));
                        usageStateSig.set({ status: "ready" });
                      }}
                    >
                      <Text class="text-xs text-muted-foreground">set-ready</Text>
                    </View>
                    <Text class="text-xs text-muted-foreground">
                      sidebar:{store.settings().usageSidebarHostId ?? "none"}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      bar:{store.settings().statusBarUsageMode ?? "auto"}
                    </Text>
                  </View>
                </If>
                <UsageSettingsPage serverId={secondHost.id} />
              </View>
            </Scroll>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
