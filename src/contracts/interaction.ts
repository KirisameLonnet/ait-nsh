import type {
  AgentSession,
  AttachmentInput,
  ComposerModel,
  DraftConfig,
  FollowController,
  FollowOptions,
  QuestionFlow,
  TimelineHits,
} from "ait-client-core";
import { context } from "nsh";

import type { ComposerAttachment, CreateAgentModelPreset } from "./models";

/** What a new agent is started with; `provider` and `cwd` are required. */
export interface AgentConfig {
  readonly provider: string;
  readonly cwd: string;
  readonly model?: string;
  readonly modeId?: string;
  readonly thinkingOptionId?: string;
  readonly featureValues?: Readonly<Record<string, unknown>>;
  readonly modelPreset?: CreateAgentModelPreset;
}

/** The parts of a composer a view uses; a mock implements it as a plain object. */
export type ComposerPort = Pick<
  ComposerModel,
  | "view"
  | "onChange"
  | "input"
  | "key"
  | "highlight"
  | "accept"
  | "dismissSuggestions"
  | "attach"
  | "detach"
  | "setText"
  | "submit"
  | "retryAttachment"
> &
  Partial<Pick<ComposerModel, "resolveCommand">>;

/** Whether a list follows its end. */
export type FollowPort = Pick<FollowController, "view" | "scrolled" | "request" | "release" | "resized" | "setHistory">;

/** What an agent's screen does beyond `DaemonClientPort`. */
export type SessionPort = Pick<
  AgentSession,
  | "beginQueueEdit"
  | "setQueueEdit"
  | "endQueueEdit"
  | "withdrawQueued"
  | "steerQueued"
  | "setExpanded"
  | "setAllExpanded"
  | "reveal"
  | "loadLatest"
  | "checkPermission"
  | "question"
> & { search(query: string, cursor?: string | null): Promise<TimelineHits> };

/** The steps of a `question` permission. */
export type QuestionPort = Pick<
  QuestionFlow,
  "view" | "onChange" | "toggle" | "setOther" | "goTo" | "next" | "dismiss"
>;

/** The state machines of the core, for the views that drive them. */
export interface InteractionPort {
  composer(agentId: string): ComposerPort;
  /** The same composer at every call; a changed `config` is taken over. */
  draft(serverId: string, draftId: string, config: DraftConfig): ComposerPort;
  /** True when the draft's live or persisted composer state has non-whitespace text or any attachment. */
  hasDraftContent?(serverId: string, draftId: string): boolean;
  /** Releases live composer tracking and persisted storage for a closed or converted draft. */
  forgetDraft?(serverId: string, draftId: string): void;
  /** Creates the agent with the draft's text and attachments; resolves with its id. */
  createFromDraft(serverId: string, draftId: string, workspaceId: string, config: AgentConfig): Promise<string>;
  /** What the composer's `attach` takes for an attachment of the UI; `file` holds picked bytes. */
  attachment(attachment: ComposerAttachment, file?: File): Promise<AttachmentInput | null>;
  follow(options?: FollowOptions): FollowPort;
  session(agentId: string): SessionPort;
}

/** Provided by the app entry; `null` in tests that mock no interaction. */
export const InteractionContext = context<InteractionPort | null>(null);
