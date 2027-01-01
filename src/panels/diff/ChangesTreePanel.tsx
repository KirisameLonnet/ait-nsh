// Explorer list of changed files; a press opens the working diff at that file.
import { computed, signal, Text, token, View } from "nsh";

import { desktopLine } from "@/theme";
import { AitStoreContext, DaemonClientContext, type PanelRegistration, type PanelRenderContext } from "@/contracts";
import { bumpDiffRevision, errorMessage, isReadOnly, RefreshIcon, ToolAction } from "@/panels/files";
import { Spinner } from "@/ui";

import { ChangedFilesTree } from "./ChangedFilesTree";
import { CommitsSection } from "./CommitsSection";
import { DiffModePicker } from "./DiffPanel";
import { confirmDiscard } from "./DiffSurface";
import { GitActionsMenu } from "./GitActionsMenu";
import { BaseBranchDialog, SwitchBranchDialog } from "./GitDialogs";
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
  const switchOpen = signal(false);
  const baseOpen = signal(false);

  const may = (method: string) => !isReadOnly(store, props.ctx.workspaceId, method);
  const discardable = () => mode() === "uncommitted" && may("checkout.discard_changes.request");

  const discard = async (paths: readonly string[], label: string) => {
    failure.set("");
    try {
      if (!(await confirmDiscard(paths, label))) return;
      await daemon.discardChanges(workspaceId(), paths);
      bumpDiffRevision(workspaceId());
    } catch (error) {
      failure.set(errorMessage(error));
    }
  };

  const refresh = async () => {
    if (refreshing()) return;
    failure.set("");
    refreshing.set(true);
    try {
      if (git) await git.refresh(workspaceId());
      bumpDiffRevision(workspaceId());
      await data.refetch();
    } catch (error) {
      failure.set(formatGitError(error));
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
          <View class={`flex-row items-center gap-1.5 ${desktopLine("border-b border-border")} px-2.5 pb-1.5`}>
            <View
              role="button"
              accessibilityLabel="Switch branch"
              onPress={() => {
                if (may("checkout.branch.switch.request")) switchOpen.set(true);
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
                onPress={() => baseOpen.set(true)}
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
        <Text class="px-3 py-1 text-xs text-destructive">{failure() || errorMessage(data.error())}</Text>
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
              open={switchOpen()}
              onOpenChange={(open) => switchOpen.set(open)}
              workspaceId={workspaceId()}
              currentBranch={workspace()?.branch}
              isDirty={workspace()?.diffStats?.isDirty === true}
              git={gitPort()}
            />
            <BaseBranchDialog
              open={baseOpen()}
              onOpenChange={(open) => baseOpen.set(open)}
              workspaceId={workspaceId()}
              currentBase={workspace()?.baseBranch}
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
  allowedZones: ["right"],
  singleton: true,
  closable: false,
  compactSheet: { openAsTab: false },
  title: () => "Changes",
  render: (ctx) => <ChangesTreePanel ctx={ctx} />,
};
