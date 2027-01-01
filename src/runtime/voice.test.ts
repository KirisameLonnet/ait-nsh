// Voice against a fake module: no microphone is opened.

import { describe, expect, test } from "nsh/test";

import { createVoice, type VoiceModule } from "./voice";

function fake(permission = "granted") {
  const log: string[] = [];
  const view = { phase: "recording", startedAtMs: Date.now(), text: "hel", failure: null as null | { message: string } };
  let changed: (next: unknown) => void = () => {};
  const module = {
    requestPermission: async () => permission,
    dictation: (serverId: string) => {
      log.push(`dictation ${serverId}`);
      return {
        view: () => view,
        onChange: (listener: (next: unknown) => void) => {
          changed = listener;
          return () => log.push("released");
        },
        level: () => 0.4,
        finish: async () => "hello",
        retry: async () => "hello again",
        cancel: () => log.push("cancel"),
      };
    },
    conversation: (serverId: string, agentId: string) => {
      log.push(`voice ${serverId} ${agentId}`);
      return {
        view: () => ({ phase: "hearing", muted: false, startedAtMs: 0, failure: null }),
        onChange: () => () => {},
        inputLevel: () => 0.3,
        outputLevel: () => 0.9,
        setMuted: (muted: boolean) => log.push(`muted ${muted}`),
        stop: async () => void log.push("stopped"),
      };
    },
  } as unknown as VoiceModule;
  return {
    log,
    module,
    fail(message: string) {
      view.phase = "failed";
      view.failure = { message };
      changed(view);
    },
  };
}

describe("voice", () => {
  test("dictation shows the level and the text, and ends with the transcript", async () => {
    const source = fake();
    const voice = createVoice(source.module);
    await voice.controls.startDictation("srv/a1");
    expect(voice.dictationState()).toMatchObject({ active: true, level: 0.4, transcript: "hel" });
    expect(await voice.controls.finishDictation()).toBe("hello");
    expect(voice.dictationState().active).toBe(false);
    expect(source.log).toEqual(["dictation srv", "released"]);
  });

  test("a failed recording is sent again; cancel throws it away", async () => {
    const source = fake();
    const voice = createVoice(source.module);
    await voice.controls.startDictation("draft-1", "srv");
    source.fail("The host refused.");
    expect(voice.dictationState()).toMatchObject({ active: false, error: "The host refused." });
    expect(await voice.controls.retryDictation!()).toBe("hello again");

    await voice.controls.startDictation("srv/a1");
    voice.controls.cancelDictation();
    expect(voice.dictationState().active).toBe(false);
    expect(source.log).toContain("cancel");
  });

  test("a refused microphone is explained and nothing is recorded", async () => {
    const source = fake("denied");
    const voice = createVoice(source.module);
    await voice.controls.startDictation("srv/a1");
    expect(voice.dictationState().error).toContain("Microphone access was denied");
    await voice.controls.startRealtime("srv/a1");
    expect(voice.realtimeVoiceState().error).toContain("Microphone access was denied");
    await voice.controls.stopRealtime();
    expect(voice.realtimeVoiceState().active).toBe(false);
    expect(source.log).toEqual([]);
  });

  test("a conversation starts, mutes and stops", async () => {
    const source = fake();
    const voice = createVoice(source.module);
    await voice.controls.startRealtime("srv/a1");
    expect(voice.realtimeVoiceState()).toMatchObject({ active: true, speaking: "user", level: 0.3 });
    voice.controls.setRealtimeMuted(true);
    await voice.controls.stopRealtime();
    expect(voice.realtimeVoiceState().active).toBe(false);
    expect(source.log).toEqual(["voice srv a1", "muted true", "stopped"]);
  });
});
