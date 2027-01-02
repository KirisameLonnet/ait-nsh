// Static assistant links and the real editor, connected only to this suite's temporary Hosts.
import { Core } from "ait-client-core";
import { cleanup, computed, mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, DaemonClientContext, type WorkspaceTabTarget } from "@/contracts";
import { FileEditor } from "@/panels/editor";
import { FileWatchPortContext } from "@/panels/files";
import { createDaemonClient } from "@/runtime/daemon";
import { createFileWatchPort } from "@/runtime/file-watch";
import { createAitStore } from "@/runtime/store";
import { MessageTurnRow } from "@/stream";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import env from "./env-files.generated";

initThemeBus(BUILTIN_THEME_PRESETS);

function FileLinksFixture() {
  const state = createAitStore({ core: Core, storage: Storage });
  const daemon = createDaemonClient({ core: Core, tree: state.tree, activeServerId: state.activeServerId });
  const fileWatch = createFileWatchPort(Core);
  const connected = signal(false);
  const problem = signal("");
  const peerSelected = signal(false);
  const opened = signal<readonly { id: number; workspaceId: string; path: string; lineStart?: number; lineEnd?: number }[]>([]);
  let primaryServerId = "";
  let peerServerId = "";
  let serial = 0;
  const ready = computed(() => connected()
    && state.store.workspaces().some((workspace) => workspace.id === `${primaryServerId}/${env.workspaceId}`)
    && state.store.workspaces().some((workspace) => workspace.id === `${peerServerId}/${env.peerWorkspaceId}`));

  state.connect();
  void (async () => {
    await Core.start({ clientVersion: "files-e2e" });
    const primary = await Core.addHost({ kind: "directTcp", host: "127.0.0.1", port: env.port, tls: false, token: env.token });
    const peer = await Core.addHost({ kind: "directTcp", host: "127.0.0.1", port: env.peerPort, tls: false, token: env.token });
    primaryServerId = primary.serverId;
    peerServerId = peer.serverId;
    state.started();
    connected.set(true);
  })().catch((error: unknown) => problem.set(String(error)));
  cleanup(() => { void Core.shutdown(); });

  const links = [
    { label: "Workspace file", path: "hello.txt" },
    { label: "Other worktree report", path: env.report },
    { label: "Report line", path: `${env.report}#L6` },
    { label: "Relative escape", path: "../other-worktree/report.md" },
    { label: "Daemon state", path: env.protectedFile },
    { label: "Host-scoped file", path: env.hostScopedFile },
  ];
  const open = (target: WorkspaceTabTarget) => {
    if (target.kind !== "file") return;
    const workspaceId = peerSelected()
      ? `${peerServerId}/${env.peerWorkspaceId}`
      : `${primaryServerId}/${env.workspaceId}`;
    opened.set([{ id: ++serial, workspaceId, path: target.path, lineStart: target.lineStart, lineEnd: target.lineEnd }]);
  };

  return (
    <AitStoreContext.Provider value={state.store}>
      <DaemonClientContext.Provider value={daemon}>
        <FileWatchPortContext.Provider value={fileWatch}>
          <View class="flex-1 flex-row bg-background">
            <View class="w-[300px] gap-4 border-r border-border p-5">
              <Text class="text-base font-medium text-foreground">Assistant file links</Text>
              <Text class="text-sm text-muted-foreground">{ready() ? "Connected to two test Hosts" : problem() || "Connecting"}</Text>
              <Button variant="outline" disabled={!ready()} onPress={() => peerSelected.update((value) => !value)}>
                {peerSelected() ? "Peer Host" : "Primary Host"}
              </Button>
              <If when={ready()}>
                <Each of={links} key={(link) => link.label}>
                  {(link) => (
                    <MessageTurnRow
                      agentId={`${primaryServerId}/file-links`}
                      row={{ id: link().label, turnId: "files", kind: "item", item: {
                        id: link().label, turnId: "files", kind: "assistant_message", createdAt: 1,
                        markdown: `[${link().label}](${link().path})`, streaming: false,
                      } }}
                      onOpenTarget={open}
                    />
                  )}
                </Each>
              </If>
            </View>
            <View class="min-w-0 flex-1 flex-col">
              <Each of={opened()} key={(file) => file.id}>
                {(file) => <FileEditor workspaceId={file().workspaceId} path={file().path} lineStart={file().lineStart} lineEnd={file().lineEnd} />}
              </Each>
            </View>
          </View>
        </FileWatchPortContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <Window id="main">{() => <FileLinksFixture />}</Window>);
