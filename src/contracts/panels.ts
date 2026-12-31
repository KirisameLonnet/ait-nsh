import type { JSX } from "nsh";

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
  | { readonly kind: "turn_file_diff"; readonly turnId: string; readonly path: string }
  | { readonly kind: "commit_diff"; readonly sha: string };

export type WorkspaceTabKind = WorkspaceTabTarget["kind"];

export type PanelHostZone = "center" | "right" | "bottom";

export interface PanelRenderContext {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly panelId: string;
  readonly target: WorkspaceTabTarget;
  readonly openTarget: (target: WorkspaceTabTarget, zone?: PanelHostZone) => void;
  readonly closeSelf: () => void;
}

export interface PanelRegistration<K extends WorkspaceTabKind = WorkspaceTabKind> {
  readonly kind: K;
  readonly allowedZones: readonly PanelHostZone[];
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

export function workspaceTabTargetKey(target: WorkspaceTabTarget): string {
  switch (target.kind) {
    case "new_tab":
    case "changes_tree":
    case "files":
    case "pull_request":
    case "schedule":
    case "notebook":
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
      return `turn_file_diff:${target.turnId}:${target.path}`;
    case "commit_diff":
      return `commit_diff:${target.sha}`;
  }
}
