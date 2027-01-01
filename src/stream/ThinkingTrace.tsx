import { computed, horizontalSizeClass, Scroll, signal, token, View } from "nsh";

import {
  AitStoreContext,
  type PanelHostZone,
  type StreamItem,
  type ToolCallStatus,
  type ToolDetailDensity,
  type WorkspaceTabTarget,
} from "@/contracts";
import {
  IconButton,
  OverflowText,
  TextView,
  Trace,
  TraceButton,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
  type IconNode,
  type TraceStatus,
} from "@/ui";

const ICON_OPEN_FILE: IconNode = [
  ["path", { d: "M15 3h6v6" }],
  ["path", { d: "M10 14 21 3" }],
  ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }],
];

function toolFilePath(item: ToolCallStreamItem): string | null {
  const d = item.detail;
  if (d.kind === "read" || d.kind === "edit" || d.kind === "write") {
    return d.path || null;
  }
  return null;
}

import { createToolSheetState, ToolDetailBody, ToolDetailSheet } from "./ToolDetailViews";

export type ThoughtStreamItem = Extract<StreamItem, { kind: "thought" }>;
export type ToolCallStreamItem = Extract<StreamItem, { kind: "tool_call" }>;

export function formatDurationMs(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

function mapTraceStatus(status: ToolCallStatus): TraceStatus | undefined {
  switch (status) {
    case "running":
      return "running";
    case "pending":
      return "pending";
    case "error":
      return "error";
    default:
      return undefined;
  }
}

function basenameOf(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function quietToolTitle(item: ToolCallStreamItem, dense: boolean): string {
  if (dense && item.summary && item.summary.trim().length > 0) return item.summary;
  const d = item.detail;
  switch (d.kind) {
    case "shell":
      return dense ? `Ran ${d.command}` : "Ran command";
    case "edit":
      return `Edited ${basenameOf(d.path)}`;
    case "write":
      return `Wrote ${basenameOf(d.path)}`;
    case "read":
      return `Read ${basenameOf(d.path)}`;
    case "search":
      return dense ? `Searched ${d.query}` : "Searched workspace";
    case "fetch":
      return "Fetched URL";
    case "sub_agent":
      return d.title || "Sub-agent";
    case "worktree_setup":
      return d.step || "Setup worktree";
    case "plain_text":
      return d.label ?? item.toolName;
    case "unknown":
      return d.rawName || item.toolName;
  }
}

/**
 * Computes the quiet single-line summary for `overview` density:
 * e.g. `"Edited 2 files · Ran 3 commands · Read 4 files"`.
 */
export function summarizeToolCallsOverview(tools: readonly ToolCallStreamItem[]): string {
  let edited = 0;
  let ran = 0;
  let read = 0;
  let searched = 0;
  let fetched = 0;
  let subagents = 0;
  let other = 0;

  for (const t of tools) {
    switch (t.detail.kind) {
      case "edit":
      case "write":
        edited++;
        break;
      case "shell":
        ran++;
        break;
      case "read":
        read++;
        break;
      case "search":
        searched++;
        break;
      case "fetch":
        fetched++;
        break;
      case "sub_agent":
        subagents++;
        break;
      default:
        other++;
        break;
    }
  }

  const parts: string[] = [];
  if (edited > 0) parts.push(`Edited ${edited} ${edited === 1 ? "file" : "files"}`);
  if (ran > 0) parts.push(`Ran ${ran} ${ran === 1 ? "command" : "commands"}`);
  if (read > 0) parts.push(`Read ${read} ${read === 1 ? "file" : "files"}`);
  if (searched > 0) parts.push(`Searched ${searched} ${searched === 1 ? "query" : "queries"}`);
  if (fetched > 0) parts.push(`Fetched ${fetched} ${fetched === 1 ? "URL" : "URLs"}`);
  if (subagents > 0) parts.push(`${subagents} ${subagents === 1 ? "sub-agent" : "sub-agents"}`);
  if (other > 0) parts.push(`${other} ${other === 1 ? "step" : "steps"}`);

  return parts.length > 0 ? parts.join(" · ") : `${tools.length} tool calls`;
}

export interface ThinkingGroupProps {
  readonly thoughts: readonly ThoughtStreamItem[];
}

/**
 * Merges all `thought` items within a single Turn into one collapsible `<TraceCollapsible>`.
 * Honors `settings().autoExpandReasoning` by default while allowing manual expand/collapse.
 */
export function ThinkingGroup(props: ThinkingGroupProps) {
  const store = AitStoreContext();
  const manualOpenSig = signal<boolean | null>(null);

  const isStreaming = computed(() => props.thoughts.some((t) => t.streaming));
  const combinedText = computed(() =>
    props.thoughts
      .map((t) => t.text.trim())
      .filter((t) => t.length > 0)
      .join("\n\n"),
  );
  const totalElapsedMs = computed(() => {
    let total = 0;
    let hasAny = false;
    for (const t of props.thoughts) {
      if (t.elapsedMs != null) {
        total += t.elapsedMs;
        hasAny = true;
      }
    }
    return hasAny ? total : undefined;
  });

  const isOpen = computed(() => {
    const manual = manualOpenSig();
    if (manual !== null) return manual;
    return store.settings().autoExpandReasoning;
  });

  const headerTitle = computed(() => {
    if (isStreaming()) return "Thinking...";
    const dur = formatDurationMs(totalElapsedMs());
    return dur ? `Thought for ${dur}` : "Thought";
  });

  return (
    <If when={props.thoughts.length > 0}>
      <View>
        <Trace>
          <TraceCollapsible
            open={isOpen()}
            onOpenChange={(open) => manualOpenSig.set(open)}
          >
            <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
              <TraceLine
                status={isStreaming() ? "running" : undefined}
                style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
              >
                <If when={isStreaming()}>
                  <TraceIcon />
                </If>
                <TraceTitle
                  class="text-sm text-muted-foreground"
                  style={{ fontSize: 14, lineHeight: 20 }}
                >
                  {headerTitle()}
                </TraceTitle>
                <If when={props.thoughts.length > 1}>
                  <TraceDescription
                    class="text-muted-foreground"
                    style={{ fontSize: 13, lineHeight: 20 }}
                  >
                    {`${props.thoughts.length}`}
                  </TraceDescription>
                </If>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <View class="pl-3 pt-1.5 pb-1">
                <TextView
                  markdown={combinedText()}
                  selectable
                  options={{ streaming: isStreaming() }}
                  class="text-xs text-muted-foreground"
                />
              </View>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      </View>
    </If>
  );
}

export interface ToolCallGroupProps {
  readonly agentId: string;
  readonly tools: readonly ToolCallStreamItem[];
  readonly density?: ToolDetailDensity;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

/**
 * Renders a group of `tool_call` items using `shadcn-nsh` `<Trace>`:
 * - Automatically filters out pending plan calls currently owned by `PlanCard` in `pendingPermissions`.
 * - `overview` density folds adjacent calls into one quiet summary line (`Edited N files · Ran M commands · Read K files`).
 * - `detailed` density lists each tool row directly.
 * - Desktop expands inline (capped at `400pt` internal scroll); compact mobile opens `<ToolDetailSheet>`.
 */
export function ToolCallGroup(props: ToolCallGroupProps) {
  const store = AitStoreContext();
  const sheet = createToolSheetState();
  const overviewOpenSig = signal(false);

  const visibleTools = computed(() => {
    const pendingPlanIds = new Set(
      store
        .pendingPermissions(props.agentId)
        .filter((p) => p.kind === "plan")
        .map((p) => p.id),
    );
    if (pendingPlanIds.size === 0) return props.tools;
    return props.tools.filter(
      (t) =>
        !t.pendingPlanPermissionId ||
        !pendingPlanIds.has(t.pendingPlanPermissionId),
    );
  });

  const density = computed<ToolDetailDensity>(
    () => props.density ?? store.settings().toolDetailDensity,
  );

  const isCompact = computed(() => horizontalSizeClass() === "compact");

  const groupStatus = computed<TraceStatus | undefined>(() => {
    const list = visibleTools();
    if (list.some((t) => t.status === "running")) return "running";
    if (list.some((t) => t.status === "error")) return "error";
    if (list.every((t) => t.status === "pending")) return "pending";
    return undefined;
  });

  const summaryText = computed(() => summarizeToolCallsOverview(visibleTools()));

  const totalDurationText = computed(() => {
    let sum = 0;
    let any = false;
    for (const t of visibleTools()) {
      if (t.durationMs != null) {
        sum += t.durationMs;
        any = true;
      }
    }
    return any ? formatDurationMs(sum) : "";
  });

  function renderToolRow(tool: () => ToolCallStreamItem) {
    const dur = () => formatDurationMs(tool().durationMs);
    const title = () => quietToolTitle(tool(), density() === "detailed");
    const meta = () => {
      const parts: string[] = [];
      if (tool().source === "orchestrator") parts.push("orchestrator");
      const d = dur();
      if (d) parts.push(d);
      return parts.join(" · ");
    };

    return (
      <If
        when={isCompact()}
        else={
          <TraceCollapsible>
            <View class="flex-row items-center gap-1">
              <View class="min-w-0 flex-1">
                <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
                  <TraceLine
                    status={mapTraceStatus(tool().status)}
                    style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
                  >
                    <If when={tool().status === "running"}>
                      <TraceIcon />
                    </If>
                    <OverflowText
                      text={title()}
                      align="start"
                      shrink
                      trigger="hover"
                      class={
                        tool().status === "error"
                          ? "text-sm text-destructive"
                          : "text-sm text-muted-foreground"
                      }
                      style={{ fontSize: 14, lineHeight: 20 }}
                      fadeWidth={20}
                      surfaceToken="background"
                    />
                    <If when={meta().length > 0}>
                      <TraceDescription
                        class="text-muted-foreground"
                        style={{ fontSize: 13, lineHeight: 20 }}
                      >
                        {meta()}
                      </TraceDescription>
                    </If>
                  </TraceLine>
                </TraceCollapsibleTrigger>
              </View>
              <If when={toolFilePath(tool()) && props.onOpenTarget != null}>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={ICON_OPEN_FILE}
                  accessibilityLabel="Open file"
                  onPress={() => {
                    const path = toolFilePath(tool());
                    if (path) {
                      props.onOpenTarget?.({ kind: "file", path }, "center");
                    }
                  }}
                />
              </If>
            </View>
            <TraceCollapsibleContent>
              <View class="pl-3 pt-1.5 pb-1">
                <Scroll style={{ maxHeight: 400 }}>
                  <ToolDetailBody
                    detail={tool().detail}
                    agentId={props.agentId}
                    onOpenTarget={props.onOpenTarget}
                    maxHeight={360}
                  />
                </Scroll>
              </View>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        }
      >
        <TraceButton
          status={mapTraceStatus(tool().status)}
          hitSlop={4}
          style={{ minHeight: 32, paddingVertical: 4 }}
          accessibilityLabel={`Inspect ${title()}${tool().status === "running" ? ", running" : ""}`}
          onPress={() => sheet.open(title(), tool().detail, meta() || undefined)}
        >
          <If when={tool().status === "running"}>
            <TraceIcon />
          </If>
          <OverflowText
            text={title()}
            align="start"
            shrink
            trigger="hover"
            class={
              tool().status === "error"
                ? "text-sm text-destructive"
                : "text-sm text-muted-foreground"
            }
            style={{ fontSize: 14, lineHeight: 20 }}
            fadeWidth={20}
            surfaceToken="background"
          />
          <If when={meta().length > 0}>
            <TraceDescription
              class="text-muted-foreground"
              style={{ fontSize: 13, lineHeight: 20 }}
            >
              {meta()}
            </TraceDescription>
          </If>
        </TraceButton>
      </If>
    );
  }

  return (
    <If when={visibleTools().length > 0}>
      <View class="gap-1">
        <If
          when={density() === "overview" && visibleTools().length > 1}
          else={
            <Trace>
              <Each of={visibleTools()} key={(t) => t.id}>
                {(tool) => renderToolRow(tool)}
              </Each>
            </Trace>
          }
        >
          <Trace>
            <TraceCollapsible
              open={overviewOpenSig()}
              onOpenChange={(open) => overviewOpenSig.set(open)}
            >
              <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
                <TraceLine
                  status={groupStatus()}
                  style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
                >
                  <If when={groupStatus() === "running"}>
                    <TraceIcon />
                  </If>
                  <OverflowText
                    text={summaryText()}
                    align="start"
                    shrink
                    trigger="hover"
                    class={
                      groupStatus() === "error"
                        ? "text-sm text-destructive"
                        : "text-sm text-muted-foreground"
                    }
                    style={{ fontSize: 14, lineHeight: 20 }}
                    fadeWidth={20}
                    surfaceToken="background"
                  />
                  <If when={totalDurationText().length > 0}>
                    <TraceDescription
                      class="text-muted-foreground"
                      style={{ fontSize: 13, lineHeight: 20 }}
                    >
                      {totalDurationText()}
                    </TraceDescription>
                  </If>
                </TraceLine>
              </TraceCollapsibleTrigger>
              <TraceCollapsibleContent>
                <View class="pl-3 pt-1 gap-0.5">
                  <Trace>
                    <Each of={visibleTools()} key={(t) => t.id}>
                      {(tool) => renderToolRow(tool)}
                    </Each>
                  </Trace>
                </View>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>
        </If>

        <ToolDetailSheet
          open={sheet.active() !== null}
          onOpenChange={(open) => {
            if (!open) sheet.close();
          }}
          title={sheet.active()?.title ?? "Tool details"}
          subtitle={sheet.active()?.subtitle}
          detail={sheet.active()?.detail ?? null}
          agentId={props.agentId}
          onOpenTarget={props.onOpenTarget}
        />
      </View>
    </If>
  );
}
