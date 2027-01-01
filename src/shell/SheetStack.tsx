// Phone: subagents and file previews stack as 92% sheets over the conversation.

import { Text, View } from "nsh";

import { desktopLine } from "@/theme";
import type { OpenWorkspacePanel, SheetStackEntry } from "@/contracts";
import { Button, Sheet, SheetContent } from "@/ui";

import { useShell } from "./actions";
import { PanelHost, panelTitle } from "./PanelHost";

export function SheetStack() {
  const shell = useShell();
  const { store } = shell;

  return (
    <View>
      <Each of={store.sheetStack()} key={(entry) => entry.id}>
        {(entry) => <StackedSheet entry={entry()} />}
      </Each>
    </View>
  );
}

function StackedSheet(props: { entry: SheetStackEntry }) {
  const shell = useShell();
  const { store } = shell;
  const panel = (): OpenWorkspacePanel => ({
    panelId: props.entry.id,
    serverId: props.entry.serverId,
    workspaceId: props.entry.workspaceId,
    zone: "center",
    target: props.entry.target,
  });
  const promote = () => {
    const target = props.entry.target;
    store.popCompactSheet();
    store.openWorkspaceTarget(target, "center");
  };

  // The port only pops the top sheet, so a covered one must not close.
  const close = () => {
    const stack = store.sheetStack();
    if (stack[stack.length - 1]?.id === props.entry.id) store.popCompactSheet();
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) store.popCompactSheet();
      }}
    >
      <SheetContent side="bottom" scroll={false} detents={[{ fraction: 0.92 }]}>
        <View class="min-h-0 flex-1">
          <View class={`min-h-[52px] flex-row items-center gap-3 ${desktopLine("border-b border-border")} px-5 py-3`}>
            <Text class="truncate min-w-0 flex-1 text-base font-medium text-foreground">
              {panelTitle(shell, panel())}
            </Text>
            <If when={props.entry.canPromoteToTab}>
              <Button size="sm" variant="ghost" onPress={promote}>
                Open in tab
              </Button>
            </If>
          </View>
          <PanelHost panel={panel()} onClose={close} />
        </View>
      </SheetContent>
    </Sheet>
  );
}
