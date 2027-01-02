// The single-pane center used by tablet and phone: every open tab stays mounted, one is shown.

import { Text, View } from "nsh";

import { compactHeaderInset, isMobileLayout } from "@/theme";
import { Button, TabFade } from "@/ui";

import { useShell } from "./actions";
import { PanelHost } from "./PanelHost";

/** Stream tabs scroll beneath the phone's floating bubbles; every other tab sits below them. */
const STREAM_KINDS: ReadonlySet<string> = new Set(["agent", "draft", "provider_subagent"]);

export function TabDeck() {
  const shell = useShell();
  const currentId = () => shell.currentPanel()?.panelId;

  return (
    <View class="min-h-0 flex-1 bg-background">
      <Each of={shell.centerPanels()} key={(p) => `${p.workspaceId}/${p.panelId}`}>
        {(panel) => (
          <TabFade
            active={panel().panelId === currentId()}
            class="min-h-0 flex-1"
            style={{
              paddingTop:
                isMobileLayout() && !STREAM_KINDS.has(panel().target.kind)
                  ? compactHeaderInset()
                  : 0,
            }}
          >
            <PanelHost panel={panel()} />
          </TabFade>
        )}
      </Each>
      <If when={shell.centerPanels().length === 0}>
        <View
          class="flex-1 items-center justify-center gap-4 px-6"
          style={{ paddingTop: isMobileLayout() ? compactHeaderInset() : 0 }}
        >
          <Text class="text-sm text-muted-foreground">No open tabs.</Text>
          <Button
            size={isMobileLayout() ? "md" : "sm"}
            pill={isMobileLayout()}
            variant="secondary"
            onPress={() => shell.newDraft()}
          >
            New agent
          </Button>
        </View>
      </If>
    </View>
  );
}
