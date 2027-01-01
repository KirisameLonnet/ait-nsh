// Explorer for tablet and phone: Changes / Files / PR as segments over one panel.

import { View } from "nsh";

import type { OpenWorkspacePanel } from "@/contracts";
import { isMobileLayout } from "@/theme";
import { SegmentedControl, SegmentedControlItem } from "@/ui";

import { EXPLORER_KINDS, useShell } from "./actions";
import { PanelHost } from "./PanelHost";
import { explorerKind, setExplorerKind, setExplorerOpen } from "./state";

export function Explorer() {
  const shell = useShell();
  const { store } = shell;
  // Built on the fly: the explorer is not a tab, so it never enters the store's open panels.
  const panel = (): OpenWorkspacePanel | undefined => {
    const serverId = store.activeServerId();
    const workspaceId = store.activeWorkspaceId();
    if (!serverId || !workspaceId) return undefined;
    const kind = explorerKind();
    return {
      panelId: `explorer-${workspaceId}-${kind}`,
      serverId,
      workspaceId,
      zone: "right",
      target: { kind },
    };
  };

  return (
    <View class="min-h-0 flex-1">
      <View class={isMobileLayout() ? "px-4 py-3" : "px-3 py-2"}>
        <SegmentedControl
          fill
          size="sm"
          value={explorerKind()}
          onValueChange={(value) => {
            const kind = EXPLORER_KINDS.find((k) => k === value);
            if (kind) setExplorerKind(kind);
          }}
        >
          <SegmentedControlItem value="changes_tree">Changes</SegmentedControlItem>
          <SegmentedControlItem value="files">Files</SegmentedControlItem>
          <SegmentedControlItem value="pull_request">PR</SegmentedControlItem>
        </SegmentedControl>
      </View>
      <PanelHost panel={panel()} onClose={() => setExplorerOpen(false)} />
    </View>
  );
}
