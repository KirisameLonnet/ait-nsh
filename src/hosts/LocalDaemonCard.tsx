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
  /** Renders without an outer card frame when embedded inside a framed settings surface. */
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
    seen = now?.pid != null && now.startedAtMs != null ? { pid: now.pid, startedAtMs: now.startedAtMs } : null;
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

  return (
    <If when={daemon.supported && settings()}>
      <View
        class={
          isMobileLayout()
            ? "w-full gap-4 rounded-[20px] border border-border bg-card p-5"
            : props.bare
              ? "w-full gap-4 py-1"
              : "w-full gap-4 rounded-lg border border-border bg-card p-5"
        }
      >
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="gap-0.5">
            <Text class={`text-sm text-foreground ${props.bare ? "font-semibold" : "font-medium"}`}>Daemon</Text>
            <Text class="text-xs text-muted-foreground">
              {PHASES[status()?.phase ?? "stopped"]}
              {status()?.pid != null ? ` · PID ${status()?.pid}` : ""}
              {status()?.version ? ` · ${status()?.version}` : ""}
            </Text>
            <If when={status()?.listen}>
              <Text class="text-xs text-muted-foreground">{`${status()?.listen}`}</Text>
            </If>
            <If when={hasProcess()}>
              <Text class="text-xs text-muted-foreground">{ownership()}</Text>
            </If>
            <If when={status()?.upgradeWaiting}>
              <Text class="text-xs text-muted-foreground">Updates once its agents are idle</Text>
            </If>
          </View>
          <View class="flex-row items-center gap-2">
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
            <Button size="sm" variant="ghost" onPress={() => void showLog()}>
              {log() === null ? "View logs" : "Hide logs"}
            </Button>
          </View>
        </View>

        <If when={status()?.failure}>
          {(failure) => (
            <View class="gap-1">
              <Text class="text-sm text-destructive">{failure().message}</Text>
              <If when={failure().logTail && log() === null}>
                <Text class="line-clamp-4 text-xs text-muted-foreground">
                  {failure().logTail}
                </Text>
              </If>
            </View>
          )}
        </If>
        <If when={error()}>
          {(message) => <Text class="text-sm text-destructive">{message()}</Text>}
        </If>

        <If when={log() !== null}>
          <View class="gap-2 rounded-md bg-muted p-3">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="line-clamp-1 flex-1 text-xs text-muted-foreground">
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
              <Text class="text-xs text-foreground">{log() || "The log is empty."}</Text>
            </Scroll>
          </View>
        </If>

        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-sm text-foreground">Manage built-in daemon</Text>
          <Switch
            checked={settings()?.enabled ?? false}
            disabled={busy()}
            accessibilityLabel="Manage built-in daemon"
            onCheckedChange={toggleManaged}
          />
        </View>
        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-sm text-foreground">Keep running after quit</Text>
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
    <View class="flex-row items-center justify-between gap-3">
      <Text class="text-sm text-foreground">Listen address</Text>
      <View class="flex-row items-center gap-2">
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
