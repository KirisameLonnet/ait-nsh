// A tab's context menu, the "new tab" menu, and the dialogs they open.

import { linkedSignal, View } from "nsh";

import type { OpenWorkspacePanel } from "@/contracts";
import { isGuestHost } from "@/hosts";
import { openShareSheet } from "@/sharing";
import { copyText, IconEllipsis, IconPlus } from "@/sidebar";
import { isMobileLayout } from "@/theme";
import { getAgentStreamController } from "@/stream";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  ArrowLeftIcon,
  ArrowRightIcon,
  BranchIcon,
  BotIcon,
  Button,
  CircleXIcon,
  CloseIcon,
  CopyIcon,
  Dialog,
  DownloadIcon,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ExpandIcon,
  FileDiffIcon,
  FilesIcon,
  GlobeIcon,
  Input,
  ListTodoIcon,
  MessageQuestionIcon,
  OutlineIcon,
  PencilIcon,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  ShareIcon,
  SlidersHorizontalIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  StickyNoteIcon,
  WrenchIcon,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuToggleItem,
  MenuTrigger,
  toast,
} from "@/ui";

import { isWorkingRootAgent, notepadAvailable, useShell } from "./actions";
import {
  closeConfirm,
  renameAgent,
  setCloseConfirm,
  setRenameAgent,
  setTabMenuAnchor,
  tabMenuAnchor,
} from "./state";

/** Relocated agent conversation actions shared by `⋯` menus and tab context menus. */
export function StreamOverflowItems(props: {
  readonly agentId: string | undefined;
  readonly includeOutline?: boolean;
}) {
  const shell = useShell();
  const { store } = shell;
  const controller = () => getAgentStreamController(props.agentId);
  const detailed = () => store.settings().toolDetailDensity === "detailed";

  return (
    <If when={props.agentId != null}>
      <>
        <MenuItem
          icon={SearchIcon}
          disabled={!controller()}
          shortcut={isMobileLayout() ? undefined : "mod+f"}
          onSelect={() => controller()?.openFind()}
        >
          Find in conversation
        </MenuItem>
        <MenuToggleItem
          icon={SlidersHorizontalIcon}
          checked={detailed()}
          onSelect={() =>
            store.updateSettings({ toolDetailDensity: detailed() ? "overview" : "detailed" })
          }
        >
          Detailed tool output
        </MenuToggleItem>
        <MenuItem
          icon={MessageQuestionIcon}
          disabled={!controller()}
          onSelect={() => controller()?.toggleBtw()}
        >
          Side question (/btw)
        </MenuItem>
        <If when={props.includeOutline}>
          <MenuItem
            icon={OutlineIcon}
            disabled={!controller()}
            onSelect={() => controller()?.toggleOutline()}
          >
            Turn outline
          </MenuItem>
        </If>
        <MenuItem
          icon={DownloadIcon}
          disabled={!controller()}
          onSelect={() => controller()?.openExport()}
        >
          Export session…
        </MenuItem>
      </>
    </If>
  );
}

/** Desktop tab-bar `⋯` menu for the active panel's overflow actions. */
export function TabBarOverflowMenu(props: { readonly panel: OpenWorkspacePanel | undefined }) {
  const shell = useShell();
  const { store } = shell;
  const agentId = () =>
    props.panel?.target.kind === "agent" ? props.panel.target.agentId : undefined;
  const workspace = () => store.activeWorkspace();

  return (
    <Menu>
      <MenuTrigger variant="ghost" size="md" icon={IconEllipsis} accessibilityLabel="More" />
      <MenuContent align="end" minWidth={232}>
        <If when={agentId()}>
          {(id) => (
            <>
              <StreamOverflowItems agentId={id()} includeOutline />
              <MenuSeparator />
            </>
          )}
        </If>
        <MenuItem icon={ListTodoIcon} onSelect={() => shell.open({ kind: "taskboard" }, "center")}>
          Task Board
        </MenuItem>
        <MenuItem icon={ExpandIcon} onSelect={shell.toggleFocusMode}>
          {store.settings().focusMode ? "Exit focus mode" : "Focus mode"}
        </MenuItem>
        <MenuItem icon={SettingsIcon} onSelect={() => store.openSettings()}>
          Settings
        </MenuItem>
        <If when={workspace()}>
          {(ws) => (
            <>
              <MenuSeparator />
              <MenuItem icon={CopyIcon} onSelect={() => copyText(ws().path, "path")}>
                Copy path
              </MenuItem>
              <If when={ws().branch}>
                {(branch) => (
                  <MenuItem icon={BranchIcon} onSelect={() => copyText(branch(), "branch name")}>
                    Copy branch name
                  </MenuItem>
                )}
              </If>
            </>
          )}
        </If>
      </MenuContent>
    </Menu>
  );
}

/** Items of a tab's context menu. `siblings` are the tabs of the same group, left to right. */
export function TabMenuItems(props: {
  panel: OpenWorkspacePanel;
  siblings: readonly OpenWorkspacePanel[];
  onZoom?: () => void;
  /** The tabs are listed top to bottom (the phone's switcher). */
  vertical?: boolean;
}) {
  const shell = useShell();
  const agent = () =>
    props.panel.target.kind === "agent"
      ? shell.store.agentById(props.panel.target.agentId, props.panel.serverId)
      : undefined;
  const host = () => (shell.store.allHosts?.() ?? shell.store.hosts()).find((h) => h.id === props.panel.serverId);
  const canShareAgent = () => {
    const current = agent();
    if (!current || isGuestHost(host())) return false;
    const ws = shell.store.workspaceById(current.workspaceId, props.panel.serverId);
    return ws?.viewerOnly !== true;
  };
  const index = () => props.siblings.findIndex((p) => p.panelId === props.panel.panelId);

  const reload = (agentId: string) => {
    shell.daemon
      .forServer(props.panel.serverId)
      .reloadAgent(agentId)
      .catch((error: unknown) => {
        toast.error("Could not reload the agent", {
          description: error instanceof Error ? error.message : String(error),
        });
      });
  };

  return (
    <>
      <If when={agent()}>
        {(current) => (
          <>
            <If when={current().resumeCommand}>
              {(command) => (
                <MenuItem icon={CopyIcon} onSelect={() => copyText(command(), "resume command")}>
                  Copy resume command
                </MenuItem>
              )}
            </If>
            <MenuItem icon={CopyIcon} onSelect={() => copyText(current().id, "agent ID")}>
              Copy agent ID
            </MenuItem>
            <MenuItem
              icon={PencilIcon}
              onSelect={() =>
                setRenameAgent({
                  id: current().id,
                  title: current().title,
                  serverId: props.panel.serverId,
                })
              }
            >
              Rename…
            </MenuItem>
            <MenuItem icon={RotateCwIcon} onSelect={() => reload(current().id)}>
              Reload agent
            </MenuItem>
            <If when={canShareAgent()}>
              <MenuItem
                icon={ShareIcon}
                onSelect={() =>
                  openShareSheet({
                    serverId: props.panel.serverId,
                    resourceKind: "agent",
                    resourceKey: current().id,
                    displayName: current().title,
                  })
                }
              >
                Share…
              </MenuItem>
            </If>
            <MenuSeparator />
            <StreamOverflowItems agentId={current().id} />
            <MenuSeparator />
          </>
        )}
      </If>
      <If when={props.onZoom != null}>
        <MenuItem icon={ExpandIcon} onSelect={() => props.onZoom?.()}>
          Zoom pane
        </MenuItem>
      </If>
      <MenuItem
        icon={ArrowLeftIcon}
        disabled={index() <= 0}
        onSelect={() => shell.requestClose(props.siblings.slice(0, index()))}
      >
        {props.vertical ? "Close tabs above" : "Close to the left"}
      </MenuItem>
      <MenuItem
        icon={ArrowRightIcon}
        disabled={index() >= props.siblings.length - 1}
        onSelect={() => shell.requestClose(props.siblings.slice(index() + 1))}
      >
        {props.vertical ? "Close tabs below" : "Close to the right"}
      </MenuItem>
      <MenuItem
        icon={CircleXIcon}
        disabled={props.siblings.length < 2}
        onSelect={() =>
          shell.requestClose(props.siblings.filter((p) => p.panelId !== props.panel.panelId))
        }
      >
        Close others
      </MenuItem>
      <MenuItem icon={CloseIcon} onSelect={() => shell.requestClose([props.panel])}>
        Close
      </MenuItem>
    </>
  );
}

export function NewTabMenu(props: { anchorPanelId?: string }) {
  const shell = useShell();
  return (
    <Menu
      open={tabMenuAnchor() === (props.anchorPanelId ?? "")}
      onOpenChange={(open) => setTabMenuAnchor(open ? (props.anchorPanelId ?? "") : null)}
    >
      <MenuTrigger variant="ghost" size="md" icon={IconPlus} accessibilityLabel="New tab" />
      <MenuContent align="end">
        <MenuItem icon={SquarePenIcon} onSelect={() => shell.newDraft(props.anchorPanelId)}>New agent</MenuItem>
        <MenuItem icon={SquareTerminalIcon} onSelect={() => shell.open({ kind: "terminal", terminalId: `${Date.now()}` })}>
          New terminal
        </MenuItem>
        <MenuItem icon={GlobeIcon} onSelect={() => shell.open({ kind: "browser", browserId: `${Date.now()}` })}>
          Browser
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={FilesIcon} onSelect={() => shell.open({ kind: "files" })}>Files</MenuItem>
        <MenuItem icon={FileDiffIcon} onSelect={() => shell.open({ kind: "changes_tree" })}>Changes</MenuItem>
        <MenuItem
          icon={BotIcon}
          onSelect={() => {
            const workspaceId = shell.store.activeWorkspaceId();
            const serverId = shell.store.activeServerId() ?? undefined;
            if (workspaceId) shell.open({ kind: "bots", workspaceId, serverId }, "center");
          }}
        >
          Bot
        </MenuItem>
        <MenuItem icon={ListTodoIcon} onSelect={() => shell.open({ kind: "taskboard" }, "center")}>
          Task Board
        </MenuItem>
        <If when={notepadAvailable(shell.store)}>
          <MenuItem icon={StickyNoteIcon} onSelect={() => shell.open({ kind: "notebook" })}>Notepad</MenuItem>
        </If>
        <MenuItem
          icon={WrenchIcon}
          onSelect={() => {
            const workspaceId = shell.store.activeWorkspaceId();
            if (workspaceId) shell.open({ kind: "setup", workspaceId }, "center");
          }}
        >
          Setup
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

export function TabDialogs() {
  const shell = useShell();
  // From the snapshot, not the live agent: a status update must not overwrite what is typed.
  const draft = linkedSignal(() => renameAgent()?.title ?? "");
  const rename = () => {
    const target = renameAgent();
    const title = draft().trim();
    setRenameAgent(null);
    if (!target?.id || !title) return;
    const client = target.serverId ? shell.daemon.forServer(target.serverId) : shell.daemon;
    client.renameAgent(target.id, title).catch((error: unknown) => {
      toast.error("Could not rename the agent", {
        description: error instanceof Error ? error.message : String(error),
      });
    });
  };
  const working = () =>
    (closeConfirm() ?? []).filter((p) => isWorkingRootAgent(shell.store, p)).length;
  const confirmClose = () => {
    const panels = closeConfirm();
    setCloseConfirm(null);
    if (panels) shell.closeNow(panels);
  };

  return (
    <View>
      <Dialog
        open={renameAgent() != null}
        onOpenChange={(open) => {
          if (!open) setRenameAgent(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename agent</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            maxLength={200}
            accessibilityLabel="Agent name"
            value={draft()}
            onValueChange={(value) => draft.set(value)}
            onSubmit={rename}
          />
          <DialogFooter>
            <Button variant="ghost" onPress={() => setRenameAgent(null)}>
              Cancel
            </Button>
            <Button disabled={!draft().trim()} onPress={rename}>
              Rename
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={closeConfirm() != null}
        onOpenChange={(open) => {
          if (!open) setCloseConfirm(null);
        }}
        onAction={(id) => {
          if (id === "archive") confirmClose();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive a working agent?</AlertDialogTitle>
            <AlertDialogDescription>
              {`${working()} agent${working() === 1 ? " is" : "s are"} still working. Closing the tab of a main agent archives it.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="archive" role="destructive">
              Close and archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
