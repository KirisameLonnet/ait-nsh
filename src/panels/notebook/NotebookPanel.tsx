// The workspace notepad: a Markdown file the host keeps outside the checkout, shared by the
// workspace's agents and people, edited with the same `FileEditor` as any file.
import { computed, resource, Text, token, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
} from "@/contracts";
import { FileEditor, UnavailablePreview } from "@/panels/editor";
import { errorMessage, joinPath } from "@/panels/files";
import { Button, Spinner } from "@/ui";

export function NotebookPanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const enabled = computed(
    () =>
      store.settings().experimentalFeatures &&
      (store.hostSnapshot(props.ctx.serverId)?.features.workspaceNotepad ?? false),
  );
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
          detail="It needs experimental features and a host that supports workspace notepads."
        />
      }
    >
      <If
        when={notepad()}
        else={
          <View class="flex-1 items-center justify-center gap-2 bg-background p-6">
            <If when={notepad.error()} else={<Spinner tint={token("muted-foreground")} />}>
              <Text class="text-center text-sm text-muted-foreground">{errorMessage(notepad.error())}</Text>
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
            title={<Text class="text-sm text-foreground">Notepad</Text>}
          />
        )}
      </If>
    </If>
  );
}

export const notebookPanelRegistration: PanelRegistration<"notebook"> = {
  kind: "notebook",
  allowedZones: ["center", "right"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Notepad",
  render: (ctx) => <NotebookPanel ctx={ctx} />,
};
