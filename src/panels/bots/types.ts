// The `bot.*` wire shapes the panel reads, as `packages/protocol/src/bot` defines them.

export interface BotExecution {
  provider: string;
  model: string | null;
  modeId: string | null;
  thinking: string | null;
}
export type BotState =
  | { kind: "active" }
  | { kind: "paused"; reason: "user" | "directory_missing" }
  | { kind: "retired"; at: string };
export type BotToolGroup =
  | "observe"
  | "create_agents"
  | "manage_agents"
  | "stop"
  | "create_workspaces"
  | "schedules"
  | "scripts"
  | "terminals"
  | "agents"
  | "workspaces";
export type BotManageScope = "bot" | "all";
export interface BotAgentConfig {
  provider: string;
  model: string;
  modeId: string;
  thinkingOptionId: string | null;
  featureValues: Record<string, boolean | string>;
}
export interface BotPermissions {
  groups: BotToolGroup[];
  modes: Record<string, string[]>;
  manageScope?: BotManageScope;
  agentConfigs?: BotAgentConfig[];
}
export type BotWakeScope = "own" | "all";
export interface BotView {
  workspaceId: string;
  execution: BotExecution;
  builtinChannelId: string;
  state: BotState;
  permissions?: BotPermissions;
  wakeScope?: BotWakeScope;
  createdAt: string;
}
export interface BotConversation {
  id: string;
  channelId: string;
  peer: string;
  sender: string;
  thread: string | null;
  generation: number;
  nextSequence: number;
  sessionAgentId?: string;
  channelKind?: string | null;
  lastActivityAt?: string | null;
}
export interface BotNotification {
  id: string;
  workspaceId: string;
  kind: string;
  agentId?: string | null;
  scheduleId?: string | null;
  title: string;
  summary?: string | null;
  at: string;
  ticketId?: string | null;
  ticketTitle?: string | null;
}
export interface BotLoggedNotification {
  sequence: number;
  admittedAt: string;
  notification: BotNotification;
  wake: { state: string; reason?: string };
}
export interface BotTurnMessage {
  id: string;
  text: string;
  status: "streaming" | "completed";
}
export type BotTurnStatus =
  | "queued"
  | "sending"
  | "running"
  | "needs_approval"
  | "completed"
  | "failed"
  | "uncertain"
  | "cancelled";
export interface BotTurn {
  id: string;
  conversationId: string;
  messageId: string;
  sequence: number;
  generation: number;
  text: string;
  images?: { path: string; mimeType: string }[];
  reply: string | null;
  messages?: BotTurnMessage[];
  status: BotTurnStatus;
  error: string | null;
  createdAt: string;
  wake?: { notifications: BotNotification[] };
  silent?: boolean;
  passive?: boolean;
}
export interface BotImage {
  data: string;
  mimeType: string;
}

export interface BotTicketReport {
  sequence: number;
  at: string;
  source: string;
  kind: string;
  agentId?: string | null;
  text?: string;
  status?: string | null;
}
export interface BotTicketSummary {
  id: string;
  title: string;
  status: string;
  waiting?: { reason: string; agentId: string; since: string; question?: string | null } | null;
  createdAt: string;
  updatedAt: string;
  outcome?: string | null;
  assignments?: { agentId: string; workspaceId: string; assignedAt: string }[];
  pulls?: {
    number: number;
    url: string;
    title: string;
    state: string;
    checks?: { failing: number; pending: number; total: number } | null;
    error?: string | null;
  }[];
  latestReport?: BotTicketReport | null;
}
export interface BotTicket extends BotTicketSummary {
  request: string;
  reports?: BotTicketReport[];
}

export interface GithubRepositoryBinding {
  fullName: string;
  projectId: string;
  allowedSenders: string[];
}
export type BotChannelConfig =
  | { kind: "builtin" }
  | { kind: "telegram"; tokenRef: string; allowedSenders: string[]; allowGroups: boolean }
  | { kind: "feishu" | "lark"; appId: string; secretRef: string; allowedSenders: string[]; allowGroups: boolean }
  | { kind: "weixin"; accountId: string; baseUrl: string; tokenRef: string; allowedSenders: string[] }
  | { kind: "qq"; appId: string; secretRef: string; allowedSenders: string[]; allowGroups: boolean }
  | { kind: "photon_imessage"; projectId: string; keyRef: string; allowedSenders: string[] }
  | { kind: "webhook"; endpointId: string; url: string }
  | {
      kind: "github";
      appId: string;
      privateKeyRef: string;
      webhookSecretRef: string;
      installationId: string;
      mention: string;
      repositories: GithubRepositoryBinding[];
      statusLanguage?: "en" | "zh-cn";
    };
export type BotChannelAccess = "same" | "observe" | "chat";
export interface BotChannel {
  id: string;
  config: BotChannelConfig;
  enabled: boolean;
  deleted?: boolean;
  access?: BotChannelAccess;
}
export interface BotChat {
  channelId: string;
  peer: string;
  group: boolean;
  enabled: boolean;
  listenAllMessages: boolean;
}

/** The provider snapshot's entry, the part the Bot's selectors read. */
export interface BotProvider {
  provider: string;
  label?: string;
  status?: string;
  enabled?: boolean;
  models?: {
    id: string;
    label: string;
    isDefault?: boolean;
    isSelectable?: boolean;
    thinkingOptions?: { id: string; label: string }[];
  }[];
  modes?: { id: string; label: string; description?: string; colorTier?: string; isUnattended?: boolean }[];
  botSession?: { aitTools?: boolean };
}
export type BotFeature =
  | { id: string; type: "toggle"; label: string; description?: string; value: boolean }
  | { id: string; type: "select"; label: string; description?: string; value: string | null; options: { id: string; label: string }[] };
