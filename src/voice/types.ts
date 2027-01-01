import { context } from "nsh";

/**
 * Voice actions the frozen contracts do not carry: `AitStorePort` only reports dictation and
 * realtime state. The runtime supplies these; without them the composer hides the voice buttons.
 */
export interface VoiceControlsPort {
  /** `serverId` names the host of a draft, whose key carries none. */
  startDictation(agentId: string, serverId?: string): void | Promise<void>;
  cancelDictation(): void | Promise<void>;
  /** Stops recording and resolves with the final transcript. */
  finishDictation(): Promise<string>;
  /** Sends the failed recording again and resolves with its transcript. */
  retryDictation?(): Promise<string>;
  startRealtime(agentId: string): void | Promise<void>;
  setRealtimeMuted(muted: boolean): void | Promise<void>;
  stopRealtime(): void | Promise<void>;
}

/** Optional voice controller provided at app/runtime root; `undefined` hides voice triggers. */
export const VoiceControlsContext = context<VoiceControlsPort | undefined>(undefined);
