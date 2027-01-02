// Long menus, quota windows and notifications sharing a small desktop window.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore, type UsageReport } from "@/contracts";
import { createNotificationStore, NotificationToaster } from "@/notifications";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button, Menu, MenuContent, MenuItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger } from "@/ui";
import { collectPinnedUsageItems, UsageDetailPopoverBody } from "@/usage";

import { SettingsChoiceRow } from "./settings-ui";

initThemeBus(BUILTIN_THEME_PRESETS);

const NOW = 1_760_000_000_000;
const reports: UsageReport[] = ["claude", "codex", "gemini", "opencode"].map((providerId) => ({
  serverId: "host",
  providerId,
  providerName: `Provider ${providerId.toUpperCase()} Workspace Quota Group`,
  planBadge: "Team Pro",
  updatedAt: NOW,
  history: [],
  windows: ["5h", "7d", "30d"].map((duration, i) => ({
    id: duration,
    label: `Model Tier ${i + 1} · ${duration}`,
    used: 35 + i * 14,
    limit: 100,
    unit: "percent" as const,
    resetsAt: NOW + (i + 2) * 3_600_000,
    runsOutAt: i === 2 ? NOW + 1_800_000 : undefined,
    pinned: true,
  })),
}));
const fonts = Array.from({ length: 28 }, (_, i) => ({
  value: `font-${i + 1}`,
  label: `Demo Sans Variable Extended Typography Family ${i + 1}`,
}));
const actions = Array.from({ length: 24 }, (_, i) => `Workspace Action ${i + 1} — Extended Description`);

function App() {
  const store = createMockAitStore();
  const notifications = createNotificationStore({ persist: false, now: () => NOW });
  const open = signal(false);
  const remaining = signal(false);
  const picked = signal("");
  const font = signal("font-1");
  function notify() {
    for (let i = 1; i <= 3; i++) {
      notifications.notify({
        id: `demo-${i}`,
        source: "agent",
        level: "error",
        title: `Long notification headline number ${i} requiring attention now`,
        body: `Detailed status update ${i} from build worker cluster regarding verification pipeline completion.`,
      });
    }
  }
  return (
    <Window id="main" title="Popup overflow">
      <AitStoreContext.Provider value={store}>
        <View class="flex-1 justify-between bg-background p-3">
          <View class="flex-row items-center gap-2">
            <Button size="sm" onPress={notify}>Notify</Button>
            <Menu>
              <MenuTrigger size="sm">Actions</MenuTrigger>
              <MenuContent align="end">
                <Each of={actions} key={(label) => label}>
                  {(item, index) => (
                    <MenuItem onSelect={() => picked.set(`action-${index() + 1}`)}>{item()}</MenuItem>
                  )}
                </Each>
              </MenuContent>
            </Menu>
          </View>
          <Text>{picked()}</Text>
          <SettingsChoiceRow
            title="Interface font"
            value={font()}
            options={fonts}
            onChange={(next) => font.set(next)}
          />
          <Text>{font()}</Text>
          <View class="items-end">
            <Popover open={open()} onOpenChange={(next) => open.set(next)}>
              <PopoverTrigger size="sm">Quota</PopoverTrigger>
              <PopoverContent testID="quota-panel" side="top" align="end" sideOffset={10} width={300}>
                <UsageDetailPopoverBody
                  items={collectPinnedUsageItems(reports)}
                  showRemaining={remaining()}
                  nowMs={NOW}
                  onToggleDisplayMode={() => remaining.update((v) => !v)}
                  onOpenSettings={() => open.set(false)}
                />
              </PopoverContent>
            </Popover>
          </View>
          <NotificationToaster store={notifications} />
        </View>
      </AitStoreContext.Provider>
    </Window>
  );
}
mount(App);
