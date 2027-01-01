// Settings of the microphone: its permission, and a test that shows the real level.

import type { MicrophonePermission } from "ait-voice-pcm";
import { cleanup, signal, Text, View } from "nsh";

import { Button, Progress } from "@/ui";
import { MicrophoneContext } from "@/voice/microphone";

import { errorText } from "./account";
import { isNarrow, SettingsCard } from "./settings-ui";

const POLL_MS = 100;
/** The smoothed RMS of ordinary speech fills about half of the bar. */
const GAIN = 400;

const LABELS: Record<MicrophonePermission, string> = {
  undetermined: "Not requested",
  granted: "Granted",
  denied: "Denied",
  unavailable: "No microphone",
};

export function MicrophonePermissionRow() {
  const microphone = MicrophoneContext();
  const permission = signal<MicrophonePermission | null>(null);
  const failure = signal<string | null>(null);
  const take = (answer: Promise<MicrophonePermission>) =>
    void answer.then(
      (next) => permission.set(next),
      (error: unknown) => failure.set(errorText(error)),
    );
  take(microphone.permission());

  return (
    <View class="gap-1 py-3.5">
      <View class="flex-row items-center gap-3">
        <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">Microphone</Text>
        <Text class="text-xs text-muted-foreground">
          {permission() == null ? "Checking…" : LABELS[permission()!]}
        </Text>
        <If when={permission() === "undetermined"}>
          <Button size="sm" variant={isNarrow() ? "ghost" : "outline"} onPress={() => take(microphone.requestPermission())}>
            Allow
          </Button>
        </If>
      </View>
      <If when={permission() === "denied"}>
        <Text class="text-xs text-muted-foreground">Allow the microphone in the system settings.</Text>
      </If>
      <If when={failure()}>{(text) => <Text class="text-xs text-destructive">{text()}</Text>}</If>
    </View>
  );
}

export function MicrophoneTestCard() {
  const microphone = MicrophoneContext();
  const level = signal(0);
  const active = signal(false);
  const failure = signal<string | null>(null);
  let release: (() => void) | null = null;

  const stop = () => {
    release?.();
    release = null;
    active.set(false);
    level.set(0);
  };
  cleanup(stop);

  const start = async () => {
    failure.set(null);
    if (!microphone.isSupported()) {
      failure.set("Microphone capture is not available on this platform.");
      return;
    }
    active.set(true);
    const permission = await microphone.requestPermission();
    if (!active() || release) return;
    if (permission === "denied" || permission === "unavailable") {
      active.set(false);
      failure.set(permission === "denied" ? "Microphone access was denied." : "No microphone was found.");
      return;
    }
    const test = microphone.test();
    const timer = setInterval(() => {
      const view = test.view();
      if (view.failure) {
        failure.set(view.failure.message);
        stop();
        return;
      }
      level.set(Math.min(100, Math.round(view.level * GAIN)));
    }, POLL_MS);
    release = () => {
      clearInterval(timer);
      test.stop();
    };
  };

  return (
    <SettingsCard class="gap-3.5 p-5">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-sm font-medium text-foreground">Microphone test</Text>
        <Button
          size="sm"
          variant={active() ? "destructive" : isNarrow() ? "ghost" : "outline"}
          onPress={() => (active() ? stop() : void start().catch((error) => failure.set(errorText(error))))}
        >
          {active() ? "Stop" : "Test"}
        </Button>
      </View>
      <Progress
        value={level()}
        trackClass="h-1.5 rounded-full bg-border"
        indicatorClass="h-1.5 rounded-full bg-success"
      />
      <If when={active()}>
        <Text class="text-xs text-muted-foreground">Level {level()}%</Text>
      </If>
      <If when={failure()}>{(text) => <Text class="text-xs text-destructive">{text()}</Text>}</If>
    </SettingsCard>
  );
}
