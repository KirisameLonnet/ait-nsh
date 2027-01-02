// The Bots page: every workspace Bot across the Hosts (the original's `screens/bots-screen.tsx`). A
// Bot is addressed by its workspace and no call lists them, so each workspace is asked once, and
// again every 30s while the page is on screen.

import { batch, cleanup, computed, effect, Scroll, signal, Text, untracked, View } from "nsh";

import { AitStoreContext, type HostProfile, type WorkspaceDescriptor } from "@/contracts";
import {
  Badge,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  createScrollEdgeBounds,
  MessageSquareIcon,
  PanelsTopLeftIcon,
  ReadingCanvas,
  ScrollEdgeFade,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsIcon,
} from "@/ui";

import { requestBotSettingsOpen } from "./BotPanel";

import { Hint, Loading } from "./common";
import { copy, fill } from "./copy";
import { type BotDirectoryRow, type BotDirectoryWorkspace, buildBotDirectoryRows } from "./directory";
import { useBotPort } from "./port";
import type { BotView } from "./types";

const ALL_HOSTS = "__all__";
const REFRESH_MS = 30_000;

/** A project or workspace share is refused `bot.get`: only the owner and node guests may read. */
function readable(host: HostProfile): boolean {
  return host.preferredKind !== "shared" || (host.shareGrants ?? []).some((grant) => grant.scope === "node");
}

const keyOf = (workspace: { serverId: string; workspaceId: string }) =>
  `${workspace.serverId}/${workspace.workspaceId.slice(workspace.workspaceId.indexOf("/") + 1)}`;

export function BotDirectory(props: { onNavigate?: () => void }) {
  const store = AitStoreContext();
  const port = useBotPort();
  const selected = signal(ALL_HOSTS);
  const answers = signal<Readonly<Record<string, BotView | null>>>({});
  const failures = signal<Readonly<Record<string, true>>>({});
  const round = signal(0);

  const hosts = computed(() =>
    store.hosts().filter((host) => readable(host) && port.host(host.id).features.includes("workspaceBots")),
  );
  const workspaces = computed<readonly BotDirectoryWorkspace[]>(() =>
    hosts().flatMap((host) =>
      store
        .workspaces()
        .filter((one: WorkspaceDescriptor) => one.serverId === host.id && !one.archived)
        .map((one) => ({
          serverId: host.id,
          serverName: host.name,
          workspaceId: one.id,
          name: one.title,
          projectName: one.projectName,
        })),
    ),
  );
  // Only an online Host is asked; the Bots of one that went away stay listed as last seen.
  const asked = computed(() =>
    workspaces()
      .filter((one) => port.host(one.serverId).online)
      .map(keyOf)
      .join("\n"),
  );

  effect(() => {
    const keys = asked().split("\n").filter(Boolean);
    round();
    let stale = false;
    untracked(() => {
      for (const key of keys) {
        port.get(key).then(
          (bot) => {
            if (stale) return;
            batch(() => {
              answers.update((map) => ({ ...map, [key]: bot }));
              failures.update(({ [key]: _, ...rest }) => rest);
            });
          },
          () => {
            if (!stale) failures.update((map) => ({ ...map, [key]: true }));
          },
        );
      }
    });
    const timer = setTimeout(() => round.update((n) => n + 1), REFRESH_MS);
    cleanup(() => {
      stale = true;
      clearTimeout(timer);
    });
  });

  const rows = computed(() => {
    const all = buildBotDirectoryRows(workspaces(), (one) => answers()[keyOf(one)]);
    return selected() === ALL_HOSTS ? all : all.filter((row) => row.serverId === selected());
  });
  const unreachable = () =>
    store.hosts().filter((host) => readable(host) && store.hostSnapshot(host.id)?.status === "offline").length;
  const failed = () =>
    asked()
      .split("\n")
      .filter((key) => failures()[key] && answers()[key] === undefined).length;
  const loading = () =>
    rows().length === 0 &&
    (asked()
      .split("\n")
      .some((key) => key !== "" && answers()[key] === undefined && !failures()[key]) ||
      store.hosts().some((host) => {
        const status = store.hostSnapshot(host.id)?.status;
        return status === "connecting" || status === "idle";
      }));

  const open = (row: BotDirectoryRow) => {
    store.selectWorkspace(row.serverId, row.workspaceId);
    store.openWorkspaceTarget({ kind: "bots", workspaceId: row.workspaceId, serverId: row.serverId }, "center");
    props.onNavigate?.();
  };
  const openWorkspace = (row: BotDirectoryRow) => {
    store.selectWorkspace(row.serverId, row.workspaceId);
    props.onNavigate?.();
  };
  const openSettings = (row: BotDirectoryRow) => {
    requestBotSettingsOpen(keyOf(row));
    store.selectWorkspace(row.serverId, row.workspaceId);
    store.openWorkspaceTarget({ kind: "bots", workspaceId: row.workspaceId, serverId: row.serverId }, "center");
    props.onNavigate?.();
  };
  const scrollBounds = createScrollEdgeBounds();

  return (
    <ReadingCanvas class="min-h-0 flex-1 flex-col bg-background">
      <If
        when={store.settings().experimentalFeatures}
        else={
          <View class="flex-1 items-center justify-center px-6">
            <Text class="text-sm text-muted-foreground">{copy.disabled}</Text>
          </View>
        }
      >
        <View class="relative min-h-0 flex-1 overflow-hidden">
          <Scroll
            class="min-h-0 flex-1"
            contentStyle={{ padding: 16 }}
            onScroll={scrollBounds.onScroll}
            onLayout={scrollBounds.onLayout}
          >
          <View class="w-full max-w-[720px] gap-3 self-center">
            <Hint text={copy.directory.description} />
            <If when={hosts().length > 1}>
              <View class="flex-row">
                <Select value={selected()} onValueChange={(value) => selected.set(value ?? ALL_HOSTS)}>
                  <SelectTrigger accessibilityLabel={copy.directory.hostFilter}>
                    <SelectValue placeholder={copy.directory.allHosts} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_HOSTS}>{copy.directory.allHosts}</SelectItem>
                    <Each of={hosts()} key={(host) => host.id}>
                      {(host) => <SelectItem value={host().id}>{host().name}</SelectItem>}
                    </Each>
                  </SelectContent>
                </Select>
              </View>
            </If>
            <If when={loading()} else={
              <If when={rows().length === 0 && unreachable() === 0}>
                <View class="gap-1 rounded-lg border border-border bg-card p-4">
                  <Text class="text-sm text-foreground">{copy.directory.empty}</Text>
                  <Hint text={copy.directory.emptyDescription} />
                </View>
              </If>
            }>
              <Loading />
            </If>
            <View class="gap-1">
              <Each of={rows()} key={(row) => `${row.serverId}:${row.workspaceId}`}>
                {(row) => (
                  <ContextMenu>
                    <ContextMenuTrigger
                      accessibilityLabel={fill(copy.directory.open, { workspace: row().name })}
                      onPress={() => open(row())}
                    >
                      <View class="flex-row items-center gap-3 rounded-md px-3 py-2 hover:bg-muted">
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text
                            class="line-clamp-1 text-sm font-medium"
                            classList={{ "text-foreground": row().active, "text-muted-foreground": !row().active }}
                          >
                            {row().name}
                          </Text>
                          <Text class="line-clamp-1 text-xs text-muted-foreground">
                            {[
                              row().projectName,
                              hosts().length > 1 && selected() === ALL_HOSTS ? row().serverName : null,
                              row().bot.execution.model ?? copy.defaultOption,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                        </View>
                        <Badge size="sm" variant="outline">
                          {stateLabel(row())}
                        </Badge>
                      </View>
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <If when={row().active}>
                        <ContextMenuItem icon={MessageSquareIcon} onSelect={() => open(row())}>
                          {copy.directory.openChat}
                        </ContextMenuItem>
                      </If>
                      <ContextMenuItem icon={PanelsTopLeftIcon} onSelect={() => openWorkspace(row())}>
                        {copy.directory.openWorkspace}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem icon={SettingsIcon} onSelect={() => openSettings(row())}>
                        {copy.directory.openSettings}
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                )}
              </Each>
            </View>
            <Hint text={unreachable() > 0 ? fill(copy.directory.unreachable, { count: unreachable() }) : undefined} />
            <Hint text={failed() > 0 ? fill(copy.directory.failed, { count: failed() }) : undefined} />
          </View>
        </Scroll>
          <ScrollEdgeFade edge="top" floating active={!scrollBounds.atTop()} />
          <ScrollEdgeFade edge="bottom" floating active={!scrollBounds.atBottom()} />
        </View>
      </If>
    </ReadingCanvas>
  );
}

function stateLabel(row: BotDirectoryRow): string {
  const { state } = row.bot;
  if (state.kind === "active") return copy.directory.active;
  if (state.kind === "paused" && state.reason === "directory_missing") return copy.directory.directoryMissing;
  return copy.paused;
}
