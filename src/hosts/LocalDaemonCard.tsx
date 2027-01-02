// The daemon this app keeps on this machine: its state, lifecycle, settings and log.

import { Clipboard, Scroll, signal, Text, View } from "nsh";

import { isMobileLayout } from "@/theme";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Input,
  Switch,
} from "@/ui";

import { changeDaemonSettings, type DaemonStatus, useLocalDaemon } from "./local-daemon";

const LOG_BYTES = 64 * 1024;

const PHASES: Record<DaemonStatus["phase"], string> = {
  unsupported: "Unsupported",
  disabled: "Not managed",
  stopped: "Not running",
  starting: "Starting…",
  running: "Running",
  stopping: "Stopping…",
  reattaching: "Reconnecting…",
  failed: "Failed",
};

type Confirmation = "stop" | "restart" | "pause";

export interface LocalDaemonCardProps {
  /** Renders without an outer card frame when embedded inside a `SettingsGroup`. */
  readonly bare?: boolean;
}

export function LocalDaemonCard(props: LocalDaemonCardProps = {}) {
  const daemon = useLocalDaemon();
  const busy = signal(false);
  const error = signal<string | null>(null);
  const log = signal<string | null>(null);
  const confirming = signal<Confirmation | null>(null);
  // The instance the user saw when asked: another one started since is not touched.
  let seen: { pid: number; startedAtMs: number } | null = null;

  const status = () => daemon.status();
  const settings = () => daemon.settings();
  const hasProcess = () => status()?.pid != null && status()?.startedAtMs != null;
  const canStart = () => {
    const phase = status()?.phase;
    return settings()?.enabled === true && (phase === "stopped" || phase === "failed");
  };

  const run = async (action: () => Promise<DaemonStatus>) => {
    busy.set(true);
    error.set(null);
    try {
      daemon.take(await action());
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : String(failure));
      daemon.take(daemon.port.status());
    } finally {
      busy.set(false);
    }
  };

  const ask = (kind: Confirmation) => {
    const now = status();
    seen =
      now?.pid != null && now.startedAtMs != null
        ? { pid: now.pid, startedAtMs: now.startedAtMs }
        : null;
    confirming.set(kind);
  };

  // The alert reports every button, Cancel too.
  const answered = (id: string) => {
    const kind = id === "confirm" ? confirming() : null;
    confirming.set(null);
    if (kind === "pause") void run(() => changeDaemonSettings({ enabled: false }));
    else if (kind && seen) {
      const target = seen;
      void run(() => (kind === "stop" ? daemon.port.stop(target) : daemon.port.restart(target)));
    }
  };

  const toggleManaged = (enabled: boolean) => {
    if (!enabled && status()?.owned && hasProcess()) ask("pause");
    else void run(() => changeDaemonSettings({ enabled }));
  };

  const showLog = async () => {
    if (log() !== null) {
      log.set(null);
      return;
    }
    try {
      log.set(await daemon.port.readLog(LOG_BYTES));
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const ownership = () =>
    status()?.owned ? "Launched by this app" : "Attached to an existing daemon";

  const question = () => {
    const now = status();
    if (confirming() === "pause") {
      return {
        title: "Pause built-in daemon",
        text: "This stops the built-in daemon now. Running agents and terminals connected to it are stopped.",
        action: "Pause and stop",
      };
    }
    if (confirming() === "restart") {
      return {
        title: "Restart daemon",
        text: "Restart the built-in daemon with the saved settings? Running tasks and terminal sessions will be interrupted.",
        action: "Restart",
      };
    }
    return {
      title: "Stop local daemon?",
      text: `${now?.owned ? "This daemon was launched by this app." : "This daemon was not launched by this app."}\nHome: ${now?.dataDir ?? ""}\nPID: ${now?.pid ?? ""}\nRunning agent work will be interrupted.`,
      action: "Stop daemon",
    };
  };

  const statusLine = () => {
    const parts = [PHASES[status()?.phase ?? "stopped"]];
    if (status()?.pid != null) parts.push(`PID ${status()?.pid}`);
    if (status()?.version) parts.push(status()!.version!);
    return parts.join(" · ");
  };

  return (
    <If when={daemon.supported && settings()}>
      <View
        class={
          props.bare
            ? "w-full"
            : isMobileLayout()
              ? "w-full rounded-2xl bg-muted px-4 py-1.5"
              : "w-full rounded-2xl bg-ait-card-header px-5 py-1.5"
        }
      >
        <View class="min-h-[52px] flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
          <View class="min-w-[180px] flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">
              {props.bare ? "Built-in daemon" : "Daemon"}
            </Text>
            <Text
              class="text-xs text-muted-foreground"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {statusLine()}
            </Text>
            <If when={status()?.listen}>
              <Text
                class="text-xs text-muted-foreground"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {`${status()?.listen}`}
              </Text>
            </If>
            <If when={hasProcess()}>
              <Text class="text-xs text-muted-foreground">{ownership()}</Text>
            </If>
            <If when={status()?.upgradeWaiting}>
              <Text class="text-xs text-muted-foreground">Updates once its agents are idle</Text>
            </If>
          </View>
          <View class="shrink-0 flex-row items-center justify-end gap-2">
            <If when={canStart()}>
              <Button
                size="sm"
                variant="outline"
                pending={busy()}
                accessibilityLabel="Start daemon"
                onPress={() => void run(() => daemon.port.start())}
              >
                Start
              </Button>
            </If>
            <If when={hasProcess()}>
              <Button
                size="sm"
                variant="outline"
                disabled={busy()}
                accessibilityLabel="Stop daemon"
                onPress={() => ask("stop")}
              >
                Stop
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy()}
                accessibilityLabel="Restart daemon"
                onPress={() => ask("restart")}
              >
                Restart
              </Button>
            </If>
          </View>
        </View>

        <If when={status()?.failure}>
          {(failure) => (
            <View class="gap-1 pb-2.5">
              <Text class="text-xs text-destructive">{failure().message}</Text>
              <If when={failure().logTail && log() === null}>
                <Text class="font-mono text-xs text-muted-foreground">{failure().logTail}</Text>
              </If>
            </View>
          )}
        </If>
        <If when={error()}>
          {(message) => <Text class="pb-2.5 text-xs text-destructive">{message()}</Text>}
        </If>

        <View class="min-h-[52px] flex-row items-center justify-between gap-4 py-2.5">
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-medium text-foreground">Daemon logs</Text>
            <Text class="text-xs text-muted-foreground">
              {status()?.dataDir ? `${status()?.dataDir}/daemon.log` : "View recent daemon output."}
            </Text>
          </View>
          <Button size="sm" variant="outline" onPress={() => void showLog()}>
            {log() === null ? "View logs" : "Hide logs"}
          </Button>
        </View>

        <If when={log() !== null}>
          <View class="mb-2.5 gap-2 rounded-xl bg-muted p-3">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                {`${status()?.dataDir ?? ""}/daemon.log`}
              </Text>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => void Clipboard.writeText(`${status()?.dataDir ?? ""}/daemon.log`)}
              >
                Copy path
              </Button>
            </View>
            <Scroll class="max-h-[240px]">
              <Text class="font-mono text-xs text-foreground">{log() || "The log is empty."}</Text>
            </Scroll>
          </View>
        </If>

        <View class="min-h-[52px] flex-row items-center justify-between gap-4 py-2.5">
          <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
            Manage built-in daemon
          </Text>
          <Switch
            checked={settings()?.enabled ?? false}
            disabled={busy()}
            accessibilityLabel="Manage built-in daemon"
            onCheckedChange={toggleManaged}
          />
        </View>
        <View class="min-h-[52px] flex-row items-center justify-between gap-4 py-2.5">
          <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">
            Keep running after quit
          </Text>
          <Switch
            checked={settings()?.keepRunningAfterQuit ?? false}
            disabled={busy()}
            accessibilityLabel="Keep running after quit"
            onCheckedChange={(keepRunningAfterQuit) =>
              void run(() => changeDaemonSettings({ keepRunningAfterQuit }))
            }
          />
        </View>
        <ListenRow
          listen={settings()?.listen ?? ""}
          disabled={busy()}
          onSave={(listen) => void run(() => changeDaemonSettings({ listen }))}
        />

        <AlertDialog
          open={confirming() !== null}
          onOpenChange={(open) => {
            if (!open) confirming.set(null);
          }}
          onAction={answered}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{question().title}</AlertDialogTitle>
              <AlertDialogDescription>{question().text}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction id="confirm" role="destructive">
                {question().action}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </View>
    </If>
  );
}

function ListenRow(props: { listen: string; disabled: boolean; onSave: (listen: string) => void }) {
  const draft = signal<string | null>(null);
  const value = () => draft() ?? props.listen;
  const save = () => {
    const next = value().trim();
    draft.set(null);
    if (next !== props.listen) props.onSave(next);
  };
  return (
    <View class="min-h-[52px] flex-row flex-wrap items-center justify-between gap-3 py-2.5">
      <Text class="min-w-0 flex-1 text-sm font-medium text-foreground">Listen address</Text>
      <View class="shrink-0 flex-row items-center gap-2">
        <Input
          size="sm"
          class="w-[180px]"
          accessibilityLabel="Listen address"
          value={value()}
          disabled={props.disabled}
          onValueChange={(next) => draft.set(next)}
          onSubmit={save}
        />
        <If when={value().trim() !== props.listen}>
          <Button size="sm" variant="outline" onPress={save}>
            Save
          </Button>
        </If>
      </View>
    </View>
  );
}
