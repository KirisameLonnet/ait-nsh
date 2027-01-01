// Dictation and voice conversations: `ait-voice-pcm` behind the composer's voice port and the
// store's two voice states.

import { type DictationView, type VoiceView, Dictation, Voice, VoiceSession } from "ait-voice-pcm";
import { signal } from "nsh";

import type { RealtimeVoiceState, VoiceDictationState } from "../contracts/models";
import type { VoiceControlsPort } from "../voice/types";
import { splitKey } from "./keys";

/** How often levels and the elapsed time are read. */
const POLL_MS = 100;

type DictationSession = Pick<Dictation, "view" | "onChange" | "level" | "finish" | "retry" | "cancel">;
type Conversation = Pick<
  VoiceSession,
  "view" | "onChange" | "inputLevel" | "outputLevel" | "setMuted" | "stop"
>;

/** The parts of the native module used here; a test passes fakes, so no microphone is opened. */
export interface VoiceModule {
  requestPermission(): Promise<string>;
  dictation(serverId: string): DictationSession;
  conversation(serverId: string, agentId: string): Conversation;
}

const native: VoiceModule = {
  requestPermission: () => Voice.requestPermission(),
  dictation: (serverId) => new Dictation(serverId),
  conversation: (serverId, agentId) => new VoiceSession(serverId, agentId),
};

const IDLE_DICTATION: VoiceDictationState = { active: false, elapsedMs: 0, level: 0, transcript: "" };
const IDLE_REALTIME: RealtimeVoiceState = { active: false, muted: false, speaking: "idle", level: 0 };

const REFUSED: Record<string, string> = {
  denied: "Microphone access was denied. Allow it in the system settings.",
  unavailable: "No microphone was found.",
};

export function createVoice(module: VoiceModule = native) {
  const dictationState = signal<VoiceDictationState>(IDLE_DICTATION);
  const realtimeState = signal<RealtimeVoiceState>(IDLE_REALTIME);
  let dictation: { session: DictationSession; release: () => void } | null = null;
  let conversation: { session: Conversation; release: () => void } | null = null;
  /** Changes with every start and stop: a permission answered late starts nothing. */
  let dictationAttempt = 0;
  let conversationAttempt = 0;
  let host = "";

  /** Follows a session's view and levels until `release`. */
  function follow<V>(session: { view(): V; onChange(listener: (view: V) => void): () => void }, show: (view: V) => void) {
    const read = () => show(session.view());
    const stop = session.onChange((view) => show(view));
    const timer = setInterval(read, POLL_MS);
    read();
    return () => {
      clearInterval(timer);
      stop();
    };
  }

  function dropDictation() {
    dictationAttempt += 1;
    dictation?.release();
    dictation = null;
  }

  async function startDictation(agentKey: string, serverId?: string): Promise<void> {
    dropDictation();
    const attempt = dictationAttempt;
    host = serverId || splitKey(agentKey)[0];
    dictationState.set({ ...IDLE_DICTATION, active: true });
    const permission = await module.requestPermission();
    if (attempt !== dictationAttempt) return;
    const refused = REFUSED[permission];
    if (refused) {
      dictationState.set({ ...IDLE_DICTATION, error: refused });
      return;
    }
    const session = module.dictation(host);
    const release = follow<DictationView>(session, (view) => {
      if (view.phase === "done" || view.phase === "canceled") return;
      dictationState.set({
        active: view.phase !== "failed",
        elapsedMs: Math.max(0, Date.now() - view.startedAtMs),
        level: session.level(),
        transcript: view.text,
        error: view.failure?.message,
      });
    });
    dictation = { session, release };
  }

  /** Ends the recording (or sends it again) and resolves with the text. */
  async function transcript(take: (session: DictationSession) => Promise<string>): Promise<string> {
    const current = dictation;
    if (!current) return "";
    const text = await take(current.session);
    if (dictation !== current) return "";
    dropDictation();
    dictationState.set(IDLE_DICTATION);
    return text;
  }

  function dropConversation() {
    conversationAttempt += 1;
    const current = conversation;
    conversation = null;
    current?.release();
    return current?.session;
  }

  const controls: VoiceControlsPort = {
    startDictation,
    cancelDictation() {
      dictation?.session.cancel();
      dropDictation();
      dictationState.set(IDLE_DICTATION);
    },
    finishDictation: () => transcript((session) => session.finish()),
    async retryDictation() {
      if (dictation) return transcript((session) => session.retry());
      // Nothing was recorded: the microphone was refused.
      await startDictation("", host);
      return "";
    },
    async startRealtime(agentKey) {
      const [serverId, agentId] = splitKey(agentKey);
      await dropConversation()?.stop();
      const attempt = conversationAttempt;
      realtimeState.set({ ...IDLE_REALTIME, active: true });
      const permission = await module.requestPermission();
      if (attempt !== conversationAttempt) return;
      const refused = REFUSED[permission];
      if (refused) {
        realtimeState.set({ ...IDLE_REALTIME, active: true, error: refused });
        return;
      }
      const session = module.conversation(serverId, agentId);
      const release = follow<VoiceView>(session, (view) => {
        const speaking = view.phase === "speaking" ? "assistant" : view.phase === "hearing" ? "user" : "idle";
        realtimeState.set({
          active: view.phase !== "ended",
          muted: view.muted,
          speaking,
          level: speaking === "assistant" ? session.outputLevel() : session.inputLevel(),
          error: view.failure?.message,
        });
      });
      conversation = { session, release };
    },
    setRealtimeMuted(muted) {
      conversation?.session.setMuted(muted);
    },
    async stopRealtime() {
      const session = dropConversation();
      realtimeState.set(IDLE_REALTIME);
      await session?.stop();
    },
  };

  return {
    controls,
    dictationState: () => dictationState(),
    realtimeVoiceState: () => realtimeState(),
  };
}
