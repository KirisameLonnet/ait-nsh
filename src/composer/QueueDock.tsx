import type { JSX } from "nsh";
import { computed, linkedSignal, signal, Text, View } from "nsh";

import type { QueuedMessageItem } from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  AIT_SPRING_SNAPPY,
  Button,
  Capsule,
  CapsuleDot,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  SpringReveal,
  SwipeAction,
  SwipeActions,
  SwipeActionsLeading,
  SwipeActionsTrailing,
  SwipeGroupProvider,
  createSwipeGroup,
  tooltipBubble,
} from "@/ui";

import { hideComposerFailure, showComposerFailure } from "./failure";
import { PencilIcon, SteerIcon, UndoIcon } from "./icons";

/** Which of the capsules above the composer has its panel open; one at a time. */
export type OpenCapsule = "subagents" | "queue" | "tasks" | null;

export interface QueueDockProps {
  readonly agentId: () => string;
  readonly open: () => OpenCapsule;
  readonly toggle: () => void;
}

/**
 * Messages waiting for the current turn: edit in place, steer now, or take back. Returns the
 * capsule and the panel apart, for the composer to lay out. A single message needs no capsule: its
 * card shows until another panel opens.
 */
export function createQueueDock(props: QueueDockProps): {
  readonly capsule: () => JSX.Element;
  readonly panel: () => JSX.Element;
} {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  const agentKey = computed(() => props.agentId());
  const items = computed(() => (agentKey() ? store.queuedMessages(agentKey()) : []));
  const many = computed(() => items().length > 1);
  const editing = linkedSignal<{ id: string; text: string } | null>(() => (agentKey() ? null : null));
  const pendingId = signal<string | null>(null);
  // A second message arriving must not collapse an editor that is open.
  const shown = () =>
    props.open() === "queue" || editing() !== null || (!many() && props.open() === null);
  const running = () => store.agentById(agentKey())?.status === "running";

  const run = async (id: string, failed: string, action: () => Promise<void>) => {
    if (pendingId() !== null) return;
    const key = agentKey();
    const agent = store.agentById(key);
    const scope = {
      serverId: agent?.serverId,
      workspaceId: agent?.workspaceId,
      agentId: key,
    };
    pendingId.set(id);
    hideComposerFailure(key);
    try {
      await action();
    } catch (cause) {
      showComposerFailure(key, failed, cause, scope);
    } finally {
      pendingId.set(null);
    }
  };

  const save = () => {
    const edit = editing();
    if (!edit || !edit.text.trim()) return;
    void run(edit.id, "Message not changed", async () => {
      await daemon.editQueuedMessage(agentKey(), edit.id, edit.text.trim());
      if (editing()?.id === edit.id) editing.set(null);
    });
  };

  // The core puts the withdrawn text and attachments back into the composer.
  const withdraw = (item: QueuedMessageItem) =>
    void run(item.id, "Message not withdrawn", () => daemon.removeQueuedMessage(agentKey(), item.id));
  const steer = (item: QueuedMessageItem) =>
    void run(item.id, "Not sent now, still queued", () => daemon.steerQueuedMessage(agentKey(), item.id));
  const swipeGroup = createSwipeGroup();

  const capsule = () => (
    <If when={many()}>
      <Capsule
        label={`${items().length} queued`}
        leading={
          <CapsuleDot
            class={items().some((i) => i.retryError) ? "bg-destructive" : "bg-muted-foreground"}
          />
        }
        expanded={shown()}
        onPress={props.toggle}
      />
    </If>
  );

  const panel = () => (
    <If when={items().length > 0}>
      <View class="gap-2">
        <If when={shown()}>
          <SwipeGroupProvider group={swipeGroup}>
          <SpringReveal from="up" distance={6} spring={AIT_SPRING_SNAPPY} class="gap-1.5">
            <Each of={items()} key={(item) => item.id}>
              {(item) => {
                const body = () => (
                  <View
                    class={
                      isMobileLayout()
                        ? "gap-1.5 rounded-2xl bg-ait-card-header px-4 py-3"
                        : "gap-1 rounded-xl bg-ait-card-header px-3 py-2"
                    }
                  >
                    <If
                      when={editing()?.id === item().id}
                      else={
                        <If
                          when={isMobileLayout()}
                          else={
                            <View class="flex-row items-center gap-2">
                              <View class="min-w-0 flex-1">
                                <Text class="line-clamp-2 text-sm text-foreground">{item().text}</Text>
                                <If when={item().attachments.length > 0}>
                                  <Text class="text-xs text-muted-foreground">
                                    {`${item().attachments.length} attached`}
                                  </Text>
                                </If>
                              </View>
                              <IconButton
                                size="sm"
                                icon={PencilIcon}
                                accessibilityLabel="Edit queued message"
                                tooltip={tooltipBubble("Edit")}
                                onPress={() => editing.set({ id: item().id, text: item().text })}
                              />
                              <IconButton
                                size="sm"
                                icon={SteerIcon}
                                accessibilityLabel="Send now"
                                tooltip={tooltipBubble("Send now")}
                                disabled={!running() || pendingId() !== null}
                                onPress={() => steer(item())}
                              />
                              <IconButton
                                size="sm"
                                icon={UndoIcon}
                                accessibilityLabel="Withdraw to draft"
                                tooltip={tooltipBubble("Withdraw")}
                                disabled={pendingId() !== null}
                                onPress={() => withdraw(item())}
                              />
                            </View>
                          }
                        >
                          <ContextMenu>
                            <ContextMenuTrigger
                              class="min-h-[44px] justify-center"
                              accessibilityLabel={`Queued message: ${item().text}`}
                              onPress={() => editing.set({ id: item().id, text: item().text })}
                            >
                              <Text class="line-clamp-2 text-sm text-foreground">{item().text}</Text>
                              <If when={item().attachments.length > 0}>
                                <Text class="text-xs text-muted-foreground">
                                  {`${item().attachments.length} attached`}
                                </Text>
                              </If>
                            </ContextMenuTrigger>
                            <ContextMenuContent>
                              <MenuItem
                                icon={PencilIcon}
                                onSelect={() => editing.set({ id: item().id, text: item().text })}
                              >
                                Edit
                              </MenuItem>
                              <MenuItem
                                icon={SteerIcon}
                                disabled={!running() || pendingId() !== null}
                                onSelect={() => steer(item())}
                              >
                                Send now
                              </MenuItem>
                              <MenuSeparator />
                              <MenuItem
                                icon={UndoIcon}
                                disabled={pendingId() !== null}
                                onSelect={() => withdraw(item())}
                              >
                                Withdraw to draft
                              </MenuItem>
                            </ContextMenuContent>
                          </ContextMenu>
                        </If>
                      }
                    >
                      <View class="gap-1">
                        <Input
                          multiline
                          grow
                          autoFocus
                          accessibilityLabel="Queued message"
                          value={editing()?.text ?? ""}
                          onValueChange={(text) => editing.set({ id: item().id, text })}
                        />
                        <View class="flex-row justify-end gap-1">
                          <Button size="sm" variant="ghost" onPress={() => editing.set(null)}>Cancel</Button>
                          <Button size="sm" disabled={!editing()?.text.trim()} onPress={save}>Save</Button>
                        </View>
                      </View>
                    </If>
                    <If when={item().retryError}>
                      <Text class="text-xs text-destructive">{`Not delivered: ${item().retryError}`}</Text>
                    </If>
                  </View>
                );

                // Phone: swipe right sends now, swipe left withdraws to draft; long-press exposes all actions.
                return (
                  <If when={isMobileLayout() && editing()?.id !== item().id} else={body()}>
                    <SwipeActions disabled={pendingId() !== null}>
                      <If when={running()}>
                        <SwipeActionsLeading>
                          <SwipeAction tone="primary" icon={SteerIcon} onPress={() => steer(item())}>
                            Send now
                          </SwipeAction>
                        </SwipeActionsLeading>
                      </If>
                      <SwipeActionsTrailing>
                        <SwipeAction tone="neutral" icon={UndoIcon} onPress={() => withdraw(item())}>
                          Withdraw
                        </SwipeAction>
                      </SwipeActionsTrailing>
                      {body()}
                    </SwipeActions>
                  </If>
                );
              }}
            </Each>
          </SpringReveal>
          </SwipeGroupProvider>
        </If>
      </View>
    </If>
  );

  return { capsule, panel };
}
