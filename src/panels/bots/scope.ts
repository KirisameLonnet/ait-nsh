// What every screen of one workspace's Bot is given.

import type { Confirm } from "./common";
import type { BotPort } from "./port";

export interface BotScope {
  readonly port: BotPort;
  /** The workspace's key. */
  readonly ws: string;
  readonly serverId: string;
  readonly cwd: string;
  readonly confirm: Confirm;
  /** Whether the Host reports the feature. */
  has(feature: string): boolean;
  /** False for a guest of a shared Host. */
  canManage(): boolean;
  /** Opens an agent or another target beside the panel. */
  openAgent(agentId: string): void;
  /** Closes the tabs of a session that no longer exists, so that none is left with a load error. */
  closeAgent(agentId: string): void;
}
