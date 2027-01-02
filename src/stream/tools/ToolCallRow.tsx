// Unified tool step row: leading tool icon (swapping in-place to expand chevron on hover/open),
// tool name + faded single-line summary, native running shimmer, live elapsed time (>3s),
// and borderless collapsible expansion.

import {
  cleanup,
  computed,
  effect,
  reduceMotion,
  signal,
  Text,
  token,
  View,
} from "nsh";
import { Collapsible as BaseCollapsible } from "nsh/base";

import type {
  PanelHostZone,
  ToolCallDetail,
  ToolCallStatus,
  WorkspaceTabTarget,
} from "@/contracts";
import {
  BotIcon,
  BrainIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeIcon,
  Icon,
  IconButton,
  type IconNode,
  MicIcon,
  PencilIcon,
  SearchIcon,
  SparklesIcon,
  SquareTerminalIcon,
  TraceButton,
  TraceDescription,
  TriangleAlertIcon,
  WrenchIcon,
  type TraceStatus,
} from "@/ui";

import {
  createDisclosureMotion,
  type DisclosureMotionState,
} from "../stream-disclosure-motion";
import { basenameOf, formatDurationMs, formatToolTitle, type ToolCallStreamItem } from "../work-details";
import { AitBrandMark } from "./AitBrandMark";
import { describeToolCallRow, type ToolRowIconKind } from "./registry";
import { ToolExpandedCard } from "./ToolExpandedCard";
import { ToolShimmerText } from "./ToolShimmerText";

/** Threshold before a running tool displays a live elapsed counter. */
export const LIVE_ELAPSED_THRESHOLD_MS = 3_000;
// Sanity floor (year 2001 in ms) so synthetic fixture timestamps like `7030` count from mount.
const MIN_REAL_EPOCH_MS = 1_000_000_000_000;

export function resolveRunningStartMs(createdAt: number, nowMs: number): number {
  if (Number.isFinite(createdAt) && createdAt >= MIN_REAL_EPOCH_MS && nowMs >= createdAt) {
    return createdAt;
  }
  return nowMs;
}

export function formatLiveElapsed(elapsedMs: number): string {
  if (!Number.isFinite(elapsedMs) || elapsedMs < LIVE_ELAPSED_THRESHOLD_MS) return "";
  const totalSecs = Math.floor(elapsedMs / 1000);
  if (totalSecs < 60) return `${totalSecs}s`;
  const mins = Math.floor(totalSecs / 60);
  const remSecs = totalSecs % 60;
  return `${mins}m ${remSecs}s`;
}

const ROW_ICON_NODES: Readonly<Record<Exclude<ToolRowIconKind, "ait">, IconNode>> = {
  square_terminal: SquareTerminalIcon,
  eye: EyeIcon,
  pencil: PencilIcon,
  search: SearchIcon,
  bot: BotIcon,
  sparkles: SparklesIcon,
  brain: BrainIcon,
  mic_vocal: MicIcon,
  wrench: WrenchIcon,
};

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

export interface ToolCallRowProps {
  readonly tool: ToolCallStreamItem;
  readonly agentId: string;
  readonly dense: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly compact?: boolean;
  readonly cwd?: string;
  readonly resolveAgentTitle?: (agentId: string) => string | undefined;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly onInspectCompact?: (title: string, detail: ToolCallDetail, subtitle?: string) => void;
  /** Optional display-mode key: changes snap without collapse delay. */
  readonly modeKey?: string | number;
  /** Optional test probe exposing the live two-phase disclosure motion state. */
  readonly onMotionProbe?: (state: DisclosureMotionState) => void;
  readonly testID?: string;
}

export function ToolCallRow(props: ToolCallRowProps) {
  const hovered = signal(false);
  const motion = createDisclosureMotion({
    open: () => props.open,
    reveal: () => true,
    modeKey: props.modeKey !== undefined ? () => props.modeKey : undefined,
    protectFocus: () => true,
    onOpenChange: (next) => props.onOpenChange(next),
  });
  props.onMotionProbe?.(motion);
  const isOpen = computed(() => motion.effectiveOpen());
  const summaryOverflowed = signal(false);
  const nowSig = signal(Date.now());
  let runningStartMs: number | null =
    props.tool.status === "running"
      ? resolveRunningStartMs(props.tool.createdAt, nowSig())
      : null;

  let timer: ReturnType<typeof setInterval> | null = null;
  const clearTimer = () => {
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
  };
  cleanup(clearTimer);

  effect(() => {
    if (props.tool.status !== "running") {
      clearTimer();
      runningStartMs = null;
      return;
    }
    if (runningStartMs === null) {
      runningStartMs = resolveRunningStartMs(props.tool.createdAt, Date.now());
    }
    if (timer == null) {
      timer = setInterval(() => {
        nowSig.set(Date.now());
      }, 1000);
    }
    return clearTimer;
  });

  const model = computed(() =>
    describeToolCallRow(props.tool, {
      cwd: props.cwd,
      resolveAgentTitle: props.resolveAgentTitle,
    }),
  );

  const isRunning = computed(() => props.tool.status === "running");
  const isError = computed(() => props.tool.status === "error");
  const isPending = computed(() => props.tool.status === "pending");

  const visibleSummary = computed(() => {
    const m = model();
    if (props.dense) return m.summary;
    // In Compact mode keep file basenames short and omit long command/query summaries.
    if (m.filePath) return basenameOf(m.filePath);
    return undefined;
  });

  const pathTruncated = computed(() => {
    const fp = model().filePath;
    if (!fp) return false;
    const summary = visibleSummary();
    if (!summary) return true;
    if (summary.endsWith("…")) return true;
    if (!props.dense && fp.includes("/")) return true;
    return summaryOverflowed();
  });

  const liveElapsed = computed(() => {
    if (!isRunning()) return "";
    const start = runningStartMs ?? resolveRunningStartMs(props.tool.createdAt, nowSig());
    return formatLiveElapsed(Math.max(0, nowSig() - start));
  });

  const metaLabel = computed(() => {
    const parts: string[] = [];
    if (props.tool.source === "orchestrator") parts.push("orchestrator");
    if (isRunning()) {
      const elapsed = liveElapsed();
      if (elapsed) parts.push(elapsed);
    } else {
      const dur = formatDurationMs(props.tool.durationMs);
      if (dur) parts.push(dur);
    }
    return parts.join(" · ");
  });

  const sheetTitle = computed(() => {
    const m = model();
    return visibleSummary() ? `${m.displayName} ${visibleSummary()}` : m.displayName;
  });

  const compactA11yLabel = computed(
    () => `Inspect ${formatToolTitle(props.tool, false)}${isRunning() ? ", running" : ""}`,
  );

  const showSwapChevron = computed(() => !props.compact && (hovered() || isOpen()));

  const rowId = () => props.testID ?? `tool-row-${props.tool.id}`;

  const renderLeadingIcon = () => (
    <View
      testID={`${rowId()}-icon`}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 16,
        height: 16,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <If
        when={showSwapChevron()}
        else={
          <If
            when={isError()}
            else={
              <If
                when={model().icon === "ait"}
                else={
                  <Icon
                    icon={ROW_ICON_NODES[model().icon as Exclude<ToolRowIconKind, "ait">]}
                    size={14}
                    tint={
                      isRunning() && reduceMotion()
                        ? token("primary")
                        : isRunning()
                          ? token("foreground")
                          : token("muted-foreground")
                    }
                  />
                }
              >
                <AitBrandMark size={14} />
              </If>
            }
          >
            <Icon icon={TriangleAlertIcon} size={14} tint={token("destructive")} />
          </If>
        }
      >
        <View
          testID={`${rowId()}-chevron`}
          style={{
            width: 16,
            height: 16,
            alignItems: "center",
            justifyContent: "center",
            transform: [{ rotate: isOpen() ? "90deg" : "0deg" }],
            transitionProperty: reduceMotion() ? "none" : "transform",
            transitionDuration: reduceMotion() ? 0 : 120,
          }}
        >
          <Icon
            icon={ChevronRightIcon}
            size={14}
            tint={isError() ? token("destructive") : token("foreground")}
          />
        </View>
      </If>
    </View>
  );

  return (
    <If
      when={Boolean(props.compact)}
      else={
        <BaseCollapsible
          open={motion.boxOpen()}
          reveal={motion.revealEnabled()}
          revealSpring={motion.revealSpring()}
          style={{ alignItems: "stretch", minWidth: 0, width: "100%" }}
          content={
            <View
              class="pt-1.5 pb-1"
              onFocusIn={motion.handleFocusIn}
              onFocusOut={motion.handleFocusOut}
              style={{ opacity: motion.contentOpacity }}
            >
              <ToolExpandedCard
                testID={`${rowId()}-card`}
                tool={props.tool}
                model={model()}
                agentId={props.agentId}
                pathTruncated={pathTruncated()}
                onOpenTarget={props.onOpenTarget}
              />
            </View>
          }
        >
          <View class="flex-row items-center gap-1" style={{ minWidth: 0, width: "100%" }}>
            <View
              testID={rowId()}
              accessible
              role="button"
              accessibilityLabel={`${model().displayName}${visibleSummary() ? ` ${visibleSummary()}` : ""}${isRunning() ? ", running" : ""}`}
              accessibilityState={{
                expanded: isOpen(),
                ...(isRunning() ? { busy: true } : {}),
                ...(isError() ? { invalid: true } : {}),
              }}
              class={`group min-w-0 flex-1 flex-row items-center rounded-md ${isPending() ? "opacity-60" : ""}`}
              style={{
                minHeight: 28,
                paddingVertical: 4,
                columnGap: 8,
                cursor: "pointer",
              }}
              onPress={() => motion.handleTriggerChange()}
              onMouseEnter={() => hovered.set(true)}
              onMouseLeave={() => hovered.set(false)}
            >
              {renderLeadingIcon()}
              <ToolShimmerText
                testID={`${rowId()}-text`}
                displayName={model().displayName}
                summary={visibleSummary()}
                running={isRunning()}
                hovered={hovered()}
                expanded={isOpen()}
                onSummaryOverflowChange={(overflows) => summaryOverflowed.set(overflows)}
              />
              <If when={metaLabel().length > 0}>
                <Text
                  testID={`${rowId()}-meta`}
                  class="shrink-0 text-muted-foreground/75"
                  style={{
                    fontSize: 13,
                    lineHeight: 20,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {metaLabel()}
                </Text>
              </If>
            </View>
            <If when={model().filePath != null && props.onOpenTarget != null}>
              <IconButton
                size="sm"
                variant="ghost"
                icon={ExternalLinkIcon}
                accessibilityLabel="Open file"
                onPress={() => {
                  const path = model().filePath;
                  if (path) {
                    props.onOpenTarget?.({ kind: "file", path }, "center");
                  }
                }}
              />
            </If>
          </View>
        </BaseCollapsible>
      }
    >
      <TraceButton
        testID={rowId()}
        status={mapTraceStatus(props.tool.status)}
        hitSlop={4}
        style={{ minHeight: 32, paddingVertical: 4, width: "100%" }}
        accessibilityLabel={compactA11yLabel()}
        onPress={() =>
          props.onInspectCompact?.(
            sheetTitle(),
            props.tool.detail,
            metaLabel() || undefined,
          )
        }
      >
        {renderLeadingIcon()}
        <ToolShimmerText
          testID={`${rowId()}-text`}
          displayName={model().displayName}
          summary={visibleSummary()}
          running={isRunning()}
        />
        <If when={metaLabel().length > 0}>
          <TraceDescription
            class="text-muted-foreground/75"
            style={{ fontSize: 13, lineHeight: 20 }}
          >
            {metaLabel()}
          </TraceDescription>
        </If>
      </TraceButton>
    </If>
  );
}
