import { Canvas, horizontalSizeClass, signal, Text, token, View } from "nsh";

import type { AgentContextUsage } from "@/contracts";
import { ContextWindowDetails } from "@/stream";
import { isMobileLayout } from "@/theme";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  tooltipBubble,
} from "@/ui";

import { formatTokens } from "./logic";

const LABEL = "Context window details";

/** From here on the ring turns to the warning colour and says how full the window is. */
const WARN_PERCENT = 80;

/**
 * A small ring for the composer: compact ring inside the bar on mobile, quiet pill under the
 * composer on desktop. Pressing it opens the details with the timeline export (a sheet on a phone,
 * as the original). Without usage data it stays reachable as a bare track so export is always one
 * press away.
 */
export function ContextWindowMeter(props: {
  serverId: string;
  agentId: string;
  usage: AgentContextUsage | null;
  /** `"pill"` shows the percentage beside the ring in a subtle pill under the desktop composer. */
  variant?: "ring" | "pill";
}) {
  const sheet = signal(false);
  const pill = () => props.variant === "pill";
  const percent = () => Math.max(0, Math.min(100, props.usage?.percent ?? 0));
  const detail = () => {
    const usage = props.usage;
    return usage
      ? `Context ${Math.round(percent())}% · ${formatTokens(usage.usedTokens)} / ${formatTokens(usage.maxTokens)}`
      : "Context window";
  };

  const ringSize = () => (isMobileLayout() ? 20 : pill() ? 14 : 16);
  const showPercent = () => (pill() ? props.usage != null : percent() >= WARN_PERCENT);

  const ring = () => (
    <View
      role="image"
      accessible
      accessibilityLabel={detail()}
      class={`${isMobileLayout() ? "h-9 min-w-9" : pill() ? "h-5" : "h-6 min-w-6"} flex-row items-center justify-center gap-1.5`}
    >
      <Canvas
        style={{ width: ringSize(), height: ringSize() }}
        draw={(cx, { width, height }) => {
          const radius = Math.min(width, height) / 2 - 1.5;
          const start = -Math.PI / 2;
          cx.lineWidth = pill() ? 2 : 2.5;
          cx.strokeStyle = token("muted-foreground");
          // The track: 3:1 against the surface, and well short of the progress drawn over it.
          cx.globalAlpha = 0.7;
          cx.beginPath();
          cx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
          cx.stroke();
          cx.globalAlpha = 1;
          if (percent() <= 0) return;
          cx.lineCap = "round";
          cx.strokeStyle = token(percent() >= WARN_PERCENT ? "warning" : "foreground");
          cx.beginPath();
          cx.arc(width / 2, height / 2, radius, start, start + (Math.PI * 2 * percent()) / 100);
          cx.stroke();
        }}
      />
      <If when={showPercent()}>
        <Text class={`text-xs ${percent() >= WARN_PERCENT ? "text-warning" : "text-muted-foreground"}`}>
          {`${Math.round(percent())}%`}
        </Text>
      </If>
      <If when={pill() && props.usage == null}>
        <Text class="text-xs text-muted-foreground">Context</Text>
      </If>
    </View>
  );
  const details = () => (
    <ContextWindowDetails serverId={props.serverId} agentId={props.agentId} context={props.usage} />
  );

  return (
    <If
      when={horizontalSizeClass() === "compact"}
      else={
        <Popover>
          {/* An element child is the trigger itself: its name and tooltip go on it, not on the part. */}
          <PopoverTrigger>
            <View
              role="button"
              accessible
              focusable
              accessibilityLabel={LABEL}
              tooltip={tooltipBubble(detail())}
              class={
                pill()
                  ? "h-6 flex-row items-center justify-center rounded-full bg-ait-card-header px-2 hover:bg-ait-hover"
                  : "h-7 min-w-7 items-center justify-center rounded-md hover:bg-muted"
              }
            >
              {ring()}
            </View>
          </PopoverTrigger>
          <PopoverContent side="top" align="end">
            {details()}
          </PopoverContent>
        </Popover>
      }
    >
      <Button
        size="sm"
        pill
        variant="ghost"
        accessibilityLabel={LABEL}
        style={showPercent() ? { paddingHorizontal: 10 } : { width: 36, minWidth: 36, paddingHorizontal: 0 }}
        onPress={() => sheet.set(true)}
      >
        {ring()}
      </Button>
      <Sheet open={sheet()} onOpenChange={(next) => sheet.set(next)}>
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>Context window</SheetTitle>
          </SheetHeader>
          <View class="px-4 pb-4">
            <ContextWindowDetails
              serverId={props.serverId}
              agentId={props.agentId}
              context={props.usage}
              titled={false}
            />
          </View>
        </SheetContent>
      </Sheet>
    </If>
  );
}
