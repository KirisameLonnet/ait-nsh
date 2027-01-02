import type { JSX } from "nsh";
import { computed, horizontalSizeClass, platform, signal, Text, token, View } from "nsh";

import type { SubagentSummary } from "@/contracts";
import { AitStoreContext, DaemonClientContext } from "@/contracts";
import { isMobileLayout } from "@/theme";
import {
  AgentStatusIcon,
  ArchiveIcon,
  BotIcon,
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  hasProviderIcon,
  Icon,
  type IconNode,
  IconButton,
  Input,
  MenuItem,
  MenuSeparator,
  MessageSquareIcon,
  ProviderIcon,
  StopIcon,
  TrackPill,
  UnlinkIcon,
} from "@/ui";

import {
  flattenSubagents,
  isSubagentActive,
  type SubagentAction,
  subagentActions,
  subagentFacts,
  type SubagentRow,
  subagentSegments,
  subagentTarget,
} from "./logic";

const ACTION_LABEL: Record<SubagentAction, string> = {
  guide: "Guide",
  stop: "Stop",
  detach: "Detach",
  archive: "Archive",
};

const ACTION_ICON: Record<SubagentAction, IconNode> = {
  guide: MessageSquareIcon,
  stop: StopIcon,
  detach: UnlinkIcon,
  archive: ArchiveIcon,
};

/**
 * The subagents pill, with the panel it opens, for the composer to lay out. It draws nothing while
 * the agent has no subagents.
 */
export function createSubagentsDock(props: {
  readonly agentId: () => string;
  readonly open: () => boolean;
  readonly setOpen: (open: boolean) => void;
}): { readonly capsule: () => JSX.Element } {
  const store = AitStoreContext();
  const rows = computed(() => flattenSubagents(store.agentById(props.agentId())?.subagents ?? []));

  const openSubagent = (node: SubagentSummary) => {
    props.setOpen(false);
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
      <TrackPill
        title="Subagents"
        segments={subagentSegments(rows())}
        open={props.open()}
        onOpenChange={props.setOpen}
      >
        <SubagentList agentId={props.agentId()} rows={rows()} onOpen={openSubagent} />
      </TrackPill>
    </If>
  );

  return { capsule };
}

/** Archiving every finished subagent of an agent. It goes on, and says so, while the panel is shut. */
interface ArchiveAll {
  readonly progress: { readonly done: number; readonly total: number } | null;
  /** What could not be archived; the next press tries only these. */
  readonly failed: readonly string[];
}
const IDLE: ArchiveAll = { progress: null, failed: [] };
const archives = signal<Readonly<Record<string, ArchiveAll>>>({});

/** The action awaiting input or confirmation; one at a time, inline (no nested overlays). */
interface Pending {
  readonly id: string;
  readonly step: "guide" | "confirm-stop" | "confirm-archive";
}

function SubagentList(props: {
  agentId: string;
  rows: readonly SubagentRow[];
  onOpen: (node: SubagentSummary) => void;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const pending = signal<Pending | null>(null);
  const guidance = signal("");
  const error = signal("");
  const acting = signal(false);
  const archive = () => archives()[props.agentId] ?? IDLE;
  const busy = () => acting() || archive().progress !== null;

  const finished = computed(() => props.rows.filter((row) => !isSubagentActive(row.node)));

  const run = async (action: () => Promise<void>) => {
    if (busy()) return;
    acting.set(true);
    error.set("");
    try {
      await action();
      pending.set(null);
    } catch (cause) {
      error.set(String(cause));
    } finally {
      acting.set(false);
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
    const agentId = props.agentId;
    const report = (state: ArchiveAll) => archives.update((all) => ({ ...all, [agentId]: state }));
    const retry = archive().failed;
    const again = finished().filter((row) => retry.includes(row.node.id));
    const targets = again.length ? again : finished();
    const total = targets.length;
    const misses: string[] = [];
    error.set("");
    report({ progress: { done: 0, total }, failed: [] });
    for (const [index, { node }] of targets.entries()) {
      try {
        await daemon.archiveSubagent(node.parentAgentId, node.id);
      } catch {
        misses.push(node.id);
      }
      report({ progress: { done: index + 1, total }, failed: [] });
    }
    report({ progress: null, failed: misses });
  };

  const archiveNote = () => {
    const { progress, failed } = archive();
    if (progress) return `${progress.done}/${progress.total}`;
    return failed.length ? `Retry (${failed.length})` : "";
  };

  const facts = (node: SubagentSummary) => {
    const agent = store.agentById(node.id);
    const line = subagentFacts(agent, agent ? store.providers(agent.serverId) : [], store.agentModes());
    return line || node.role || "";
  };
  const hostName = (node: SubagentSummary) =>
    node.remoteHostId
      ? (store.hosts().find((host) => host.id === node.remoteHostId)?.name ?? node.remoteHostId)
      : "";

  const rowContent = (node: () => SubagentSummary) => (
    <>
      <AgentStatusIcon status={node().status}>
        <If
          when={hasProviderIcon(store.agentById(node().id)?.providerId)}
          else={<Icon icon={BotIcon} size={14} tint={token("muted-foreground")} />}
        >
          <ProviderIcon
            providerId={store.agentById(node().id)?.providerId ?? ""}
            size={14}
            tint={token("muted-foreground")}
          />
        </If>
      </AgentStatusIcon>
      {/* Grows from its own width, so the panel is as wide as its longest row. */}
      <View class="min-w-0 shrink grow">
        <Text class="truncate text-sm text-foreground">
          {node().title}
        </Text>
        <If when={hostName(node())}>
          <Text class="truncate text-xs text-muted-foreground">
            {hostName(node())}
          </Text>
        </If>
        <If when={facts(node())}>
          <Text class="truncate text-xs text-muted-foreground">
            {facts(node())}
          </Text>
        </If>
      </View>
    </>
  );
  const rowLabel = (node: SubagentSummary) => `Open ${node.title}, ${node.status.replace("_", " ")}`;

  return (
    <View>
      {/* Above the rows, as the pointer comes from the pill below: it acts on all of them. */}
      <If when={finished().length > 0 || archive().progress}>
        <View
          role="button"
          accessible
          focusable
          accessibilityLabel="Archive finished subagents"
          accessibilityState={{ disabled: busy() }}
          onPress={() => void archiveFinished()}
          class={`mb-1 flex-row items-center gap-2 rounded-md px-2 hover:bg-ait-hover active:bg-ait-hover ${
            isMobileLayout() ? "min-h-[48px]" : "min-h-8"
          }`}
        >
          <Icon icon={ArchiveIcon} size={14} tint={token("muted-foreground")} />
          <Text class="truncate min-w-0 shrink grow text-sm text-foreground">
            Archive finished subagents
          </Text>
          <If when={archiveNote()}>
            <Text class="text-xs text-muted-foreground">{archiveNote()}</Text>
          </If>
        </View>
      </If>
      <If when={error()}>
        <Text class="px-2 py-1 text-xs text-destructive">{error()}</Text>
      </If>
      <Each of={props.rows} key={(row) => row.node.id}>
        {(row) => {
          const node = () => row().node;
          const step = () => (pending()?.id === node().id ? pending()?.step : undefined);
          return (
            <View style={{ paddingLeft: row().depth * 14 }}>
              <If
                when={isMobileLayout()}
                else={
                  <View class="group relative flex-row items-center gap-2 rounded-md pr-1 hover:bg-ait-hover">
                    <View
                      role="button"
                      accessible
                      focusable
                      accessibilityLabel={rowLabel(node())}
                      onPress={() => props.onOpen(node())}
                      class="min-h-8 min-w-0 shrink grow flex-row items-center gap-2 py-1 pl-2"
                    >
                      {rowContent(node)}
                    </View>
                    <View
                      class="flex-row items-center"
                      classList={{
                        "opacity-0 group-hover:opacity-100 focus-within:opacity-100":
                          platform.desktop && !step(),
                      }}
                    >
                      <Each of={subagentActions(node())} key={(action) => action}>
                        {(action) => (
                          <IconButton
                            size="sm"
                            icon={ACTION_ICON[action()]}
                            disabled={busy()}
                            accessibilityLabel={`${ACTION_LABEL[action()]} ${node().title}`}
                            onPress={() => choose(node(), action())}
                          />
                        )}
                      </Each>
                    </View>
                  </View>
                }
              >
                {/* Phone: a long press has the actions. */}
                <ContextMenu>
                  <ContextMenuTrigger
                    class="min-h-[48px] flex-row items-center gap-2.5 rounded-xl px-3 py-2 active:bg-ait-hover"
                    accessibilityLabel={rowLabel(node())}
                    onPress={() => props.onOpen(node())}
                  >
                    {rowContent(node)}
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
              <If when={step() === "guide"}>
                <View class="gap-1 px-2 pb-1">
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
                    <Button size="sm" variant="ghost" onPress={() => pending.set(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy() || !guidance().trim()}
                      onPress={() => sendGuidance(node())}
                    >
                      Send
                    </Button>
                  </View>
                </View>
              </If>
              <If when={step() === "confirm-stop" || step() === "confirm-archive"}>
                <View class="flex-row items-center justify-end gap-1 pb-1 pl-2">
                  <Text class="min-w-0 shrink text-xs text-muted-foreground">
                    {step() === "confirm-stop" ? "Stop this agent?" : "Still running. Archive anyway?"}
                  </Text>
                  <Button size="sm" variant="ghost" onPress={() => pending.set(null)}>
                    Cancel
                  </Button>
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
    </View>
  );
}
