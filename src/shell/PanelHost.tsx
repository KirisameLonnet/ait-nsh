// Renders whatever another shard registered for a tab target, or a quiet placeholder.

import type { JSX } from "nsh";
import { cleanup, computed, ErrorBoundary, Text, untracked, View } from "nsh";

import {
  isAppTarget,
  type AitStorePort,
  type OpenWorkspacePanel,
  type PanelRegistryPort,
  type WorkspaceTabTarget,
  type PanelRenderContext,
} from "@/contracts";
import { Button } from "@/ui";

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
  notebook: "Notepad",
  setup: "Setup",
  settings: "Settings",
  file: "File",
  working_diff: "Diff",
  turn_file_diff: "Turn diff",
  commit_diff: "Commit",
};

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
  // A restored tab is there before its Host answered: build it once its workspace is known.
  const known = computed(
    () => isAppTarget(props.panel.target) || shell.store.workspaceById(props.panel.workspaceId) != null,
  );
  return (
    <If when={known()} else={<Placeholder title="Loading workspace…" detail="Waiting for its Host." />}>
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
