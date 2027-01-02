// Pull request status, checks, comments/timeline, actions, and base diff.
import { batch, computed, effect, openUrl, Scroll, signal, Text, token, View } from "nsh";
import { AlertDialog } from "nsh/base";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
  type WorkspacePrBadge,
} from "@/contracts";
import { errorMessage, ExternalLinkIcon, isReadOnly, RefreshIcon, ToolAction } from "@/panels/files";
import {
  Badge,
  Button,
  createScrollEdgeBounds,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ScrollEdgeFade,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  toast,
} from "@/ui";

import { DiffSurface } from "./DiffSurface";
import { GitActionsMenu } from "./GitActionsMenu";
import {
  formatPrError,
  type PrCheck,
  type PrCheckDetails,
  type PrStatus,
  type PrTimelineItem,
  type PullRequestPort,
  usePullRequestPort,
} from "./pr-port";
import { createDiffResource } from "./resource";

const CHECKS: Record<NonNullable<WorkspacePrBadge["checksStatus"]>, { ring: string; label: string }> = {
  passing: { ring: "border-success", label: "Checks passing" },
  pending: { ring: "border-warning", label: "Checks running" },
  failing: { ring: "border-destructive", label: "Checks failing" },
  none: { ring: "border-border", label: "No checks" },
};

function checkDotClass(status: string): string {
  const s = status.toLowerCase();
  if (s === "success" || s === "passing" || s === "completed" || s === "neutral" || s === "skipped") {
    return "bg-success";
  }
  if (s === "failure" || s === "failed" || s === "error" || s === "timed_out" || s === "cancelled") {
    return "bg-destructive";
  }
  return "bg-warning";
}

function formatAge(createdAtMs: number): string {
  if (!createdAtMs) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - createdAtMs) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

export function PullRequestPanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const prPort = usePullRequestPort();
  const workspaceId = () => props.ctx.workspaceId;
  const workspace = computed(() => store.workspaces().find((item) => item.id === workspaceId()));
  const badgePr = () => workspace()?.pr;
  const may = (method: string) => !isReadOnly(store, workspaceId(), method);
  const mayUpdate = () => may("checkout.pr.update.request");
  const mayAutoMerge = () =>
    may("checkout.forge.set_auto_merge.request") || may("checkout.github.set_auto_merge.request");
  const checks = () => CHECKS[badgePr()?.checksStatus ?? "none"];

  const viewMode = signal<"overview" | "diff">("overview");
  const failure = signal("");
  const loadingStatus = signal(false);
  const prStatus = signal<PrStatus | null>(null);
  const statusError = signal<string | null>(null);

  const loadingTimeline = signal(false);
  const timeline = signal<readonly PrTimelineItem[]>([]);
  const timelineTruncated = signal(false);
  const timelineError = signal<string | null>(null);

  const actionBusy = signal(false);
  const selectedCheck = signal<PrCheck | null>(null);
  const checkDetails = signal<PrCheckDetails | null>(null);
  const checkDetailsLoading = signal(false);
  const checkDetailsError = signal<string | null>(null);

  const data = createDiffResource(workspaceId, () => "pr", () => daemon.getDiff(workspaceId(), "base"));

  let statusSeq = 0;
  const loadTimeline = async (status: PrStatus) => {
    if (!prPort || !status.number || !status.repoOwner || !status.repoName) {
      batch(() => {
        timeline.set([]);
        timelineError.set(null);
        timelineTruncated.set(false);
        loadingTimeline.set(false);
      });
      return;
    }
    const seq = statusSeq;
    batch(() => {
      loadingTimeline.set(true);
      timelineError.set(null);
    });
    try {
      const res = await prPort.getPrTimeline(workspaceId(), {
        prNumber: status.number,
        repoOwner: status.repoOwner,
        repoName: status.repoName,
      });
      if (seq !== statusSeq) return;
      batch(() => {
        timeline.set(res.items);
        timelineTruncated.set(res.truncated);
        timelineError.set(res.error);
        loadingTimeline.set(false);
      });
    } catch (error) {
      if (seq !== statusSeq) return;
      batch(() => {
        timelineError.set(formatPrError(error));
        loadingTimeline.set(false);
      });
    }
  };

  const loadStatus = async (preferCached = false) => {
    if (!prPort) return;
    const seq = ++statusSeq;
    batch(() => {
      loadingStatus.set(true);
      statusError.set(null);
    });
    try {
      const res = await prPort.getPrStatus(workspaceId(), preferCached);
      if (seq !== statusSeq) return;
      batch(() => {
        prStatus.set(res.status);
        statusError.set(res.error);
        loadingStatus.set(false);
      });
      if (res.status) {
        void loadTimeline(res.status);
      } else {
        batch(() => {
          timeline.set([]);
          timelineError.set(null);
        });
      }
    } catch (error) {
      if (seq !== statusSeq) return;
      batch(() => {
        statusError.set(formatPrError(error));
        loadingStatus.set(false);
      });
    }
  };

  effect(() => {
    void workspaceId();
    if (prPort) {
      queueMicrotask(() => void loadStatus(false));
    }
  });

  const openCheckDetails = async (check: PrCheck) => {
    if (!prPort) return;
    const status = prStatus();
    if (!check.checkRunId && !check.workflowRunId) {
      if (check.url) void openUrl(check.url).catch((error) => failure.set(errorMessage(error)));
      return;
    }
    batch(() => {
      selectedCheck.set(check);
      checkDetails.set(null);
      checkDetailsError.set(null);
      checkDetailsLoading.set(true);
    });
    try {
      const details = await prPort.getCheckDetails(workspaceId(), {
        repoOwner: status?.repoOwner,
        repoName: status?.repoName,
        checkRunId: check.checkRunId,
        workflowRunId: check.workflowRunId,
        changeRequestNumber: status?.number ?? undefined,
      });
      batch(() => {
        checkDetails.set(details);
        checkDetailsLoading.set(false);
      });
    } catch (error) {
      batch(() => {
        checkDetailsError.set(formatPrError(error));
        checkDetailsLoading.set(false);
      });
    }
  };

  const runPrUpdate = async (status: PrStatus, action: "ready" | "close") => {
    if (!prPort || actionBusy()) return;
    const label = action === "ready" ? "Mark ready for review" : "Close pull request";
    const description =
      action === "ready"
        ? `Mark #${status.number ?? ""} ready for review?`
        : `Close pull request #${status.number ?? ""}?`;
    const answer = await AlertDialog.show({
      title: `${label}?`,
      description,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "run", label: action === "ready" ? "Mark ready" : "Close", role: action === "close" ? "destructive" : undefined },
      ],
    });
    if (answer.action !== "run") return;
    actionBusy.set(true);
    try {
      await prPort.updatePr(workspaceId(), status.url, action);
      toast.success(action === "ready" ? "Pull request marked ready" : "Pull request closed");
      await loadStatus(false);
    } catch (error) {
      await AlertDialog.show({
        title: `${label} failed`,
        description: formatPrError(error),
        actions: [{ id: "ok", label: "OK" }],
      });
    } finally {
      actionBusy.set(false);
    }
  };

  const runAutoMerge = async (enabled: boolean, mergeMethod?: "merge" | "squash" | "rebase") => {
    if (!prPort || actionBusy()) return;
    const title = enabled ? `Enable auto-merge (${mergeMethod ?? "squash"})?` : "Disable auto-merge?";
    const description = enabled
      ? "The pull request will merge automatically once required checks pass, or immediately if they already have."
      : "Auto-merge will be turned off for this pull request.";
    const answer = await AlertDialog.show({
      title,
      description,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "run", label: enabled ? "Enable" : "Disable" },
      ],
    });
    if (answer.action !== "run") return;
    actionBusy.set(true);
    try {
      await prPort.setAutoMerge(workspaceId(), enabled, mergeMethod);
      toast.success(enabled ? "Auto-merge enabled" : "Auto-merge disabled");
      await loadStatus(false);
    } catch (error) {
      await AlertDialog.show({
        title: "Auto-merge update failed",
        description: formatPrError(error),
        actions: [{ id: "ok", label: "OK" }],
      });
    } finally {
      actionBusy.set(false);
    }
  };

  const displayTitle = () => prStatus()?.title ?? badgePr()?.title ?? "";
  const displayUrl = () => prStatus()?.url ?? badgePr()?.url ?? "";
  const displayNumber = () => prStatus()?.number ?? badgePr()?.number ?? null;
  const displayState = () => {
    const s = prStatus();
    if (s) return s.isMerged ? "merged" : s.isDraft ? "draft" : s.state.toLowerCase();
    return badgePr()?.state ?? "";
  };
  const isOpen = () => {
    const st = displayState();
    return st === "open" || st === "draft";
  };
  const overviewScroll = createScrollEdgeBounds();

  return (
    <View class="min-h-0 flex-1 flex-col bg-background">
      <If when={displayUrl() || prStatus()}>
        <View class="gap-2 px-4 py-3">
          <View class="flex-row items-center gap-3">
            <View class={`size-5 rounded-full border-2 ${checks().ring}`} />
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="truncate text-sm font-medium text-foreground">{displayTitle()}</Text>
              <Text class="truncate text-xs text-muted-foreground">
                {`#${displayNumber() ?? ""} · ${displayState()} · ${badgePr()?.checksSummary ?? checks().label}`}
              </Text>
            </View>
            <If when={prPort}>
              <ToolAction
                icon={RefreshIcon}
                label="Refresh pull request"
                onPress={() => void loadStatus(false)}
              />
            </If>
            <If when={displayUrl()}>
              <ToolAction
                icon={ExternalLinkIcon}
                label="Open pull request"
                onPress={() => void openUrl(displayUrl()).catch((error) => failure.set(errorMessage(error)))}
              />
            </If>
            <GitActionsMenu workspaceId={workspaceId()} />
          </View>
          <If when={prPort}>
            <View class="flex-row items-center justify-between gap-2 pt-1">
              <SegmentedControl
                value={viewMode()}
                onValueChange={(value) => {
                  if (value === "overview" || value === "diff") viewMode.set(value);
                }}
              >
                <SegmentedControlItem value="overview">Overview</SegmentedControlItem>
                <SegmentedControlItem value="diff">Diff</SegmentedControlItem>
              </SegmentedControl>
              <If when={prStatus()?.headRefName}>
                <Text class="truncate font-mono text-xs text-muted-foreground">
                  {`${prStatus()!.headRefName} → ${prStatus()!.baseRefName}`}
                </Text>
              </If>
            </View>
          </If>
          <If when={failure()}>
            <Text class="text-xs text-destructive">{failure()}</Text>
          </If>
        </View>
      </If>

      <If
        when={prPort && viewMode() === "overview"}
        else={
          <DiffSurface
            ctx={props.ctx}
            data={data}
            emptyLabel="No changes against the base branch"
            toolbarStart={
              <If when={!displayUrl()}>
                <Text class="min-w-0 truncate px-1 text-sm text-muted-foreground">No pull request yet</Text>
              </If>
            }
            toolbarEnd={
              <If when={!displayUrl()}>
                <GitActionsMenu workspaceId={workspaceId()} />
              </If>
            }
          />
        }
      >
        <View class="relative min-h-0 flex-1">
        <Scroll
          class="flex-1"
          onScroll={overviewScroll.onScroll}
          onLayout={overviewScroll.onLayout}
        >
          <View class="gap-5 p-4" onLayout={overviewScroll.onContentLayout}>
            <If when={loadingStatus() && !prStatus()}>
              <View class="items-center justify-center py-8">
                <Spinner tint={token("muted-foreground")} />
              </View>
            </If>

            <If when={statusError()}>
              {(msg) => (
                <View class="gap-2 rounded-lg bg-muted p-4">
                  <Text class="text-xs text-destructive">{msg()}</Text>
                  <View class="flex-row">
                    <Button size="sm" variant="outline" onPress={() => void loadStatus(false)}>
                      Retry
                    </Button>
                  </View>
                </View>
              )}
            </If>

            <If when={!loadingStatus() && !statusError() && !prStatus()}>
              <View class="gap-1.5 py-4">
                <Text class="text-sm font-medium text-foreground">No pull request yet</Text>
                <Text class="text-xs text-muted-foreground">
                  Create a pull request from the Git actions menu to track checks and comments here.
                </Text>
              </View>
            </If>

            <If when={prStatus()}>
              {(status) => (
                <View class="gap-5">
                  {/* Status badges & actions */}
                  <If when={(mayUpdate() || mayAutoMerge()) && isOpen()}>
                    <View class="flex-row flex-wrap items-center gap-2">
                      <If when={status().isDraft && mayUpdate()}>
                        <Button
                          size="sm"
                          disabled={actionBusy()}
                          onPress={() => void runPrUpdate(status(), "ready")}
                        >
                          Mark ready
                        </Button>
                      </If>
                      <If when={status().autoMergeEnabled && mayAutoMerge()}>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={actionBusy()}
                          onPress={() => void runAutoMerge(false)}
                        >
                          Disable auto-merge
                        </Button>
                      </If>
                      <If when={!status().autoMergeEnabled && mayAutoMerge()}>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={actionBusy()}
                          onPress={() => void runAutoMerge(true, "squash")}
                        >
                          Auto-merge (squash)
                        </Button>
                      </If>
                      <If when={mayUpdate()}>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={actionBusy()}
                          onPress={() => void runPrUpdate(status(), "close")}
                        >
                          Close PR
                        </Button>
                      </If>
                    </View>
                  </If>

                  {/* Checks */}
                  <View class="gap-2">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs font-semibold text-foreground">Checks</Text>
                      <Text class="text-xs text-muted-foreground">{status().checks.length}</Text>
                    </View>
                    <If
                      when={status().checks.length > 0}
                      else={
                        <Text class="text-xs text-muted-foreground">No checks reported.</Text>
                      }
                    >
                      <View class="gap-1">
                        <Each of={status().checks} key={(c) => `${c.checkRunId ?? c.name}`}>
                          {(check) => (
                            <View
                              role="button"
                              onPress={() => void openCheckDetails(check())}
                              class="flex-row items-center gap-2.5 rounded-lg px-3 py-2.5 hover:bg-ait-hover active:bg-muted"
                            >
                              <View class={`size-2 rounded-full ${checkDotClass(check().status)}`} />
                              <View class="min-w-0 flex-1">
                                <Text class="truncate text-xs font-medium text-foreground">
                                  {check().name}
                                </Text>
                                <If when={check().workflow}>
                                  {(wf) => (
                                    <Text class="truncate text-xs text-muted-foreground">{wf()}</Text>
                                  )}
                                </If>
                              </View>
                              <If when={check().duration}>
                                {(dur) => (
                                  <Text class="text-xs text-muted-foreground">{dur()}</Text>
                                )}
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>

                  {/* Timeline & comments */}
                  <View class="gap-2">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-xs font-semibold text-foreground">Comments & timeline</Text>
                      <If when={timeline().length > 0}>
                        <Text class="text-xs text-muted-foreground">{timeline().length}</Text>
                      </If>
                    </View>

                    <If when={loadingTimeline()}>
                      <View class="items-center justify-center py-4">
                        <Spinner tint={token("muted-foreground")} />
                      </View>
                    </If>

                    <If when={timelineError()}>
                      {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
                    </If>

                    <If when={!loadingTimeline() && !timelineError() && timeline().length === 0}>
                      <Text class="text-xs text-muted-foreground">No comments or reviews yet.</Text>
                    </If>

                    <If when={timeline().length > 0}>
                      <View class="gap-2">
                        <Each of={timeline()} key={(item) => item.id}>
                          {(item) => (
                            <View class="gap-1.5 rounded-lg bg-muted p-3">
                              <View class="flex-row items-center justify-between gap-2">
                                <View class="min-w-0 flex-1 flex-row items-center gap-2">
                                  <Text class="truncate text-xs font-semibold text-foreground">
                                    {item().author}
                                  </Text>
                                  <If when={item().reviewState}>
                                    {(st) => (
                                      <Badge size="sm" variant="outline">
                                        {st().replace("_", " ")}
                                      </Badge>
                                    )}
                                  </If>
                                </View>
                                <Text class="text-xs text-muted-foreground">
                                  {formatAge(item().createdAt)}
                                </Text>
                              </View>
                              <If when={item().location}>
                                {(loc) => (
                                  <Text class="truncate font-mono text-xs text-muted-foreground">
                                    {loc().line ? `${loc().path}:${loc().line}` : loc().path}
                                  </Text>
                                )}
                              </If>
                              <If when={item().body.trim().length > 0}>
                                <Text class="text-xs text-foreground">{item().body}</Text>
                              </If>
                            </View>
                          )}
                        </Each>
                        <If when={timelineTruncated()}>
                          <Text class="text-xs text-muted-foreground">
                            Some older items were omitted.
                          </Text>
                        </If>
                      </View>
                    </If>
                  </View>
                </View>
              )}
            </If>
          </View>
        </Scroll>
        <ScrollEdgeFade edge="top" floating active={!overviewScroll.atTop()} />
        <ScrollEdgeFade edge="bottom" floating active={!overviewScroll.atBottom()} />
        </View>
      </If>

      {/* Check details dialog */}
      <Dialog
        open={selectedCheck() !== null}
        onOpenChange={(open) => {
          if (!open) selectedCheck.set(null);
        }}
      >
        <DialogContent width={520}>
          <DialogHeader>
            <DialogTitle>{selectedCheck()?.name ?? "Check details"}</DialogTitle>
          </DialogHeader>
          <View class="gap-3">
            <If when={checkDetailsLoading()}>
              <View class="items-center justify-center py-6">
                <Spinner tint={token("muted-foreground")} />
              </View>
            </If>
            <If when={checkDetailsError()}>
              {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
            </If>
            <If when={checkDetails()}>
              {(d) => (
                <Scroll class="max-h-80">
                  <View class="gap-3">
                    <If when={d().outputTitle}>
                      {(t) => <Text class="text-sm font-medium text-foreground">{t()}</Text>}
                    </If>
                    <If when={d().outputSummary}>
                      {(s) => <Text class="text-xs text-foreground">{s()}</Text>}
                    </If>
                    <If when={d().annotations.length > 0}>
                      <View class="gap-1.5">
                        <Text class="text-xs font-semibold text-foreground">Annotations</Text>
                        <Each of={d().annotations} key={(a, i) => `${a.path ?? ""}:${a.startLine ?? 0}:${i}`}>
                          {(ann) => (
                            <View class="gap-0.5 rounded-md bg-muted p-2">
                              <If when={ann().path}>
                                {(p) => (
                                  <Text class="font-mono text-xs text-muted-foreground">
                                    {ann().startLine ? `${p()}:${ann().startLine}` : p()}
                                  </Text>
                                )}
                              </If>
                              <If when={ann().message}>
                                {(m) => <Text class="text-xs text-foreground">{m()}</Text>}
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                    <If when={d().outputText}>
                      {(txt) => (
                        <View class="rounded-md bg-muted p-2">
                          <Text class="font-mono text-xs text-foreground">{txt()}</Text>
                        </View>
                      )}
                    </If>
                  </View>
                </Scroll>
              )}
            </If>
          </View>
          <DialogFooter>
            <If when={selectedCheck()?.url || checkDetails()?.url}>
              <Button
                variant="outline"
                onPress={() => {
                  const target = checkDetails()?.url ?? selectedCheck()?.url;
                  if (target) void openUrl(target);
                }}
              >
                Open logs
              </Button>
            </If>
            <Button variant="ghost" onPress={() => selectedCheck.set(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </View>
  );
}

export const pullRequestPanelRegistration: PanelRegistration<"pull_request"> = {
  kind: "pull_request",
  allowedZones: ["right", "center"],
  singleton: true,
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Pull request",
  render: (ctx) => <PullRequestPanel ctx={ctx} />,
};
