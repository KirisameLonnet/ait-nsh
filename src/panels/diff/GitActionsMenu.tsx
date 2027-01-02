import { computed, signal, View } from "nsh";
import { AlertDialog } from "nsh/base";

import { AitStoreContext, DaemonClientContext, type GitActionKind } from "@/contracts";
import { BranchIcon, bumpDiffRevision, errorMessage, isReadOnly } from "@/panels/files";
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
  BaseBranchDialog,
  confirmMergeFromBase,
  RenameBranchDialog,
  StashDialog,
  SwitchBranchDialog,
} from "./GitDialogs";
import { formatGitError, useGitPort } from "./git-port";


const MERGE_METHODS = ["squash", "merge", "rebase"] as const;
type MergeMethod = (typeof MERGE_METHODS)[number];

const LABELS: Record<GitActionKind, string> = {
  commit: "Commit",
  pull: "Pull",
  push: "Push",
  rebase: "Rebase",
  create_pr: "Create PR",
  merge_pr: "Merge PR",
  auto_merge_pr: "Auto merge",
  merge_branch: "Merge branch",
  reset_workspace: "Reset workspace",
};

/** The method each action writes with. */
const METHODS: Record<GitActionKind, string> = {
  commit: "checkout.commit.request",
  pull: "checkout.pull.request",
  push: "checkout.push.request",
  rebase: "checkout.rebase.request",
  create_pr: "checkout.pr.create.request",
  merge_pr: "checkout.pr.merge.request",
  auto_merge_pr: "checkout.forge.set_auto_merge.request",
  merge_branch: "checkout.merge.request",
  reset_workspace: "checkout.reset_workspace.request",
};

function mergePrLabel(method: MergeMethod): string {
  return `Merge PR (${method})`;
}

function autoMergeLabel(method: MergeMethod): string {
  return `Auto merge (${method})`;
}

/** Actions that rewrite or publish shared history ask first. */
const CONFIRM: Partial<Record<GitActionKind, string>> = {
  rebase: "Commits on this branch will be replayed on top of the base branch.",
  merge_pr: "The pull request will be merged into its base branch.",
  merge_branch: "This branch will be merged into the base branch.",
  auto_merge_pr: "The pull request will merge once its checks pass, at once if they already have.",
  reset_workspace: "All uncommitted changes in this workspace will be lost. This cannot be undone.",
};

/** Actions that need a line of text before they run. */
const PROMPTS: Partial<Record<GitActionKind, { param: "message" | "title"; placeholder: string }>> = {
  commit: { param: "message", placeholder: "Commit message" },
  create_pr: { param: "title", placeholder: "Pull request title" },
};

async function runGitActionWithConfirm(
  action: GitActionKind,
  label: string,
  run: () => Promise<void>,
): Promise<void> {
  const warning = CONFIRM[action];
  if (warning) {
    const answer = await AlertDialog.show({
      title: `${label}?`,
      description: warning,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "run", label, role: action === "reset_workspace" ? "destructive" : undefined },
      ],
    });
    if (answer.action !== "run") return;
  }
  try {
    await run();
  } catch (error) {
    await AlertDialog.show({
      title: `${label} failed`,
      description: errorMessage(error),
      actions: [{ id: "ok", label: "OK" }],
    });
  }
}

// Per workspace and shared, since several panels show this menu.
const busySig = signal<Readonly<Record<string, boolean>>>({});

export function GitActionsMenu(props: { workspaceId: string }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const git = useGitPort();
  const workspace = computed(() => store.workspaces().find((item) => item.id === props.workspaceId));
  const busy = () => busySig()[props.workspaceId] === true;
  const setBusy = (value: boolean) => busySig.update((map) => ({ ...map, [props.workspaceId]: value }));
  const prompting = signal<GitActionKind | null>(null);
  const text = signal("");
  const switchOpen = signal(false);
  const baseOpen = signal(false);
  const renameOpen = signal(false);
  const stashOpen = signal(false);

  const hasOpenPr = () => {
    const state = workspace()?.pr?.state;
    return state === "open" || state === "draft";
  };
  const primary = (): GitActionKind => {
    const stats = workspace()?.diffStats;
    if (stats?.isDirty) return "commit";
    if (stats && stats.behindOrigin > 0) return "pull";
    if (stats && stats.aheadOfOrigin > 0) return "push";
    return hasOpenPr() ? "merge_pr" : "create_pr";
  };

  /** Every other action that applies now, in a stable order. */
  const secondary = (): readonly GitActionKind[] => {
    const pr: readonly GitActionKind[] = hasOpenPr() ? [] : ["create_pr"];
    const all: readonly GitActionKind[] = ["commit", "pull", "push", "rebase", ...pr, "merge_branch"];
    return all.filter((action) => action !== primary());
  };

  const execute = async (
    action: GitActionKind,
    params?: Record<string, unknown>,
    label?: string,
  ) => {
    if (busy()) return;
    setBusy(true);
    try {
      await runGitActionWithConfirm(action, label ?? LABELS[action], async () => {
        await daemon.runGitAction(props.workspaceId, action, params);
        bumpDiffRevision(props.workspaceId);
      });
    } finally {
      setBusy(false);
    }
  };

  const start = (action: GitActionKind) => {
    if (PROMPTS[action]) {
      text.set("");
      prompting.set(action);
    } else if (action === "merge_pr") {
      void execute(action, { mergeMethod: "squash" }, mergePrLabel("squash"));
    } else {
      void execute(action);
    }
  };

  const submit = () => {
    const action = prompting();
    const prompt = action && PROMPTS[action];
    const value = text().trim();
    if (!action || !prompt || !value) return;
    prompting.set(null);
    void execute(action, { [prompt.param]: value });
  };

  const may = (method: string) => !isReadOnly(store, props.workspaceId, method);
  const Item = (own: { action: GitActionKind; destructive?: boolean }) => (
    <If when={may(METHODS[own.action])}>
      <MenuItem destructive={own.destructive} onSelect={() => start(own.action)}>
        {LABELS[own.action]}
      </MenuItem>
    </If>
  );

  return (
    <If when={workspace() && Object.values(METHODS).some(may)}>
      <View class="flex-row items-center">
        <Menu>
          <MenuTrigger
            size="sm"
            variant="ghost"
            icon={BranchIcon}
            disabled={busy()}
            accessibilityLabel="Git actions"
            tooltip={tooltipBubble("Git actions")}
          />
          <MenuContent>
            <If when={primary() !== "merge_pr"}>
              <Item action={primary()} />
              <MenuSeparator />
            </If>
            <Each of={secondary()} key={(action) => action}>
              {(action) => <Item action={action()} />}
            </Each>
            <If when={git}>
              {(gitPort) => (
                <>
                  <MenuSeparator />
                  <If when={may("checkout.branch.switch.request")}>
                    <MenuItem onSelect={() => switchOpen.set(true)}>Switch branch…</MenuItem>
                  </If>
                  <If when={may("checkout.set_base.request")}>
                    <MenuItem onSelect={() => baseOpen.set(true)}>Base branch…</MenuItem>
                  </If>
                  <If when={may("checkout.rename_branch.request")}>
                    <MenuItem onSelect={() => renameOpen.set(true)}>Rename branch…</MenuItem>
                  </If>
                  <If when={may("checkout.stash.save.request")}>
                    <MenuItem onSelect={() => stashOpen.set(true)}>Stashes…</MenuItem>
                  </If>
                  <If when={may("checkout.merge_from_base.request")}>
                    <MenuItem
                      onSelect={() => {
                        void confirmMergeFromBase(
                          gitPort(),
                          props.workspaceId,
                          workspace()?.baseBranch,
                        );
                      }}
                    >
                      Merge from base
                    </MenuItem>
                  </If>
                  <MenuItem
                    onSelect={() => {
                      void (async () => {
                        setBusy(true);
                        try {
                          await gitPort().refresh(props.workspaceId);
                          bumpDiffRevision(props.workspaceId);
                        } catch (error) {
                          await AlertDialog.show({
                            title: "Refresh failed",
                            description: formatGitError(error),
                            actions: [{ id: "ok", label: "OK" }],
                          });
                        } finally {
                          setBusy(false);
                        }
                      })();
                    }}
                  >
                    Refresh status
                  </MenuItem>
                </>
              )}
            </If>
            <If when={hasOpenPr()}>
              <MenuSeparator />
              <If when={may(METHODS.merge_pr)}>
                <Each of={MERGE_METHODS} key={(method) => `merge-${method}`}>
                  {(method) => (
                    <MenuItem
                      onSelect={() =>
                        void execute("merge_pr", { mergeMethod: method() }, mergePrLabel(method()))
                      }
                    >
                      {mergePrLabel(method())}
                    </MenuItem>
                  )}
                </Each>
              </If>
              <MenuSeparator />
              <If when={may(METHODS.auto_merge_pr)}>
                <Each of={MERGE_METHODS} key={(method) => `auto-${method}`}>
                  {(method) => (
                    <MenuItem
                      onSelect={() =>
                        void execute(
                          "auto_merge_pr",
                          { enabled: true, mergeMethod: method() },
                          autoMergeLabel(method()),
                        )
                      }
                    >
                      {autoMergeLabel(method())}
                    </MenuItem>
                  )}
                </Each>
              </If>
              <MenuItem
                onSelect={() =>
                  void execute("auto_merge_pr", { enabled: false }, "Disable auto-merge")
                }
              >
                Disable auto-merge
              </MenuItem>
            </If>
            <MenuSeparator />
            <Item action="reset_workspace" destructive />
          </MenuContent>
        </Menu>
        <Dialog open={prompting() !== null} onOpenChange={(open) => !open && prompting.set(null)}>
          <DialogContent width={440}>
            <DialogHeader>
              <DialogTitle>{LABELS[prompting() ?? "commit"]}</DialogTitle>
            </DialogHeader>
            <Input
              value={text()}
              onValueChange={(value) => text.set(value)}
              onSubmit={submit}
              placeholder={PROMPTS[prompting() ?? "commit"]?.placeholder}
              accessibilityLabel={PROMPTS[prompting() ?? "commit"]?.placeholder}
            />
            <DialogFooter>
              <Button size="sm" variant="ghost" onPress={() => prompting.set(null)}>
                Cancel
              </Button>
              <Button size="sm" disabled={!text().trim()} onPress={submit}>
                {LABELS[prompting() ?? "commit"]}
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
                workspaceId={props.workspaceId}
                currentBranch={workspace()?.branch}
                isDirty={workspace()?.diffStats?.isDirty === true}
                git={gitPort()}
              />
              <BaseBranchDialog
                open={baseOpen()}
                onOpenChange={(open) => baseOpen.set(open)}
                workspaceId={props.workspaceId}
                currentBase={workspace()?.baseBranch}
                git={gitPort()}
              />
              <RenameBranchDialog
                open={renameOpen()}
                onOpenChange={(open) => renameOpen.set(open)}
                workspaceId={props.workspaceId}
                currentBranch={workspace()?.branch}
                git={gitPort()}
              />
              <StashDialog
                open={stashOpen()}
                onOpenChange={(open) => stashOpen.set(open)}
                workspaceId={props.workspaceId}
                currentBranch={workspace()?.branch}
                git={gitPort()}
              />
            </>
          )}
        </If>
      </View>
    </If>
  );
}
