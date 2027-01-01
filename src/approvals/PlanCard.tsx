import { computed, Scroll, signal, Text, View } from "nsh";

import type { PermissionActionOption, PermissionRequest } from "@/contracts";
import { isMobileLayout, desktopLine } from "@/theme";
import {
  ActionBar,
  AIT_SPRING_SNAPPY,
  Badge,
  Button,
  OverflowText,
  ReadingCanvas,
  SpringReveal,
  TextView,
} from "@/ui";

import { answerLocked, PermissionStatus } from "./PermissionStatus";

export interface PlanCardProps {
  readonly request: PermissionRequest;
  readonly errorMessage?: string | null;
  readonly onRespond: (payload: Record<string, unknown>, option?: PermissionActionOption) => void;
  readonly onCheckStatus?: () => void;
  readonly onViewSession?: () => void;
}

function planBadgeTone(
  status: PermissionRequest["planStatus"],
): "warning" | "success" | "destructive" | "neutral" {
  switch (status) {
    case "approved":
      return "success";
    case "rejected":
      return "destructive";
    case "canceled":
      return "neutral";
    default:
      return "warning";
  }
}

function planStatusLabel(status: PermissionRequest["planStatus"]): string {
  switch (status) {
    case "approved":
      return "Approved plan";
    case "rejected":
      return "Rejected plan";
    case "canceled":
      return "Canceled plan";
    default:
      return "Proposed plan";
  }
}

/**
 * Collapsible plan review card with native Markdown `<TextView>` rendering
 * and Implement / Deny approval controls.
 */
export function PlanCard(props: PlanCardProps) {
  const expandedSig = signal(
    (props.request.planStatus ?? "pending") === "pending",
  );

  const isLocked = computed(() => answerLocked(props.request.phase));
  const cardWidth = signal(600);
  const narrowCard = computed(() => isMobileLayout() || cardWidth() < 440);

  const status = computed(() => props.request.planStatus ?? "pending");
  const isActionable = computed(() => status() === "pending");

  const resolvedOptions = computed<readonly PermissionActionOption[]>(() => {
    if (props.request.options.length > 0) return props.request.options;
    return [
      {
        id: "implement",
        label: "Implement",
        emphasis: "primary",
        payload: { decision: "allow", action: "implement" },
      },
      {
        id: "deny",
        label: "Deny",
        emphasis: "ghost",
        payload: { decision: "deny", action: "reject_plan" },
      },
    ];
  });

  const isDeny = (opt: PermissionActionOption) => {
    const id = opt.id.toLowerCase();
    const label = opt.label.toLowerCase();
    const behavior = opt.payload?.behavior ?? opt.payload?.decision;
    return behavior === "deny" || id === "deny" || id === "reject" || label === "deny";
  };

  const orderedOptions = computed<readonly PermissionActionOption[]>(() => {
    const list = resolvedOptions();
    return [
      ...list.filter(isDeny),
      ...list.filter((o) => !isDeny(o) && o.emphasis !== "primary"),
      ...list.filter((o) => !isDeny(o) && o.emphasis === "primary"),
    ];
  });

  const splitOptions = computed(() => {
    const all = orderedOptions();
    if (all.length <= 1) return { secondary: [] as readonly PermissionActionOption[], primary: all[0] ?? null };
    const primaryIdx = all.findIndex((o) => !isDeny(o) && (o.emphasis === "primary" || o.emphasis === "destructive"));
    const idx = primaryIdx >= 0 ? primaryIdx : all.length - 1;
    return {
      secondary: all.filter((_, i) => i !== idx),
      primary: all[idx] ?? null,
    };
  });

  function mapEmphasis(opt: PermissionActionOption) {
    if (isDeny(opt)) return "secondary" as const;
    switch (opt.emphasis) {
      case "primary":
        return "default" as const;
      case "outline":
        return "outline" as const;
      case "destructive":
        return "destructive" as const;
      default:
        return "secondary" as const;
    }
  }

  return (
    <SpringReveal from="up" distance={6}>
      <ReadingCanvas
        variant="elevated"
        onLayout={({ bounds }) => {
          const w = Math.round(bounds.size.width);
          if (w > 0) cardWidth.set(w);
        }}
        class={isMobileLayout() ? "rounded-[20px] overflow-hidden" : "rounded-xl overflow-hidden"}
      >
        {/* Header / collapse trigger */}
        <View
          role="button"
          onPress={() => expandedSig.update((v) => !v)}
          class={
            isMobileLayout()
              ? `min-h-[52px] flex-row items-center justify-between gap-3 ${desktopLine("border-b border-ait-divider")} bg-ait-card-header px-5 py-3.5 active:opacity-80`
              : `min-h-[48px] flex-row items-center justify-between gap-3 ${desktopLine("border-b border-ait-divider")} bg-ait-card-header px-4 py-3 active:opacity-80`
          }
        >
          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
            <View class="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
            <OverflowText
              text={props.request.title || "Plan"}
              align="start"
              trigger="hover"
              class="text-sm font-medium text-foreground"
              fadeWidth={16}
              surfaceToken="ait-card-header"
            />
          </View>
          <View class="shrink-0 flex-row items-center gap-2">
            <Badge size="sm" tone={planBadgeTone(status())}>
              {planStatusLabel(status())}
            </Badge>
            <Text class="text-xs text-muted-foreground">
              {expandedSig() ? "Hide" : "Show"}
            </Text>
          </View>
        </View>

        <If when={props.request.reason}>
          {(reason) => (
            <View class={isMobileLayout() ? "px-5 pt-3 pb-2.5" : "px-4 pt-2.5 pb-2"}>
              <Text class="text-xs text-muted-foreground">{reason()}</Text>
            </View>
          )}
        </If>

        {/* Collapsible Markdown plan body */}
        <If when={expandedSig()}>
          <SpringReveal from="none" distance={0} spring={AIT_SPRING_SNAPPY}>
            <View class="border-t border-ait-divider bg-background">
              <Scroll
                style={{ maxHeight: 340 }}
                contentStyle={{ paddingHorizontal: 16, paddingVertical: 12 }}
              >
                <If
                  when={props.request.planMarkdown}
                  else={
                    <Text class="text-xs text-muted-foreground">
                      No plan details provided.
                    </Text>
                  }
                >
                  {(md) => <TextView markdown={md()} selectable />}
                </If>
              </Scroll>
            </View>
          </SpringReveal>
        </If>

        {/* Action bar */}
        <If when={isActionable()}>
          <View
            class={
              isMobileLayout()
                ? "gap-2.5 border-t border-ait-divider px-5 py-3.5"
                : "gap-2.5 border-t border-ait-divider px-4 py-3"
            }
          >
            <PermissionStatus
              phase={props.request.phase}
              errorMessage={props.errorMessage}
              onCheckStatus={props.onCheckStatus}
              onViewSession={props.onViewSession}
            />
            <If
              when={narrowCard() && splitOptions().primary != null}
              else={
                <ActionBar class="gap-3 pt-0">
                  <Each of={orderedOptions()} key={(opt) => opt.id}>
                    {(opt) => (
                      <Button
                        size="md"
                        variant={mapEmphasis(opt())}
                        disabled={isLocked()}
                        onPress={() => props.onRespond(opt().payload, opt())}
                      >
                        {opt().label}
                      </Button>
                    )}
                  </Each>
                </ActionBar>
              }
            >
              <View class="gap-2.5">
                <If when={splitOptions().secondary.length > 0}>
                  <View class="flex-row items-center gap-2.5">
                    <Each of={splitOptions().secondary} key={(opt) => opt.id}>
                      {(opt) => (
                        <Button
                          size="md"
                          pill={isMobileLayout()}
                          variant={mapEmphasis(opt())}
                          class="flex-1"
                          disabled={isLocked()}
                          onPress={() => props.onRespond(opt().payload, opt())}
                        >
                          {opt().label}
                        </Button>
                      )}
                    </Each>
                  </View>
                </If>
                <If when={splitOptions().primary}>
                  {(primary) => (
                    <Button
                      size="md"
                      pill={isMobileLayout()}
                      variant={mapEmphasis(primary())}
                      class="w-full"
                      disabled={isLocked()}
                      onPress={() => props.onRespond(primary().payload, primary())}
                    >
                      {primary().label}
                    </Button>
                  )}
                </If>
              </View>
            </If>
          </View>
        </If>
      </ReadingCanvas>
    </SpringReveal>
  );
}
