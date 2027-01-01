import { computed, reduceMotion, View } from "nsh";

import { METER_BARS, pushLevel } from "./logic";

/** A scrolling level trace; under reduced motion every bar shows the current level. */
export function VolumeMeter(props: { level: number; muted?: boolean }) {
  const history = computed<number[]>((previous) => pushLevel(previous, props.muted ? 0 : props.level));
  const bars = () =>
    reduceMotion() ? new Array<number>(METER_BARS).fill(history()[METER_BARS - 1]) : history();

  return (
    <View class="h-6 min-w-0 flex-1 flex-row items-center justify-center gap-0.5 overflow-hidden" accessibilityElementsHidden>
      <Each of={bars()} key="index">
        {(level) => (
          <View
            class={`w-0.5 rounded-full ${props.muted ? "bg-muted-foreground" : "bg-primary"}`}
            style={{ height: 3 + Math.round(level() * 19) }}
          />
        )}
      </Each>
    </View>
  );
}
