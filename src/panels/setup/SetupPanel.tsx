// Workspace setup progress panel (`workspace.setup.*`).
// Matches `vendor/ait/apps/mobile/src/panels/setup-panel.tsx`.

import { batch, cleanup, computed, effect, Scroll, signal, Text, token, View } from "nsh";

import { AitStoreContext, type PanelRegistration, type PanelRenderContext } from "@/contracts";
import {
  Badge,
  Button,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  Icon,
  Spinner,
  SquareTerminalIcon,
  toast,
} from "@/ui";

import {
  formatSetupError,
  isSetupUnknownOutcome,
  type SetupCommandSnapshot,
  type SetupSnapshot,
  type SetupSummary,
  shouldAcceptSetupRevision,
  useWorkspaceSetupPort,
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
    const targetWorkspaceId = workspaceId();
    const supportsObs = port.host(serverId()).supportsSetupObservation;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      if (supportsObs) {
        const [snap, sum] = await Promise.all([
          port.setupStatus(targetWorkspaceId),
          port.setupSummary(targetWorkspaceId),
        ]);
        batch(() => {
          applySnapshot(snap);
          applySummary(sum);
          loading.set(false);
        });
      } else {
        const snap = await port.setupStatus(targetWorkspaceId);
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

  effect(() => {
    if (!port) return;
    const wsId = workspaceId();
    const supportsObs = port.host(serverId()).supportsSetupObservation;
    queueMicrotask(() => {
      void loadSetup();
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
    const targetWorkspaceId = workspaceId();
    batch(() => {
      runningSetup.set(true);
      runError.set(null);
      runOutcomeUnknown.set(false);
    });
    try {
      const result = await port.setupRun(targetWorkspaceId);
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
      <View class="gap-4 p-4">
        <If
          when={port}
          else={
            <Text class="text-sm text-muted-foreground">
              Workspace setup is not available on this connection.
            </Text>
          }
        >
          <View class="gap-3">
            <If when={!hostState().online}>
              <Text class="text-xs text-muted-foreground">Host is not connected</Text>
            </If>

            <If when={runError()}>
              {(msg) => (
                <View class="gap-2 rounded-lg bg-muted p-3">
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
                <View class="gap-2 rounded-lg bg-muted p-3">
                  <Text class="text-xs text-destructive">{msg()}</Text>
                  <View class="flex-row">
                    <Button size="sm" variant="outline" onPress={() => void loadSetup()}>
                      Retry
                    </Button>
                  </View>
                </View>
              )}
            </If>

            <If
              when={snapshot()?.status === "blocked" && snapshot()?.blockedSource ? snapshot()!.blockedSource : null}
            >
              {(source) => (
                <View class="gap-2 rounded-lg bg-muted p-4">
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
                  <View class="gap-3">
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
                      <View class="gap-2">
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
                              <View class="rounded-lg bg-muted">
                                <View
                                  role="button"
                                  accessibilityState={{ expanded: showDetail() }}
                                  onPress={() => {
                                    if (isExpandable()) toggleCommand(cmd().index, isAutoExpanded());
                                  }}
                                  class="flex-row items-center justify-between gap-2 px-3 py-2.5 active:bg-ait-hover"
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
                                  <View class="gap-2 px-3 pt-1 pb-3">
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
              <Text class="py-2 text-xs text-muted-foreground">
                No setup commands ran for this workspace.
              </Text>
            </If>
          </View>
        </If>
      </View>
    </Scroll>
  );
}

export const setupPanelRegistration: PanelRegistration<"setup"> = {
  kind: "setup",
  allowedZones: ["center", "right", "bottom"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Setup",
  render: (ctx) => <SetupPanel ctx={ctx} />,
};
