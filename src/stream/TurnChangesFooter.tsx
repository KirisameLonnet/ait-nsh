import { cleanup, Clipboard, computed, effect, signal, Text, token, View } from "nsh";

import {
  DaemonClientContext,
  type DiffFileSummary,
  type PanelHostZone,
  type TurnChangesSummary,
  type WorkspaceTabTarget,
} from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  Icon,
  IconAction,
  iconActionGap,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  WorkingDot,
  tooltipBubble,
  CopyIcon,
  CheckIcon,
  SplitIcon,
  FileDiffIcon,
  ChevronRightIcon,
  ChevronDownIcon,
} from "@/ui";

import {
  StreamBoxDisclosure,
  type DisclosureMotionState,
} from "./stream-disclosure-motion";
import { formatDurationMs } from "./ThinkingTrace";
import { StreamSelectionContext } from "./stream-selection";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatClockTime(timestampMs?: number, nowMs: number = Date.now()): string {
  if (timestampMs == null || !Number.isFinite(timestampMs)) return "";
  const d = new Date(timestampMs);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  // Calendar days, not blocks of 24 hours; rounded, as a day is 23 or 25 hours at a clock change.
  const now = new Date(nowMs);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  if (days === 0) return time;
  if (days >= 1 && days <= 6) return `${WEEKDAYS[d.getDay()]} ${time}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${time}`;
}

function diffStatusGlyph(status: DiffFileSummary["status"]): string {
  switch (status) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "?";
    default:
      return "M";
  }
}

function diffStatusClass(status: DiffFileSummary["status"]): string {
  switch (status) {
    case "added":
    case "untracked":
      return "text-primary";
    case "deleted":
      return "text-destructive";
    default:
      return "text-muted-foreground";
  }
}

export interface TurnChangesCardProps {
  readonly agentId: string;
  readonly changes: TurnChangesSummary;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly onMotionProbe?: (state: DisclosureMotionState) => void;
}

/**
 * Quiet collapsible per-turn changed files strip:
 * collapsed state shows only an icon, file count, and short `+N -M` numbers.
 * Clicking any file row jumps directly to `{ kind: "turn_file_diff", turnId, path }`.
 */
export function TurnChangesCard(props: TurnChangesCardProps) {
  const daemon = DaemonClientContext();
  const expandedSig = signal(false);
  const rewindingSig = signal(false);

  const fileCount = computed(() => props.changes.files.length);

  async function handleRevertCheckpoint() {
    if (rewindingSig()) return;
    rewindingSig.set(true);
    try {
      await daemon.rewindAgent(props.agentId, props.changes.turnId, "files");
    } finally {
      rewindingSig.set(false);
    }
  }

  return (
    <If when={fileCount() > 0}>
      <View
        style={{ userSelect: "none" }}
        class={
          isMobileLayout()
            ? "rounded-2xl bg-muted/35 overflow-hidden"
            : expandedSig()
              ? "rounded-(--radius) bg-muted/45 overflow-hidden"
              : "overflow-hidden"
        }
      >
        <StreamBoxDisclosure
          open={expandedSig()}
          protectFocus={false}
          onOpenChange={(open) => expandedSig.set(open)}
          onMotionProbe={props.onMotionProbe}
          header={
            <View
              role="button"
              onPress={() => expandedSig.update((v) => !v)}
              class={
                isMobileLayout()
                  ? "min-h-[44px] flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-80"
                  : expandedSig()
                    ? "flex-row items-center justify-between gap-3 px-3 py-2 hover:bg-ait-hover active:opacity-80"
                    : "self-start flex-row items-center gap-2.5 rounded-md py-1.5 pr-2 hover:bg-ait-hover active:opacity-80"
              }
            >
              <View
                class={
                  isMobileLayout() || expandedSig()
                    ? "flex-row items-center gap-2.5 flex-1 min-w-0"
                    : "flex-row items-center gap-2.5"
                }
              >
                <Icon
                  icon={FileDiffIcon}
                  size={13}
                  tint={token("muted-foreground")}
                />
                <Text class="text-xs font-mono text-muted-foreground">
                  {String(fileCount())}
                </Text>
                <Text class="text-xs font-mono text-success">
                  {`+${props.changes.totalAdditions}`}
                </Text>
                <Text class="text-xs font-mono text-destructive">
                  {`-${props.changes.totalDeletions}`}
                </Text>
              </View>
              <Icon
                icon={expandedSig() ? ChevronDownIcon : ChevronRightIcon}
                size={13}
                tint={token("muted-foreground")}
              />
            </View>
          }
        >
          <View
            class={
              isMobileLayout()
                ? "border-t border-border/60 px-2 py-1.5 gap-0.5"
                : "px-2 pt-0.5 pb-2 gap-0.5"
            }
          >
            <Each of={props.changes.files} key={(f) => f.path}>
              {(file) => (
                <View
                  role="button"
                  onPress={() =>
                    props.onOpenTarget?.(
                      {
                        kind: "turn_file_diff",
                        agentId: props.agentId,
                        turnId: props.changes.turnId,
                        path: file().path,
                      },
                      "center",
                    )
                  }
                  class={
                    isMobileLayout()
                      ? "min-h-[44px] flex-row items-center justify-between gap-2 rounded-xl px-3 py-2.5 hover:bg-ait-hover active:opacity-80"
                      : "flex-row items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-ait-hover active:opacity-80"
                  }
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Text
                      class={`w-3.5 text-xs font-mono font-semibold ${diffStatusClass(file().status)}`}
                    >
                      {diffStatusGlyph(file().status)}
                    </Text>
                    <Text
                      class="flex-1 text-xs font-mono text-foreground"
                      style={{ numberOfLines: 1 }}
                    >
                      {file().path}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-xs font-mono text-success">
                      {`+${file().additions}`}
                    </Text>
                    <Text class="text-xs font-mono text-destructive">
                      {`-${file().deletions}`}
                    </Text>
                  </View>
                </View>
              )}
            </Each>

            <If when={props.changes.checkpointAvailable}>
              <View class="flex-row justify-end pt-1">
                <Button
                  size="sm"
                  variant="ghost"
                  pending={rewindingSig()}
                  onPress={() => {
                    void handleRevertCheckpoint();
                  }}
                >
                  Revert files
                </Button>
              </View>
            </If>
          </View>
        </StreamBoxDisclosure>
      </View>
    </If>
  );
}

export interface LiveElapsedProps {
  readonly startedAt: number;
}

/**
 * Live ticking elapsed timer while a turn is running.
 */
export function LiveElapsed(props: LiveElapsedProps) {
  const streamSelection = StreamSelectionContext();
  const nowSig = signal(Date.now());

  effect(() => {
    const start = props.startedAt;
    void start;
    const timer = setInterval(() => {
      if (streamSelection?.isActive()) return;
      nowSig.set(Date.now());
    }, 250);
    cleanup(() => clearInterval(timer));
  });

  const label = computed(() => {
    const diff = Math.max(0, nowSig() - props.startedAt);
    return formatDurationMs(diff);
  });

  return (
    <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>{label()}</Text>
  );
}

export interface TurnFooterProps {
  readonly agentId: string;
  readonly turnId: string;
  readonly markdown: string;
  readonly streaming: boolean;
  readonly startedAt: number;
  readonly elapsedMs?: number;
  readonly completedAt?: number;
  readonly outcome?: "completed" | "failed" | "canceled";
  readonly waitingApproval?: boolean;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

/**
 * Low-noise Turn footer bar:
 * - Running: spinner + live ticking short duration + icon-only Fork menu.
 * - Completed: icon-only Copy (1.5s check icon), icon-only Fork menu (with timestamp inside),
 *   and `"Worked for <duration>"` (plus failed/canceled state) showing completion clock on hover or press.
 */
export function TurnFooter(props: TurnFooterProps) {
  const daemon = DaemonClientContext();

  const copiedSig = signal(false);
  const showTimestampSig = signal(false);
  const hoveredSig = signal(false);
  const forkingSig = signal(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    if (copyTimer != null) clearTimeout(copyTimer);
  });

  function handleCopy() {
    void Clipboard.write({ text: props.markdown })
      .catch(() => Clipboard.writeText(props.markdown))
      .finally(() => {
        copiedSig.set(true);
        if (copyTimer != null) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          copiedSig.set(false);
        }, 1500);
      });
  }

  async function handleFork(newWorkspace: boolean) {
    if (forkingSig()) return;
    forkingSig.set(true);
    try {
      const forked = await daemon.forkAgent(props.agentId, {
        turnId: props.turnId,
        newWorkspace,
      });
      if (!newWorkspace) {
        props.onOpenTarget?.({ kind: "agent", agentId: forked.id }, "center");
      }
    } finally {
      forkingSig.set(false);
    }
  }

  const outcomeLabel = computed(() => {
    if (props.outcome === "failed") return "Failed";
    if (props.outcome === "canceled") return "Canceled";
    return "";
  });

  const clockLabel = computed(() =>
    props.completedAt != null ? formatClockTime(props.completedAt) : "",
  );

  const timingText = computed(() => {
    if ((showTimestampSig() || hoveredSig()) && clockLabel().length > 0) {
      return clockLabel();
    }
    if (props.elapsedMs != null) {
      return `Worked for ${formatDurationMs(props.elapsedMs)}`;
    }
    return clockLabel();
  });

  // The row's visible edge is the body text's: every action takes just its icon's room.
  const forkMenu = (label: string) => (
    <Menu>
      <MenuTrigger>
        <IconAction
          icon={SplitIcon}
          label={label}
          classList={{ "opacity-50": forkingSig() }}
        />
      </MenuTrigger>
      <MenuContent>
        <MenuItem
          icon={SplitIcon}
          onSelect={() => {
            void handleFork(false);
          }}
        >
          Fork in a new tab
        </MenuItem>
        <MenuItem
          icon={SplitIcon}
          onSelect={() => {
            void handleFork(true);
          }}
        >
          Fork in a new workspace
        </MenuItem>
      </MenuContent>
    </Menu>
  );

  return (
    <If
      when={props.streaming}
      else={
        <View class={`flex-row items-center ${iconActionGap()}`} style={{ userSelect: "none" }}>
          <IconAction
            icon={copiedSig() ? CheckIcon : CopyIcon}
            label={copiedSig() ? "Copied" : "Copy message"}
            onPress={handleCopy}
          />
          {forkMenu("Fork turn")}

          <If when={outcomeLabel().length > 0}>
            <Text
              class={`text-xs font-medium ${
                props.outcome === "failed" ? "text-destructive" : "text-muted-foreground"
              }`}
            >
              {outcomeLabel()}
            </Text>
          </If>

          <If when={timingText().length > 0}>
            <View
              role="button"
              accessibilityLabel={
                clockLabel().length > 0 && props.elapsedMs != null
                  ? `Worked for ${formatDurationMs(props.elapsedMs)}, ended ${clockLabel()}`
                  : timingText()
              }
              tooltip={clockLabel().length > 0 ? tooltipBubble(clockLabel()) : undefined}
              onMouseEnter={() => hoveredSig.set(true)}
              onMouseLeave={() => hoveredSig.set(false)}
              hitSlop={isMobileLayout() ? 14 : 6}
              onPress={() => showTimestampSig.update((v) => !v)}
              class="active:opacity-75"
            >
              <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>{timingText()}</Text>
            </View>
          </If>
        </View>
      }
    >
      <View class={`flex-row items-center ${iconActionGap()}`} style={{ userSelect: "none" }}>
        <View class="flex-row items-center gap-2">
          <WorkingDot />
          <LiveElapsed startedAt={props.startedAt} />
        </View>
        {forkMenu("Fork running turn")}
      </View>
    </If>
  );
}
