import { computed, Text } from "nsh";

import { AitStoreContext } from "@/contracts";
import { FloatingChrome, IconButton, MicIcon, MicOffIcon, StopIcon, tooltipBubble } from "@/ui";

import { VolumeMeter } from "./VolumeMeter";

export interface RealtimeVoiceBarProps {
  onToggleMute: (muted: boolean) => void;
  onStop: () => void;
}

/** Floating controls of a two-way voice session; renders nothing when none is running. */
export function RealtimeVoiceBar(props: RealtimeVoiceBarProps) {
  const store = AitStoreContext();
  const state = computed(() => store.realtimeVoiceState());

  const status = () => {
    if (state().error) return state().error;
    if (state().speaking === "assistant") return "Speaking";
    if (state().muted) return "Muted";
    return state().speaking === "user" ? "Hearing you" : "Listening";
  };

  return (
    <If when={state().active}>
      <FloatingChrome chromeRole="dock-pill" class="mx-2 flex-row items-center gap-3 rounded-full py-1.5 pr-1.5 pl-4">
        <Text class={`min-w-0 shrink truncate text-xs ${state().error ? "text-destructive" : "text-muted-foreground"}`}>
          {status()}
        </Text>
        <VolumeMeter level={state().level} muted={state().muted && state().speaking !== "assistant"} />
        <IconButton
          size="sm"
          variant={state().muted ? "secondary" : "ghost"}
          icon={state().muted ? MicOffIcon : MicIcon}
          accessibilityLabel={state().muted ? "Unmute" : "Mute"}
          tooltip={tooltipBubble(state().muted ? "Unmute" : "Mute")}
          onPress={() => props.onToggleMute(!state().muted)}
        />
        <IconButton
          size="sm"
          variant="destructive"
          icon={StopIcon}
          accessibilityLabel="Stop voice"
          tooltip={tooltipBubble("Stop")}
          onPress={() => props.onStop()}
        />
      </FloatingChrome>
    </If>
  );
}
