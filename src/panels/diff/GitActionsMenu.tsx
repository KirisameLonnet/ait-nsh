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

interface PromptTarget {
  readonly action: GitActionKind;
  readonly serverId: string;
  readonly workspaceId: string;
}

interface SwitchDialogTarget {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly currentBranch?: string;
  readonly isDirty: boolean;
}

interface BaseDialogTarget {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly currentBase?: string;
}

interface RenameDialogTarget {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly currentBranch?: string;
}

interface StashDialogTarget {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly currentBranch?: string;
}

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

  // Each dialog pins serverId + workspaceId when opened so workspace switches never redirect writes
  // or discard user-typed commit/branch text.
  const prompting = signal<PromptTarget | null>(null);
  const text = signal("");
  const switchTarget = signal<SwitchDialogTarget | null>(null);
  const baseTarget = signal<BaseDialogTarget | null>(null);
  const renameTarget = signal<RenameDialogTarget | null>(null);
  const stashTarget = signal<StashDialogTarget | null>(null);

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
    const ws = workspace();
    if (!ws || !model().hostOnline || isGitWorkspaceLocked(ws.id)) return;
    if (GIT_ACTION_PROMPTS[action]) {
      text.set("");
      prompting.set({ action, serverId: ws.serverId, workspaceId: ws.id });
    } else if (action === "merge_pr") {
      const method = mergeMethod ?? selectedMergeMethod(ws.id);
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
    const target = prompting();
    const prompt = target && GIT_ACTION_PROMPTS[target.action];
    const value = text().trim();
    if (!target || !prompt || !value || isGitWorkspaceLocked(target.workspaceId)) return;
    prompting.set(null);
    void executeGitActionOnce({
      daemon,
      serverId: target.serverId,
      workspaceId: target.workspaceId,
      action: target.action,
      params: { [prompt.param]: value },
    });
  };

  const checkStatus = () =>
    checkGitWorkspaceStatus({
      workspaceId: workspaceId(),
      serverId: workspace()?.serverId,
      git,
    });

  const renderDialogs = () => (
    <>
      <Dialog open={prompting() !== null} onOpenChange={(open) => !open && prompting.set(null)}>
        <DialogContent width={440}>
          <DialogHeader>
            <DialogTitle>{GIT_ACTION_LABELS[prompting()?.action ?? "commit"]}</DialogTitle>
          </DialogHeader>
          <Input
            value={text()}
            onValueChange={(value) => text.set(value)}
            onSubmit={submit}
            placeholder={GIT_ACTION_PROMPTS[prompting()?.action ?? "commit"]?.placeholder}
            accessibilityLabel={GIT_ACTION_PROMPTS[prompting()?.action ?? "commit"]?.placeholder}
          />
          <DialogFooter>
            <Button size="sm" variant="ghost" onPress={() => prompting.set(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={
                !text().trim() ||
                (prompting() != null && isGitWorkspaceLocked(prompting()!.workspaceId))
              }
              onPress={submit}
            >
              {GIT_ACTION_LABELS[prompting()?.action ?? "commit"]}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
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
            <RenameBranchDialog
              open={renameTarget() !== null}
              onOpenChange={(open) => {
                if (!open) renameTarget.set(null);
              }}
              workspaceId={renameTarget()?.workspaceId ?? workspaceId()}
              serverId={renameTarget()?.serverId ?? workspace()?.serverId}
              currentBranch={renameTarget()?.currentBranch}
              git={gitPort()}
            />
            <StashDialog
              open={stashTarget() !== null}
              onOpenChange={(open) => {
                if (!open) stashTarget.set(null);
              }}
              workspaceId={stashTarget()?.workspaceId ?? workspaceId()}
              serverId={stashTarget()?.serverId ?? workspace()?.serverId}
              currentBranch={stashTarget()?.currentBranch}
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
    openSwitchBranch: () => {
      const ws = workspace();
      if (!ws || isGitWorkspaceLocked(ws.id)) return;
      switchTarget.set({
        serverId: ws.serverId,
        workspaceId: ws.id,
        currentBranch: ws.branch,
        isDirty: ws.diffStats?.isDirty === true,
      });
    },
    openBaseBranch: () => {
      const ws = workspace();
      if (!ws || isGitWorkspaceLocked(ws.id)) return;
      baseTarget.set({
        serverId: ws.serverId,
        workspaceId: ws.id,
        currentBase: ws.baseBranch,
      });
    },
    openRenameBranch: () => {
      const ws = workspace();
      if (!ws || isGitWorkspaceLocked(ws.id)) return;
      renameTarget.set({
        serverId: ws.serverId,
        workspaceId: ws.id,
        currentBranch: ws.branch,
      });
    },
    openStash: () => {
      const ws = workspace();
      if (!ws || isGitWorkspaceLocked(ws.id)) return;
      stashTarget.set({
        serverId: ws.serverId,
        workspaceId: ws.id,
        currentBranch: ws.branch,
      });
    },
    runMergeFromBase() {
      const ws = workspace();
      if (!git || !ws || isGitWorkspaceLocked(ws.id)) return;
      void confirmMergeFromBase(git, ws.id, ws.baseBranch, ws.serverId);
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
