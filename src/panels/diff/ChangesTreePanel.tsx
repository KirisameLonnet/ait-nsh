// Explorer list of changed files; a press opens the working diff at that file.
import { computed, signal, Text, token, View } from "nsh";

import { AitStoreContext, DaemonClientContext, type PanelRegistration, type PanelRenderContext } from "@/contracts";
import { notify } from "@/notifications";
import { bumpDiffRevision, errorMessage, formatPanelError, isReadOnly, RefreshIcon, ToolAction } from "@/panels/files";
import { Spinner, tooltipBubble } from "@/ui";

import { ChangedFilesTree } from "./ChangedFilesTree";
import { CommitsSection } from "./CommitsSection";
import { DiffModePicker } from "./DiffPanel";
import { confirmDiscard } from "./DiffSurface";
import { GitActionsMenu } from "./GitActionsMenu";
import { BaseBranchDialog, SwitchBranchDialog } from "./GitDialogs";
import { isGitWorkspaceLocked } from "./git-actions-model";
import { formatGitError, useGitPort } from "./git-port";
import { createDiffResource } from "./resource";
import { diffPrefs, requestDiffFocus } from "./state";

export function ChangesTreePanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const git = useGitPort();
  const workspaceId = () => props.ctx.workspaceId;
  const workspace = computed(() => store.workspaces().find((item) => item.id === workspaceId()));
  const mode = () => diffPrefs(workspaceId()).mode;
  const data = createDiffResource(workspaceId, mode, () => daemon.getDiff(workspaceId(), mode()));
  const files = computed(() => data()?.files ?? []);
  const failure = signal("");
  const refreshing = signal(false);
  const switchTarget = signal<{
    readonly serverId: string;
    readonly workspaceId: string;
    readonly currentBranch?: string;
    readonly isDirty: boolean;
  } | null>(null);
  const baseTarget = signal<{
    readonly serverId: string;
    readonly workspaceId: string;
    readonly currentBase?: string;
  } | null>(null);

  const may = (method: string) => !isReadOnly(store, props.ctx.workspaceId, method);
  const discardable = () => mode() === "uncommitted" && may("checkout.discard_changes.request");

  const discard = async (paths: readonly string[], label: string) => {
    const wsId = workspaceId();
    failure.set("");
    try {
      if (!(await confirmDiscard(paths, label))) return;
      await daemon.discardChanges(wsId, paths);
      bumpDiffRevision(wsId);
    } catch (error) {
      const msg = errorMessage(error);
      failure.set(msg);
      notify({
        id: `git-discard:${wsId}`,
        source: "git",
        level: "error",
        title: "Discard changes failed",
        body: msg,
        scope: { serverId: props.ctx.serverId, workspaceId: wsId, workspaceName: workspace()?.title },
      });
    }
  };

  const refresh = async () => {
    if (refreshing()) return;
    const wsId = workspaceId();
    failure.set("");
    refreshing.set(true);
    try {
      if (git) await git.refresh(wsId);
      bumpDiffRevision(wsId);
      await data.refetch();
    } catch (error) {
      const msg = formatGitError(error);
      failure.set(msg);
      notify({
        id: `git-refresh:${wsId}`,
        source: "git",
        level: "error",
        title: "Git refresh failed",
        body: msg,
        scope: { serverId: props.ctx.serverId, workspaceId: wsId, workspaceName: workspace()?.title },
      });
    } finally {
      refreshing.set(false);
    }
  };

  return (
    <View class="min-h-0 flex-1 flex-col bg-background">
      <View class="min-h-11 flex-row items-center gap-1 px-2.5 py-1.5">
        <DiffModePicker workspaceId={workspaceId()} />
        <View class="flex-1" />
        <ToolAction icon={RefreshIcon} label="Reload changes" onPress={() => void refresh()} />
        <GitActionsMenu workspaceId={workspaceId()} />
      </View>
      <If when={git && workspace()?.branch ? git : null}>
        {() => (
          <View class="flex-row items-center gap-1.5 px-2.5 pb-2.5">
            <View
              role="button"
              accessibilityLabel="Switch branch"
              onPress={() => {
                const ws = workspace();
                if (ws && may("checkout.branch.switch.request") && !isGitWorkspaceLocked(ws.id)) {
                  switchTarget.set({
                    serverId: ws.serverId,
                    workspaceId: ws.id,
                    currentBranch: ws.branch,
                    isDirty: ws.diffStats?.isDirty === true,
                  });
                }
              }}
              class="min-w-0 flex-1 rounded-md px-2 py-1 active:bg-muted"
            >
              <Text class="truncate font-mono text-xs text-foreground">
                {workspace()?.branch}
              </Text>
            </View>
            <If when={may("checkout.set_base.request")}>
              <View
                role="button"
                accessibilityLabel="Base branch"
                onPress={() => {
                  const ws = workspace();
                  if (ws && !isGitWorkspaceLocked(ws.id)) {
                    baseTarget.set({
                      serverId: ws.serverId,
                      workspaceId: ws.id,
                      currentBase: ws.baseBranch,
                    });
                  }
                }}
                class="rounded-md px-2 py-1 active:bg-muted"
              >
                <Text class="truncate font-mono text-xs text-muted-foreground">
                  {`→ ${workspace()?.baseBranch ?? "base"}`}
                </Text>
              </View>
            </If>
          </View>
        )}
      </If>
      <If when={failure() || data.error()}>
        {() => {
          const err = () => formatPanelError(failure() || data.error());
          return (
            <View
              tooltip={err().detail ? tooltipBubble(err().detail!) : undefined}
              class="flex-row items-center gap-1.5 px-3 py-1"
            >
              <If when={err().isConnectionIssue}>
                <Spinner diameter={10} tint={token("muted-foreground")} />
              </If>
              <Text
                class={`min-w-0 flex-1 truncate text-xs ${
                  err().isConnectionIssue ? "text-muted-foreground" : "text-destructive"
                }`}
              >
                {err().summary}
              </Text>
            </View>
          );
        }}
      </If>
      <If
        when={files().length > 0}
        else={
          <View class="flex-1 items-center justify-center p-6">
            <If when={data.loading()} else={<Text class="text-sm text-muted-foreground">No changes</Text>}>
              <Spinner tint={token("muted-foreground")} />
            </If>
          </View>
        }
      >
        <ChangedFilesTree
          files={files()}
          onOpen={(path) => {
            requestDiffFocus(workspaceId(), path);
            props.ctx.openTarget({ kind: "working_diff" });
          }}
          onDiscard={discardable() ? (paths, label) => void discard(paths, label) : undefined}
        />
      </If>
      <CommitsSection
        workspaceId={workspaceId()}
        onCommitPress={(sha) => props.ctx.openTarget({ kind: "commit_diff", sha })}
      />
      <If when={git}>
        {(gitPort) => (
          <>
            <SwitchBranchDialog
              open={switchTarget() !== null}
              onOpenChange={(open) => {
                if (!open) switchTarget.set(null);
              }}
              workspaceId={switchTarget()?.workspaceId ?? workspaceId()}
              serverId={switchTarget()?.serverId ?? workspace()?.serverId}
              currentBranch={switchTarget()?.currentBranch}
              isDirty={switchTarget()?.isDirty === true}
              git={gitPort()}
            />
            <BaseBranchDialog
              open={baseTarget() !== null}
              onOpenChange={(open) => {
                if (!open) baseTarget.set(null);
              }}
              workspaceId={baseTarget()?.workspaceId ?? workspaceId()}
              serverId={baseTarget()?.serverId ?? workspace()?.serverId}
              currentBase={baseTarget()?.currentBase}
              git={gitPort()}
            />
          </>
        )}
      </If>
    </View>
  );
}

export const changesTreePanelRegistration: PanelRegistration<"changes_tree"> = {
  kind: "changes_tree",
  allowedZones: ["right", "center", "bottom"],
  defaultZone: "right",
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: false },
  title: () => "Changes",
  render: (ctx) => <ChangesTreePanel ctx={ctx} />,
};
