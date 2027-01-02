import { computed, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";
import type { TextViewStyles } from "nsh/base";

import {
  AitStoreContext,
  compensateUiFontScale,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_UI_FONT_SIZE,
  reasoningTargetFontSize,
  type PanelHostZone,
  type ToolDetailDensity,
  type WorkDetailLevel,
  type WorkspaceTabTarget,
} from "@/contracts";
import { effectiveMonoFontFamily } from "@/theme";
import {
  OverflowText,
  TextView,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceTitle,
} from "@/ui";

import { createToolSheetState, ToolDetailSheet } from "./ToolDetailViews";
import { ToolCallRow } from "./tools";
import {
  effectiveAutoExpandReasoning,
  extractReasoningFirstLine,
  formatDurationMs,
  formatToolTitle,
  projectWorkGroup,
  resolveEffectiveWorkDetailLevel,
  summarizeToolCallsOverview,
  type ProcessStreamItem,
  type ThoughtDisplayMode,
  type ThoughtStreamItem,
  type ToolCallStreamItem,
  type TurnActivityState,
  type WorkDetailExpansionStore,
} from "./work-details";

export {
  formatDurationMs,
  summarizeToolCallsOverview,
  type ThoughtStreamItem,
  type ToolCallStreamItem,
};

function computeReasoningStyles(
  bodyFontSize: number,
  uiFontSize: number,
): TextViewStyles | undefined {
  const mono = effectiveMonoFontFamily();
  if (
    bodyFontSize === DEFAULT_BODY_FONT_SIZE &&
    uiFontSize === DEFAULT_UI_FONT_SIZE &&
    !mono
  ) {
    return undefined;
  }
  const target = reasoningTargetFontSize(bodyFontSize);
  const pt = compensateUiFontScale(target, uiFontSize);
  return {
    root: {
      fontSize: pt,
      lineHeight: Math.round(pt * 1.5),
    },
    ...(mono
      ? {
          code: { fontFamily: mono },
          codeBlockCode: { fontFamily: mono },
        }
      : {}),
  };
}

function thoughtTitle(thought: ThoughtStreamItem): string {
  if (thought.streaming) return "Thinking...";
  const dur = formatDurationMs(thought.elapsedMs);
  return dur ? `Thought for ${dur}` : "Thought";
}

function filterVisibleProcessItems(
  items: readonly ProcessStreamItem[],
  pendingPlanIds: ReadonlySet<string>,
): readonly ProcessStreamItem[] {
  let changed = false;
  const out: ProcessStreamItem[] = [];
  for (const item of items) {
    if (item.kind === "thought") {
      if (!item.streaming && item.text.trim().length === 0) {
        changed = true;
        continue;
      }
      out.push(item);
      continue;
    }
    if (item.pendingPlanPermissionId && pendingPlanIds.has(item.pendingPlanPermissionId)) {
      changed = true;
      continue;
    }
    out.push(item);
  }
  return changed ? out : items;
}

// ============================================================================
// Unified WorkGroup (all 4 work-detail modes)
// ============================================================================

export interface WorkGroupProps {
  readonly groupId: string;
  readonly agentId: string;
  readonly items: readonly ProcessStreamItem[];
  readonly closedByFollowingItem: boolean;
  readonly turnState?: TurnActivityState;
  readonly detailLevel?: WorkDetailLevel;
  readonly expansionStore?: WorkDetailExpansionStore;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

/**
 * Renders a contiguous sequence of `thought` and `tool_call` items within one turn according to
 * the active `WorkDetailLevel` (Compact / Standard / Detailed / Verbose):
 * - Preserves manual expand/collapse per group and per item across mode switches.
 * - Keeps errors, pending approvals, and active questions visible in every mode.
 * - Never rebuilds timeline rows when switching modes.
 */
export function WorkGroup(props: WorkGroupProps) {
  const store = AitStoreContext();
  const sheet = createToolSheetState();
  const localGroupOpenSig = signal<boolean | null>(null);
  const localItemOpenMap = new Map<string, ReturnType<typeof signal<boolean | null>>>();

  const groupOpenSig = () =>
    props.expansionStore ? props.expansionStore.groupSignal(props.groupId) : localGroupOpenSig;

  const itemOpenSig = (itemId: string) => {
    if (props.expansionStore) return props.expansionStore.itemSignal(itemId);
    let sig = localItemOpenMap.get(itemId);
    if (!sig) {
      sig = signal<boolean | null>(null);
      localItemOpenMap.set(itemId, sig);
    }
    return sig;
  };

  const isCompact = computed(() => horizontalSizeClass() === "compact");

  const workspaceCwd = computed(() => {
    const agent = store.agentById(props.agentId);
    if (!agent) return undefined;
    return store.workspaceById(agent.workspaceId)?.path;
  });

  const resolveAgentTitle = (targetId: string): string | undefined => {
    const owner = store.agentById(props.agentId);
    const direct = store.agentById(targetId, owner?.serverId);
    if (direct?.title) return direct.title;
    if (owner) {
      const scoped = store.agentById(`${owner.serverId}/${targetId}`, owner.serverId);
      if (scoped?.title) return scoped.title;
      const suffix = `/${targetId}`;
      for (const candidate of store.agentsForWorkspace(owner.workspaceId, owner.serverId)) {
        if (candidate.id === targetId || candidate.id.endsWith(suffix)) {
          if (candidate.title) return candidate.title;
        }
      }
    }
    return undefined;
  };

  const level = computed<WorkDetailLevel>(
    () =>
      props.detailLevel ??
      resolveEffectiveWorkDetailLevel(props.agentId, store.settings().toolDetailDensity),
  );

  const visibleItems = computed(() => {
    const pendingPlanIds = new Set(
      store
        .pendingPermissions(props.agentId)
        .filter((p) => p.kind === "plan")
        .map((p) => p.id),
    );
    return filterVisibleProcessItems(props.items, pendingPlanIds);
  });

  const resolvedTurnState = computed<TurnActivityState>(
    () =>
      props.turnState ?? {
        turnId: props.items[0]?.turnId ?? "",
        isActive: props.items.some((item) =>
          item.kind === "thought"
            ? item.streaming
            : item.status === "running" || item.status === "pending",
        ),
        isCompleted: !props.items.some((item) =>
          item.kind === "thought"
            ? item.streaming
            : item.status === "running" || item.status === "pending",
        ),
        hasError: props.items.some((item) => item.kind === "tool_call" && item.status === "error"),
        waitingApproval: props.items.some(
          (item) => item.kind === "tool_call" && item.status === "pending",
        ),
      },
  );

  const projection = computed(() =>
    projectWorkGroup({
      items: visibleItems(),
      level: level(),
      turnState: resolvedTurnState(),
      closedByFollowingItem: props.closedByFollowingItem,
      autoExpandReasoning: store.settings().autoExpandReasoning,
      manualGroupOpen: groupOpenSig()(),
      hasOpenItem: () => visibleItems().some((item) => itemOpenSig(item.id)() === true),
    }),
  );

  const combinedThoughtText = computed(() =>
    visibleItems()
      .filter((item): item is ThoughtStreamItem => item.kind === "thought")
      .map((t) => t.text.trim())
      .filter((t) => t.length > 0)
      .join("\n\n"),
  );

  const thoughtCount = computed(
    () => visibleItems().filter((item) => item.kind === "thought").length,
  );

  const isAnyThoughtStreaming = computed(() =>
    visibleItems().some((item) => item.kind === "thought" && item.streaming),
  );

  const singleTool = computed<ToolCallStreamItem | null>(() => {
    const items = visibleItems();
    if (items.length === 1 && items[0]!.kind === "tool_call") {
      return items[0]!;
    }
    return null;
  });

  const combinedHeaderText = computed(() => {
    const p = projection();
    if (p.headerLiveDetail) {
      if (p.isSingleTool) return p.headerLiveDetail;
      return `${p.headerTitle} · ${p.headerLiveDetail}`;
    }
    if (p.isSingleTool) {
      const only = singleTool();
      if (only && (only.status === "error" || only.status === "pending")) {
        return formatToolTitle(only, true);
      }
    }
    return p.headerTitle;
  });

  function renderThoughtRow(
    thought: () => ThoughtStreamItem,
    displayMode: () => ThoughtDisplayMode,
  ) {
    const openSig = () => itemOpenSig(thought().id);
    const isOpen = () => {
      const manual = openSig()();
      if (manual !== null) return manual;
      return displayMode() === "expanded_full";
    };
    const preview = () => {
      if (isOpen() || displayMode() !== "collapsed_preview") return null;
      return extractReasoningFirstLine(thought().text);
    };

    return (
      <TraceCollapsible open={isOpen()} onOpenChange={(open) => openSig().set(open)}>
        <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
          <TraceLine
            status={thought().streaming ? "running" : undefined}
            style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
          >
            <TraceTitle
              class="text-sm text-muted-foreground"
              style={{ fontSize: 14, lineHeight: 20 }}
            >
              {thoughtTitle(thought())}
            </TraceTitle>
            <If when={preview() != null}>
              <TraceDescription
                class="min-w-0 flex-1 truncate text-muted-foreground/80"
                style={{ fontSize: 13, lineHeight: 20 }}
              >
                {preview() ?? ""}
              </TraceDescription>
            </If>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <View class="pl-3 pt-1.5 pb-1">
            <TextView
              markdown={thought().text.trim()}
              selectable
              options={{ streaming: thought().streaming }}
              styles={computeReasoningStyles(
                store.settings().bodyFontSize,
                store.settings().uiFontSize,
              )}
              class="text-xs text-muted-foreground"
            />
          </View>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    );
  }

  function renderToolRow(
    tool: () => ToolCallStreamItem,
    opts?: {
      readonly dense?: () => boolean;
      readonly controlledOpen?: () => boolean;
      readonly onOpenChange?: (open: boolean) => void;
    },
  ) {
    const dense = () => (opts?.dense ? opts.dense() : projection().denseToolTitles);
    const openSig = () => itemOpenSig(tool().id);
    const isOpen = () =>
      opts?.controlledOpen ? opts.controlledOpen() : (openSig()() ?? false);
    const setOpen = (open: boolean) => {
      if (opts?.onOpenChange) opts.onOpenChange(open);
      else openSig().set(open);
    };

    return (
      <ToolCallRow
        tool={tool()}
        agentId={props.agentId}
        dense={dense()}
        open={isOpen()}
        onOpenChange={setOpen}
        compact={isCompact()}
        cwd={workspaceCwd()}
        resolveAgentTitle={resolveAgentTitle}
        onOpenTarget={props.onOpenTarget}
        onInspectCompact={(title, detail, subtitle) => sheet.open(title, detail, subtitle)}
      />
    );
  }

  function renderItemRow(item: () => ProcessStreamItem) {
    return (
      <If
        when={item().kind === "thought"}
        else={renderToolRow(() => item() as ToolCallStreamItem)}
      >
        {renderThoughtRow(
          () => item() as ThoughtStreamItem,
          () => projection().thoughtDisplay,
        )}
      </If>
    );
  }

  return (
    <If when={visibleItems().length > 0}>
      <View class="gap-1">
        <If
          when={projection().presentation === "flat"}
          else={
            <If
              when={projection().isThoughtOnly}
              else={
                <If
                  when={projection().isSingleTool && singleTool() != null}
                  else={
                    <View class="gap-0.5">
                      <Trace>
                        {/* A springing list would be drawn over the rows that take its place. */}
                        <TraceCollapsible
                          reveal={
                            !projection().surfacesOnCollapse &&
                            projection().headerReasoningPreview == null
                          }
                          open={projection().groupExpanded}
                          onOpenChange={(open) => groupOpenSig().set(open)}
                        >
                          <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
                            <TraceLine
                              status={projection().status === "error" ? undefined : projection().status}
                              style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
                            >
                              <OverflowText
                                text={combinedHeaderText()}
                                align="start"
                                shrink
                                trigger="hover"
                                class="text-sm text-muted-foreground"
                                style={{ fontSize: 14, lineHeight: 20 }}
                                fadeWidth={20}
                                surfaceToken="background"
                              />
                              <If when={projection().durationLabel.length > 0}>
                                <TraceDescription
                                  class="text-muted-foreground"
                                  style={{ fontSize: 13, lineHeight: 20 }}
                                >
                                  {projection().durationLabel}
                                </TraceDescription>
                              </If>
                            </TraceLine>
                          </TraceCollapsibleTrigger>
                          <TraceCollapsibleContent>
                            <View class="pl-3 pt-1 gap-0.5">
                              <If
                                when={isCompact()}
                                else={
                                  <Scroll style={{ maxHeight: 400 }}>
                                    <Trace>
                                      <Each of={visibleItems()} key={(item) => item.id}>
                                        {(item) => renderItemRow(item)}
                                      </Each>
                                    </Trace>
                                  </Scroll>
                                }
                              >
                                <Trace>
                                  <Each of={visibleItems()} key={(item) => item.id}>
                                    {(item) => renderItemRow(item)}
                                  </Each>
                                </Trace>
                              </If>
                            </View>
                          </TraceCollapsibleContent>
                        </TraceCollapsible>
                      </Trace>

                      <If
                        when={
                          !projection().groupExpanded &&
                          projection().headerReasoningPreview != null
                        }
                      >
                        <Text class="truncate pl-3 text-xs text-muted-foreground/80">
                          {projection().headerReasoningPreview ?? ""}
                        </Text>
                      </If>

                      {/* Errors, waiting approvals, and questions stay visible even when collapsed. */}
                      <If when={projection().surfacedItems.length > 0}>
                        <View class="pl-3">
                          <Trace>
                            <Each of={projection().surfacedItems} key={(t) => t.id}>
                              {(tool) =>
                                renderToolRow(tool, {
                                  dense: () => true,
                                })
                              }
                            </Each>
                          </Trace>
                        </View>
                      </If>
                    </View>
                  }
                >
                  <Trace>
                    {renderToolRow(() => singleTool()!, {
                      controlledOpen: () => projection().groupExpanded,
                      onOpenChange: (open) => groupOpenSig().set(open),
                    })}
                  </Trace>
                </If>
              }
            >
              <Trace>
                <TraceCollapsible
                  open={projection().groupExpanded}
                  onOpenChange={(open) => groupOpenSig().set(open)}
                >
                  <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
                    <TraceLine
                      status={projection().status}
                      style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
                    >
                      <TraceTitle
                        class="text-sm text-muted-foreground"
                        style={{ fontSize: 14, lineHeight: 20 }}
                      >
                        {projection().headerTitle}
                      </TraceTitle>
                      <If when={thoughtCount() > 1}>
                        <TraceDescription
                          class="text-muted-foreground"
                          style={{ fontSize: 13, lineHeight: 20 }}
                        >
                          {`${thoughtCount()}`}
                        </TraceDescription>
                      </If>
                      <If when={projection().headerReasoningPreview != null}>
                        <TraceDescription
                          class="min-w-0 flex-1 truncate text-muted-foreground/80"
                          style={{ fontSize: 13, lineHeight: 20 }}
                        >
                          {projection().headerReasoningPreview ?? ""}
                        </TraceDescription>
                      </If>
                    </TraceLine>
                  </TraceCollapsibleTrigger>
                  <TraceCollapsibleContent>
                    <View class="pl-3 pt-1.5 pb-1">
                      <TextView
                        markdown={combinedThoughtText()}
                        selectable
                        options={{ streaming: isAnyThoughtStreaming() }}
                        styles={computeReasoningStyles(
                          store.settings().bodyFontSize,
                          store.settings().uiFontSize,
                        )}
                        class="text-xs text-muted-foreground"
                      />
                    </View>
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              </Trace>
            </If>
          }
        >
          <Trace>
            <Each of={visibleItems()} key={(item) => item.id}>
              {(item) => renderItemRow(item)}
            </Each>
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

// ============================================================================
// Compatibility Wrappers (ThinkingGroup & ToolCallGroup)
// ============================================================================

export interface ThinkingGroupProps {
  readonly thoughts: readonly ThoughtStreamItem[];
  readonly agentId?: string;
}

export function ThinkingGroup(props: ThinkingGroupProps) {
  const store = AitStoreContext();
  const level = computed(() =>
    resolveEffectiveWorkDetailLevel(props.agentId, store.settings().toolDetailDensity),
  );
  const expandSig = signal<boolean | null>(null);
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
    const manual = expandSig();
    if (manual !== null) return manual;
    return effectiveAutoExpandReasoning(level(), store.settings().autoExpandReasoning);
  });
  const preview = computed(() => {
    if (isOpen() || level() === "compact") return null;
    return extractReasoningFirstLine(combinedText());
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
          <TraceCollapsible open={isOpen()} onOpenChange={(open) => expandSig.set(open)}>
            <TraceCollapsibleTrigger style={{ maxWidth: "100%" }}>
              <TraceLine
                status={isStreaming() ? "running" : undefined}
                style={{ minHeight: 28, paddingVertical: 4, flexShrink: 1 }}
              >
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
                <If when={preview() != null}>
                  <TraceDescription
                    class="min-w-0 flex-1 truncate text-muted-foreground/80"
                    style={{ fontSize: 13, lineHeight: 20 }}
                  >
                    {preview() ?? ""}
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
                  styles={computeReasoningStyles(
                    store.settings().bodyFontSize,
                    store.settings().uiFontSize,
                  )}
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

export function ToolCallGroup(props: ToolCallGroupProps) {
  return (
    <WorkGroup
      groupId={`tool-group-${props.tools[0]?.turnId ?? ""}-${props.tools[0]?.id ?? ""}`}
      agentId={props.agentId}
      items={props.tools}
      closedByFollowingItem={false}
      detailLevel={props.density}
      onOpenTarget={props.onOpenTarget}
    />
  );
}
