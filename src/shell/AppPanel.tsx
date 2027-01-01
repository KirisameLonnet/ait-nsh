// A tab that belongs to no workspace: settings while none is selected. It covers the workspace area
// until it is closed or a workspace is picked.

import { Text, View } from "nsh";

import { type AitStorePort, APP_SCOPE } from "@/contracts";
import { compactHeaderInset, isMobileLayout } from "@/theme";
import { IconX } from "@/sidebar";
import { IconButton } from "@/ui";

import { useShell } from "./actions";
import { PanelHost, panelTitle } from "./PanelHost";

export function appPanel(store: AitStorePort) {
  return store.openPanels(APP_SCOPE).at(-1);
}

export function AppPanel() {
  const shell = useShell();
  const panel = () => appPanel(shell.store);
  const title = () => {
    const open = panel();
    return open ? panelTitle(shell, open) : "";
  };
  const close = () => {
    const open = panel();
    if (open) shell.store.closeWorkspacePanel(APP_SCOPE, open.panelId);
  };

  return (
    <View class="min-h-0 flex-1" style={{ paddingTop: isMobileLayout() ? compactHeaderInset() : 0 }}>
      <View class="flex-row items-center justify-between px-3 py-1">
        <Text class="text-sm font-medium text-foreground">{title()}</Text>
        <IconButton icon={IconX} accessibilityLabel={`Close ${title()}`} onPress={close} />
      </View>
      <PanelHost panel={panel()} onClose={close} />
    </View>
  );
}
