// Status bar context occupancy indicator (Session group, off by default because Composer has
// the same ring). Matches upstream `vendor/ait/apps/mobile/src/status-bar/session-group.tsx`.

import { Canvas, computed, Text, token, View } from "nsh";

import { ContextWindowDetails } from "@/stream";
import { Popover, PopoverContent, PopoverTrigger, tooltipBubble } from "@/ui";

import { useShell } from "./actions";

const RING_SIZE = 14;
const RING_STROKE = 2;
const WARN_PERCENT = 80;
const CRITICAL_PERCENT = 90;

function formatCompactTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`;
  return String(count);
}

export function StatusBarContext(props: { readonly visible: boolean; readonly showLabel: boolean }) {
  const shell = useShell();
  const { store } = shell;

  const focusedAgent = computed(() => {
    const panel = shell.currentPanel();
    if (!panel || panel.target.kind !== "agent") return null;
    const agent = store.agentById(panel.target.agentId, panel.serverId);
    if (!agent || !agent.contextUsage) return null;
    return {
      serverId: panel.serverId,
      agentId: panel.target.agentId,
      usage: agent.contextUsage,
    };
  });

  const percent = computed(() => {
    const u = focusedAgent()?.usage;
    if (!u) return 0;
    return Math.max(0, Math.min(100, u.percent));
  });
  const shown = computed(() => Math.round(percent()));
  const isCritical = computed(() => percent() > CRITICAL_PERCENT);
  const isWarn = computed(() => percent() >= WARN_PERCENT);

  const label = computed(() => {
    const u = focusedAgent()?.usage;
    if (!u) return "Context window";
    return `Context ${shown()}% · ${formatCompactTokens(u.usedTokens)} / ${formatCompactTokens(u.maxTokens)}`;
  });

  return (
    <If when={props.visible ? focusedAgent() : null}>
      {(info) => (
        <Popover>
          <PopoverTrigger>
            <View
              role="button"
              accessibilityLabel={`Context ${shown()}%`}
              tooltip={tooltipBubble(label())}
              class="min-h-[26px] shrink-0 flex-row items-center gap-1.5 rounded-md px-1.5 hover:bg-foreground/6"
            >
              <Canvas
                style={{ width: RING_SIZE, height: RING_SIZE }}
                draw={(cx, { width, height }) => {
                  const radius = Math.min(width, height) / 2 - RING_STROKE / 2 - 0.5;
                  const start = -Math.PI / 2;
                  cx.lineWidth = RING_STROKE;
                  cx.strokeStyle = token("muted-foreground");
                  cx.globalAlpha = 0.4;
                  cx.beginPath();
                  cx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
                  cx.stroke();
                  cx.globalAlpha = 1;
                  if (percent() <= 0) return;
                  cx.lineCap = "round";
                  cx.strokeStyle = token(
                    isCritical() ? "destructive" : isWarn() ? "warning" : "foreground",
                  );
                  cx.beginPath();
                  cx.arc(
                    width / 2,
                    height / 2,
                    radius,
                    start,
                    start + (Math.PI * 2 * percent()) / 100,
                  );
                  cx.stroke();
                }}
              />
              <If when={props.showLabel}>
                <Text
                  class={`text-xs ${
                    isCritical()
                      ? "font-medium text-destructive"
                      : isWarn()
                        ? "font-medium text-warning"
                        : "text-muted-foreground"
                  }`}
                >
                  {`${shown()}%`}
                </Text>
              </If>
            </View>
          </PopoverTrigger>
          <PopoverContent side="top" align="end">
            <ContextWindowDetails
              serverId={info().serverId}
              agentId={info().agentId}
              context={info().usage}
            />
          </PopoverContent>
        </Popover>
      )}
    </If>
  );
}
