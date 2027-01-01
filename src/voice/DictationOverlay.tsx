import { computed, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { ArrowUpIcon, Button, CheckIcon, CloseIcon, IconButton, tooltipBubble } from "@/ui";

import { formatElapsed } from "./logic";
import { VolumeMeter } from "./VolumeMeter";

export interface DictationOverlayProps {
  onCancel: () => void;
  onInsert: () => void;
  onSend: () => void;
  onRetry?: () => void;
  /** The transcript is being finalized. */
  busy?: boolean;
}

/** Takes the input row's place while dictating. */
export function DictationOverlay(props: DictationOverlayProps) {
  const store = AitStoreContext();
  const state = computed(() => store.dictationState());

  return (
    <View class="gap-2 px-3 py-2.5">
      <If
        when={state().error}
        else={
          <View class="gap-1.5">
            <If when={state().transcript}>
              <Text class="line-clamp-2 px-1 text-sm text-muted-foreground">{state().transcript}</Text>
            </If>
            <View class="flex-row items-center gap-3">
              <IconButton size="sm" icon={CloseIcon} accessibilityLabel="Cancel dictation" tooltip={tooltipBubble("Cancel")} onPress={() => props.onCancel()} />
              <VolumeMeter level={state().level} />
              <Text class="text-xs text-muted-foreground">{formatElapsed(state().elapsedMs)}</Text>
              <IconButton
                size="sm"
                icon={CheckIcon}
                accessibilityLabel="Insert into draft"
                tooltip={tooltipBubble("Insert")}
                disabled={props.busy}
                onPress={() => props.onInsert()}
              />
              <IconButton
                size="sm"
                variant="secondary"
                icon={ArrowUpIcon}
                accessibilityLabel="Send dictation"
                tooltip={tooltipBubble("Send")}
                disabled={props.busy}
                onPress={() => props.onSend()}
              />
            </View>
          </View>
        }
      >
        <View class="flex-row items-center gap-2">
          <Text class="line-clamp-2 min-w-0 flex-1 text-sm text-destructive">{state().error ?? ""}</Text>
          <Button size="sm" variant="ghost" onPress={() => props.onCancel()}>Cancel</Button>
          <If when={props.onRetry}>
            <Button size="sm" variant="secondary" onPress={() => props.onRetry?.()}>Retry</Button>
          </If>
        </View>
      </If>
    </View>
  );
}
