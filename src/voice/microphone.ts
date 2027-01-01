// The microphone as the screens see it: its permission and a level test.

import { context } from "nsh";
import { MicTest, type MicTestView, Voice } from "ait-voice-pcm";
import type { MicrophonePermission } from "ait-voice-pcm";

export interface MicrophonePort {
  isSupported(): boolean;
  permission(): Promise<MicrophonePermission>;
  requestPermission(): Promise<MicrophonePermission>;
  /** Opens the microphone for its level; `stop` releases it. */
  test(): { view(): MicTestView; stop(): void };
}

export const MicrophoneContext = context<MicrophonePort>({
  isSupported: () => Voice.isSupported(),
  permission: () => Voice.permission(),
  requestPermission: () => Voice.requestPermission(),
  test: () => new MicTest(),
});
