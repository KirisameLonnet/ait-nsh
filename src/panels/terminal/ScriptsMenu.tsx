import { batch, Clipboard, computed, horizontalSizeClass, openUrl, Scroll, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  resolvePreferredZone,
  type WorkspaceScriptDescriptor,
} from "@/contracts";
import { notify } from "@/notifications";
import { updateBrowserTab } from "@/panels/browser";
import {
  CopyIcon,
  errorMessage,
  ExternalLinkIcon,
  PlayIcon,
  RestartIcon,
  StopIcon,
  TerminalIcon,
  ToolAction,
} from "@/panels/files";
import {
  Button,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  tooltipBubble,
} from "@/ui";

export interface ScriptsMenuProps {
  readonly workspaceId: string;
  readonly serverId?: string;
  /** Viewers and offline hosts may inspect scripts but not start, stop, or restart anything. */
  readonly readOnly: boolean;
  readonly onOpenTerminal: (terminalId: string) => void;
}

export interface ScriptsPopoverBodyProps {
  readonly workspaceId: string;
  readonly serverId?: string;
  readonly readOnly: boolean;
  readonly hostOnline?: boolean;
  readonly onOpenTerminal: (terminalId: string) => void;
  readonly onClose?: () => void;
}

type ScriptAction = "start" | "stop" | "restart";

export interface ScriptsSummary {
  readonly total: number;
  readonly activeCount: number;
  readonly failedCount: number;
  readonly hasRunningOrFailed: boolean;
  /** Short text shown on the status bar when wide; null when idle (icon-only). */
  readonly label: string | null;
  readonly tone: "idle" | "running" | "healthy" | "error";
  readonly dotClass: string | null;
  readonly accessibilityLabel: string;
}

function isActive(status: WorkspaceScriptDescriptor["status"]): boolean {
  return status === "running" || status === "healthy";
}

function dotClass(status: WorkspaceScriptDescriptor["status"]): string {
  if (status === "healthy") return "bg-success";
  if (status === "running") return "bg-info";
  if (status === "error") return "bg-destructive";
  return "bg-muted-foreground/40";
}

/** Extracts `:port` from a service URL such as `http://localhost:3000`. */
export function extractScriptPort(url: string | undefined): string | null {
  if (!url) return null;
  const match = /:(\d+)(?:\/|$)/.exec(url);
  return match ? `:${match[1]}` : null;
}

/** Computes the status bar summary for a workspace's scripts and services. */
export function summarizeWorkspaceScripts(
  scripts: readonly WorkspaceScriptDescriptor[],
): ScriptsSummary {
  const total = scripts.length;
  const active = scripts.filter((s) => isActive(s.status));
  const failed = scripts.filter((s) => s.status === "error");
  const activeCount = active.length;
  const failedCount = failed.length;
  const hasRunningOrFailed = activeCount > 0 || failedCount > 0;

  if (failedCount > 0 && activeCount === 0) {
    const label = failedCount === 1 ? `${failed[0]!.name} failed` : `${failedCount} failed`;
    return {
      total,
      activeCount,
      failedCount,
      hasRunningOrFailed: true,
      label,
      tone: "error",
      dotClass: "bg-destructive",
      accessibilityLabel: `Scripts: ${label}`,
    };
  }

  if (activeCount === 1) {
    const single = active[0]!;
    const port = extractScriptPort(single.url);
    const base = port ? `${single.name} ${port}` : single.name;
    const label = failedCount > 0 ? `${base} · ${failedCount} failed` : base;
    const tone = failedCount > 0 ? "error" : single.status === "healthy" ? "healthy" : "running";
    return {
      total,
      activeCount,
      failedCount,
      hasRunningOrFailed: true,
      label,
      tone,
      dotClass:
        failedCount > 0 ? "bg-destructive" : single.status === "healthy" ? "bg-success" : "bg-info",
      accessibilityLabel: `Scripts: ${label}`,
    };
  }

  if (activeCount > 1) {
    const allHealthy = active.every((s) => s.status === "healthy");
    const label =
      failedCount > 0 ? `${activeCount} running · ${failedCount} failed` : `${activeCount} running`;
    const tone = failedCount > 0 ? "error" : allHealthy ? "healthy" : "running";
    return {
      total,
      activeCount,
      failedCount,
      hasRunningOrFailed: true,
      label,
      tone,
      dotClass: failedCount > 0 ? "bg-destructive" : allHealthy ? "bg-success" : "bg-info",
      accessibilityLabel: `Scripts: ${label}`,
    };
  }

  return {
    total,
    activeCount: 0,
    failedCount: 0,
    hasRunningOrFailed: false,
    label: null,
    tone: "idle",
    dotClass: null,
    accessibilityLabel: "Scripts and services",
  };
}

function isScriptUnknownOutcome(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "core_connection_lost" || code === "core_timeout" || code === "core_offline";
}

// ============================================================================
// Module-level per-(serverId, workspaceId) lock state (survives popover close/reopen)
// ============================================================================

const scriptBusySig = signal<Readonly<Record<string, boolean>>>({});
const scriptUnknownSig = signal<Readonly<Record<string, string | undefined>>>({});
const scriptCheckingSig = signal<Readonly<Record<string, boolean>>>({});
const scriptFailureSig = signal<Readonly<Record<string, string | undefined>>>({});

function scriptWorkspaceKey(serverId: string | undefined, workspaceId: string): string {
  return `${serverId ?? ""}\n${workspaceId}`;
}

function scriptBusyKey(
  serverId: string | undefined,
  workspaceId: string,
  scriptId: string,
): string {
  return `${serverId ?? ""}\n${workspaceId}\n${scriptId}`;
}

export function isScriptBusy(
  serverId: string | undefined,
  workspaceId: string,
  scriptId: string,
): boolean {
  return scriptBusySig()[scriptBusyKey(serverId, workspaceId, scriptId)] === true;
}

export function scriptWorkspaceUnknownOutcome(
  serverId: string | undefined,
  workspaceId: string,
): string | null {
  return scriptUnknownSig()[scriptWorkspaceKey(serverId, workspaceId)] ?? null;
}

export function isScriptWorkspaceChecking(
  serverId: string | undefined,
  workspaceId: string,
): boolean {
  return scriptCheckingSig()[scriptWorkspaceKey(serverId, workspaceId)] === true;
}

export function isScriptWorkspaceLocked(
  serverId: string | undefined,
  workspaceId: string,
): boolean {
  return scriptWorkspaceUnknownOutcome(serverId, workspaceId) != null;
}

export function clearScriptsState(serverId?: string, workspaceId?: string): void {
  batch(() => {
    if (serverId === undefined && workspaceId === undefined) {
      scriptBusySig.set({});
      scriptUnknownSig.set({});
      scriptCheckingSig.set({});
      scriptFailureSig.set({});
      return;
    }
    const wsKey = scriptWorkspaceKey(serverId, workspaceId ?? "");
    const busyPrefix = `${wsKey}\n`;
    scriptBusySig.update((map) => {
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(map)) {
        if (!k.startsWith(busyPrefix)) next[k] = v;
      }
      return next;
    });
    scriptUnknownSig.update((map) => {
      const next = { ...map };
      delete next[wsKey];
      return next;
    });
    scriptCheckingSig.update((map) => {
      const next = { ...map };
      delete next[wsKey];
      return next;
    });
    scriptFailureSig.update((map) => {
      const next = { ...map };
      delete next[wsKey];
      return next;
    });
  });
}

function ScriptRow(props: {
  script: WorkspaceScriptDescriptor;
  readOnly: boolean;
  busy: boolean;
  locked: boolean;
  onRun: (action: ScriptAction) => void;
  onOpenUrl: (url: string) => void;
  onOpenTerminal: (terminalId: string) => void;
  onError: (message: string) => void;
}) {
  const detail = () => {
    const script = props.script;
    const port = extractScriptPort(script.url);
    if (script.exitCode != null && !isActive(script.status)) {
      return `exit ${script.exitCode} · ${script.command}`;
    }
    if (port && isActive(script.status)) {
      return `${port} · ${script.command}`;
    }
    return script.command;
  };
  const isError = () => props.script.status === "error";

  return (
    <View class="flex-row items-center gap-2.5 rounded-md px-1.5 py-2 hover:bg-ait-hover">
      <View class={`size-1.5 shrink-0 rounded-full ${dotClass(props.script.status)}`} />
      <View class="min-w-0 flex-1">
        <Text
          class={`truncate text-sm ${isError() ? "font-medium text-destructive" : "text-foreground"}`}
        >
          {props.script.name}
        </Text>
        <Text
          class={`truncate text-xs ${isError() ? "text-destructive/80" : "text-muted-foreground"}`}
        >
          {detail()}
        </Text>
      </View>
      <If when={props.script.url}>
        {(url) => (
          <View class="flex-row items-center">
            <IconButton
              size="sm"
              icon={ExternalLinkIcon}
              accessibilityLabel={`Open ${props.script.name}`}
              tooltip={tooltipBubble(`Open ${props.script.name}`)}
              onPress={() => props.onOpenUrl(url())}
            />
            <IconButton
              size="sm"
              icon={CopyIcon}
              accessibilityLabel={`Copy URL of ${props.script.name}`}
              tooltip={tooltipBubble("Copy URL")}
              onPress={() =>
                Clipboard.writeText(url()).catch((error) => props.onError(errorMessage(error)))
              }
            />
          </View>
        )}
      </If>
      <If when={props.script.terminalId}>
        {(terminalId) => (
          <IconButton
            size="sm"
            icon={TerminalIcon}
            accessibilityLabel={`Show output of ${props.script.name}`}
            tooltip={tooltipBubble("Show output")}
            onPress={() => props.onOpenTerminal(terminalId())}
          />
        )}
      </If>
      <If when={!props.readOnly}>
        <If
          when={isActive(props.script.status)}
          else={
            <IconButton
              size="sm"
              icon={PlayIcon}
              disabled={props.busy || props.locked}
              accessibilityLabel={`Start ${props.script.name}`}
              tooltip={tooltipBubble("Start")}
              onPress={() => props.onRun("start")}
            />
          }
        >
          <View class="flex-row items-center">
            <IconButton
              size="sm"
              icon={RestartIcon}
              disabled={props.busy || props.locked}
              accessibilityLabel={`Restart ${props.script.name}`}
              tooltip={tooltipBubble("Restart")}
              onPress={() => props.onRun("restart")}
            />
            <IconButton
              size="sm"
              icon={StopIcon}
              disabled={props.busy || props.locked}
              accessibilityLabel={`Stop ${props.script.name}`}
              tooltip={tooltipBubble("Stop")}
              onPress={() => props.onRun("stop")}
            />
          </View>
        </If>
      </If>
    </View>
  );
}

/** Shared scripts card content used by the StatusBar scripts popover (and compact sheets). */
export function ScriptsPopoverBody(props: ScriptsPopoverBodyProps) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const workspace = computed(() =>
    store
      .workspaces()
      .find(
        (w) => w.id === props.workspaceId && (!props.serverId || w.serverId === props.serverId),
      ),
  );
  const serverId = computed(
    () => props.serverId ?? workspace()?.serverId ?? store.activeServerId() ?? "",
  );
  const scripts = computed(() =>
    store.workspaceScripts(props.workspaceId, serverId() || undefined),
  );

  const wsKey = () => scriptWorkspaceKey(serverId(), props.workspaceId);
  const unknownOutcome = () => scriptWorkspaceUnknownOutcome(serverId(), props.workspaceId);
  const checking = () => isScriptWorkspaceChecking(serverId(), props.workspaceId);
  const failure = () => scriptFailureSig()[wsKey()] ?? "";
  const setFailureFor = (key: string, message: string) => {
    scriptFailureSig.update((map) => {
      if (!message) {
        const next = { ...map };
        delete next[key];
        return next;
      }
      return { ...map, [key]: message };
    });
  };

  const effectiveReadOnly = () => props.readOnly || props.hostOnline === false;
  const locked = () => unknownOutcome() != null;

  const run = async (scriptId: string, action: ScriptAction) => {
    const sid = serverId();
    const wsId = props.workspaceId;
    const key = scriptWorkspaceKey(sid, wsId);
    const bKey = scriptBusyKey(sid, wsId, scriptId);
    if (effectiveReadOnly() || scriptUnknownSig()[key] != null || scriptBusySig()[bKey] === true) {
      return;
    }
    setFailureFor(key, "");
    scriptBusySig.update((map) => ({ ...map, [bKey]: true }));
    try {
      const client = sid ? daemon.forServer(sid) : daemon;
      await client.runWorkspaceScript(wsId, scriptId, action);
    } catch (error) {
      const scriptName =
        store.workspaceScripts(wsId, sid).find((s) => s.id === scriptId)?.name ?? "Script";
      if (isScriptUnknownOutcome(error)) {
        const msg =
          "Connection lost before the Host answered. The script state may have changed — check status before trying again.";
        scriptUnknownSig.update((map) => ({
          ...map,
          [key]: msg,
        }));
        notify({
          id: `script-action:${key}:${scriptId}`,
          source: "script",
          level: "error",
          title: `${scriptName} state unknown`,
          body: msg,
          scope: { serverId: sid, workspaceId: wsId },
        });
      } else {
        const msg = errorMessage(error);
        setFailureFor(key, msg);
        notify({
          id: `script-action:${key}:${scriptId}`,
          source: "script",
          level: "error",
          title: `${scriptName} ${action} failed`,
          body: msg,
          scope: { serverId: sid, workspaceId: wsId },
        });
      }
    } finally {
      scriptBusySig.update((map) => {
        const next = { ...map };
        delete next[bKey];
        return next;
      });
    }
  };

  const checkStatus = async () => {
    const sid = serverId();
    const wsId = props.workspaceId;
    const key = scriptWorkspaceKey(sid, wsId);
    if (scriptCheckingSig()[key] === true) return;

    const snapshot = sid ? store.hostSnapshot(sid) : undefined;
    const offline =
      props.hostOnline === false || (snapshot != null && snapshot.status !== "online");
    if (offline) {
      setFailureFor(key, "Host is offline. Reconnect and check status before trying again.");
      return;
    }
    if (!store.reloadResource) {
      setFailureFor(key, "Could not check script status from Host.");
      return;
    }

    scriptCheckingSig.update((map) => ({ ...map, [key]: true }));
    setFailureFor(key, "");
    try {
      await store.reloadResource("scripts", wsId);
      if (store.resourceState) {
        const state = store.resourceState("scripts", wsId);
        if (state?.status === "ready") {
          scriptUnknownSig.update((map) => {
            const next = { ...map };
            delete next[key];
            return next;
          });
          setFailureFor(key, "");
        } else if (state?.status === "offline") {
          setFailureFor(key, "Host is offline. Reconnect and check status before trying again.");
        } else if (state?.status === "error") {
          setFailureFor(key, state.error || "Could not read script status from Host.");
        } else {
          setFailureFor(key, "Could not verify script status from Host.");
        }
        return;
      }
      scriptUnknownSig.update((map) => {
        const next = { ...map };
        delete next[key];
        return next;
      });
      setFailureFor(key, "");
    } catch (error) {
      setFailureFor(key, errorMessage(error));
    } finally {
      scriptCheckingSig.update((map) => {
        const next = { ...map };
        delete next[key];
        return next;
      });
    }
  };

  const openServiceLink = (url: string) => {
    const key = wsKey();
    if (store.settings().serviceUrlMode === "system") {
      openUrl(url).catch((error) => setFailureFor(key, errorMessage(error)));
      return;
    }
    const browserId = `service-${encodeURIComponent(url).slice(0, 64)}`;
    updateBrowserTab(browserId, { url });
    const target = { kind: "browser", browserId } as const;
    const zone = resolvePreferredZone(store.settings(), target) ?? "right";
    props.onClose?.();
    store.openWorkspaceTarget(target, zone);
  };

  return (
    <View class="gap-2">
      <View class="flex-row items-center justify-between gap-2 px-1">
        <Text class="text-xs font-medium text-muted-foreground">Scripts & Services</Text>
        <If when={props.hostOnline === false}>
          <Text class="text-xs text-warning">Offline</Text>
        </If>
      </View>

      <If when={unknownOutcome()}>
        {(msg) => (
          <View class="items-start gap-2 rounded-md bg-muted/60 p-2">
            <Text class="text-xs text-warning">{msg()}</Text>
            <Button size="sm" variant="outline" disabled={checking()} onPress={() => void checkStatus()}>
              Check status
            </Button>
          </View>
        )}
      </If>

      <Scroll class="max-h-80">
        <View class="gap-0.5">
          <Each of={scripts()} key={(script) => script.id}>
            {(script) => (
              <ScriptRow
                script={script()}
                readOnly={effectiveReadOnly()}
                busy={isScriptBusy(serverId(), props.workspaceId, script().id)}
                locked={locked()}
                onRun={(action) => void run(script().id, action)}
                onOpenUrl={openServiceLink}
                onOpenTerminal={(terminalId) => {
                  props.onClose?.();
                  props.onOpenTerminal(terminalId);
                }}
                onError={(message) => setFailureFor(wsKey(), message)}
              />
            )}
          </Each>
        </View>
      </Scroll>

      <If when={failure()}>
        <Text class="px-1 text-xs text-destructive">{failure()}</Text>
      </If>
    </View>
  );
}

/** Workspace scripts and long-running services: a popover when wide, a sheet when compact. */
export function ScriptsMenu(props: ScriptsMenuProps) {
  const store = AitStoreContext();
  const scripts = computed(() => store.workspaceScripts(props.workspaceId, props.serverId));
  const summary = computed(() => summarizeWorkspaceScripts(scripts()));
  const sheetOpen = signal(false);

  return (
    <If when={scripts().length > 0}>
      <View class="relative">
        <If
          when={horizontalSizeClass() === "compact"}
          else={
            <Popover>
              <PopoverTrigger
                variant="ghost"
                size="sm"
                icon={PlayIcon}
                accessibilityLabel={summary().accessibilityLabel}
                tooltip={tooltipBubble(summary().accessibilityLabel)}
              />
              <PopoverContent width={360} align="end">
                <ScriptsPopoverBody
                  workspaceId={props.workspaceId}
                  serverId={props.serverId}
                  readOnly={props.readOnly}
                  onOpenTerminal={props.onOpenTerminal}
                />
              </PopoverContent>
            </Popover>
          }
        >
          <View>
            <ToolAction
              icon={PlayIcon}
              label={summary().accessibilityLabel}
              onPress={() => sheetOpen.set(true)}
            />
            <Sheet open={sheetOpen()} onOpenChange={(open) => sheetOpen.set(open)}>
              <SheetContent side="bottom">
                <SheetHeader>
                  <SheetTitle>Scripts & Services</SheetTitle>
                </SheetHeader>
                <ScriptsPopoverBody
                  workspaceId={props.workspaceId}
                  serverId={props.serverId}
                  readOnly={props.readOnly}
                  onOpenTerminal={props.onOpenTerminal}
                  onClose={() => sheetOpen.set(false)}
                />
              </SheetContent>
            </Sheet>
          </View>
        </If>
        <If when={summary().dotClass}>
          {(dot) => <View class={`pointer-events-none absolute top-1 right-1 size-1.5 rounded-full ${dot()}`} />}
        </If>
      </View>
    </If>
  );
}
