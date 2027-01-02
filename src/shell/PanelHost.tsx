// Renders whatever another shard registered for a tab target, or a workspace route-state view
// (loading, host offline/unreachable with Retry & Manage host, archived recovery, missing).

import type { JSX } from "nsh";
import { cleanup, computed, ErrorBoundary, Text, token, untracked, View } from "nsh";

import {
  isAppTarget,
  type AitStorePort,
  type HostConnectionStatus,
  type OpenWorkspacePanel,
  type PanelRegistryPort,
  type PanelRenderContext,
  type WorkspaceDescriptor,
  type WorkspaceTabTarget,
} from "@/contracts";
import { ArrowLeftIcon, Button, RotateCwIcon, SettingsIcon, Spinner } from "@/ui";

import { type ShellActions, useShell } from "./actions";
import { setTerminalFocused } from "./state";

const KIND_TITLES: Record<WorkspaceTabTarget["kind"], string> = {
  new_tab: "New tab",
  draft: "New agent",
  agent: "Agent",
  provider_subagent: "Subagent",
  terminal: "Terminal",
  browser: "Browser",
  changes_tree: "Changes",
  files: "Files",
  pull_request: "Pull request",
  schedule: "Schedules",
  bot: "Bot",
  bots: "Bot",
  taskboard: "Task Board",
  sessions: "History",
  sharing: "Shared",
  notebook: "Notepad",
  setup: "Setup",
  notifications: "Notifications",
  settings: "Settings",
  file: "File",
  working_diff: "Diff",
  turn_file_diff: "Turn diff",
  commit_diff: "Commit",
};

export type WorkspaceRouteState =
  | { readonly kind: "ready" }
  | { readonly kind: "loading"; readonly hostName: string }
  | {
      readonly kind: "unreachable";
      readonly hostName: string;
      readonly status: HostConnectionStatus;
      readonly error?: string;
    }
  | { readonly kind: "archived"; readonly workspace: WorkspaceDescriptor; readonly hostName: string }
  | { readonly kind: "missing"; readonly hostName: string };

/** Resolves the route state for a panel's workspace against the current store snapshot. */
export function resolveWorkspaceRouteState(
  panel: Pick<OpenWorkspacePanel, "serverId" | "workspaceId" | "target">,
  store: Pick<AitStorePort, "hosts" | "hostSnapshot" | "workspaceById">,
): WorkspaceRouteState {
  if (isAppTarget(panel.target)) return { kind: "ready" };
  const host = store.hosts().find((h) => h.id === panel.serverId);
  const hostName = host?.name ?? panel.serverId;
  const ws = store.workspaceById(panel.workspaceId, panel.serverId);
  if (ws) {
    return ws.archived
      ? { kind: "archived", workspace: ws, hostName }
      : { kind: "ready" };
  }
  const snapshot = store.hostSnapshot(panel.serverId);
  if (snapshot?.status === "offline" || snapshot?.status === "error") {
    return {
      kind: "unreachable",
      hostName,
      status: snapshot.status,
      error: snapshot.errorMessage,
    };
  }
  if (snapshot?.status === "online") {
    return { kind: "missing", hostName };
  }
  return { kind: "loading", hostName };
}

function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

function panelContext(
  shell: ShellActions,
  panel: OpenWorkspacePanel,
  onClose?: () => void,
): PanelRenderContext {
  return {
    serverId: panel.serverId,
    workspaceId: panel.workspaceId,
    panelId: panel.panelId,
    target: panel.target,
    openTarget: (target, zone) => shell.open(target, zone),
    closeSelf: onClose ?? (() => shell.requestClose([panel])),
  };
}

function fallbackTitle(store: AitStorePort, panel: OpenWorkspacePanel): string {
  const target = panel.target;
  if (panel.title) return panel.title;
  if (target.kind === "file") return baseName(target.path);
  if (target.kind === "turn_file_diff") return baseName(target.path);
  if (target.kind === "commit_diff") return target.sha.slice(0, 8);
  return KIND_TITLES[target.kind];
}

/** A tab's title; reads live agent data, so call it from JSX or a `computed`. */
export function panelTitle(shell: ShellActions, panel: OpenWorkspacePanel): string {
  const { store, registry } = shell;
  if (panel.target.kind === "agent") {
    const agent = store.agentById(panel.target.agentId, panel.serverId);
    if (agent) return agent.title;
  }
  const registration = registry.get(panel.target.kind);
  if (!registration) return fallbackTitle(store, panel);
  try {
    return registration.title(panelContext(shell, panel));
  } catch {
    return fallbackTitle(store, panel);
  }
}

/** `onClose` is for hosts that are not tabs (a sheet, the explorer): it dismisses the host. */
export function PanelHost(props: {
  panel: OpenWorkspacePanel | undefined;
  onClose?: () => void;
}) {
  // Keyed by panel id: a panel is built once and keeps its state while its entry is updated.
  const entries = () => (props.panel ? [props.panel] : []);
  return (
    <View class="min-h-0 min-w-0 flex-1 bg-background">
      <Each of={entries()} key={(panel) => panel.panelId}>
        {(panel) => <PanelBody panel={panel()} onClose={props.onClose} />}
      </Each>
    </View>
  );
}

function PanelBody(props: { panel: OpenWorkspacePanel; onClose?: () => void }) {
  const shell = useShell();
  const registry: PanelRegistryPort = shell.registry;
  const routeState = computed(() => resolveWorkspaceRouteState(props.panel, shell.store));

  const dismiss = () => {
    if (props.onClose) props.onClose();
    else shell.requestClose([props.panel]);
  };

  return (
    <If
      when={routeState().kind === "ready"}
      else={
        <WorkspaceRouteGate
          state={routeState()}
          onRetryHost={() => shell.store.retryHostConnection?.(props.panel.serverId)}
          onManageHost={() => shell.store.openSettings("overview", props.panel.serverId)}
          onRestoreWorkspace={(ws) => shell.store.restoreWorkspace(ws.id, ws.serverId)}
          onDismiss={dismiss}
        />
      }
    >
      <ErrorBoundary
        fallback={(error, reset) => (
          <Placeholder
            title="This panel stopped working"
            detail={error instanceof Error ? error.message : String(error)}
          >
            <Button size="sm" variant="secondary" onPress={reset}>
              Reload panel
            </Button>
          </Placeholder>
        )}
      >
        <If
          when={registry.get(props.panel.target.kind)}
          else={<UnregisteredPanel panel={props.panel} />}
        >
          {(registration) => (
            <RegisteredPanel
              terminal={props.panel.target.kind === "terminal"}
              render={() =>
                registration().render(panelContext(shell, props.panel, props.onClose))
              }
            />
          )}
        </If>
      </ErrorBoundary>
    </If>
  );
}

function WorkspaceRouteGate(props: {
  readonly state: WorkspaceRouteState;
  readonly onRetryHost: () => void;
  readonly onManageHost: () => void;
  readonly onRestoreWorkspace: (ws: WorkspaceDescriptor) => void;
  readonly onDismiss: () => void;
}) {
  const unreachable = () => (props.state.kind === "unreachable" ? props.state : null);
  const archived = () => (props.state.kind === "archived" ? props.state : null);
  const missing = () => (props.state.kind === "missing" ? props.state : null);
  const loading = () => (props.state.kind === "loading" ? props.state : null);

  return (
    <View class="flex-1 items-center justify-center px-6" testID="workspace-route-gate">
      <If when={loading()}>
        {(state) => (
          <View class="items-center gap-3">
            <Spinner size="sm" tint={token("muted-foreground")} />
            <View class="items-center gap-1">
              <Text class="text-sm font-medium text-foreground">Loading workspace…</Text>
              <Text class="text-xs text-muted-foreground">{state().hostName}</Text>
            </View>
          </View>
        )}
      </If>

      <If when={unreachable()}>
        {(state) => (
          <View class="max-w-[440px] items-center gap-3">
            <View class="items-center gap-1.5">
              <Text class="text-center text-sm font-medium text-foreground">
                {state().status === "offline"
                  ? `${state().hostName} is offline`
                  : `Cannot reach ${state().hostName}`}
              </Text>
              <Text class="text-center text-xs text-muted-foreground">
                Host status: {state().status}
              </Text>
              <If when={state().error}>
                {(err) => (
                  <Text class="text-center text-xs text-destructive" accessibilityLiveRegion="polite">
                    {err()}
                  </Text>
                )}
              </If>
            </View>
            <View class="flex-row flex-wrap items-center justify-center gap-2">
              <Button size="sm" variant="default" icon={RotateCwIcon} onPress={props.onRetryHost}>
                Retry
              </Button>
              <Button size="sm" variant="outline" icon={SettingsIcon} onPress={props.onManageHost}>
                Manage host
              </Button>
            </View>
          </View>
        )}
      </If>

      <If when={archived()}>
        {(state) => (
          <View class="max-w-[440px] items-center gap-3">
            <View class="items-center gap-1.5">
              <Text class="text-center text-sm font-medium text-foreground">
                Workspace archived
              </Text>
              <Text class="text-center text-xs text-muted-foreground">
                {state().workspace.title} is archived on {state().hostName}.
              </Text>
            </View>
            <View class="flex-row items-center justify-center gap-2">
              <Button
                size="sm"
                variant="default"
                icon={RotateCwIcon}
                onPress={() => props.onRestoreWorkspace(state().workspace)}
              >
                Restore
              </Button>
              <Button size="sm" variant="outline" icon={ArrowLeftIcon} onPress={props.onDismiss}>
                Back
              </Button>
            </View>
          </View>
        )}
      </If>

      <If when={missing()}>
        {(state) => (
          <View class="max-w-[440px] items-center gap-3">
            <View class="items-center gap-1.5">
              <Text class="text-center text-sm font-medium text-foreground">
                Workspace unavailable
              </Text>
              <Text class="text-center text-xs text-muted-foreground">
                This workspace is no longer available on {state().hostName}.
              </Text>
            </View>
            <View class="flex-row items-center justify-center gap-2">
              <Button size="sm" variant="default" icon={RotateCwIcon} onPress={props.onRetryHost}>
                Retry
              </Button>
              <Button size="sm" variant="outline" icon={ArrowLeftIcon} onPress={props.onDismiss}>
                Back
              </Button>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}

function RegisteredPanel(props: { terminal: boolean; render: () => JSX.Element }) {
  const terminal = untracked(() => props.terminal);
  // A terminal that goes away while focused sends no blur.
  if (terminal) cleanup(() => setTerminalFocused(false));
  // Untracked: a signal read while another shard builds its panel must not rebuild the panel.
  return (
    <View
      class="min-h-0 flex-1"
      onFocusIn={terminal ? () => setTerminalFocused(true) : undefined}
      onFocusOut={terminal ? () => setTerminalFocused(false) : undefined}
    >
      {untracked(() => props.render())}
    </View>
  );
}

function Placeholder(props: { title: string; detail: string; children?: JSX.Element }) {
  return (
    <View class="flex-1 items-center justify-center gap-2 px-8">
      <Text class="text-sm font-medium text-foreground">{props.title}</Text>
      <Text class="max-w-[360px] text-center text-xs text-muted-foreground">{props.detail}</Text>
      {props.children}
    </View>
  );
}

function UnregisteredPanel(props: { panel: OpenWorkspacePanel }) {
  const shell = useShell();
  return (
    <If
      when={props.panel.target.kind === "new_tab"}
      else={
        <Placeholder
          title={panelTitle(shell, props.panel)}
          detail="No panel is registered for this view."
        >
          <Button size="sm" variant="secondary" onPress={() => shell.requestClose([props.panel])}>
            Close tab
          </Button>
        </Placeholder>
      }
    >
      <Placeholder title="New tab" detail="Pick what to open in this workspace.">
        <View class="mt-2 flex-row flex-wrap justify-center gap-1.5">
          <Button size="sm" variant="secondary" onPress={() => shell.newDraft(props.panel.panelId)}>
            Agent
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => shell.open({ kind: "terminal", terminalId: `${Date.now()}` })}
          >
            Terminal
          </Button>
          <Button size="sm" variant="ghost" onPress={() => shell.open({ kind: "files" })}>
            Files
          </Button>
          <Button size="sm" variant="ghost" onPress={() => shell.open({ kind: "changes_tree" })}>
            Changes
          </Button>
        </View>
      </Placeholder>
    </If>
  );
}
