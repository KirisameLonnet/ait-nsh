import type { JSX } from "nsh";
import { computed, horizontalSizeClass, Scroll, signal, Text, View } from "nsh";

import type { SubagentSummary } from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { desktopLine, isMobileLayout } from "@/theme";
import {
  Button,
  Capsule,
  CapsuleDot,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  createScrollEdgeBounds,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  MoreIcon,
  OverflowText,
  ScrollEdgeFade,
} from "@/ui";

import {
  flattenSubagents,
  isSubagentActive,
  type SubagentAction,
  subagentActions,
  subagentPillLabel,
  type SubagentRow,
  subagentTarget,
  summarizeSubagents,
} from "./logic";

const ACTION_LABEL: Record<SubagentAction, string> = {
  guide: "Guide",
  stop: "Stop",
  detach: "Detach",
  archive: "Archive",
};

const DOT_CLASS: Record<SubagentSummary["status"], string> = {
  waiting_permission: "bg-warning",
  error: "bg-destructive",
  running: "bg-info",
  idle: "bg-muted-foreground",
  archived: "bg-muted",
};

/**
 * The subagents capsule and its panel, apart, for the composer to lay out; neither draws anything
 * while the agent has no subagents.
 */
export function createSubagentsDock(props: {
  readonly agentId: () => string;
  readonly open: () => boolean;
  readonly toggle: () => void;
  readonly close: () => void;
}): { readonly capsule: () => JSX.Element; readonly panel: () => JSX.Element } {
  const store = AitStoreContext();
  const rows = computed(() => flattenSubagents(store.agentById(props.agentId())?.subagents ?? []));
  const dot = () => {
    if (rows().some((r) => r.node.status === "waiting_permission")) return "bg-warning";
    if (rows().some((r) => r.node.status === "error")) return "bg-destructive";
    return rows().some((r) => r.node.status === "running") ? "bg-info" : "bg-muted-foreground";
  };

  const openSubagent = (node: SubagentSummary) => {
    props.close();
    const agent = store.agentById(props.agentId());
    if (!agent) return;
    const target = subagentTarget(node);
    if (horizontalSizeClass() === "compact") {
      store.pushCompactSheet({
        serverId: node.remoteHostId ?? agent.serverId,
        workspaceId: agent.workspaceId,
        target,
        canPromoteToTab: true,
      });
    } else {
      store.openWorkspaceTarget(target);
    }
  };

  const capsule = () => (
    <If when={rows().length > 0}>
      <Capsule
        label={subagentPillLabel(rows())}
        accessibilityLabel={summarizeSubagents(rows())}
        leading={<CapsuleDot class={dot()} />}
        expanded={props.open()}
        onPress={props.toggle}
      />
    </If>
  );

  const panel = () => (
    <If when={props.open() && rows().length > 0}>
      <View class="rounded-xl bg-ait-card-header p-2">
        <SubagentList agentId={props.agentId()} rows={rows()} onOpen={openSubagent} />
      </View>
    </If>
  );

  return { capsule, panel };
}

/** The action awaiting input or confirmation; one at a time, inline (no nested overlays). */
interface Pending {
  readonly id: string;
  readonly step: "menu" | "guide" | "confirm-stop" | "confirm-archive";
}

function SubagentList(props: {
  agentId: string;
  rows: readonly SubagentRow[];
  onOpen: (node: SubagentSummary) => void;
}) {
  const daemon = DaemonClientContext();
  const pending = signal<Pending | null>(null);
  const guidance = signal("");
  const error = signal("");
  const scrollBounds = createScrollEdgeBounds();
  const busy = signal(false);
  const progress = signal<{ done: number; total: number } | null>(null);
  const failed = signal<readonly string[]>([]);

  const finished = computed(() => props.rows.filter((row) => !isSubagentActive(row.node)));

  const run = async (action: () => Promise<void>) => {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
      pending.set(null);
    } catch (cause) {
      error.set(String(cause));
    } finally {
      busy.set(false);
    }
  };

  const choose = (node: SubagentSummary, action: SubagentAction) => {
    const parent = node.parentAgentId;
    error.set("");
    if (action === "guide") {
      guidance.set("");
      pending.set({ id: node.id, step: "guide" });
    } else if (action === "stop") {
      pending.set({ id: node.id, step: "confirm-stop" });
    } else if (action === "detach") {
      void run(() => daemon.detachSubagent(parent, node.id));
    } else if (isSubagentActive(node)) {
      pending.set({ id: node.id, step: "confirm-archive" });
    } else {
      void run(() => daemon.archiveSubagent(parent, node.id));
    }
  };

  const sendGuidance = (node: SubagentSummary) => {
    const text = guidance().trim();
    if (!text) return;
    void run(() => daemon.guideSubagent(node.parentAgentId, node.id, text));
  };

  const archiveFinished = async () => {
    if (busy()) return;
    const retry = failed();
    const targets = finished().filter((row) => !retry.length || retry.includes(row.node.id));
    busy.set(true);
    error.set("");
    const misses: string[] = [];
    let done = 0;
    progress.set({ done, total: targets.length });
    for (const { node } of targets) {
      try {
        await daemon.archiveSubagent(node.parentAgentId, node.id);
      } catch {
        misses.push(node.id);
      }
      done += 1;
      progress.set({ done, total: targets.length });
    }
    failed.set(misses);
    progress.set(null);
    busy.set(false);
  };

  const footerLabel = () => {
    const current = progress();
    if (current) return `Archiving ${current.done}/${current.total}…`;
    if (failed().length) return `Retry ${failed().length} failed`;
    return `Archive finished (${finished().length})`;
  };

  return (
    <View class="gap-1">
      <View class="relative overflow-hidden">
        <Scroll
          class="max-h-80"
          onScroll={scrollBounds.onScroll}
          onLayout={scrollBounds.onLayout}
        >
        <Each of={props.rows} key={(row) => row.node.id}>
          {(row) => {
            const node = () => row().node;
            const step = () => (pending()?.id === node().id ? pending()?.step : undefined);
            return (
              <View class="gap-1 py-0.5" style={{ paddingLeft: row().depth * 14 }}>
                <If
                  when={isMobileLayout()}
                  else={
                    <View class="flex-row items-center gap-1">
                      <View
                        role="button"
                        accessibilityLabel={`Open ${node().title}, ${node().status.replace("_", " ")}`}
                        onPress={() => props.onOpen(node())}
                        class="min-w-0 flex-1 flex-row items-center gap-2 rounded-md px-2 py-1 hover:bg-ait-hover"
                      >
                        <View class={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASS[node().status]}`} />
                        <OverflowText
                          text={node().title}
                          align="start"
                          shrink
                          trigger="hover"
                          class="text-sm text-foreground"
                          fadeWidth={14}
                          surfaceToken="card"
                        />
                        <If when={node().role || node().remoteHostId}>
                          <Text class="truncate text-xs text-muted-foreground">
                            {[node().role, node().remoteHostId].filter(Boolean).join(" · ")}
                          </Text>
                        </If>
                      </View>
                      <IconButton
                        size="sm"
                        icon={MoreIcon}
                        accessibilityLabel={`Actions for ${node().title}`}
                        onPress={() => pending.set(step() ? null : { id: node().id, step: "menu" })}
                      />
                    </View>
                  }
                >
                  {/* Phone: long-press opens every subagent action; no inline ellipsis button. */}
                  <ContextMenu>
                    <ContextMenuTrigger
                      class="min-h-[48px] flex-row items-center gap-2.5 rounded-xl px-3 py-2.5 hover:bg-ait-hover active:bg-ait-hover"
                      accessibilityLabel={`Open ${node().title}, ${node().status.replace("_", " ")}`}
                      onPress={() => props.onOpen(node())}
                    >
                      <View class={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASS[node().status]}`} />
                      <OverflowText
                        text={node().title}
                        align="start"
                        shrink
                        trigger="hover"
                        class="text-sm text-foreground"
                        fadeWidth={14}
                        surfaceToken="card"
                      />
                      <If when={node().role || node().remoteHostId}>
                        <Text class="truncate text-xs text-muted-foreground">
                          {[node().role, node().remoteHostId].filter(Boolean).join(" · ")}
                        </Text>
                      </If>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <MenuItem onSelect={() => props.onOpen(node())}>Open</MenuItem>
                      <MenuSeparator />
                      <Each of={subagentActions(node())} key={(action) => action}>
                        {(action) => (
                          <MenuItem
                            destructive={action() === "stop" || action() === "archive"}
                            disabled={busy()}
                            onSelect={() => choose(node(), action())}
                          >
                            {ACTION_LABEL[action()]}
                          </MenuItem>
                        )}
                      </Each>
                    </ContextMenuContent>
                  </ContextMenu>
                </If>
                <If when={step() === "menu"}>
                  <View class="flex-row flex-wrap justify-end gap-1">
                    <Each of={subagentActions(node())} key={(action) => action}>
                      {(action) => (
                        <Button size="sm" variant="ghost" disabled={busy()} onPress={() => choose(node(), action())}>
                          {ACTION_LABEL[action()]}
                        </Button>
                      )}
                    </Each>
                  </View>
                </If>
                <If when={step() === "guide"}>
                  <View class="gap-1">
                    <Input
                      multiline
                      grow
                      autoFocus
                      placeholder="Guidance for the running agent"
                      accessibilityLabel="Guidance"
                      value={guidance()}
                      onValueChange={(value) => guidance.set(value)}
                    />
                    <View class="flex-row justify-end gap-1">
                      <Button size="sm" variant="ghost" onPress={() => pending.set(null)}>Cancel</Button>
                      <Button size="sm" disabled={busy() || !guidance().trim()} onPress={() => sendGuidance(node())}>
                        Send
                      </Button>
                    </View>
                  </View>
                </If>
                <If when={step() === "confirm-stop" || step() === "confirm-archive"}>
                  <View class="flex-row items-center justify-end gap-1">
                    <Text class="min-w-0 shrink text-xs text-muted-foreground">
                      {step() === "confirm-stop" ? "Stop this agent?" : "Still running. Archive anyway?"}
                    </Text>
                    <Button size="sm" variant="ghost" onPress={() => pending.set(null)}>Cancel</Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busy()}
                      onPress={() => {
                        const current = node();
                        const stopping = step() === "confirm-stop";
                        void run(() =>
                          stopping
                            ? daemon.stopSubagent(current.parentAgentId, current.id)
                            : daemon.archiveSubagent(current.parentAgentId, current.id),
                        );
                      }}
                    >
                      {step() === "confirm-stop" ? "Stop" : "Archive"}
                    </Button>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
        </Scroll>
        <ScrollEdgeFade edge="top" floating surfaceToken="card" active={!scrollBounds.atTop()} />
        <ScrollEdgeFade edge="bottom" floating surfaceToken="card" active={!scrollBounds.atBottom()} />
      </View>
      <If when={error()}>
        <Text class="px-2 text-xs text-destructive">{error()}</Text>
      </If>
      <If when={finished().length > 0 || progress()}>
        <View class={`flex-row justify-end ${desktopLine("border-t border-border")} pt-1`}>
          <Button size="sm" variant="ghost" disabled={busy()} onPress={() => void archiveFinished()}>
            {footerLabel()}
          </Button>
        </View>
      </If>
    </View>
  );
}
