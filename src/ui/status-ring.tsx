// "An agent is working", in the original Ait's two marks. Neither is a loading spinner: a spinner
// says "wait for this", while a working agent asks for nothing. `Spinner` stays for loading.

import type { JSX } from "nsh";
import { reduceMotion, token, View, type ViewStyle } from "nsh";

import type { AgentStatus } from "@/contracts";

import { SUPPORTS_MASK_IMAGE } from "@/theme/surface-gate";

import { Icon } from "shadcn-nsh";

import { CircleAlertIcon } from "./icons";

/** The 6pt dot every status uses, and the ring that grows around it. */
const DOT = 6;
const STROKE = 1.5;
const GAP = 1.5;
const RING = DOT + (GAP + STROKE) * 2;
const PERIOD_MS = 900;
/** Enough for a 12pt ring; a sidebar can hold dozens of them. */
const FRAME_RATE = 30;

const still = () => reduceMotion();

const turning = (): ViewStyle =>
  still()
    ? {}
    : {
        animationName: "spin",
        animationDuration: PERIOD_MS,
        animationTimingFunction: "linear",
        animationIterationCount: "infinite",
        animationFrameRate: FRAME_RATE,
      };

/** A status dot with a quarter turning on a faint track around it: this agent is working. */
export function StatusRing(props: { accessibilityLabel?: string }) {
  const color = () => String(token("info"));
  const circle = { width: RING, height: RING, borderRadius: RING / 2, borderWidth: STROKE } as const;
  return (
    <View
      role="status"
      accessibilityLabel={props.accessibilityLabel ?? "Working"}
      class="shrink-0 items-center justify-center"
      style={{ width: RING, height: RING }}
    >
      <View style={{ ...circle, position: "absolute", borderColor: color(), opacity: 0.3 }} />
      <View style={{ position: "absolute", width: RING, height: RING, ...turning() }}>
        <View style={{ ...circle, borderColor: "transparent", borderTopColor: color(), opacity: 0.9 }} />
      </View>
      <View style={{ width: DOT, height: DOT, borderRadius: DOT / 2, backgroundColor: color() }} />
    </View>
  );
}

const ALERT = 12;

/** A filled exclamation mark: this agent waits for the person. */
export function AlertMark() {
  return (
    <View
      accessibilityLabel="Waiting for approval"
      class="shrink-0 items-center justify-center"
      style={{ width: ALERT, height: ALERT }}
    >
      <View class="absolute rounded-full bg-warning" style={{ left: 0.5, top: 0.5, width: ALERT - 1, height: ALERT - 1 }} />
      <Icon icon={CircleAlertIcon} size={ALERT} tint={token("background")} />
    </View>
  );
}

/** Where a badge's middle is on a 14pt icon, and how much of the icon it clears around itself. */
const BADGE_CENTER = 12;
const CLEAR = { running: RING / 2 + 1, error: DOT / 2 + 1 } as const;

/**
 * An agent's icon with its state on the lower right corner, as on a tab and in a list of subagents.
 * The icon is cut away around the badge, so the two stay apart on any surface. An agent with
 * nothing to report shows its icon alone.
 */
export function AgentStatusIcon(props: {
  status: AgentStatus | undefined;
  unread?: boolean;
  /** The 14pt icon. */
  children: JSX.Element;
}) {
  const badge = (): "running" | "alert" | "error" | "attention" | undefined => {
    if (props.status === "running") return "running";
    if (props.status === "waiting_permission") return "alert";
    if (props.status === "error") return "error";
    return props.unread ? "attention" : undefined;
  };
  const cut = (): ViewStyle => {
    const kind = badge();
    if (!SUPPORTS_MASK_IMAGE || !kind || kind === "alert") return {};
    const radius = kind === "running" ? CLEAR.running : CLEAR.error;
    // A gradient's center takes percentages only.
    const center = `${(BADGE_CENTER / 14) * 100}%`;
    return {
      maskImage: `radial-gradient(circle at ${center} ${center}, transparent ${radius}px, black ${radius + 0.5}px)`,
    };
  };
  const at = (size: number): ViewStyle => ({
    position: "absolute",
    left: BADGE_CENTER - size / 2,
    top: BADGE_CENTER - size / 2,
    pointerEvents: "none",
  });
  return (
    <View class="shrink-0" style={{ width: 14, height: 14 }}>
      <View style={{ width: 14, height: 14, ...cut() }}>{props.children}</View>
      <If when={badge() === "running"}>
        <View style={at(RING)}>
          <StatusRing />
        </View>
      </If>
      <If when={badge() === "alert"}>
        <View style={at(ALERT)}>
          <AlertMark />
        </View>
      </If>
      <If when={badge() === "error" || badge() === "attention"}>
        <View
          class={badge() === "error" ? "bg-destructive" : "bg-success"}
          style={{ ...at(DOT), width: DOT, height: DOT, borderRadius: DOT / 2 }}
          accessibilityLabel={badge() === "error" ? "Failed" : "Ready to review"}
        />
      </If>
    </View>
  );
}

const LOADER_PERIOD_MS = 950;
/** Where each dot of the 2 × 3 grid comes in the chase, which runs clockwise. */
const CHASE = [0, 1, 5, 2, 4, 3] as const;

/** The 2 × 3 grid under a turn that is still running: light runs clockwise through its dots. */
export function WorkingDots(props: { size?: number }) {
  const size = () => props.size ?? 14;
  const gap = () => Math.max(1, Math.round(size() * 0.12));
  const dot = () => Math.max(2, (size() - gap() * 2) / 3);
  return (
    <View
      role="status"
      accessibilityLabel="Working"
      class="shrink-0 items-center justify-center"
      style={{ width: size(), height: size() }}
    >
      <View class="flex-row flex-wrap" style={{ width: dot() * 2 + gap(), gap: gap() }}>
        <Each of={CHASE} key={(place) => place}>
          {(place) => (
            <View
              style={{
                width: dot(),
                height: dot(),
                borderRadius: dot() / 2,
                backgroundColor: token("foreground"),
                ...(still()
                  ? {}
                  : {
                      animationName: "pulse",
                      animationDuration: LOADER_PERIOD_MS,
                      animationDelay: (place() * LOADER_PERIOD_MS) / CHASE.length,
                      animationIterationCount: "infinite",
                      animationFrameRate: FRAME_RATE,
                    }),
              }}
            />
          )}
        </Each>
      </View>
    </View>
  );
}
