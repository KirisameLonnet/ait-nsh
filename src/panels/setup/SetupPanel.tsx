// Workspace setup progress panel (`workspace.setup.*`) and worktree manager (`workspace.worktree.*`).
// Matches `vendor/ait/apps/mobile/src/panels/setup-panel.tsx`.

import { batch, cleanup, computed, effect, Scroll, signal, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

import { AitStoreContext, type PanelRegistration, type PanelRenderContext } from "@/contracts";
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
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  toast,
  Icon,
  CircleCheckIcon,
  CircleAlertIcon,
  SquareTerminalIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "@/ui";

import {
  formatSetupError,
  isSetupUnknownOutcome,
  type SetupCommandSnapshot,
  type SetupSnapshot,
  type SetupSummary,
  shouldAcceptSetupRevision,
  useWorkspaceSetupPort,
  type WorktreeEntry,
} from "./port";

function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

/**
 * Process carriage returns in log text so progress-bar output renders cleanly.
 * Splits on \r and keeps only the last segment per CR-delimited line.
 */
export function processCarriageReturns(text: string): string {
  if (!text.includes("\r")) return text;
  return text
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line;
      const segments = line.split("\r");
      return segments[segments.length - 1] ?? "";
    })
    .join("\n");
}

function resolveAutoExpandIndex(commands: readonly SetupCommandSnapshot[]): number | null {
  const running = commands.find((c) => c.status === "running");
  if (running) return running.index;
  if (commands.length > 0) return commands[commands.length - 1]!.index;
  return null;
}

function statusLabel(status: SetupSnapshot["status"] | undefined): string {
  if (status === "running") return "Running";
  if (status === "completed") return "Completed";
  if (status === "failed") return "Failed";
  if (status === "blocked") return "Blocked";
  return "Waiting for setup output";
}

function statusToneClass(status: SetupSnapshot["status"]): string {
  if (status === "completed") return "text-success";
  if (status === "failed") return "text-destructive";
  if (status === "blocked") return "text-warning";
  return "text-foreground";
}

// The original's marks for a setup command: done, failed, or not run yet.
function commandIcon(status: SetupCommandSnapshot["status"]) {
  if (status === "completed") return { icon: CircleCheckIcon, tint: "success" } as const;
  if (status === "failed") return { icon: CircleAlertIcon, tint: "destructive" } as const;
  return { icon: SquareTerminalIcon, tint: "muted-foreground" } as const;
}

export function SetupPanel(props: { readonly ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const port = useWorkspaceSetupPort();
  const workspaceId = () =>
    props.ctx.target.kind === "setup" && props.ctx.target.workspaceId
      ? props.ctx.target.workspaceId
      : props.ctx.workspaceId;
  const workspace = computed(() => store.workspaces().find((w) => w.id === workspaceId()));
  const serverId = () => workspace()?.serverId ?? props.ctx.serverId;
  const hostState = computed(() =>
    port ? port.host(serverId()) : { online: false, supportsSetupRun: false, supportsSetupObservation: false },
  );

  const loading = signal(false);
  const snapshot = signal<SetupSnapshot | null>(null);
  const summary = signal<SetupSummary | null>(null);
  const error = signal<string | null>(null);
  const expandedIndices = signal<ReadonlySet<number>>(new Set());
  const manuallyCollapsed = signal<ReadonlySet<number>>(new Set());
  const runningSetup = signal(false);
  const runError = signal<string | null>(null);
  const runOutcomeUnknown = signal(false);

  const worktrees = signal<readonly WorktreeEntry[]>([]);
  const wtLoading = signal(false);
  const wtError = signal<string | null>(null);
  const wtOutcomeUnknown = signal(false);
  const wtBusy = signal(false);
  const createOpen = signal(false);

  const applySnapshot = (next: SetupSnapshot | null) => {
    const prev = snapshot();
    if (next === null) {
      batch(() => {
        snapshot.set(null);
        summary.set(null);
      });
      return;
    }
    if (!shouldAcceptSetupRevision(prev?.revision, next.revision)) return;
    batch(() => {
      snapshot.set(next);
      summary.set({
        status: next.status,
        hasCommands: next.commands.length > 0,
        revision: next.revision,
      });
    });
  };

  const applySummary = (next: SetupSummary | null) => {
    if (next === null) return;
    const prev = summary();
    if (!shouldAcceptSetupRevision(prev?.revision, next.revision)) return;
    summary.set(next);
  };

  const loadSetup = async () => {
    if (!port) return;
    const supportsObs = port.host(serverId()).supportsSetupObservation;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      if (supportsObs) {
        const [snap, sum] = await Promise.all([
          port.setupStatus(workspaceId()),
          port.setupSummary(workspaceId()),
        ]);
        batch(() => {
          applySnapshot(snap);
          applySummary(sum);
          loading.set(false);
        });
      } else {
        const snap = await port.setupStatus(workspaceId());
        batch(() => {
          applySnapshot(snap);
          loading.set(false);
        });
      }
    } catch (cause) {
      batch(() => {
        error.set(formatSetupError(cause));
        loading.set(false);
      });
    }
  };

  const loadWorktrees = async () => {
    if (!port) return;
    const ws = workspace();
    if (!ws) return;
    batch(() => {
      wtLoading.set(true);
      wtError.set(null);
      wtOutcomeUnknown.set(false);
    });
    try {
      const list = await port.listWorktrees(ws.serverId, { cwd: ws.path });
      batch(() => {
        worktrees.set(list);
        wtLoading.set(false);
      });
    } catch (cause) {
      batch(() => {
        wtError.set(formatSetupError(cause));
        wtLoading.set(false);
      });
    }
  };

  effect(() => {
    if (!port) return;
    const wsId = workspaceId();
    const supportsObs = port.host(serverId()).supportsSetupObservation;
    queueMicrotask(() => {
      void loadSetup();
      void loadWorktrees();
    });
    if (!supportsObs) return;
    const stop = port.setupSubscribe(
      wsId,
      (snap) => {
        applySnapshot(snap);
      },
      (msg) => error.set(msg),
    );
    cleanup(stop);
  });

  const runSetup = async () => {
    if (!port || runningSetup() || runOutcomeUnknown()) return;
    batch(() => {
      runningSetup.set(true);
      runError.set(null);
      runOutcomeUnknown.set(false);
    });
    try {
      const result = await port.setupRun(workspaceId());
      if (result.started) {
        toast.success("Setup started");
      } else {
        runError.set("Setup was not started.");
      }
      await loadSetup();
    } catch (cause) {
      batch(() => {
        runError.set(formatSetupError(cause));
        runOutcomeUnknown.set(isSetupUnknownOutcome(cause));
      });
    } finally {
      runningSetup.set(false);
    }
  };

  const checkSetupStatus = () => {
    batch(() => {
      runError.set(null);
      runOutcomeUnknown.set(false);
    });
    void loadSetup();
  };

  const toggleCommand = (index: number, isAutoExpanded: boolean) => {
    const nextExpanded = new Set(expandedIndices());
    const nextCollapsed = new Set(manuallyCollapsed());
    if (nextExpanded.has(index) || isAutoExpanded) {
      nextExpanded.delete(index);
      if (isAutoExpanded) nextCollapsed.add(index);
    } else {
      nextExpanded.add(index);
      nextCollapsed.delete(index);
    }
    batch(() => {
      expandedIndices.set(nextExpanded);
      manuallyCollapsed.set(nextCollapsed);
    });
  };

  const archiveWorktree = async (entry: WorktreeEntry) => {
    if (!port || wtBusy()) return;
    const label = entry.branchName ?? entry.worktreePath;
    const answer = await AlertDialog.show({
      title: `Archive "${label}"?`,
      description: `Archive worktree "${label}" (${entry.worktreePath})? Uncommitted changes in that worktree may be removed and active agents inside it may be closed.`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "archive", label: "Archive", role: "destructive" },
      ],
    });
    if (answer.action !== "archive") return;
    batch(() => {
      wtBusy.set(true);
      wtError.set(null);
      wtOutcomeUnknown.set(false);
    });
    try {
      await port.archiveWorktree(serverId(), {
        worktreePath: entry.worktreePath,
        branchName: entry.branchName ?? undefined,
        scope: "worktree",
      });
      toast.success("Worktree archived");
      await loadWorktrees();
    } catch (cause) {
      const unknown = isSetupUnknownOutcome(cause);
      const message = formatSetupError(cause);
      batch(() => {
        wtError.set(message);
        wtOutcomeUnknown.set(unknown);
      });
      await AlertDialog.show({
        title: unknown ? "Archive outcome unknown" : "Failed to archive worktree",
        description: message,
        actions: [{ id: "ok", label: "OK" }],
      });
    } finally {
      wtBusy.set(false);
    }
  };

  const commands = computed<readonly SetupCommandSnapshot[]>(() => snapshot()?.commands ?? []);
  const autoExpandIndex = computed(() => resolveAutoExpandIndex(commands()));
  const standaloneLog = computed(() => {
    const snap = snapshot();
    if (!snap || commands().length > 0) return "";
    return snap.log.trim().length > 0 ? processCarriageReturns(snap.log) : "";
  });
  const hasFailedCommand = computed(() => commands().some((c) => c.status === "failed"));
  const isWaiting = computed(() => {
    const snap = snapshot();
    if (loading() && !snap) return true;
    return snap?.status === "running" && commands().length === 0 && !standaloneLog();
  });
  const hasNoCommands = computed(() => {
    const snap = snapshot();
    if (!snap) return !loading() && !error();
    return snap.status === "completed" && commands().length === 0 && snap.log.trim().length === 0;
  });

  return (
    <Scroll class="flex-1 bg-background">
      <View class="gap-6 p-5">
        <If
          when={port}
          else={
            <Text class="text-sm text-muted-foreground">
              Workspace setup is not available on this connection.
            </Text>
          }
        >
          {(activePort) => (
            <View class="gap-6">
              {/* Setup Status */}
              <View class="gap-3">
                <View class="flex-row items-center justify-between gap-2">
                  <View class="gap-0.5">
                    <Text class="text-base font-semibold text-foreground">Workspace setup</Text>
                    <Text class="text-xs text-muted-foreground">
                      {!hostState().online
                        ? "Host is not connected"
                        : statusLabel(snapshot()?.status ?? summary()?.status)}
                    </Text>
                  </View>
                  <Button size="sm" variant="ghost" disabled={loading()} onPress={() => void loadSetup()}>
                    Refresh
                  </Button>
                </View>

                <If when={runError()}>
                  {(msg) => (
                    <View class="gap-2 rounded-lg border border-destructive/40 bg-card p-3">
                      <Text class="text-xs text-destructive">{msg()}</Text>
                      <If when={runOutcomeUnknown()}>
                        <View class="flex-row">
                          <Button size="sm" variant="outline" onPress={checkSetupStatus}>
                            Check status
                          </Button>
                        </View>
                      </If>
                    </View>
                  )}
                </If>

                <If when={error()}>
                  {(msg) => (
                    <View class="gap-2 rounded-lg border border-destructive/40 bg-card p-3">
                      <Text class="text-xs text-destructive">{msg()}</Text>
                      <View class="flex-row">
                        <Button size="sm" variant="outline" onPress={() => void loadSetup()}>
                          Check status
                        </Button>
                      </View>
                    </View>
                  )}
                </If>

                <If when={snapshot()?.status === "blocked" && snapshot()?.blockedSource ? snapshot()!.blockedSource : null}>
                  {(source) => (
                    <View class="gap-2 rounded-lg border border-warning/40 bg-card p-4">
                      <Text class="text-sm font-semibold text-foreground">Setup was not run</Text>
                      <Text class="text-xs text-muted-foreground">
                        {`This PR comes from ${source().headRepository}, a different repository. Its setup and scripts could run code you have not reviewed.`}
                      </Text>
                      <If when={hostState().supportsSetupRun && hostState().online && !runOutcomeUnknown()}>
                        <View class="flex-row">
                          <Button size="sm" disabled={runningSetup()} onPress={() => void runSetup()}>
                            {runningSetup() ? "Starting..." : "Run setup"}
                          </Button>
                        </View>
                      </If>
                    </View>
                  )}
                </If>

                <If when={isWaiting() && snapshot()?.status !== "blocked"}>
                  <View class="flex-row items-center justify-center gap-2 py-6">
                    <Spinner tint={token("muted-foreground")} />
                    <Text class="text-xs text-muted-foreground">Setting up workspace...</Text>
                  </View>
                </If>

                <If when={!isWaiting() && snapshot() && snapshot()?.status !== "blocked" ? snapshot() : null}>
                  {(snap) => (
                    <If when={commands().length > 0 || standaloneLog() || snap().error}>
                      <View class="gap-2 rounded-lg border border-border bg-card p-4">
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class={`text-sm font-medium ${statusToneClass(snap().status)}`}>
                            {statusLabel(snap().status)}
                          </Text>
                          <If when={snap().branchName}>
                            <Badge size="sm" variant="outline">
                              {snap().branchName}
                            </Badge>
                          </If>
                        </View>

                        <If when={commands().length > 0}>
                          <View class="gap-2 pt-1">
                            <Each of={commands()} key={(c) => `${c.index}:${c.command}`}>
                              {(cmd) => {
                                const hasError = () => cmd().status === "failed" && Boolean(snap().error);
                                const rawLog = () =>
                                  cmd().log.length > 0
                                    ? cmd().log
                                    : cmd().index === autoExpandIndex()
                                      ? snap().log
                                      : "";
                                const hasLog = () => rawLog().trim().length > 0;
                                const isExpandable = () =>
                                  cmd().status !== "running" || hasLog() || hasError();
                                const isAutoExpanded = () =>
                                  cmd().index === autoExpandIndex() && !manuallyCollapsed().has(cmd().index);
                                const showDetail = () =>
                                  expandedIndices().has(cmd().index) || isAutoExpanded();
                                return (
                                  <View class="rounded-md border border-border bg-background">
                                    <View
                                      role="button"
                                      accessibilityState={{ expanded: showDetail() }}
                                      onPress={() => {
                                        if (isExpandable()) toggleCommand(cmd().index, isAutoExpanded());
                                      }}
                                      class="flex-row items-center justify-between gap-2 px-3 py-2 active:bg-muted"
                                    >
                                      <If
                                        when={cmd().status === "running"}
                                        else={
                                          <View class="w-4 items-center">
                                            <Icon
                                              icon={commandIcon(cmd().status).icon}
                                              size={14}
                                              tint={token(commandIcon(cmd().status).tint)}
                                            />
                                          </View>
                                        }
                                      >
                                        <Spinner size="sm" tint={token("muted-foreground")} />
                                      </If>
                                      <Text class="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                                        {cmd().command}
                                      </Text>
                                      <If when={cmd().durationMs !== undefined}>
                                        <Text class="text-xs text-muted-foreground">
                                          {formatDuration(cmd().durationMs)}
                                        </Text>
                                      </If>
                                      <Icon
                                        icon={showDetail() ? ChevronDownIcon : ChevronRightIcon}
                                        size={14}
                                        tint={token("muted-foreground")}
                                      />
                                    </View>
                                    <If when={showDetail()}>
                                      <View class="gap-2 border-t border-border bg-muted p-3">
                                        <Scroll class="max-h-[400px]">
                                          <Text
                                            class={`font-mono text-xs ${hasLog() ? "text-foreground" : "text-muted-foreground"}`}
                                          >
                                            {hasLog() ? processCarriageReturns(rawLog()) : "No output"}
                                          </Text>
                                        </Scroll>
                                        <If when={cmd().exitCode !== null}>
                                          <Text class="text-xs text-muted-foreground">
                                            {`Exit code: ${cmd().exitCode}`}
                                          </Text>
                                        </If>
                                        <If when={hasError() && snap().error}>
                                          {(errMsg) => (
                                            <View class="rounded-md bg-background p-2.5">
                                              <Text class="text-xs text-destructive">
                                                {errMsg()}
                                              </Text>
                                            </View>
                                          )}
                                        </If>
                                      </View>
                                    </If>
                                  </View>
                                );
                              }}
                            </Each>
                          </View>
                        </If>

                        <If when={standaloneLog()}>
                          {(text) => (
                            <Scroll class="max-h-[400px] rounded-md bg-muted p-3">
                              <Text class="font-mono text-xs text-foreground">
                                {text()}
                              </Text>
                            </Scroll>
                          )}
                        </If>

                        <If when={snap().error && !hasFailedCommand()}>
                          {(msg) => (
                            <View class="rounded-md bg-muted p-3">
                              <Text class="text-xs text-destructive">
                                {msg()}
                              </Text>
                            </View>
                          )}
                        </If>
                      </View>
                    </If>
                  )}
                </If>

                <If when={hasNoCommands() && snapshot()?.status !== "blocked"}>
                  <View class="rounded-lg border border-border bg-card p-4">
                    <Text class="text-xs text-muted-foreground">
                      No setup commands ran for this workspace.
                    </Text>
                  </View>
                </If>
              </View>

              {/* Worktrees */}
              <View class="gap-3">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-base font-semibold text-foreground">Worktrees</Text>
                  <View class="flex-row items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={wtBusy() || !workspace() || !hostState().online}
                      onPress={() => createOpen.set(true)}
                    >
                      New worktree
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={wtLoading()}
                      onPress={() => void loadWorktrees()}
                    >
                      Refresh
                    </Button>
                  </View>
                </View>

                <If when={wtError()}>
                  {(msg) => (
                    <View class="gap-2 rounded-lg border border-destructive/40 bg-card p-3">
                      <Text class="text-xs text-destructive">{msg()}</Text>
                      <If when={wtOutcomeUnknown()}>
                        <View class="flex-row">
                          <Button size="sm" variant="outline" onPress={() => void loadWorktrees()}>
                            Check status
                          </Button>
                        </View>
                      </If>
                    </View>
                  )}
                </If>

                <If when={wtLoading() && worktrees().length === 0}>
                  <View class="items-center justify-center py-4">
                    <Spinner tint={token("muted-foreground")} />
                  </View>
                </If>

                <If when={!wtLoading() && worktrees().length === 0 && !wtError()}>
                  <Text class="text-xs text-muted-foreground">No managed worktrees found.</Text>
                </If>

                <If when={worktrees().length > 0}>
                  <View class="rounded-lg border border-border bg-card">
                    <Each of={worktrees()} key={(w) => w.worktreePath}>
                      {(wt, index) => (
                        <View
                          class={`flex-row items-center justify-between gap-3 px-4 py-3 ${
                            index() > 0 ? "border-t border-border" : ""
                          }`}
                        >
                          <View class="min-w-0 flex-1 gap-0.5">
                            <Text class="truncate text-xs font-medium text-foreground">
                              {wt().branchName ?? wt().worktreePath}
                            </Text>
                            <Text class="truncate font-mono text-xs text-muted-foreground">
                              {wt().worktreePath}
                            </Text>
                          </View>
                          <If when={wt().head}>
                            {(sha) => (
                              <Text class="font-mono text-xs text-muted-foreground">
                                {sha().slice(0, 7)}
                              </Text>
                            )}
                          </If>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={wtBusy() || !hostState().online}
                            onPress={() => void archiveWorktree(wt())}
                          >
                            Archive
                          </Button>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>

              <If when={workspace()}>
                {(ws) => (
                  <CreateWorktreeDialog
                    open={createOpen()}
                    onOpenChange={(open) => createOpen.set(open)}
                    serverId={ws().serverId}
                    cwd={ws().path}
                    projectId={ws().projectId}
                    port={activePort()}
                    onCreated={() => void loadWorktrees()}
                  />
                )}
              </If>
            </View>
          )}
        </If>
      </View>
    </Scroll>
  );
}

function CreateWorktreeDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly serverId: string;
  readonly cwd: string;
  readonly projectId: string;
  readonly port: ReturnType<typeof useWorkspaceSetupPort> & object;
  readonly onCreated: () => void;
}) {
  const slug = signal("");
  const refName = signal("");
  const action = signal<"branch-off" | "checkout">("branch-off");
  const creating = signal(false);
  const error = signal<string | null>(null);
  const outcomeUnknown = signal(false);

  effect(() => {
    if (!props.open) return;
    batch(() => {
      slug.set("");
      refName.set("");
      action.set("branch-off");
      creating.set(false);
      error.set(null);
      outcomeUnknown.set(false);
    });
  });

  const submit = async () => {
    if (creating() || outcomeUnknown()) return;
    batch(() => {
      creating.set(true);
      error.set(null);
      outcomeUnknown.set(false);
    });
    try {
      const created = await props.port.createWorktree(props.serverId, {
        cwd: props.cwd,
        projectId: props.projectId,
        worktreeSlug: slug().trim() || undefined,
        refName: refName().trim() || undefined,
        action: action(),
      });
      if (created.setupSkippedReason) {
        toast("Worktree created", { description: created.setupSkippedReason });
      } else {
        toast.success("Worktree created");
      }
      props.onCreated();
      props.onOpenChange(false);
    } catch (cause) {
      batch(() => {
        error.set(formatSetupError(cause));
        outcomeUnknown.set(isSetupUnknownOutcome(cause));
      });
    } finally {
      creating.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!creating()) props.onOpenChange(open);
      }}
    >
      <DialogContent width={440}>
        <DialogHeader>
          <DialogTitle>New worktree</DialogTitle>
          <DialogDescription>Create an isolated Git worktree for this project.</DialogDescription>
        </DialogHeader>

        <View class="gap-3">
          <View class="gap-1.5">
            <Text class="text-xs text-muted-foreground">Action</Text>
            <SegmentedControl
              value={action()}
              onValueChange={(value) => {
                if (value === "branch-off" || value === "checkout") action.set(value);
              }}
            >
              <SegmentedControlItem value="branch-off">Branch off</SegmentedControlItem>
              <SegmentedControlItem value="checkout">Checkout</SegmentedControlItem>
            </SegmentedControl>
          </View>

          <View class="gap-1.5">
            <Text class="text-xs text-muted-foreground">
              {action() === "branch-off" ? "Base branch or ref (optional)" : "Branch or ref (optional)"}
            </Text>
            <Input
              placeholder="main"
              accessibilityLabel="Branch or ref"
              value={refName()}
              disabled={creating() || outcomeUnknown()}
              onValueChange={(v) => refName.set(v)}
            />
          </View>

          <View class="gap-1.5">
            <Text class="text-xs text-muted-foreground">Worktree slug (optional)</Text>
            <Input
              placeholder="feat-example"
              accessibilityLabel="Worktree slug"
              value={slug()}
              disabled={creating() || outcomeUnknown()}
              onValueChange={(v) => slug.set(v)}
              onSubmit={() => void submit()}
            />
          </View>

          <If when={error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>
        </View>

        <DialogFooter>
          <Button variant="ghost" disabled={creating()} onPress={() => props.onOpenChange(false)}>
            Cancel
          </Button>
          <If
            when={outcomeUnknown()}
            else={
              <Button disabled={creating()} onPress={() => void submit()}>
                {creating() ? "Creating..." : "Create"}
              </Button>
            }
          >
            <Button
              variant="outline"
              onPress={() => {
                props.onCreated();
                props.onOpenChange(false);
              }}
            >
              Check status
            </Button>
          </If>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const setupPanelRegistration: PanelRegistration<"setup"> = {
  kind: "setup",
  allowedZones: ["center", "right"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Setup",
  render: (ctx) => <SetupPanel ctx={ctx} />,
};
