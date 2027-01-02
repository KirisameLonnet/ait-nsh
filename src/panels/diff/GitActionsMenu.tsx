import { computed, openUrl, signal, Text, View } from "nsh";

import { AitStoreContext, DaemonClientContext, type GitActionKind } from "@/contracts";
import { BranchIcon, isReadOnly } from "@/panels/files";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  tooltipBubble,
} from "@/ui";

import {
  autoMergeLabel,
  checkGitWorkspaceStatus,
  executeGitActionOnce,
  GIT_ACTION_LABELS,
  GIT_ACTION_PROMPTS,
  type GitPrimaryDecision,
  gitWorkspaceUnknownOutcome,
  isGitWorkspaceBusy,
  isGitWorkspaceLocked,
  MERGE_METHODS,
  type MergeMethod,
  mergePrLabel,
  selectedMergeMethod,
  workspaceGitActionsModel,
} from "./git-actions-model";
import {
  BaseBranchDialog,
  confirmMergeFromBase,
  RenameBranchDialog,
  StashDialog,
  SwitchBranchDialog,
} from "./GitDialogs";
import { useGitPort } from "./git-port";

export interface GitActionController {
  readonly model: () => ReturnType<typeof workspaceGitActionsModel>;
  readonly workspace: () => ReturnType<ReturnType<typeof AitStoreContext>["workspaces"]>[number] | undefined;
  readonly git: ReturnType<typeof useGitPort>;
  readonly busy: () => boolean;
  readonly locked: () => boolean;
  readonly unknownOutcome: () => ReturnType<typeof gitWorkspaceUnknownOutcome>;
  readonly may: (method: string) => boolean;
  start(action: GitActionKind, mergeMethod?: MergeMethod): void;
  runPrimary(primary: GitPrimaryDecision): void;
  runMergePr(method: MergeMethod): void;
  runAutoMerge(enabled: boolean, method?: MergeMethod): void;
  checkStatus(): Promise<boolean>;
  openSwitchBranch(): void;
  openBaseBranch(): void;
  openRenameBranch(): void;
  openStash(): void;
  runMergeFromBase(): void;
  renderDialogs(): JSX.Element;
}

import type { JSX } from "nsh";

/**
 * Shared controller & dialog host for Git actions on a workspace.
 * Consumed by both Changes panel's `GitActionsMenu` and the desktop `StatusBar` Git card so
 * primary calculation, write-once locking, unknown-outcome checks, and confirmations never diverge.
 */
export function createGitActionController(workspaceId: () => string): GitActionController {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const git = useGitPort();

  const workspace = computed(() => store.workspaces().find((item) => item.id === workspaceId()));
  const model = computed(() => workspaceGitActionsModel(store, workspaceId()));
  const busy = () => isGitWorkspaceBusy(workspaceId());
  const unknownOutcome = () => gitWorkspaceUnknownOutcome(workspaceId());
  const locked = () => isGitWorkspaceLocked(workspaceId());

  const prompting = signal<GitActionKind | null>(null);
  const text = signal("");
  const switchOpen = signal(false);
  const baseOpen = signal(false);
  const renameOpen = signal(false);
  const stashOpen = signal(false);

  const may = (method: string) => model().hostOnline && !isReadOnly(store, workspaceId(), method);

  const execute = async (
    action: GitActionKind,
    params?: Record<string, unknown>,
    label?: string,
  ) => {
    const ws = workspace();
    if (!ws || !model().hostOnline) return;
    await executeGitActionOnce({
      daemon,
      serverId: ws.serverId,
      workspaceId: ws.id,
      action,
      params,
      label,
    });
  };

  const start = (action: GitActionKind, mergeMethod?: MergeMethod) => {
    if (locked()) return;
    if (GIT_ACTION_PROMPTS[action]) {
      text.set("");
      prompting.set(action);
    } else if (action === "merge_pr") {
      const method = mergeMethod ?? selectedMergeMethod(workspaceId());
      void execute(action, { mergeMethod: method }, mergePrLabel(method));
    } else {
      void execute(action);
    }
  };

  const runPrimary = (primary: GitPrimaryDecision) => {
    if (primary.kind !== "action") return;
    if (primary.action === "open_pr") {
      if (primary.url) void openUrl(primary.url);
      return;
    }
    start(primary.action, primary.mergeMethod);
  };

  const submit = () => {
    const action = prompting();
    const prompt = action && GIT_ACTION_PROMPTS[action];
    const value = text().trim();
    if (!action || !prompt || !value) return;
    prompting.set(null);
    void execute(action, { [prompt.param]: value });
  };

  const checkStatus = () => checkGitWorkspaceStatus({ workspaceId: workspaceId(), git });

  const renderDialogs = () => (
    <>
      <Dialog open={prompting() !== null} onOpenChange={(open) => !open && prompting.set(null)}>
        <DialogContent width={440}>
          <DialogHeader>
            <DialogTitle>{GIT_ACTION_LABELS[prompting() ?? "commit"]}</DialogTitle>
          </DialogHeader>
          <Input
            value={text()}
            onValueChange={(value) => text.set(value)}
            onSubmit={submit}
            placeholder={GIT_ACTION_PROMPTS[prompting() ?? "commit"]?.placeholder}
            accessibilityLabel={GIT_ACTION_PROMPTS[prompting() ?? "commit"]?.placeholder}
          />
          <DialogFooter>
            <Button size="sm" variant="ghost" onPress={() => prompting.set(null)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!text().trim() || locked()} onPress={submit}>
              {GIT_ACTION_LABELS[prompting() ?? "commit"]}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
            <RenameBranchDialog
              open={renameOpen()}
              onOpenChange={(open) => renameOpen.set(open)}
              workspaceId={workspaceId()}
              currentBranch={workspace()?.branch}
              git={gitPort()}
            />
            <StashDialog
              open={stashOpen()}
              onOpenChange={(open) => stashOpen.set(open)}
              workspaceId={workspaceId()}
              currentBranch={workspace()?.branch}
              git={gitPort()}
            />
          </>
        )}
      </If>
    </>
  );

  return {
    model,
    workspace,
    git,
    busy,
    locked,
    unknownOutcome,
    may,
    start,
    runPrimary,
    runMergePr(method) {
      void execute("merge_pr", { mergeMethod: method }, mergePrLabel(method));
    },
    runAutoMerge(enabled, method) {
      if (enabled && method) {
        void execute("auto_merge_pr", { enabled: true, mergeMethod: method }, autoMergeLabel(method));
      } else {
        void execute("auto_merge_pr", { enabled: false }, "Disable auto-merge");
      }
    },
    checkStatus,
    openSwitchBranch: () => switchOpen.set(true),
    openBaseBranch: () => baseOpen.set(true),
    openRenameBranch: () => renameOpen.set(true),
    openStash: () => stashOpen.set(true),
    runMergeFromBase() {
      if (!git || locked()) return;
      void confirmMergeFromBase(git, workspaceId(), workspace()?.baseBranch);
    },
    renderDialogs,
  };
}

export function GitActionsMenu(props: { workspaceId: string }) {
  const ctrl = createGitActionController(() => props.workspaceId);

  const primaryWriteAction = computed<GitActionKind | null>(() => {
    const p = ctrl.model().primary;
    if (!p || p.kind !== "action" || p.action === "open_pr" || p.action === "merge_pr") return null;
    return p.action;
  });

  return (
    <If when={ctrl.model().isGit && ctrl.model().canWriteAny}>
      <View class="flex-row items-center">
        <Menu>
          <MenuTrigger
            size="sm"
            variant="ghost"
            icon={BranchIcon}
            disabled={ctrl.busy()}
            accessibilityLabel="Git actions"
            tooltip={tooltipBubble("Git actions")}
          />
          <MenuContent>
            <If when={ctrl.unknownOutcome()}>
              {(unknown) => (
                <>
                  <View class="max-w-[260px] gap-1 px-2.5 py-1.5">
                    <Text class="text-xs text-warning">{unknown().message}</Text>
                  </View>
                  <MenuItem onSelect={() => void ctrl.checkStatus()}>Check status</MenuItem>
                  <MenuSeparator />
                </>
              )}
            </If>
            <If when={primaryWriteAction()}>
              {(action) => (
                <>
                  <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.start(action())}>
                    {GIT_ACTION_LABELS[action()]}
                  </MenuItem>
                  <MenuSeparator />
                </>
              )}
            </If>
            <Each of={ctrl.model().secondary} key={(action) => action}>
              {(action) => (
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.start(action())}>
                  {GIT_ACTION_LABELS[action()]}
                </MenuItem>
              )}
            </Each>
            <If when={ctrl.git}>
              <MenuSeparator />
              <If when={ctrl.may("checkout.branch.switch.request")}>
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.openSwitchBranch()}>
                  Switch branch…
                </MenuItem>
              </If>
              <If when={ctrl.may("checkout.set_base.request")}>
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.openBaseBranch()}>
                  Base branch…
                </MenuItem>
              </If>
              <If when={ctrl.may("checkout.rename_branch.request")}>
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.openRenameBranch()}>
                  Rename branch…
                </MenuItem>
              </If>
              <If when={ctrl.may("checkout.stash.save.request")}>
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.openStash()}>
                  Stashes…
                </MenuItem>
              </If>
              <If when={ctrl.may("checkout.merge_from_base.request")}>
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.runMergeFromBase()}>
                  Merge from base
                </MenuItem>
              </If>
              <MenuItem disabled={ctrl.busy()} onSelect={() => void ctrl.checkStatus()}>
                Refresh status
              </MenuItem>
            </If>
            <If when={ctrl.model().hasOpenPr}>
              <MenuSeparator />
              <If when={ctrl.model().canMergePr}>
                <Each of={MERGE_METHODS} key={(method) => `merge-${method}`}>
                  {(method) => (
                    <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.runMergePr(method())}>
                      {mergePrLabel(method())}
                    </MenuItem>
                  )}
                </Each>
              </If>
              <If when={ctrl.model().canAutoMerge}>
                <MenuSeparator />
                <Each of={MERGE_METHODS} key={(method) => `auto-${method}`}>
                  {(method) => (
                    <MenuItem
                      disabled={ctrl.locked()}
                      onSelect={() => ctrl.runAutoMerge(true, method())}
                    >
                      {autoMergeLabel(method())}
                    </MenuItem>
                  )}
                </Each>
                <MenuItem disabled={ctrl.locked()} onSelect={() => ctrl.runAutoMerge(false)}>
                  Disable auto-merge
                </MenuItem>
              </If>
            </If>
            <If when={ctrl.model().canReset}>
              <MenuSeparator />
              <MenuItem
                destructive
                disabled={ctrl.locked()}
                onSelect={() => ctrl.start("reset_workspace")}
              >
                {GIT_ACTION_LABELS.reset_workspace}
              </MenuItem>
            </If>
          </MenuContent>
        </Menu>
        {ctrl.renderDialogs()}
      </View>
    </If>
  );
}
