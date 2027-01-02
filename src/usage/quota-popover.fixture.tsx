// Fixture for Quota Windows popover & sidebar slim usage bar tests (overflow, grouping, narrow sidebar).

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type UsageReport,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { UsageSidebarItem } from "./UsageWidgets";

initThemeBus(BUILTIN_THEME_PRESETS);

const NOW = 1_700_000_000_000;
const HOST_ID = "host-local";

const REPORTS: readonly UsageReport[] = [
  {
    serverId: HOST_ID,
    providerId: "antigravity",
    providerName: "Antigravity Enterprise Workspace Edition",
    planBadge: "Ultra",
    updatedAt: NOW,
    windows: [
      {
        id: "ag-gemini-weekly",
        label: "Antigravity Enterprise Workspace Edition · Gemini Models · Weekly",
        used: 12,
        limit: 100,
        unit: "percent",
        resetsAt: NOW + 4 * 24 * 3600 * 1000 + 3 * 3600 * 1000,
        pinned: true,
      },
      {
        id: "ag-claude-weekly",
        label: "Antigravity Enterprise Workspace Edition · Claude Extended Thinking Models · Weekly",
        used: 82,
        limit: 100,
        unit: "percent",
        resetsAt: NOW + 18 * 3600 * 1000,
        pinned: true,
      },
    ],
    history: [],
  },
  {
    serverId: HOST_ID,
    providerId: "claude",
    providerName: "Claude",
    planBadge: "Max",
    updatedAt: NOW,
    windows: [
      {
        id: "cl-5h",
        label: "Claude · Sonnet · 5 hours",
        used: 95,
        limit: 100,
        unit: "percent",
        resetsAt: NOW + 95 * 60 * 1000,
        runsOutAt: NOW + 35 * 60 * 1000,
        pinned: true,
      },
      {
        id: "cl-weekly",
        label: "Claude · Sonnet · Weekly",
        used: 44,
        limit: 100,
        unit: "percent",
        resetsAt: NOW + 2 * 24 * 3600 * 1000,
        pinned: true,
      },
    ],
    history: [],
  },
];

const openedSettings = signal("none");
const base = createMockAitStore();
const store: AitStorePort = {
  ...base,
  usageReports: () => REPORTS,
};
const daemon = createMockDaemonClient();

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <View class="flex-1 justify-end bg-background p-4">
            <Text testID="opened-usage">{`opened:${openedSettings()}`}</Text>
            {/* Narrow 240pt sidebar container to verify zero overflow even when narrow */}
            <View class="w-[240px] rounded-xl bg-ait-sidebar p-1">
              <UsageSidebarItem
                serverId={HOST_ID}
                onOpenUsage={(sid) => openedSettings.set(sid)}
              />
            </View>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
