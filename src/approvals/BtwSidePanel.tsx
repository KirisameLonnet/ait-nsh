import { computed, Scroll, signal, Text, token, View } from "nsh";

import { desktopLine } from "@/theme";
import {
  AitStoreContext,
  DaemonClientContext,
  type BtwSession,
  type PanelHostZone,
  type WorkspaceTabTarget,
} from "@/contracts";
import {
  Badge,
  Button,
  FloatingChrome,
  Input,
  Spinner,
  SpringReveal,
  TextView,
} from "@/ui";

export interface BtwSidePanelProps {
  readonly agentId: string;
  readonly workspaceId?: string;
  readonly open?: boolean;
  readonly onClose?: () => void;
  readonly openTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

/**
 * Non-blocking `/btw` side-question floating panel.
 * Allows asking quick side questions while the main agent turn runs, canceling active `/btw`
 * streams, or promoting a `/btw` thread into its own dedicated workspace agent tab.
 */
export function BtwSidePanel(props: BtwSidePanelProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const promptSig = signal("");
  const sendingSig = signal(false);
  const promotingIdSig = signal<string | null>(null);
  const errorSig = signal<string | null>(null);

  const sessions = computed<readonly BtwSession[]>(() =>
    store.btwSessions(props.agentId),
  );

  const visible = computed(() => {
    if (props.open !== undefined) return props.open;
    return sessions().length > 0;
  });

  async function handleAsk() {
    const text = promptSig().trim();
    if (!text || sendingSig()) return;
    sendingSig.set(true);
    errorSig.set(null);
    try {
      await daemon.startBtw(props.agentId, text);
      promptSig.set("");
    } catch (err) {
      errorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      sendingSig.set(false);
    }
  }

  async function handleCancel(btwId: string) {
    try {
      await daemon.cancelBtw(props.agentId, btwId);
    } catch (err) {
      errorSig.set(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePromote(session: BtwSession) {
    if (promotingIdSig()) return;
    promotingIdSig.set(session.id);
    errorSig.set(null);
    try {
      const agent = store.agentById(props.agentId);
      const workspaceId =
        props.workspaceId ?? agent?.workspaceId ?? store.activeWorkspaceId();
      if (!workspaceId) return;
      const title =
        session.prompt.length > 48
          ? `${session.prompt.slice(0, 48)}…`
          : session.prompt;
      const created = await daemon.createAgent(workspaceId, {
        providerId: agent?.providerId,
        modelId: agent?.modelId,
        title: title || "Side Question",
      });
      if (session.prompt.trim().length > 0) {
        await daemon.sendPrompt(created.id, {
          text: session.markdown
            ? `${session.prompt}\n\n---\nPrevious /btw context:\n${session.markdown}`
            : session.prompt,
          mode: "send",
        });
      }
      const target: WorkspaceTabTarget = { kind: "agent", agentId: created.id };
      if (props.openTarget) {
        props.openTarget(target, "center");
      } else {
        store.openWorkspaceTarget(target, "center");
      }
      props.onClose?.();
    } catch (err) {
      errorSig.set(err instanceof Error ? err.message : String(err));
    } finally {
      promotingIdSig.set(null);
    }
  }

  return (
    <If when={visible()}>
      <SpringReveal from="down" distance={8}>
        <FloatingChrome
          chromeRole="popover"
          class="rounded-(--radius) overflow-hidden"
          style={{ width: 380, maxWidth: "92%" }}
        >
          {/* Panel header */}
          <View class={`flex-row items-center justify-between gap-2 ${desktopLine("border-b border-border")} px-3.5 py-2.5`}>
            <View class="flex-row items-center gap-2">
              <Text class="text-xs font-semibold text-foreground">/btw</Text>
              <Text class="text-xs text-muted-foreground">Side question</Text>
            </View>
            <If when={props.onClose}>
              {(close) => (
                <Button size="sm" variant="ghost" onPress={() => close()()}>
                  Close
                </Button>
              )}
            </If>
          </View>

          {/* Session list */}
          <If when={sessions().length > 0}>
            <Scroll
              style={{ maxHeight: 300 }}
              contentStyle={{ paddingHorizontal: 14, paddingVertical: 10, gap: 12 }}
            >
              <Each of={sessions()} key={(s) => s.id}>
                {(session) => (
                  <View class="gap-2 border-b border-border pb-3">
                    <View class="flex-row items-start justify-between gap-2">
                      <Text
                        class="flex-1 text-xs font-medium text-foreground"
                        style={{ numberOfLines: 2 }}
                      >
                        {session().prompt}
                      </Text>
                      <If when={session().streaming}>
                        <Badge size="sm" tone="info">
                          Streaming
                        </Badge>
                      </If>
                    </View>

                    <If when={session().markdown.length > 0 || session().streaming}>
                      <View class="rounded-md bg-background px-2.5 py-2">
                        <TextView
                          markdown={session().markdown}
                          selectable
                          options={{ streaming: session().streaming }}
                          streamingCaret={session().streaming ? true : undefined}
                        />
                      </View>
                    </If>

                    <If when={session().error}>
                      {(err) => (
                        <Text class="text-xs text-destructive">{err()}</Text>
                      )}
                    </If>

                    <View class="flex-row items-center justify-end gap-1.5">
                      <If when={session().streaming}>
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => {
                            void handleCancel(session().id);
                          }}
                        >
                          Cancel
                        </Button>
                      </If>
                      <Button
                        size="sm"
                        variant="outline"
                        pending={promotingIdSig() === session().id}
                        onPress={() => {
                          void handlePromote(session());
                        }}
                      >
                        Open as tab
                      </Button>
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>

          {/* Quick ask input */}
          <View class="gap-2 px-3.5 py-2.5">
            <If when={errorSig()}>
              {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
            </If>
            <View class="flex-row items-center gap-2">
              <View class="flex-1 min-w-0">
                <Input
                  size="sm"
                  value={promptSig()}
                  onValueChange={(v) => promptSig.set(v)}
                  onSubmit={() => {
                    void handleAsk();
                  }}
                  placeholder="Ask a quick side question..."
                  accessibilityLabel="Side question prompt"
                />
              </View>
              <Button
                size="sm"
                variant="default"
                disabled={promptSig().trim().length === 0 || sendingSig()}
                onPress={() => {
                  void handleAsk();
                }}
              >
                {sendingSig() ? (
                  <Spinner diameter={12} tint={token("primary-foreground")} />
                ) : (
                  "Ask"
                )}
              </Button>
            </View>
          </View>
        </FloatingChrome>
      </SpringReveal>
    </If>
  );
}
