// The workspace notepad: a Markdown file the host keeps outside the checkout, shared by the
// workspace's agents and people, edited with the same `FileEditor` as any file.
import { computed, horizontalSizeClass, resource, Text, token, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
} from "@/contracts";
import { FileEditor, UnavailablePreview } from "@/panels/editor";
import { formatPanelError, joinPath } from "@/panels/files";
import { Button, Spinner, tooltipBubble } from "@/ui";

export function NotebookPanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const experimentalOn = computed(() => store.settings().experimentalFeatures);
  const hostSupports = computed(
    () => store.hostSnapshot(props.ctx.serverId)?.features.workspaceNotepad ?? false,
  );
  const enabled = computed(() => experimentalOn() && hostSupports());
  const notepad = resource(
    () => (enabled() ? props.ctx.workspaceId : null),
    async (workspaceId) => {
      const found = await daemon.getWorkspaceNotepad(workspaceId);
      return { workspaceId, path: joinPath(found.directory, found.path) };
    },
  );

  return (
    <If
      when={enabled()}
      else={
        <UnavailablePreview
          title="Notepad is not available"
          detail={
            !experimentalOn()
              ? "Enable experimental features to use the workspace notepad."
              : "Update this host to use the workspace notepad."
          }
        />
      }
    >
      <If
        when={notepad()}
        else={
          <View class="flex-1 items-center justify-center gap-2 bg-background p-6">
            <If
              when={notepad.error()}
              else={
                <View class="items-center gap-2">
                  <Spinner tint={token("muted-foreground")} />
                  <Text class="text-xs text-muted-foreground">Loading shared workspace notes...</Text>
                </View>
              }
            >
              {() => {
                const err = () => formatPanelError(notepad.error());
                return (
                  <View
                    tooltip={err().detail ? tooltipBubble(err().detail!) : undefined}
                    class="flex-row items-center gap-1.5"
                  >
                    <If when={err().isConnectionIssue}>
                      <Spinner diameter={12} tint={token("muted-foreground")} />
                    </If>
                    <Text class="text-center text-sm text-muted-foreground">{err().summary}</Text>
                  </View>
                );
              }}
              <Button size="sm" variant="ghost" onPress={() => notepad.refetch()}>
                Retry
              </Button>
            </If>
          </View>
        }
      >
        {(found) => (
          <FileEditor
            workspaceId={found().workspaceId}
            path={found().path}
            defaultView={horizontalSizeClass() === "compact" ? "preview" : "source"}
            title={<Text class="text-sm text-foreground">Notepad</Text>}
          />
        )}
      </If>
    </If>
  );
}

export const notebookPanelRegistration: PanelRegistration<"notebook"> = {
  kind: "notebook",
  allowedZones: ["center", "right", "bottom"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Notepad",
  render: (ctx) => <NotebookPanel ctx={ctx} />,
};
