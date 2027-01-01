import { computed, Text, token, View } from "nsh";

import type { PermissionResolutionState } from "@/contracts";
import { Button, Spinner } from "@/ui";

/** An answer that is on its way or whose outcome is unknown locks every answering button. */
export function answerLocked(phase: PermissionResolutionState): boolean {
  return phase === "submitting" || phase === "slow" || phase === "uncertain";
}

export interface PermissionStatusProps {
  readonly phase: PermissionResolutionState;
  readonly errorMessage?: string | null;
  readonly onCheckStatus?: () => void;
  readonly onViewSession?: () => void;
}

/**
 * How far the answer is, as the core reports it. An unknown outcome offers only asking the host
 * and looking at the session: sending the answer again could approve twice.
 */
export function PermissionStatus(props: PermissionStatusProps) {
  const waiting = computed(() => props.phase === "submitting" || props.phase === "slow");

  return (
    <View class="gap-2">
      <If when={waiting()}>
        <View class="flex-row items-center gap-2">
          <Spinner diameter={12} tint={token("muted-foreground")} />
          <Text class="text-xs text-muted-foreground">
            {props.phase === "slow" ? "Waiting for the host to confirm…" : "Sending..."}
          </Text>
        </View>
      </If>
      <If when={props.errorMessage}>
        {(error) => <Text class="text-xs text-destructive">{error()}</Text>}
      </If>
      <If when={props.phase === "uncertain"}>
        <View class="gap-2">
          <Text class="text-xs text-muted-foreground">
            Approval result is unconfirmed. Check its status before trying again.
          </Text>
          <View class="flex-row items-center justify-end gap-2">
            <If when={props.onCheckStatus}>
              {(check) => (
                <Button size="sm" variant="outline" onPress={() => check()()}>
                  Check status
                </Button>
              )}
            </If>
            <If when={props.onViewSession}>
              {(view) => (
                <Button size="sm" variant="ghost" onPress={() => view()()}>
                  View session
                </Button>
              )}
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
