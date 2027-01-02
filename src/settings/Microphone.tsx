// Settings of the microphone: its permission, and a test that shows the real level.

import type { MicrophonePermission } from "ait-voice-pcm";
import { cleanup, effect, openUrl, platform, signal, Text, View } from "nsh";

import { Badge, Button, Progress } from "@/ui";
import { MicrophoneContext } from "@/voice/microphone";

import { errorText } from "./account";
import { isNarrow, SettingsCard, SettingsRow } from "./settings-ui";

const POLL_MS = 100;
/** The smoothed RMS of ordinary speech fills about half of the bar. */
const GAIN = 400;

export const MACOS_MICROPHONE_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";

const LABELS: Record<MicrophonePermission, string> = {
  undetermined: "Not requested",
  granted: "Granted",
  denied: "Denied",
  unavailable: "No microphone",
};

export interface MicrophonePermissionRowProps {
  readonly refreshVersion?: () => number;
}

export function MicrophonePermissionRow(props?: MicrophonePermissionRowProps) {
  const microphone = MicrophoneContext();
  const permission = signal<MicrophonePermission | null>(null);
  const requesting = signal(false);
  const failure = signal<string | null>(null);

  const load = () => {
    failure.set(null);
    void microphone.permission().then(
      (next) => permission.set(next),
      (error: unknown) => failure.set(errorText(error)),
    );
  };

  const request = () => {
    if (requesting()) return;
    requesting.set(true);
    failure.set(null);
    void microphone
      .requestPermission()
      .then(
        (next) => permission.set(next),
        (error: unknown) => failure.set(errorText(error)),
      )
      .finally(() => requesting.set(false));
  };

  effect(() => {
    props?.refreshVersion?.();
    queueMicrotask(load);
  });

  const description = () => {
    const perm = permission();
    if (perm == null) return "Checking…";
    if (perm === "granted") return "Voice input is allowed.";
    if (perm === "denied") return "Allow the microphone in system settings.";
    return LABELS[perm];
  };

  return (
    <View>
      <SettingsRow
        title="Microphone"
        description={description()}
        wrapDescription
        badge={
          <If when={permission() === "denied" && platform.os === "macos"}>
            <Badge size="sm">Denied</Badge>
          </If>
        }
        trailing={
          <If
            when={permission() === "granted"}
            else={
              <If
                when={permission() === "undetermined"}
                else={
                  <If
                    when={permission() === "denied" && platform.os === "macos"}
                    else={
                      <If when={permission() === "denied"}>
                        <Badge size="sm">Denied</Badge>
                      </If>
                    }
                  >
                    <Button
                      size="sm"
                      variant="outline"
                      accessibilityLabel="Open Microphone settings"
                      onPress={() => void openUrl(MACOS_MICROPHONE_SETTINGS_URL)}
                    >
                      Open Settings
                    </Button>
                  </If>
                }
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={requesting()}
                  accessibilityLabel="Request microphone permission"
                  onPress={request}
                >
                  {requesting() ? "Requesting..." : "Request"}
                </Button>
              </If>
            }
          >
            <Badge size="sm">Granted</Badge>
          </If>
        }
      />
      <If when={failure()}>
        {(text) => (
          <View class="pb-2.5">
            <Text class="text-xs text-destructive">{text()}</Text>
          </View>
        )}
      </If>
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
