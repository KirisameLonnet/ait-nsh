// Dedicated expanded cards for Ait MCP tools:
// - agent_create / agent_prompt: live agent header (provider icon, title, model, live store status),
//   one-click Open button, Markdown prompt, concise details & result, on-demand Raw JSON.
// - agent_list / agent_get / agent_wait / agent_activity_read: clickable agent list rows with live status.
// - workspace_* / script_*, terminal_*, schedule_* / heartbeat_*, browser_* (with screenshot images).

import { computed, Image, Scroll, Text, token, View } from "nsh";

import {
  AitStoreContext,
  type Agent,
  type AitStorePort,
  type PanelHostZone,
  type WorkspaceTabTarget,
} from "@/contracts";
import {
  BotIcon,
  CalendarClockIcon,
  CameraIcon,
  ExternalLinkIcon,
  FolderIcon,
  GlobeIcon,
  hasProviderIcon,
  Icon,
  type IconNode,
  ProviderIcon,
  StatusRing,
  TerminalIcon,
} from "@/ui";

import type { ToolCallStreamItem } from "../work-details";
import {
  buildAgentLaunchCardModel,
  buildAgentListCardModel,
  buildBrowserCardModel,
  buildGenericCardModel,
  buildScheduleCardModel,
  buildTerminalCardModel,
  buildWorkspaceCardModel,
  type AgentListCardEntry,
} from "./card-model";
import type { ToolCallRowModel, ToolCardIconKind } from "./registry";
import {
  CollapsibleOverflowBox,
  ToolCardSection,
  ToolCardShell,
  ToolKeyValueList,
  ToolMonoBlock,
  ToolProseBlock,
  ToolRawDisclosure,
} from "./ToolCardPrimitives";

export interface ToolCardRenderProps {
  readonly tool: ToolCallStreamItem;
  readonly model: ToolCallRowModel;
  readonly agentId: string;
  readonly pathTruncated?: boolean;
  readonly onOpenTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly testID?: string;
}

/** Resolves a target agent live from the store, honoring cross-host `serverId` when given. */
export function resolveLiveAgent(
  store: AitStorePort,
  ownerAgentId: string,
  targetAgentId: string | undefined,
  preferredServerId?: string,
): Agent | undefined {
  if (!targetAgentId) return undefined;
  const owner = store.agentById(ownerAgentId);
  const serverId = preferredServerId ?? owner?.serverId;

  const direct = store.agentById(targetAgentId, serverId);
  if (direct) return direct;

  if (serverId && !targetAgentId.includes("/")) {
    const scoped = store.agentById(`${serverId}/${targetAgentId}`, serverId);
    if (scoped) return scoped;
  }

  if (owner) {
    const suffix = `/${targetAgentId}`;
    for (const candidate of store.agentsForWorkspace(owner.workspaceId, serverId)) {
      if (candidate.id === targetAgentId || candidate.id.endsWith(suffix)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function statusMeta(status?: string): {
  readonly label: string;
  readonly dotClass: string;
  readonly spinning: boolean;
} {
  switch ((status ?? "").toLowerCase()) {
    case "running":
    case "executing":
      return { label: "Running", dotClass: "bg-info", spinning: true };
    case "waiting_permission":
    case "waiting":
    case "pending":
      return { label: "Waiting", dotClass: "bg-warning", spinning: false };
    case "error":
    case "failed":
      return { label: "Failed", dotClass: "bg-destructive", spinning: false };
    case "archived":
      return { label: "Archived", dotClass: "bg-muted-foreground/50", spinning: false };
    case "idle":
      return { label: "Idle", dotClass: "bg-success", spinning: false };
    case "completed":
    case "done":
    case "agent_created":
      return { label: "Done", dotClass: "bg-success", spinning: false };
    default:
      return status
        ? {
            label: `${status[0]!.toUpperCase()}${status.slice(1).replace(/_/g, " ")}`,
            dotClass: "bg-muted-foreground/60",
            spinning: false,
          }
        : { label: "", dotClass: "bg-muted-foreground/50", spinning: false };
  }
}

function AgentStatusBadge(props: { readonly status?: string }) {
  const info = computed(() => statusMeta(props.status));
  return (
    <If when={info().label.length > 0}>
      <View class="shrink-0 flex-row items-center gap-1.5">
        <If
          when={info().spinning}
          else={
            <View
              class={`rounded-full ${info().dotClass}`}
              style={{ width: 6, height: 6 }}
            />
          }
        >
          <StatusRing accessibilityLabel="Agent running" />
        </If>
        <Text class="text-xs text-muted-foreground" style={{ fontSize: 12, lineHeight: 16 }}>
          {info().label}
        </Text>
      </View>
    </If>
  );
}

function ProviderGlyph(props: { readonly providerId?: string; readonly size?: number }) {
  const size = () => props.size ?? 15;
  return (
    <View
      class="shrink-0 items-center justify-center"
      style={{ width: size(), height: size() }}
    >
      <If
        when={hasProviderIcon(props.providerId)}
        else={<Icon icon={BotIcon} size={size() - 1} tint={token("muted-foreground")} />}
      >
        <ProviderIcon
          providerId={props.providerId!}
          size={size()}
          tint={String(token("foreground"))}
        />
      </If>
    </View>
  );
}

function CardHeaderBanner(props: {
  readonly icon: IconNode;
  readonly heading: string;
  readonly subtitle?: string;
}) {
  return (
    <View class="flex-row items-center gap-2" style={{ minWidth: 0 }}>
      <View class="shrink-0 items-center justify-center" style={{ width: 16, height: 16 }}>
        <Icon icon={props.icon} size={14} tint={token("muted-foreground")} />
      </View>
      <Text
        class="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
        style={{ fontSize: 13, lineHeight: 18 }}
      >
        {props.heading}
      </Text>
      <If when={Boolean(props.subtitle)}>
        <Text class="shrink-0 text-xs text-muted-foreground" style={{ fontSize: 12 }}>
          {props.subtitle ?? ""}
        </Text>
      </If>
    </View>
  );
}

function cardIconNode(kind: ToolCardIconKind): IconNode {
  switch (kind) {
    case "folder":
      return FolderIcon;
    case "terminal":
      return TerminalIcon;
    case "calendar_clock":
      return CalendarClockIcon;
    case "camera":
      return CameraIcon;
    case "globe":
      return GlobeIcon;
    default:
      return BotIcon;
  }
}

// ============================================================================
// 1. agent_create / agent_prompt
// ============================================================================

export function AgentLaunchCard(props: ToolCardRenderProps) {
  const store = AitStoreContext();

  const card = computed(() => {
    const owner = store.agentById(props.agentId);
    const prelim = buildAgentLaunchCardModel(props.tool, props.model, undefined, owner?.serverId);
    const live = resolveLiveAgent(
      store,
      props.agentId,
      prelim.targetAgentId,
      prelim.targetServerId,
    );
    return live
      ? buildAgentLaunchCardModel(props.tool, props.model, live, owner?.serverId)
      : prelim;
  });

  const openAgentId = computed(() => {
    const c = card();
    if (!c.targetAgentId) return null;
    const live = resolveLiveAgent(store, props.agentId, c.targetAgentId, c.targetServerId);
    if (live) return live.id;
    return c.targetServerId && !c.targetAgentId.includes("/")
      ? `${c.targetServerId}/${c.targetAgentId}`
      : c.targetAgentId;
  });

  const canOpen = computed(() => openAgentId() != null && props.onOpenTarget != null);

  const openTargetAgent = () => {
    const targetId = openAgentId();
    if (targetId && props.onOpenTarget) {
      props.onOpenTarget({ kind: "agent", agentId: targetId }, "center");
    }
  };

  const subtitleParts = computed(() => {
    const c = card();
    const parts: string[] = [];
    if (c.providerLabel) parts.push(c.providerLabel);
    if (c.modelLabel) parts.push(c.modelLabel);
    return parts.join(" · ");
  });

  return (
    <ToolCardShell testID={props.testID}>
      {/* Live agent header: clickable to open the agent tab, plus explicit Open button */}
      <View class="flex-row items-center justify-between gap-2" style={{ minWidth: 0 }}>
        <View
          accessible={canOpen()}
          role={canOpen() ? "button" : undefined}
          class="min-w-0 flex-1 flex-row items-center gap-2.5 rounded-md active:opacity-80"
          style={canOpen() ? { cursor: "pointer" } : undefined}
          onPress={canOpen() ? openTargetAgent : undefined}
        >
          <ProviderGlyph providerId={card().providerId} size={16} />
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="flex-row items-center gap-2" style={{ minWidth: 0 }}>
              <Text
                class="min-w-0 shrink truncate text-sm font-medium text-foreground"
                style={{ fontSize: 13, lineHeight: 18 }}
              >
                {card().title}
              </Text>
              <AgentStatusBadge status={card().status} />
            </View>
            <If when={subtitleParts().length > 0}>
              <Text
                class="truncate text-xs text-muted-foreground"
                style={{ fontSize: 12, lineHeight: 16 }}
              >
                {subtitleParts()}
              </Text>
            </If>
          </View>
        </View>

        <If when={canOpen()}>
          <View
            testID={props.testID ? `${props.testID}-open-agent` : undefined}
            accessible
            role="button"
            accessibilityLabel={`Open agent ${card().title}`}
            class="shrink-0 flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-foreground/6 active:opacity-75"
            style={{ cursor: "pointer" }}
            onPress={openTargetAgent}
          >
            <Icon icon={ExternalLinkIcon} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs font-medium text-muted-foreground">Open</Text>
          </View>
        </If>
      </View>

      <If when={Boolean(card().prompt)}>
        <ToolCardSection title="Prompt">
          <ToolProseBlock
            block={{ text: card().prompt ?? "" }}
            maxHeight={180}
            testID={props.testID ? `${props.testID}-prompt` : undefined}
          />
        </ToolCardSection>
      </If>

      <If when={card().details.length > 0}>
        <ToolCardSection title="Details">
          <ToolKeyValueList fields={card().details} />
        </ToolCardSection>
      </If>

      <If when={Boolean(card().resultProse) || card().resultFields.length > 0}>
        <ToolCardSection title="Result">
          <View class="gap-2" style={{ minWidth: 0 }}>
            <If when={Boolean(card().resultProse)}>
              <ToolProseBlock block={{ text: card().resultProse ?? "" }} maxHeight={180} />
            </If>
            <ToolKeyValueList fields={card().resultFields} />
          </View>
        </ToolCardSection>
      </If>

      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}

// ============================================================================
// 2. agent_list / agent_get / agent_wait / agent_activity_read / agent_update
// ============================================================================

function AgentListRow(props: {
  readonly entry: AgentListCardEntry;
  readonly onOpen?: () => void;
}) {
  const info = computed(() => statusMeta(props.entry.status));
  const clickable = () => Boolean(props.onOpen);

  return (
    <View
      accessible={clickable()}
      role={clickable() ? "button" : undefined}
      class="flex-row items-center gap-2 rounded-md px-1.5 py-1 hover:bg-foreground/5 active:opacity-80"
      style={{ minWidth: 0, ...(clickable() ? { cursor: "pointer" as const } : {}) }}
      onPress={props.onOpen}
    >
      <View class="shrink-0 items-center justify-center" style={{ width: 12, height: 12 }}>
        <If
          when={info().spinning}
          else={<View class={`rounded-full ${info().dotClass}`} style={{ width: 6, height: 6 }} />}
        >
          <StatusRing />
        </If>
      </View>
      <Text
        class="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
        style={{ fontSize: 13, lineHeight: 18 }}
      >
        {props.entry.title}
      </Text>
      <View class="shrink-0 flex-row items-center gap-1.5">
        <ProviderGlyph providerId={props.entry.providerId} size={13} />
        <If when={Boolean(props.entry.modelLabel || info().label)}>
          <Text class="text-xs text-muted-foreground" style={{ fontSize: 11, lineHeight: 16 }}>
            {props.entry.modelLabel ?? info().label}
          </Text>
        </If>
      </View>
    </View>
  );
}

export function AgentListCard(props: ToolCardRenderProps) {
  const store = AitStoreContext();

  const card = computed(() => {
    const owner = store.agentById(props.agentId);
    return buildAgentListCardModel(
      props.tool,
      props.model,
      (id, srv) => resolveLiveAgent(store, props.agentId, id, srv),
      owner?.serverId,
    );
  });

  const openEntry = (entry: AgentListCardEntry) => {
    if (!entry.id || !props.onOpenTarget) return;
    const live = resolveLiveAgent(store, props.agentId, entry.id, entry.serverId);
    const targetId =
      live?.id ??
      (entry.serverId && !entry.id.includes("/") ? `${entry.serverId}/${entry.id}` : entry.id);
    props.onOpenTarget({ kind: "agent", agentId: targetId }, "center");
  };

  return (
    <ToolCardShell testID={props.testID}>
      <If when={card().agents.length > 0}>
        <ToolCardSection title={card().agents.length === 1 ? "Agent" : `Agents (${card().agents.length})`}>
          <CollapsibleOverflowBox maxHeight={200} estimateOverflow={card().agents.length > 7}>
            <View class="gap-0.5" style={{ minWidth: 0 }}>
              <Each of={card().agents} key={(a, i) => a.id ?? `${a.title}-${i}`}>
                {(entry) => (
                  <AgentListRow
                    entry={entry()}
                    onOpen={
                      entry().id && props.onOpenTarget ? () => openEntry(entry()) : undefined
                    }
                  />
                )}
              </Each>
            </View>
          </CollapsibleOverflowBox>
        </ToolCardSection>
      </If>

      <If when={card().activities.length > 0}>
        <ToolCardSection title="Result">
          <CollapsibleOverflowBox maxHeight={180} estimateOverflow={card().activities.length > 6}>
            <View class="gap-1" style={{ minWidth: 0 }}>
              <Each of={card().activities} key={(line, i) => `${i}-${line.slice(0, 24)}`}>
                {(line) => (
                  <Text
                    class="text-xs text-foreground/90"
                    style={{ fontSize: 12, lineHeight: 18, userSelect: "text" }}
                  >
                    {line()}
                  </Text>
                )}
              </Each>
            </View>
          </CollapsibleOverflowBox>
        </ToolCardSection>
      </If>

      <If when={card().details.length > 0}>
        <ToolCardSection title="Details">
          <ToolKeyValueList fields={card().details} />
        </ToolCardSection>
      </If>

      <If when={card().resultFields.length > 0}>
        <ToolCardSection title="Result">
          <ToolKeyValueList fields={card().resultFields} />
        </ToolCardSection>
      </If>

      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}

// ============================================================================
// 3. workspace_* / script_*
// ============================================================================

export function WorkspaceToolCard(props: ToolCardRenderProps) {
  const card = computed(() => buildWorkspaceCardModel(props.tool, props.model));
  return (
    <ToolCardShell testID={props.testID}>
      <CardHeaderBanner icon={cardIconNode(props.model.cardIcon)} heading={card().heading} />
      <If when={card().fields.length > 0}>
        <ToolCardSection title="Details">
          <ToolKeyValueList fields={card().fields} />
        </ToolCardSection>
      </If>
      <If when={card().resultFields.length > 0}>
        <ToolCardSection title="Result">
          <ToolKeyValueList fields={card().resultFields} />
        </ToolCardSection>
      </If>
      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}

// ============================================================================
// 4. terminal_*
// ============================================================================

export function TerminalToolCard(props: ToolCardRenderProps) {
  const card = computed(() => buildTerminalCardModel(props.tool, props.model));
  return (
    <ToolCardShell testID={props.testID}>
      <CardHeaderBanner icon={TerminalIcon} heading={card().heading} />
      <If when={card().fields.length > 0}>
        <ToolCardSection title="Details">
          <ToolKeyValueList fields={card().fields} />
        </ToolCardSection>
      </If>
      <If when={Boolean(card().outputText)}>
        <ToolCardSection title="Result">
          <ToolMonoBlock block={{ text: card().outputText ?? "" }} maxHeight={200} />
        </ToolCardSection>
      </If>
      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}

// ============================================================================
// 5. schedule_* / heartbeat_*
// ============================================================================

export function ScheduleToolCard(props: ToolCardRenderProps) {
  const card = computed(() => buildScheduleCardModel(props.tool, props.model));
  return (
    <ToolCardShell testID={props.testID}>
      <CardHeaderBanner icon={CalendarClockIcon} heading={card().heading} />
      <If when={Boolean(card().prompt)}>
        <ToolCardSection title="Prompt">
          <ToolProseBlock block={{ text: card().prompt ?? "" }} maxHeight={160} />
        </ToolCardSection>
      </If>
      <If when={card().fields.length > 0}>
        <ToolCardSection title="Details">
          <ToolKeyValueList fields={card().fields} />
        </ToolCardSection>
      </If>
      <If when={card().resultFields.length > 0}>
        <ToolCardSection title="Result">
          <ToolKeyValueList fields={card().resultFields} />
        </ToolCardSection>
      </If>
      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}

// ============================================================================
// 6. browser_* (with direct screenshot preview)
// ============================================================================

export function BrowserToolCard(props: ToolCardRenderProps) {
  const card = computed(() => buildBrowserCardModel(props.tool, props.model));
  return (
    <ToolCardShell testID={props.testID}>
      <CardHeaderBanner icon={cardIconNode(props.model.cardIcon)} heading={card().heading} />
      <If when={card().images.length > 0}>
        <Scroll horizontal scrollbar={false} contentStyle={{ gap: 10 }}>
          <Each of={card().images} key={(src) => src}>
            {(src) => (
              <Image
                testID={props.testID ? `${props.testID}-screenshot` : undefined}
                src={src()}
                style={{
                  width: 320,
                  height: 200,
                  borderRadius: 8,
                  objectFit: "contain",
                }}
              />
            )}
          </Each>
        </Scroll>
      </If>
      <If when={card().fields.length > 0}>
        <ToolCardSection title="Details">
          <ToolKeyValueList fields={card().fields} />
        </ToolCardSection>
      </If>
      <If when={Boolean(card().outputText)}>
        <ToolCardSection title="Result">
          <ToolMonoBlock block={{ text: card().outputText ?? "" }} maxHeight={180} />
        </ToolCardSection>
      </If>
      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}

// ============================================================================
// 7. Generic 3-section card (other Ait tools & third-party MCP tools)
// ============================================================================

export function GenericToolCard(props: ToolCardRenderProps) {
  const card = computed(() => buildGenericCardModel(props.tool, props.model));

  return (
    <ToolCardShell testID={props.testID}>
      <If when={card().images.length > 0}>
        <Scroll horizontal scrollbar={false} contentStyle={{ gap: 8 }}>
          <Each of={card().images} key={(src) => src}>
            {(src) => (
              <Image
                src={src()}
                style={{ width: 220, height: 140, borderRadius: 8, objectFit: "contain" }}
              />
            )}
          </Each>
        </Scroll>
      </If>

      <Each of={card().sections} key={(sec) => sec.title}>
        {(section) => (
          <ToolCardSection title={section().title}>
            <View class="gap-2" style={{ minWidth: 0 }}>
              <Each of={section().prose} key={(p, i) => `${section().title}-p-${i}`}>
                {(prose) => (
                  <ToolProseBlock
                    block={prose()}
                    testID={
                      props.testID && section().title === "Prompt"
                        ? `${props.testID}-prompt`
                        : undefined
                    }
                  />
                )}
              </Each>
              <ToolKeyValueList fields={section().fields} />
              <Each of={section().codeBlocks} key={(c, i) => `${section().title}-c-${i}`}>
                {(code) => <ToolMonoBlock block={code()} />}
              </Each>
            </View>
          </ToolCardSection>
        )}
      </Each>

      <ToolRawDisclosure rawJson={card().rawJson} testID={props.testID} />
    </ToolCardShell>
  );
}
