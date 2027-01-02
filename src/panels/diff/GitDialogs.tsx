// Branch switcher, base branch switcher, rename branch, stash manager, and merge-from-base confirm.
// Matches `vendor/ait/apps/mobile/src/components/branch-switcher.tsx`,
// `src/git/base-branch-switcher.tsx`, and `src/i18n/resources/en/branch-switcher.ts`.

import { batch, effect, Scroll, signal, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

import { bumpDiffRevision } from "@/panels/files";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  SearchInput,
  Spinner,
  toast,
} from "@/ui";

import {
  type BranchValidationResult,
  formatGitError,
  type GitPort,
  type StashEntry,
} from "./git-port";

export async function confirmMergeFromBase(
  git: GitPort,
  workspaceId: string,
  baseBranch?: string,
): Promise<void> {
  const target = baseBranch ?? "base";
  const answer = await AlertDialog.show({
    title: `Merge from ${target}?`,
    description: `Merge commits from ${target} into the current branch. Conflicts may need to be resolved manually.`,
    actions: [
      { id: "cancel", label: "Cancel", role: "cancel" },
      { id: "merge", label: "Merge" },
    ],
  });
  if (answer.action !== "merge") return;
  try {
    await git.mergeFromBase(workspaceId, baseBranch);
    bumpDiffRevision(workspaceId);
    toast.success(`Merged from ${target}`);
  } catch (error) {
    await AlertDialog.show({
      title: `Merge from ${target} failed`,
      description: formatGitError(error),
      actions: [{ id: "ok", label: "OK" }],
    });
  }
}

export function SwitchBranchDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly currentBranch?: string;
  readonly isDirty: boolean;
  readonly git: GitPort;
  readonly onSwitched?: () => void;
}) {
  const query = signal("");
  const loading = signal(false);
  const busy = signal(false);
  const branches = signal<readonly string[]>([]);
  const error = signal<string | null>(null);
  const validation = signal<BranchValidationResult | null>(null);

  let reqSeq = 0;
  const load = async (q: string) => {
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const result = await props.git.branchSuggestions(props.workspaceId, q, 50);
      if (seq !== reqSeq) return;
      batch(() => {
        branches.set(result.branches);
        loading.set(false);
      });
    } catch (cause) {
      if (seq !== reqSeq) return;
      batch(() => {
        error.set(formatGitError(cause));
        loading.set(false);
      });
    }
  };

  effect(() => {
    if (!props.open) return;
    const q = query();
    queueMicrotask(() => void load(q));
  });

  const validate = async () => {
    const name = query().trim();
    if (!name) return;
    validation.set(null);
    try {
      validation.set(await props.git.validateBranch(props.workspaceId, name));
    } catch (cause) {
      error.set(formatGitError(cause));
    }
  };

  const performSwitch = async (branch: string) => {
    if (busy() || !branch.trim()) return;
    const target = branch.trim();
    if (props.isDirty) {
      const answer = await AlertDialog.show({
        title: "Uncommitted changes",
        description: "You have uncommitted changes. Stash them before switching branches?",
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "stash", label: "Stash & Switch" },
        ],
      });
      if (answer.action !== "stash") return;
      busy.set(true);
      try {
        await props.git.stashSave(props.workspaceId, props.currentBranch);
      } catch (cause) {
        busy.set(false);
        await AlertDialog.show({
          title: "Failed to stash changes",
          description: formatGitError(cause),
          actions: [{ id: "ok", label: "OK" }],
        });
        return;
      }
    } else {
      const answer = await AlertDialog.show({
        title: `Switch to ${target}?`,
        description: `Switch this workspace from ${props.currentBranch ?? "current branch"} to ${target}.`,
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "switch", label: "Switch" },
        ],
      });
      if (answer.action !== "switch") return;
      busy.set(true);
    }

    try {
      await props.git.switchBranch(props.workspaceId, target);
      bumpDiffRevision(props.workspaceId);
      props.onSwitched?.();
      props.onOpenChange(false);

      // Check for saved stashes tagged with the destination branch.
      try {
        const stashes = await props.git.stashList(props.workspaceId, true);
        const match = stashes.find((s) => s.branch === target);
        if (match) {
          const restore = await AlertDialog.show({
            title: "Restore stashed changes?",
            description:
              "This branch has stashed changes from a previous session. Would you like to restore them?",
            actions: [
              { id: "later", label: "Later", role: "cancel" },
              { id: "restore", label: "Restore" },
            ],
          });
          if (restore.action === "restore") {
            try {
              await props.git.stashPop(props.workspaceId, match.index);
              bumpDiffRevision(props.workspaceId);
              toast.success("Stashed changes restored");
            } catch (popError) {
              await AlertDialog.show({
                title: "Your changes could not be put back. They are still in the stash.",
                description: formatGitError(popError),
                actions: [{ id: "ok", label: "OK" }],
              });
            }
          }
        }
      } catch {
        // Stash check is best-effort after a completed switch.
      }
    } catch (cause) {
      await AlertDialog.show({
        title: "Failed to switch branch",
        description: formatGitError(cause),
        actions: [{ id: "ok", label: "OK" }],
      });
    } finally {
      busy.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!busy()) props.onOpenChange(open);
      }}
    >
      <DialogContent width={460}>
        <DialogHeader>
          <DialogTitle>Switch branch</DialogTitle>
          <DialogDescription>
            {props.currentBranch
              ? `Current branch: ${props.currentBranch}`
              : "Choose a branch to switch to."}
          </DialogDescription>
        </DialogHeader>

        <View class="gap-3">
          <View class="flex-row items-center gap-2">
            <View class="min-w-0 flex-1">
              <SearchInput
                value={query()}
                placeholder="Filter branches..."
                accessibilityLabel="Filter branches"
                onValueChange={(value) => {
                  query.set(value);
                  validation.set(null);
                }}
                onSubmit={() => void validate()}
              />
            </View>
            <Button
              size="sm"
              variant="outline"
              disabled={!query().trim() || busy()}
              onPress={() => void validate()}
            >
              Validate
            </Button>
          </View>

          <If when={validation()}>
            {(v) => (
              <View class="flex-row items-center justify-between gap-2 rounded-md border border-border bg-muted px-3 py-2">
                <Text class="min-w-0 flex-1 text-xs text-foreground">
                  {v().error
                    ? v().error
                    : v().exists
                      ? `Found ${v().isRemote ? "remote" : "local"} ref: ${v().resolvedRef ?? query().trim()}`
                      : `Branch "${query().trim()}" does not exist`}
                </Text>
                <If when={v().exists}>
                  <Button
                    size="sm"
                    disabled={busy()}
                    onPress={() => void performSwitch(query().trim())}
                  >
                    Switch
                  </Button>
                </If>
              </View>
            )}
          </If>

          <If when={error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>

          <If
            when={!loading()}
            else={
              <View class="items-center justify-center py-6">
                <Spinner tint={token("muted-foreground")} />
              </View>
            }
          >
            <If
              when={branches().length > 0}
              else={<Text class="py-4 text-center text-xs text-muted-foreground">No branches found.</Text>}
            >
              <Scroll class="max-h-64">
                <View class="gap-1">
                  <Each of={branches()} key={(b) => b}>
                    {(branch) => (
                      <View
                        role="button"
                        onPress={() => void performSwitch(branch())}
                        class="flex-row items-center justify-between gap-2 rounded-md px-3 py-2 active:bg-muted"
                      >
                        <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                          {branch()}
                        </Text>
                        <If when={branch() === props.currentBranch}>
                          <Badge size="sm" variant="outline">
                            Current
                          </Badge>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
            </If>
          </If>
        </View>

        <DialogFooter>
          <Button variant="ghost" disabled={busy()} onPress={() => props.onOpenChange(false)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BaseBranchDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly currentBase?: string;
  readonly git: GitPort;
  readonly onUpdated?: () => void;
}) {
  const query = signal("");
  const loading = signal(false);
  const busy = signal(false);
  const branches = signal<readonly string[]>([]);
  const error = signal<string | null>(null);

  let reqSeq = 0;
  const load = async (q: string) => {
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const result = await props.git.branchSuggestions(props.workspaceId, q, 30);
      if (seq !== reqSeq) return;
      batch(() => {
        branches.set(result.branches);
        loading.set(false);
      });
    } catch (cause) {
      if (seq !== reqSeq) return;
      batch(() => {
        error.set(formatGitError(cause));
        loading.set(false);
      });
    }
  };

  effect(() => {
    if (!props.open) return;
    const q = query();
    queueMicrotask(() => void load(q));
  });

  const selectBase = async (branch: string) => {
    if (busy()) return;
    busy.set(true);
    try {
      await props.git.setBase(props.workspaceId, branch);
      bumpDiffRevision(props.workspaceId);
      props.onUpdated?.();
      toast.success(`Base branch set to ${branch}`);
      props.onOpenChange(false);
    } catch (cause) {
      await AlertDialog.show({
        title: "Failed to set base branch",
        description: formatGitError(cause),
        actions: [{ id: "ok", label: "OK" }],
      });
    } finally {
      busy.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!busy()) props.onOpenChange(open);
      }}
    >
      <DialogContent width={460}>
        <DialogHeader>
          <DialogTitle>Base branch</DialogTitle>
          <DialogDescription>
            Choose the branch this workspace compares with, merges from, and opens PRs against.
          </DialogDescription>
        </DialogHeader>

        <View class="gap-3">
          <SearchInput
            value={query()}
            placeholder="Filter branches..."
            accessibilityLabel="Filter base branches"
            onValueChange={(value) => query.set(value)}
          />

          <If when={error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>

          <If
            when={!loading()}
            else={
              <View class="items-center justify-center py-6">
                <Spinner tint={token("muted-foreground")} />
              </View>
            }
          >
            <If
              when={branches().length > 0}
              else={<Text class="py-4 text-center text-xs text-muted-foreground">No branches found.</Text>}
            >
              <Scroll class="max-h-64">
                <View class="gap-1">
                  <Each of={branches()} key={(b) => b}>
                    {(branch) => (
                      <View
                        role="button"
                        onPress={() => void selectBase(branch())}
                        class="flex-row items-center justify-between gap-2 rounded-md px-3 py-2 active:bg-muted"
                      >
                        <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                          {branch()}
                        </Text>
                        <If when={branch() === props.currentBase}>
                          <Badge size="sm" variant="outline">
                            Base
                          </Badge>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
            </If>
          </If>
        </View>

        <DialogFooter>
          <Button variant="ghost" disabled={busy()} onPress={() => props.onOpenChange(false)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RenameBranchDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly currentBranch?: string;
  readonly git: GitPort;
}) {
  const name = signal("");
  const busy = signal(false);
  const error = signal<string | null>(null);

  effect(() => {
    if (!props.open) return;
    batch(() => {
      name.set(props.currentBranch ?? "");
      error.set(null);
      busy.set(false);
    });
  });

  const submit = async () => {
    const next = name().trim();
    if (!next || busy()) return;
    batch(() => {
      busy.set(true);
      error.set(null);
    });
    try {
      await props.git.renameBranch(props.workspaceId, next);
      bumpDiffRevision(props.workspaceId);
      toast.success(`Renamed branch to ${next}`);
      props.onOpenChange(false);
    } catch (cause) {
      error.set(formatGitError(cause));
    } finally {
      busy.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!busy()) props.onOpenChange(open);
      }}
    >
      <DialogContent width={420}>
        <DialogHeader>
          <DialogTitle>Rename branch</DialogTitle>
          <DialogDescription>
            Rename the current Git branch locally.
          </DialogDescription>
        </DialogHeader>

        <View class="gap-2">
          <Input
            value={name()}
            placeholder="New branch name"
            accessibilityLabel="New branch name"
            disabled={busy()}
            onValueChange={(value) => {
              name.set(value);
              error.set(null);
            }}
            onSubmit={() => void submit()}
          />
          <If when={error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>
        </View>

        <DialogFooter>
          <Button variant="ghost" disabled={busy()} onPress={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!name().trim() || busy()} onPress={() => void submit()}>
            {busy() ? "Renaming..." : "Rename"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function StashDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly currentBranch?: string;
  readonly git: GitPort;
}) {
  const entries = signal<readonly StashEntry[]>([]);
  const loading = signal(false);
  const busy = signal(false);
  const error = signal<string | null>(null);

  let reqSeq = 0;
  const load = async () => {
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const list = await props.git.stashList(props.workspaceId, false);
      if (seq !== reqSeq) return;
      batch(() => {
        entries.set(list);
        loading.set(false);
      });
    } catch (cause) {
      if (seq !== reqSeq) return;
      batch(() => {
        error.set(formatGitError(cause));
        loading.set(false);
      });
    }
  };

  effect(() => {
    if (!props.open) return;
    queueMicrotask(() => void load());
  });

  const saveStash = async () => {
    if (busy()) return;
    busy.set(true);
    error.set(null);
    try {
      await props.git.stashSave(props.workspaceId, props.currentBranch);
      bumpDiffRevision(props.workspaceId);
      toast.success("Changes stashed");
      await load();
    } catch (cause) {
      error.set(formatGitError(cause));
    } finally {
      busy.set(false);
    }
  };

  const popStash = async (entry: StashEntry) => {
    if (busy()) return;
    const answer = await AlertDialog.show({
      title: `Pop stash@{${entry.index}}?`,
      description: `Apply and remove "${entry.message}". Conflicts may leave the stash entry intact.`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "pop", label: "Pop" },
      ],
    });
    if (answer.action !== "pop") return;
    busy.set(true);
    error.set(null);
    try {
      await props.git.stashPop(props.workspaceId, entry.index);
      bumpDiffRevision(props.workspaceId);
      toast.success("Stashed changes restored");
      await load();
    } catch (cause) {
      await AlertDialog.show({
        title: "Failed to pop stash",
        description: formatGitError(cause),
        actions: [{ id: "ok", label: "OK" }],
      });
    } finally {
      busy.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!busy()) props.onOpenChange(open);
      }}
    >
      <DialogContent width={480}>
        <DialogHeader>
          <DialogTitle>Stashes</DialogTitle>
          <DialogDescription>Save uncommitted changes or restore a saved stash entry.</DialogDescription>
        </DialogHeader>

        <View class="gap-3">
          <View class="flex-row justify-between gap-2">
            <Button size="sm" variant="outline" disabled={busy()} onPress={() => void saveStash()}>
              Stash changes
            </Button>
            <Button size="sm" variant="ghost" disabled={loading() || busy()} onPress={() => void load()}>
              Refresh
            </Button>
          </View>

          <If when={error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>

          <If
            when={!loading()}
            else={
              <View class="items-center justify-center py-6">
                <Spinner tint={token("muted-foreground")} />
              </View>
            }
          >
            <If
              when={entries().length > 0}
              else={<Text class="py-4 text-center text-xs text-muted-foreground">No stashes saved.</Text>}
            >
              <Scroll class="max-h-64">
                <View class="gap-2">
                  <Each of={entries()} key={(s) => `${s.index}:${s.message}`}>
                    {(entry) => (
                      <View class="flex-row items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2">
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="truncate text-xs font-medium text-foreground">
                            {`stash@{${entry().index}}: ${entry().message}`}
                          </Text>
                          <If when={entry().branch}>
                            {(br) => (
                              <Text class="text-xs text-muted-foreground">{br()}</Text>
                            )}
                          </If>
                        </View>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy()}
                          onPress={() => void popStash(entry())}
                        >
                          Pop
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
            </If>
          </If>
        </View>

        <DialogFooter>
          <Button variant="ghost" disabled={busy()} onPress={() => props.onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
