// Branch switcher, base branch switcher, rename branch, stash manager, and merge-from-base confirm.
// Matches `vendor/ait/apps/mobile/src/components/branch-switcher.tsx`,
// `src/git/base-branch-switcher.tsx`, and `src/i18n/resources/en/branch-switcher.ts`.

import { batch, effect, Scroll, signal, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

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
  gitWorkspaceUnknownOutcome,
  isGitWorkspaceBusy,
  isGitWorkspaceLocked,
  runGitWorkspaceWriteOnce,
} from "./git-actions-model";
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
  serverId?: string,
): Promise<boolean> {
  if (isGitWorkspaceLocked(workspaceId)) return false;
  const target = baseBranch ?? "base";
  const answer = await AlertDialog.show({
    title: `Merge from ${target}?`,
    description: `Merge commits from ${target} into the current branch. Conflicts may need to be resolved manually.`,
    actions: [
      { id: "cancel", label: "Cancel", role: "cancel" },
      { id: "merge", label: "Merge" },
    ],
  });
  if (answer.action !== "merge") return false;
  const outcome = await runGitWorkspaceWriteOnce({
    serverId,
    workspaceId,
    label: `Merge from ${target}`,
    write: () => git.mergeFromBase(workspaceId, baseBranch),
  });
  if (outcome.status === "ok") {
    toast.success(`Merged from ${target}`);
    return true;
  }
  if (outcome.status === "error") {
    await AlertDialog.show({
      title: `Merge from ${target} failed`,
      description: formatGitError(outcome.error),
      actions: [{ id: "ok", label: "OK" }],
    });
  }
  return false;
}

export function SwitchBranchDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workspaceId: string;
  readonly serverId?: string;
  readonly currentBranch?: string;
  readonly isDirty: boolean;
  readonly git: GitPort;
  readonly onSwitched?: () => void;
}) {
  const query = signal("");
  const loading = signal(false);
  const branches = signal<readonly string[]>([]);
  const error = signal<string | null>(null);
  const validation = signal<BranchValidationResult | null>(null);

  // Pin target workspace snapshot on open so workspace switches mid-dialog never redirect writes.
  let openSnap: {
    readonly workspaceId: string;
    readonly serverId?: string;
    readonly currentBranch?: string;
    readonly isDirty: boolean;
  } | null = null;
  const pinned = () => {
    if (!props.open) {
      openSnap = null;
      return {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBranch: props.currentBranch,
        isDirty: props.isDirty,
      };
    }
    if (!openSnap) {
      openSnap = {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBranch: props.currentBranch,
        isDirty: props.isDirty,
      };
    }
    return openSnap;
  };

  const busy = () => isGitWorkspaceBusy(pinned().workspaceId);
  const locked = () => isGitWorkspaceLocked(pinned().workspaceId);
  const unknownOutcome = () => gitWorkspaceUnknownOutcome(pinned().workspaceId);

  let reqSeq = 0;
  const load = async (wsId: string, q: string) => {
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const result = await props.git.branchSuggestions(wsId, q, 50);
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
    if (!props.open) {
      openSnap = null;
      reqSeq += 1;
      return;
    }
    const snap = pinned();
    const q = query();
    queueMicrotask(() => void load(snap.workspaceId, q));
  });

  const validate = async () => {
    const snap = pinned();
    const name = query().trim();
    if (!name) return;
    validation.set(null);
    try {
      validation.set(await props.git.validateBranch(snap.workspaceId, name));
    } catch (cause) {
      error.set(formatGitError(cause));
    }
  };

  const performSwitch = async (branch: string) => {
    const snap = pinned();
    const wsId = snap.workspaceId;
    if (isGitWorkspaceLocked(wsId) || !branch.trim()) return;
    const target = branch.trim();
    if (snap.isDirty) {
      const answer = await AlertDialog.show({
        title: "Uncommitted changes",
        description: "You have uncommitted changes. Stash them before switching branches?",
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "stash", label: "Stash & Switch" },
        ],
      });
      if (answer.action !== "stash") return;
      const stashOutcome = await runGitWorkspaceWriteOnce({
        serverId: snap.serverId,
        workspaceId: wsId,
        label: "Stash changes",
        write: () => props.git.stashSave(wsId, snap.currentBranch),
        bumpDiff: false,
      });
      if (stashOutcome.status === "unknown") {
        error.set(formatGitError(stashOutcome.error));
        return;
      }
      if (stashOutcome.status === "error") {
        await AlertDialog.show({
          title: "Failed to stash changes",
          description: formatGitError(stashOutcome.error),
          actions: [{ id: "ok", label: "OK" }],
        });
        return;
      }
      if (stashOutcome.status !== "ok") return;
    } else {
      const answer = await AlertDialog.show({
        title: `Switch to ${target}?`,
        description: `Switch this workspace from ${snap.currentBranch ?? "current branch"} to ${target}.`,
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "switch", label: "Switch" },
        ],
      });
      if (answer.action !== "switch") return;
    }

    const switchOutcome = await runGitWorkspaceWriteOnce({
      serverId: snap.serverId,
      workspaceId: wsId,
      label: `Switch to ${target}`,
      write: () => props.git.switchBranch(wsId, target),
    });
    if (switchOutcome.status === "unknown") {
      error.set(formatGitError(switchOutcome.error));
      return;
    }
    if (switchOutcome.status === "error") {
      await AlertDialog.show({
        title: "Failed to switch branch",
        description: formatGitError(switchOutcome.error),
        actions: [{ id: "ok", label: "OK" }],
      });
      return;
    }
    if (switchOutcome.status !== "ok") return;

    props.onSwitched?.();
    props.onOpenChange(false);

    // Check for saved stashes tagged with the destination branch (always using pinned wsId).
    try {
      const stashes = await props.git.stashList(wsId, true);
      const match = stashes.find((s) => s.branch === target);
      if (match && !isGitWorkspaceLocked(wsId)) {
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
          const popOutcome = await runGitWorkspaceWriteOnce({
            serverId: snap.serverId,
            workspaceId: wsId,
            label: "Restore stash",
            write: () => props.git.stashPop(wsId, match.index),
          });
          if (popOutcome.status === "ok") {
            toast.success("Stashed changes restored");
          } else if (popOutcome.status === "error") {
            await AlertDialog.show({
              title: "Your changes could not be put back. They are still in the stash.",
              description: formatGitError(popOutcome.error),
              actions: [{ id: "ok", label: "OK" }],
            });
          }
        }
      }
    } catch {
      // Stash check is best-effort after a completed switch.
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
            {pinned().currentBranch
              ? `Current branch: ${pinned().currentBranch}`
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
              <View class="flex-row items-center justify-between gap-2 rounded-md bg-muted px-3 py-2">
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
                    disabled={locked()}
                    onPress={() => void performSwitch(query().trim())}
                  >
                    Switch
                  </Button>
                </If>
              </View>
            )}
          </If>

          <If when={error() ?? unknownOutcome()?.message}>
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
                        disabled={locked()}
                        onPress={() => {
                          if (!locked()) void performSwitch(branch());
                        }}
                        class={`flex-row items-center justify-between gap-2 rounded-md px-3 py-2 ${
                          locked() ? "opacity-45" : "active:bg-muted"
                        }`}
                      >
                        <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                          {branch()}
                        </Text>
                        <If when={branch() === pinned().currentBranch}>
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
  readonly serverId?: string;
  readonly currentBase?: string;
  readonly git: GitPort;
  readonly onUpdated?: () => void;
}) {
  const query = signal("");
  const loading = signal(false);
  const branches = signal<readonly string[]>([]);
  const error = signal<string | null>(null);

  let openSnap: {
    readonly workspaceId: string;
    readonly serverId?: string;
    readonly currentBase?: string;
  } | null = null;
  const pinned = () => {
    if (!props.open) {
      openSnap = null;
      return {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBase: props.currentBase,
      };
    }
    if (!openSnap) {
      openSnap = {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBase: props.currentBase,
      };
    }
    return openSnap;
  };

  const busy = () => isGitWorkspaceBusy(pinned().workspaceId);
  const locked = () => isGitWorkspaceLocked(pinned().workspaceId);
  const unknownOutcome = () => gitWorkspaceUnknownOutcome(pinned().workspaceId);

  let reqSeq = 0;
  const load = async (wsId: string, q: string) => {
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const result = await props.git.branchSuggestions(wsId, q, 30);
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
    if (!props.open) {
      openSnap = null;
      reqSeq += 1;
      return;
    }
    const snap = pinned();
    const q = query();
    queueMicrotask(() => void load(snap.workspaceId, q));
  });

  const selectBase = async (branch: string) => {
    const snap = pinned();
    const wsId = snap.workspaceId;
    if (isGitWorkspaceLocked(wsId)) return;
    const outcome = await runGitWorkspaceWriteOnce({
      serverId: snap.serverId,
      workspaceId: wsId,
      label: "Set base branch",
      write: () => props.git.setBase(wsId, branch),
    });
    if (outcome.status === "ok") {
      props.onUpdated?.();
      toast.success(`Base branch set to ${branch}`);
      props.onOpenChange(false);
    } else if (outcome.status === "unknown") {
      error.set(formatGitError(outcome.error));
    } else if (outcome.status === "error") {
      await AlertDialog.show({
        title: "Failed to set base branch",
        description: formatGitError(outcome.error),
        actions: [{ id: "ok", label: "OK" }],
      });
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

          <If when={error() ?? unknownOutcome()?.message}>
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
                        disabled={locked()}
                        onPress={() => {
                          if (!locked()) void selectBase(branch());
                        }}
                        class={`flex-row items-center justify-between gap-2 rounded-md px-3 py-2 ${
                          locked() ? "opacity-45" : "active:bg-muted"
                        }`}
                      >
                        <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                          {branch()}
                        </Text>
                        <If when={branch() === pinned().currentBase}>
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
  readonly serverId?: string;
  readonly currentBranch?: string;
  readonly git: GitPort;
}) {
  const name = signal("");
  const error = signal<string | null>(null);

  let openSnap: {
    readonly workspaceId: string;
    readonly serverId?: string;
    readonly currentBranch?: string;
  } | null = null;
  const pinned = () => {
    if (!props.open) {
      openSnap = null;
      return {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBranch: props.currentBranch,
      };
    }
    if (!openSnap) {
      openSnap = {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBranch: props.currentBranch,
      };
    }
    return openSnap;
  };

  const busy = () => isGitWorkspaceBusy(pinned().workspaceId);
  const locked = () => isGitWorkspaceLocked(pinned().workspaceId);
  const unknownOutcome = () => gitWorkspaceUnknownOutcome(pinned().workspaceId);

  let initializedForOpen = false;
  effect(() => {
    if (!props.open) {
      openSnap = null;
      initializedForOpen = false;
      return;
    }
    if (initializedForOpen) return;
    initializedForOpen = true;
    const initialBranch = pinned().currentBranch ?? "";
    queueMicrotask(() => {
      batch(() => {
        name.set(initialBranch);
        error.set(null);
      });
    });
  });

  const submit = async () => {
    const snap = pinned();
    const wsId = snap.workspaceId;
    const next = name().trim();
    if (!next || isGitWorkspaceLocked(wsId)) return;
    error.set(null);
    const outcome = await runGitWorkspaceWriteOnce({
      serverId: snap.serverId,
      workspaceId: wsId,
      label: "Rename branch",
      write: () => props.git.renameBranch(wsId, next),
    });
    if (outcome.status === "ok") {
      toast.success(`Renamed branch to ${next}`);
      props.onOpenChange(false);
    } else if (outcome.status === "unknown" || outcome.status === "error") {
      error.set(formatGitError(outcome.error));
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
            disabled={locked()}
            onValueChange={(value) => {
              name.set(value);
              error.set(null);
            }}
            onSubmit={() => void submit()}
          />
          <If when={error() ?? unknownOutcome()?.message}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>
        </View>

        <DialogFooter>
          <Button variant="ghost" disabled={busy()} onPress={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!name().trim() || locked()} onPress={() => void submit()}>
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
  readonly serverId?: string;
  readonly currentBranch?: string;
  readonly git: GitPort;
}) {
  const entries = signal<readonly StashEntry[]>([]);
  const loading = signal(false);
  const error = signal<string | null>(null);

  let openSnap: {
    readonly workspaceId: string;
    readonly serverId?: string;
    readonly currentBranch?: string;
  } | null = null;
  const pinned = () => {
    if (!props.open) {
      openSnap = null;
      return {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBranch: props.currentBranch,
      };
    }
    if (!openSnap) {
      openSnap = {
        workspaceId: props.workspaceId,
        serverId: props.serverId,
        currentBranch: props.currentBranch,
      };
    }
    return openSnap;
  };

  const busy = () => isGitWorkspaceBusy(pinned().workspaceId);
  const locked = () => isGitWorkspaceLocked(pinned().workspaceId);
  const unknownOutcome = () => gitWorkspaceUnknownOutcome(pinned().workspaceId);

  let reqSeq = 0;
  const load = async (wsId: string) => {
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const list = await props.git.stashList(wsId, false);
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

  let loadedForOpen = false;
  effect(() => {
    if (!props.open) {
      openSnap = null;
      loadedForOpen = false;
      reqSeq += 1;
      return;
    }
    if (loadedForOpen) return;
    loadedForOpen = true;
    const wsId = pinned().workspaceId;
    queueMicrotask(() => void load(wsId));
  });

  const saveStash = async () => {
    const snap = pinned();
    const wsId = snap.workspaceId;
    if (isGitWorkspaceLocked(wsId)) return;
    error.set(null);
    const outcome = await runGitWorkspaceWriteOnce({
      serverId: snap.serverId,
      workspaceId: wsId,
      label: "Stash changes",
      write: () => props.git.stashSave(wsId, snap.currentBranch),
    });
    if (outcome.status === "ok") {
      toast.success("Changes stashed");
      await load(wsId);
    } else if (outcome.status === "unknown" || outcome.status === "error") {
      error.set(formatGitError(outcome.error));
    }
  };

  const popStash = async (entry: StashEntry) => {
    const wsId = pinned().workspaceId;
    if (isGitWorkspaceLocked(wsId)) return;
    const answer = await AlertDialog.show({
      title: `Pop stash@{${entry.index}}?`,
      description: `Apply and remove "${entry.message}". Conflicts may leave the stash entry intact.`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "pop", label: "Pop" },
      ],
    });
    if (answer.action !== "pop") return;
    error.set(null);
    const outcome = await runGitWorkspaceWriteOnce({
      serverId: pinned().serverId,
      workspaceId: wsId,
      label: "Pop stash",
      write: () => props.git.stashPop(wsId, entry.index),
    });
    if (outcome.status === "ok") {
      toast.success("Stashed changes restored");
      await load(wsId);
    } else if (outcome.status === "unknown") {
      error.set(formatGitError(outcome.error));
    } else if (outcome.status === "error") {
      await AlertDialog.show({
        title: "Failed to pop stash",
        description: formatGitError(outcome.error),
        actions: [{ id: "ok", label: "OK" }],
      });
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
            <Button size="sm" variant="outline" disabled={locked()} onPress={() => void saveStash()}>
              Stash changes
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={loading() || busy()}
              onPress={() => void load(pinned().workspaceId)}
            >
              Refresh
            </Button>
          </View>

          <If when={error() ?? unknownOutcome()?.message}>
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
                      <View class="flex-row items-center justify-between gap-2 rounded-md bg-ait-card-header px-3 py-2">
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
                          disabled={locked()}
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
