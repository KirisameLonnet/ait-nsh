// The workspace's Bot tab: its chat while active, its settings otherwise, first setup without one.

import type { JSX } from "nsh";
import { computed, effect, signal, Text, View, Scroll } from "nsh";

import {
  AitStoreContext,
  type PanelRegistration,
  type PanelRenderContext,
  type WorkspaceTabKind,
} from "@/contracts";
import { Button, createScrollEdgeBounds, ReadingCanvas, ScrollEdgeFade } from "@/ui";

import { BotChat } from "./chat";
import { createConfirm, ErrorText, Hint, Loading } from "./common";
import { copy } from "./copy";
import { BotDirectory } from "./directory-page";
import { useBotPort } from "./port";
import { query } from "./query";
import type { BotScope } from "./scope";
import { BotSettings } from "./settings";
import { BotSetup } from "./setup";
import type { BotView } from "./types";

export interface BotPanelProps {
  serverId?: string;
  workspaceId?: string;
  ctx?: PanelRenderContext;
}

let botSettingsSeq = 0;
const botSettingsRequest = signal<{ ws: string; seq: number } | null>(null);

/** Requests the Bot panel for `ws` to open directly on its settings view. */
export function requestBotSettingsOpen(ws: string) {
  botSettingsSeq += 1;
  botSettingsRequest.set({ ws, seq: botSettingsSeq });
}

/** The `bots` target without a workspace is the Bots page. */
const isDirectory = (ctx: PanelRenderContext) => ctx.target.kind === "bots" && !ctx.target.workspaceId;

export function BotPanel(props: BotPanelProps) {
  const store = AitStoreContext();
  const port = useBotPort();
  const target = () => (props.ctx?.target.kind === "bots" ? props.ctx.target : undefined);
  const serverId = () => props.serverId ?? target()?.serverId ?? props.ctx?.serverId ?? store.activeServerId() ?? "";
  const workspaceId = () =>
    props.workspaceId ?? target()?.workspaceId ?? props.ctx?.workspaceId ?? store.activeWorkspaceId() ?? "";
  const ws = computed(() => `${serverId()}/${workspaceId().slice(workspaceId().indexOf("/") + 1)}`);
  return (
    <ReadingCanvas class="relative min-h-0 flex-1 flex-col">
      <Each of={[ws()]} key={(key) => key}>
        {(key) => (
          <BotWorkspace
            port={port}
            ws={key()}
            serverId={serverId()}
            workspaceId={workspaceId()}
            ctx={props.ctx}
          />
        )}
      </Each>
    </ReadingCanvas>
  );
}

function BotWorkspace(props: {
  port: ReturnType<typeof useBotPort>;
  ws: string;
  serverId: string;
  workspaceId: string;
  ctx?: PanelRenderContext;
}) {
  const store = AitStoreContext();
  const dialog = createConfirm();
  const host = () => props.port.host(props.serverId);
  const scope: BotScope = {
    port: props.port,
    ws: props.ws,
    serverId: props.serverId,
    cwd:
      store.workspaces().find((one) => one.id === props.workspaceId)?.path ?? "~",
    confirm: dialog.confirm,
    has: (feature) => host().features.includes(feature),
    canManage: () => !props.serverId.startsWith("shared:") && host().canManage,
    openAgent: (agentId) => {
      const target = { kind: "agent" as const, agentId: `${props.serverId}/${agentId}` };
      if (props.ctx) props.ctx.openTarget(target, "center");
      else store.openWorkspaceTarget(target, "center");
    },
    closeAgent: (agentId) => {
      for (const panel of store.openPanels(props.workspaceId, props.serverId)) {
        const { target } = panel;
        if (target.kind !== "agent") continue;
        if (target.agentId !== agentId && target.agentId !== `${props.serverId}/${agentId}`) continue;
        store.closeWorkspacePanel(panel.workspaceId, panel.panelId, props.serverId);
      }
    },
  };
  const supported = () => host().online && scope.has("workspaceBots");
  const bot = query<BotView | null>(
    () => (supported() ? props.ws : null),
    () => props.port.get(props.ws),
    (data) => (data === null ? 5_000 : 10_000),
  );
  // The last answer stays on screen while the Host is away.
  let last: BotView | null | undefined;
  const view = computed(() => (bot.data() !== undefined ? (last = bot.data()) : host().online ? undefined : last));
  const settingsShown = signal(false);
  effect(() => {
    const req = botSettingsRequest();
    if (req && req.ws === props.ws) {
      settingsShown.set(true);
      botSettingsRequest.set(null);
    }
  });
  const current = () => {
    const found = view();
    return found && found.state.kind !== "retired" ? found : null;
  };
  const chatShown = () => current()?.state.kind === "active" && !settingsShown();
  const notice = () =>
    !host().online ? copy.disconnected : !scope.has("workspaceBots") ? copy.unsupported : undefined;
  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="flex-row items-center justify-between gap-3 px-4 py-2">
        <Text class="text-sm font-medium text-foreground">{copy.title}</Text>
        <If when={current()?.state.kind === "active"}>
          <Button
            size="sm"
            variant="ghost"
            accessibilityLabel={settingsShown() ? copy.back : copy.settings}
            onPress={() => settingsShown.update((shown) => !shown)}
          >
            {settingsShown() ? copy.back : copy.settings}
          </Button>
        </If>
      </View>
      <View class="gap-2 px-4">
        <Hint text={notice()} />
        <ErrorText text={bot.error()} />
        <If when={bot.error()}>
          <Button size="sm" variant="ghost" onPress={() => bot.refetch()}>
            {copy.reload}
          </Button>
        </If>
        <If when={bot.loading()}>
          <Loading />
        </If>
      </View>
      <If when={view() !== undefined}>
        <If
          when={chatShown()}
          else={
            <BotScrollPane>
              <View class="w-full max-w-[640px] self-center">
                <Each of={current() ? [current()!] : []} key={(one) => one.builtinChannelId}>
                  {(one) => (
                    <BotSettings
                      scope={scope}
                      bot={one()}
                      onBot={(next) => {
                        bot.set(next);
                        if (next?.state.kind !== "active") settingsShown.set(true);
                      }}
                      onReload={() => bot.refetch()}
                    />
                  )}
                </Each>
                <If when={!current()}>
                  <If when={scope.canManage()} else={<Hint text={copy.notConfigured} />}>
                    <BotSetup
                      scope={scope}
                      onConfigured={(next) => {
                        settingsShown.set(false);
                        bot.set(next);
                      }}
                      onConflict={() => bot.refetch()}
                    />
                  </If>
                </If>
              </View>
            </BotScrollPane>
          }
        >
          <Each of={[current()!.builtinChannelId]} key={(id) => id}>
            {() => <BotChat scope={scope} bot={current()!} onOpenSettings={() => settingsShown.set(true)} />}
          </Each>
        </If>
      </If>
      {dialog.view()}
    </View>
  );
}

function BotScrollPane(props: { children: JSX.Element }) {
  const bounds = createScrollEdgeBounds();
  return (
    <View class="relative min-h-0 flex-1 overflow-hidden">
      <Scroll
        class="min-h-0 flex-1"
        contentStyle={{ padding: 16 }}
        onScroll={bounds.onScroll}
        onLayout={bounds.onLayout}
      >
        {props.children}
      </Scroll>
      <ScrollEdgeFade edge="top" floating active={!bounds.atTop()} />
      <ScrollEdgeFade edge="bottom" floating active={!bounds.atBottom()} />
    </View>
  );
}

export function createBotPanelRegistration<K extends WorkspaceTabKind>(kind: K): PanelRegistration<K> {
  return {
    kind,
    allowedZones: ["center", "right", "bottom"],
    singleton: true,
    closable: true,
    compactSheet: { openAsTab: true },
    title: (ctx) => (isDirectory(ctx) ? copy.directory.title : copy.title),
    render: (ctx) =>
      isDirectory(ctx) ? <BotDirectory onNavigate={ctx.closeSelf} /> : <BotPanel ctx={ctx} />,
  };
}

export const botsPanelRegistration: PanelRegistration<"bots"> = createBotPanelRegistration("bots");
export const botPanelRegistration: PanelRegistration<"bot"> = createBotPanelRegistration("bot");
