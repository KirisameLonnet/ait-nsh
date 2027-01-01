import { Canvas, computed, horizontalSizeClass, signal, Text, token, View } from "nsh";

import { AitStoreContext, type AgentContextUsage } from "@/contracts";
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
import { usageWindowPercent } from "@/usage";

import { formatTokens } from "./logic";

const LABEL = "Context window details";

/** From here on the ring turns to the warning colour (yellow) and says how full the window is. */
const WARN_PERCENT = 80;
/** Above this point the ring escalates to the theme's critical colour (red). */
const CRITICAL_PERCENT = 90;

function formatCostShort(usd: number): string {
  return `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`;
}

/**
 * Unified context ring inside the composer bottom bar (both desktop and mobile).
 * Normally renders only the ring; at >=80% turns warning color and shows the percentage beside it.
 * Hovering shows a concise one-line summary (tokens, cost, quota); pressing opens full details
 * including cache breakdown, provider limits and session export.
 */
export function ContextWindowMeter(props: {
  serverId: string;
  agentId: string;
  usage: AgentContextUsage | null;
}) {
  const store = AitStoreContext();
  const sheet = signal(false);
  const percent = () => Math.max(0, Math.min(100, props.usage?.percent ?? 0));

  const quotaSummary = computed(() => {
    const providerId = store.agentById(props.agentId, props.serverId)?.providerId;
    if (!providerId) return null;
    const reports = store.usageReports(props.serverId).filter((r) => r.providerId === providerId);
    const win = reports.flatMap((r) => r.windows)[0];
    if (!win) return null;
    const left = Math.max(0, Math.round(100 - usageWindowPercent(win)));
    return `${win.label} ${left}% left`;
  });

  const detail = computed(() => {
    const parts: string[] = [];
    const usage = props.usage;
    if (usage) {
      parts.push(`Context ${Math.round(percent())}%`);
      parts.push(`${formatTokens(usage.usedTokens)} / ${formatTokens(usage.maxTokens)}`);
      if (usage.costUsd != null) parts.push(formatCostShort(usage.costUsd));
    } else {
      parts.push("Context window");
    }
    const quota = quotaSummary();
    if (quota) parts.push(quota);
    return parts.join(" · ");
  });

  const ringSize = () => (isMobileLayout() ? 20 : 17);
  const showPercent = () => props.usage != null && percent() >= WARN_PERCENT;
  const isCritical = () => props.usage != null && percent() > CRITICAL_PERCENT;

  const ring = () => (
    <View
      role="image"
      accessible
      accessibilityLabel={detail()}
      class={`${isMobileLayout() ? "h-9 min-w-9" : "h-7 min-w-7"} shrink-0 flex-row items-center justify-center gap-1`}
    >
      <Canvas
        style={{ width: ringSize(), height: ringSize() }}
        draw={(cx, { width, height }) => {
          const stroke = isMobileLayout() ? 2.4 : 2.1;
          const radius = Math.min(width, height) / 2 - stroke / 2 - 0.5;
          const start = -Math.PI / 2;
          cx.lineWidth = stroke;
          cx.strokeStyle = token("muted-foreground");
          cx.globalAlpha = 0.45;
          cx.beginPath();
          cx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
          cx.stroke();
          cx.globalAlpha = 1;
          if (percent() <= 0) return;
          cx.lineCap = "round";
          cx.strokeStyle = token(
            isCritical() ? "destructive" : percent() >= WARN_PERCENT ? "warning" : "foreground",
          );
          cx.beginPath();
          cx.arc(width / 2, height / 2, radius, start, start + (Math.PI * 2 * percent()) / 100);
          cx.stroke();
        }}
      />
      <If when={showPercent()}>
        <Text class={`text-xs font-medium ${isCritical() ? "text-destructive" : "text-warning"}`}>
          {`${Math.round(percent())}%`}
        </Text>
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
          <PopoverTrigger>
            <View
              role="button"
              accessible
              focusable
              accessibilityLabel={LABEL}
              tooltip={tooltipBubble(detail())}
              class={`h-7 min-w-7 shrink-0 flex-row items-center justify-center rounded-full hover:bg-ait-hover ${
                showPercent() ? "px-1.5" : ""
              }`}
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
          <View class="pb-2">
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
