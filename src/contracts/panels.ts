import type { JSX } from "nsh";

import type { AppSettings, LayoutDestinationSource, PanelDestination } from "./models";

export type WorkspaceTabTarget =
  | { readonly kind: "new_tab" }
  | { readonly kind: "draft"; readonly draftId: string }
  | { readonly kind: "agent"; readonly agentId: string }
  | { readonly kind: "provider_subagent"; readonly parentAgentId: string; readonly subagentId: string }
  | { readonly kind: "terminal"; readonly terminalId: string }
  | { readonly kind: "browser"; readonly browserId: string }
  | { readonly kind: "changes_tree" }
  | { readonly kind: "files" }
  | { readonly kind: "pull_request" }
  | { readonly kind: "schedule" }
  | { readonly kind: "bot"; readonly botId?: string }
  | { readonly kind: "notebook" }
  | { readonly kind: "settings"; readonly section?: string; readonly serverId?: string }
  | { readonly kind: "file"; readonly path: string; readonly lineStart?: number; readonly lineEnd?: number }
  | { readonly kind: "working_diff"; readonly focusPath?: string }
  | {
      readonly kind: "turn_file_diff";
      readonly agentId: string;
      readonly turnId: string;
      readonly path: string;
    }
  | { readonly kind: "commit_diff"; readonly sha: string }
  | { readonly kind: "taskboard"; readonly serverId?: string }
  | { readonly kind: "sessions"; readonly serverId?: string }
  | { readonly kind: "sharing" }
  | { readonly kind: "bots"; readonly workspaceId?: string; readonly serverId?: string }
  | { readonly kind: "setup"; readonly workspaceId?: string }
  | { readonly kind: "notifications" };

export type WorkspaceTabKind = WorkspaceTabTarget["kind"];

export type PanelHostZone = "center" | "right" | "bottom";

export const ALL_PANEL_ZONES: readonly PanelHostZone[] = ["center", "right", "bottom"];

export interface PanelRenderContext {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly panelId: string;
  readonly target: WorkspaceTabTarget;
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly closeSelf: () => void;
}

/**
 * What a stream panel hands its composer slot (`AgentStreamView`, `DraftStreamView`). The
 * assembly binds it to `@/composer`'s `ComposerBar`; neither directory imports the other.
 */
export interface AgentComposerSlotProps {
  readonly agentId?: string;
  readonly draftId?: string;
  readonly serverId?: string;
  readonly workspaceId?: string;
  /** Reactive prompt seed populated when the user triggers Rewind on a user message. */
  readonly draftSeed: () => string | null;
  readonly clearDraftSeed: () => void;
  readonly openBtw: () => void;
  /** A message was sent from this composer. */
  readonly onSent?: () => void;
  /** The height of the message box alone, without the capsules and notices above it. */
  readonly onBoxHeight?: (height: number) => void;
  /** Draft tabs only: the first send created this agent; the draft tab hands over to it. */
  readonly onAgentCreated?: (agentId: string) => void;
  /** Opens a panel in the slot's workspace (browser element picking, diff jumps). */
  readonly openTarget?: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
}

export interface PanelRegistration<K extends WorkspaceTabKind = WorkspaceTabKind> {
  readonly kind: K;
  readonly allowedZones: readonly PanelHostZone[];
  /** Default zone when opened without an explicit request or user destination preference. */
  readonly defaultZone?: PanelHostZone;
  readonly singleton?: boolean;
  readonly closable?: boolean;
  readonly compactSheet?: { readonly openAsTab: boolean };
  readonly title: (ctx: PanelRenderContext) => string;
  readonly render: (ctx: PanelRenderContext) => JSX.Element;
}

export interface OpenWorkspacePanel {
  readonly panelId: string;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly zone: PanelHostZone;
  readonly target: WorkspaceTabTarget;
  readonly title?: string;
  /** Previous panelId when this tab was replaced in place (draft -> agent, /clear, terminal request -> real id). */
  readonly replacedFromPanelId?: string;
  /** Full replacement chain (oldest -> newest) when replaced multiple times before layout reconciliation. */
  readonly replacedFromPanelIds?: readonly string[];
}

export interface SheetStackEntry {
  readonly id: string;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly target: WorkspaceTabTarget;
  readonly canPromoteToTab: boolean;
}

export interface PanelRegistryPort {
  register<K extends WorkspaceTabKind>(registration: PanelRegistration<K>): void;
  get<K extends WorkspaceTabKind>(kind: K): PanelRegistration<K> | undefined;
  list(): readonly PanelRegistration[];
}

/**
 * Pages that belong to the app, not to a workspace (the original's app-level routes): without a
 * selected workspace they open under `APP_SCOPE`.
 */
export function isAppTarget(target: WorkspaceTabTarget): boolean {
  switch (target.kind) {
    case "settings":
    case "taskboard":
    case "schedule":
    case "sessions":
    case "sharing":
    case "notifications":
      return true;
    case "bots":
      return target.workspaceId == null;
    default:
      return false;
  }
}

export function workspaceTabTargetKey(target: WorkspaceTabTarget): string {
  switch (target.kind) {
    case "new_tab":
    case "changes_tree":
    case "files":
    case "pull_request":
    case "schedule":
    case "notebook":
    case "setup":
    case "notifications":
      return target.kind;
    case "draft":
      return `draft:${target.draftId}`;
    case "agent":
      return `agent:${target.agentId}`;
    case "provider_subagent":
      return `provider_subagent:${target.parentAgentId}:${target.subagentId}`;
    case "terminal":
      return `terminal:${target.terminalId}`;
    case "browser":
      return `browser:${target.browserId}`;
    case "bot":
      return `bot:${target.botId ?? "default"}`;
    case "settings":
      return `settings:${target.serverId ?? "app"}:${target.section ?? "general"}`;
    case "file":
      return `file:${target.path}`;
    case "working_diff":
      return `working_diff:${target.focusPath ?? "all"}`;
    case "turn_file_diff":
      return `turn_file_diff:${target.agentId}:${target.turnId}:${target.path}`;
    case "commit_diff":
      return `commit_diff:${target.sha}`;
    case "taskboard":
      return `taskboard:${target.serverId ?? "all"}`;
    case "sessions":
      return target.serverId ? `sessions:${target.serverId}` : "sessions";
    case "sharing":
      return "sharing";
    case "bots":
      return target.workspaceId
        ? `bots:${target.serverId ?? "active"}:${target.workspaceId}`
        : "bots";
  }
}

export const DEFAULT_PANEL_DESTINATIONS: Readonly<Record<LayoutDestinationSource, PanelDestination>> = {
  explorerFiles: "main",
  diffs: "main",
  chatFiles: "main",
  diffFiles: "main",
  subagents: "main",
  pullRequests: "explorer",
};

export function layoutSourceForTarget(target: WorkspaceTabTarget): LayoutDestinationSource | null {
  switch (target.kind) {
    case "file":
      return "explorerFiles";
    case "working_diff":
    case "turn_file_diff":
    case "commit_diff":
      return "diffs";
    case "provider_subagent":
      return "subagents";
    case "pull_request":
      return "pullRequests";
    default:
      return null;
  }
}

export function destinationToPanelZone(destination: PanelDestination): PanelHostZone {
  switch (destination) {
    case "main":
      return "center";
    case "side":
    case "explorer":
      return "right";
  }
}

export function resolvePreferredZone(
  settings: Pick<AppSettings, "panelDestinations">,
  target: WorkspaceTabTarget,
  sourceOverride?: LayoutDestinationSource,
): PanelHostZone | undefined {
  const source = sourceOverride ?? layoutSourceForTarget(target);
  if (!source) return undefined;
  const destination = settings.panelDestinations?.[source] ?? DEFAULT_PANEL_DESTINATIONS[source];
  return destinationToPanelZone(destination);
}

/**
 * The zone a panel may open in: the requested one when the registration allows it, else the
 * preferred zone when allowed, else the registration's first allowed zone. Unregistered kinds keep
 * the request (they render a placeholder).
 */
export function resolvePanelZone(
  registration: Pick<PanelRegistration, "allowedZones" | "defaultZone"> | undefined,
  requested: PanelHostZone | undefined,
  preferred?: PanelHostZone,
): PanelHostZone {
  const wanted = requested ?? preferred ?? registration?.defaultZone ?? "center";
  if (!registration || registration.allowedZones.length === 0) return wanted;
  return registration.allowedZones.includes(wanted) ? wanted : registration.allowedZones[0]!;
}
