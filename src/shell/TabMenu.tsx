// A tab's context menu, the "new tab" menu, pane split overflow menu, and the dialogs they open.

import { linkedSignal, View } from "nsh";

import {
  AitStoreContext,
  normalizeWorkDetailLevel,
  WORK_DETAIL_LEVELS,
  type OpenWorkspacePanel,
  type PanelHostZone,
} from "@/contracts";
import { isReadOnly } from "@/panels/files";
import {
  RenameTerminalDialog,
  shownTerminal,
  terminalActionsFor,
  TerminalRenamePortContext,
} from "@/panels/terminal";
import { copyText, IconEllipsis, IconPlus } from "@/sidebar";
import {
  resolveEffectiveWorkDetailLevel,
  sessionWorkDetailOverride,
  setSessionWorkDetailOverride,
  WORK_DETAIL_LABELS,
} from "@/stream";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  BotIcon,
  Button,
  CloseIcon,
  Columns2Icon,
  CopyIcon,
  CopyXIcon,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ExternalLinkIcon,
  FileDiffIcon,
  FilesIcon,
  GitPullRequestIcon,
  GlobeIcon,
  Icon,
  Input,
  MaximizeIcon,
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItem,
  menuItemGlyph,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
  MinimizeIcon,
  PanelRightIcon,
  PencilIcon,
  RotateCwIcon,
  Rows2Icon,
  SearchIcon,
  SlidersIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  StickyNoteIcon,
  Trash2Icon,
  WrenchIcon,
  toast,
  tooltipBubble,
} from "@/ui";

import {
  endingTerminal,
  isArchivingWorkingRootAgent,
  isWorkspaceGit,
  notepadAvailable,
  useShell,
} from "./actions";
import { panelTitle } from "./PanelHost";
import {
  closeConfirm,
  closeConfirmOptions,
  renameAgent,
  renameTerminal,
  setCloseConfirm,
  setRenameAgent,
  setRenameTerminal,
  setTabMenuAnchor,
  tabMenuAnchor,
} from "./state";

function isAbsoluteFilePath(value: string): boolean {
  return value.startsWith("/") || /^[A-Za-z]:\//.test(value);
}

function normalizePosixAbsolute(value: string): string | null {
  const trimmed = value.trim().replace(/\\/g, "/");
  if (!isAbsoluteFilePath(trimmed)) return null;
  const isWin = /^[A-Za-z]:\//.test(trimmed);
  const drive = isWin ? trimmed.slice(0, 2) : "";
  const rest = isWin ? trimmed.slice(2) : trimmed;
  const parts: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `${drive}/${parts.join("/")}`;
}

function normalizePosixRelative(value: string): string | null {
  const parts: string[] = [];
  for (const part of value.trim().replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    parts.push(part);
  }
  return parts.length > 0 ? parts.join("/") : null;
}

/** Matches upstream `resolveWorkspaceFilePaths` for file tab context menus. */
export function resolveTabFilePaths(
  rawPath: string,
  workspaceRoot: string | undefined,
): { readonly absolutePath: string | null; readonly relativePath: string | null } {
  const filePath = rawPath.trim().replace(/\\/g, "/");
  if (!filePath || filePath === "~" || filePath.startsWith("~/")) {
    return { absolutePath: null, relativePath: null };
  }
  const root = workspaceRoot ? normalizePosixAbsolute(workspaceRoot) : null;
  if (isAbsoluteFilePath(filePath)) {
    const absolutePath = normalizePosixAbsolute(filePath);
    if (!absolutePath) return { absolutePath: null, relativePath: null };
    if (!root || absolutePath === root) {
      return { absolutePath: absolutePath === root ? null : absolutePath, relativePath: null };
    }
    const prefix = root.endsWith("/") ? root : `${root}/`;
    const relativePath = absolutePath.startsWith(prefix) ? absolutePath.slice(prefix.length) : null;
    return { absolutePath, relativePath };
  }
  const relativePath = normalizePosixRelative(filePath);
  if (!relativePath) return { absolutePath: null, relativePath: null };
  const absolutePath = root
    ? `${root.endsWith("/") ? root : `${root}/`}${relativePath}`
    : null;
  return { absolutePath, relativePath };
}

/** Temporary per-conversation Work details submenu for agent tab `⋯` menus. */
export function WorkDetailsMenuSub(props: { readonly agentId: string }) {
  const store = AitStoreContext();
  const globalLevel = () => normalizeWorkDetailLevel(store.settings().toolDetailDensity);
  const override = () => sessionWorkDetailOverride(props.agentId);
  const effectiveLevel = () =>
    resolveEffectiveWorkDetailLevel(props.agentId, store.settings().toolDetailDensity);

  return (
    <MenuSub>
      <MenuSubTrigger
        leading={
          <Icon
            icon={SlidersIcon}
            size={menuItemGlyph().size}
            tint={menuItemGlyph().tint}
            class={menuItemGlyph().class}
          />
        }
      >
        {`Work details · ${WORK_DETAIL_LABELS[effectiveLevel()]}`}
      </MenuSubTrigger>
      <MenuSubContent>
        <MenuRadioGroup
          value={effectiveLevel()}
          onValueChange={(next) => {
            const level = normalizeWorkDetailLevel(next);
            setSessionWorkDetailOverride(
              props.agentId,
              level === globalLevel() ? null : level,
            );
          }}
        >
          <Each of={WORK_DETAIL_LEVELS} key={(level) => level}>
            {(level) => (
              <MenuRadioItem value={level()}>{WORK_DETAIL_LABELS[level()]}</MenuRadioItem>
            )}
          </Each>
        </MenuRadioGroup>
        <If when={override() != null}>
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => setSessionWorkDetailOverride(props.agentId, null)}>
              {`Use default (${WORK_DETAIL_LABELS[globalLevel()]})`}
            </MenuItem>
          </>
        </If>
      </MenuSubContent>
    </MenuSub>
  );
}

/** Desktop tab-bar `⋯` menu: split actions, optional narrow-pane maximize, plus temporary Work details switcher for agent tabs. */
export function TabBarOverflowMenu(props: {
  readonly agentId?: string;
  readonly maximizeAction?: { readonly zoomed: boolean; readonly onToggle: () => void };
  readonly onSplitRight: () => void;
  readonly onSplitDown: () => void;
  readonly onClosePane?: () => void;
}) {
  return (
    <Menu>
      <MenuTrigger
        variant="ghost"
        size="sm"
        class="h-6 w-6 min-w-0 p-0"
        icon={IconEllipsis}
        accessibilityLabel="More actions"
        tooltip={tooltipBubble("More actions")}
      />
      <MenuContent align="end" minWidth={220}>
        <If when={props.agentId}>
          {(id) => (
            <>
              <WorkDetailsMenuSub agentId={id()} />
              <MenuSeparator />
            </>
          )}
        </If>
        <If when={props.maximizeAction}>
          {(action) => (
            <>
              <MenuItem
                icon={action().zoomed ? MinimizeIcon : MaximizeIcon}
                onSelect={() => action().onToggle()}
              >
                {action().zoomed ? "Restore pane" : "Maximize pane"}
              </MenuItem>
              <MenuSeparator />
            </>
          )}
        </If>
        <MenuItem icon={Columns2Icon} onSelect={() => props.onSplitRight()}>
          Split pane right
        </MenuItem>
        <MenuItem icon={Rows2Icon} onSelect={() => props.onSplitDown()}>
          Split pane down
        </MenuItem>
        <If when={props.onClosePane}>
          {(close) => (
            <>
              <MenuSeparator />
              <MenuItem icon={CloseIcon} onSelect={() => close()()}>
                Close pane
              </MenuItem>
            </>
          )}
        </If>
      </MenuContent>
    </Menu>
  );
}

/** Items of a tab's context menu, aligned to upstream `workspace-tab-menu.ts` plus WM placement & terminal actions. */
export function TabMenuItems(props: {
  panel: OpenWorkspacePanel;
  siblings: readonly OpenWorkspacePanel[];
  /** The tabs are listed top to bottom (the phone's switcher). */
  vertical?: boolean;
  /** The dock region currently hosting this tab (desktop WM actions). */
  region?: PanelHostZone;
}) {
  const shell = useShell();
  const agentId = () =>
    props.panel.target.kind === "agent" ? props.panel.target.agentId : undefined;
  const terminal = () => shownTerminal(props.panel);
  const terminalId = () => terminal()?.id;
  const termActions = () => terminalActionsFor(props.panel);
  const mayRenameTerminal = () =>
    terminalId() != null &&
    !isReadOnly(shell.store, props.panel.workspaceId, "terminal.rename.request");
  const filePath = () =>
    props.panel.target.kind === "file" ? props.panel.target.path : undefined;
  const workspaceRoot = () =>
    shell.store.workspaceById(props.panel.workspaceId, props.panel.serverId)?.path;
  const filePaths = () => {
    const path = filePath();
    return path
      ? resolveTabFilePaths(path, workspaceRoot())
      : { absolutePath: null, relativePath: null };
  };
  const agent = () => {
    const id = agentId();
    return id ? shell.store.agentById(id, props.panel.serverId) : undefined;
  };
  const index = () => props.siblings.findIndex((p) => p.panelId === props.panel.panelId);
  const isClosable = (panel: OpenWorkspacePanel) =>
    shell.registry.get(panel.target.kind)?.closable !== false;
  const canCloseSelf = () => isClosable(props.panel);
  const canCloseLeft = () =>
    index() > 0 && props.siblings.slice(0, index()).some(isClosable);
  const canCloseRight = () =>
    index() >= 0 &&
    index() < props.siblings.length - 1 &&
    props.siblings.slice(index() + 1).some(isClosable);
  const canCloseOthers = () =>
    props.siblings.some((p) => p.panelId !== props.panel.panelId && isClosable(p));
  const canRename = () => agentId() != null || mayRenameTerminal();
  const desktopWm = () => !props.vertical && shell.mode() === "desktop";
  const inRightDock = () => (props.region ?? props.panel.zone) === "right";

  const copyResumeCommand = (id: string) => {
    const cmd = shell.store.agentById(id, props.panel.serverId)?.resumeCommand;
    if (!cmd) {
      toast.error("Resume command not available");
      return;
    }
    copyText(cmd, "resume command");
  };

  const reload = (id: string) => {
    shell.daemon
      .forServer(props.panel.serverId)
      .reloadAgent(id)
      .catch((error: unknown) => {
        toast.error("Could not reload the agent", {
          description: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const openRename = () => {
    const aId = agentId();
    if (aId) {
      setRenameAgent({
        id: aId,
        title: agent()?.title ?? panelTitle(shell, props.panel),
        serverId: props.panel.serverId,
      });
      return;
    }
    const tId = terminalId();
    if (tId) {
      setRenameTerminal({
        id: tId,
        title: terminal()?.title || panelTitle(shell, props.panel),
        serverId: props.panel.serverId,
      });
    }
  };

  return (
    <>
      <If when={agentId()}>
        {(id) => (
          <>
            <MenuItem
              icon={CopyIcon}
              disabled={!agent()?.resumeCommand}
              onSelect={() => copyResumeCommand(id())}
            >
              Copy resume command
            </MenuItem>
            <MenuItem
              icon={CopyIcon}
              hint={id().slice(0, 7)}
              onSelect={() => copyText(id(), "Agent ID")}
            >
              Copy agent id
            </MenuItem>
          </>
        )}
      </If>
      <If when={terminalId()}>
        {(id) => (
          <>
            <MenuItem
              icon={CopyIcon}
              hint={id().slice(0, 7)}
              onSelect={() => copyText(id(), "Terminal ID")}
            >
              Copy terminal id
            </MenuItem>
            <If when={termActions()}>
              {(actions) => (
                <>
                  <MenuItem icon={SearchIcon} onSelect={() => actions().openFind()}>
                    Find
                  </MenuItem>
                  <If when={!actions().readOnly()}>
                    <MenuItem icon={CopyIcon} onSelect={() => void actions().paste()}>
                      Paste
                    </MenuItem>
                  </If>
                  <MenuItem icon={ExternalLinkIcon} onSelect={() => void actions().openLinks()}>
                    Links
                  </MenuItem>
                  <If when={!actions().readOnly()}>
                    <MenuItem icon={Trash2Icon} onSelect={() => actions().clear()}>
                      Clear
                    </MenuItem>
                  </If>
                </>
              )}
            </If>
          </>
        )}
      </If>
      <If when={filePath() != null}>
        <>
          <MenuItem
            icon={CopyIcon}
            disabled={!filePaths().absolutePath}
            onSelect={() => {
              const abs = filePaths().absolutePath;
              if (abs) copyText(abs, "File path");
            }}
          >
            Copy path
          </MenuItem>
          <MenuItem
            icon={CopyIcon}
            disabled={!filePaths().relativePath}
            onSelect={() => {
              const rel = filePaths().relativePath;
              if (rel) copyText(rel, "File path");
            }}
          >
            Copy relative path
          </MenuItem>
        </>
      </If>
      <If when={canRename()}>
        <>
          <MenuItem icon={PencilIcon} onSelect={openRename}>
            Rename
          </MenuItem>
          <MenuSeparator />
        </>
      </If>
      <If when={desktopWm()}>
        <>
          <MenuItem
            icon={inRightDock() ? Columns2Icon : PanelRightIcon}
            onSelect={() => shell.movePanelToZone(props.panel, inRightDock() ? "center" : "right")}
          >
            {inRightDock() ? "Move to main" : "Move to side"}
          </MenuItem>
          <MenuItem icon={Columns2Icon} onSelect={() => shell.splitTab(props.panel, "right")}>
            Split right
          </MenuItem>
          <MenuItem icon={Rows2Icon} onSelect={() => shell.splitTab(props.panel, "down")}>
            Split down
          </MenuItem>
          <MenuSeparator />
        </>
      </If>
      <MenuItem
        icon={ArrowLeftToLineIcon}
        disabled={!canCloseLeft()}
        onSelect={() => shell.requestClose(props.siblings.slice(0, index()))}
      >
        {props.vertical ? "Close tabs above" : "Close to the left"}
      </MenuItem>
      <MenuItem
        icon={ArrowRightToLineIcon}
        disabled={!canCloseRight()}
        onSelect={() => shell.requestClose(props.siblings.slice(index() + 1))}
      >
        {props.vertical ? "Close tabs below" : "Close to the right"}
      </MenuItem>
      <MenuItem
        icon={CopyXIcon}
        disabled={!canCloseOthers()}
        onSelect={() =>
          shell.requestClose(props.siblings.filter((p) => p.panelId !== props.panel.panelId))
        }
      >
        Close other tabs
      </MenuItem>
      <If when={agentId()}>
        {(id) => (
          <MenuItem
            icon={RotateCwIcon}
            tooltip={tooltipBubble("Reload agent to update skills, MCPs or login status.")}
            onSelect={() => reload(id())}
          >
            Reload agent
          </MenuItem>
        )}
      </If>
      <MenuItem
        icon={CloseIcon}
        disabled={!canCloseSelf()}
        onSelect={() => {
          if (canCloseSelf()) shell.requestClose([props.panel]);
        }}
      >
        Close
      </MenuItem>
    </>
  );
}

export function NewTabMenu(props: { anchorPanelId?: string; zone?: PanelHostZone }) {
  const shell = useShell();
  const experimental = () => shell.store.settings().experimentalFeatures;
  const gitWorkspace = () => isWorkspaceGit(shell.store);
  const profiles = () => {
    const serverId = shell.store.activeServerId();
    return serverId ? shell.store.terminalProfiles(serverId) : [];
  };
  const menuKey = () => props.anchorPanelId ?? (props.zone ? `zone:${props.zone}` : "");
  const openInGroup = (target: Parameters<typeof shell.open>[0]) =>
    shell.open(
      target,
      props.zone,
      props.anchorPanelId ? { anchorPanelId: props.anchorPanelId } : undefined,
    );

  return (
    <Menu
      open={tabMenuAnchor() === menuKey()}
      onOpenChange={(open) => setTabMenuAnchor(open ? menuKey() : null)}
    >
      <MenuTrigger
        variant="ghost"
        size="sm"
        class="h-6 w-6 min-w-0 p-0"
        icon={IconPlus}
        accessibilityLabel="New tab"
      />
      <MenuContent align="end">
        <MenuItem
          icon={SquarePenIcon}
          onSelect={() => shell.newDraft(props.anchorPanelId, props.zone)}
        >
          Agent
        </MenuItem>
        <If when={experimental()}>
          <MenuItem
            icon={BotIcon}
            disabled={!shell.store.activeWorkspaceId()}
            onSelect={() => {
              const workspaceId = shell.store.activeWorkspaceId();
              const serverId = shell.store.activeServerId() ?? undefined;
              if (workspaceId) openInGroup({ kind: "bots", workspaceId, serverId });
            }}
          >
            Bot
          </MenuItem>
        </If>
        <If when={notepadAvailable(shell.store)}>
          <MenuItem icon={StickyNoteIcon} onSelect={() => openInGroup({ kind: "notebook" })}>
            Notepad
          </MenuItem>
        </If>
        <MenuItem
          icon={SquareTerminalIcon}
          onSelect={() => openInGroup({ kind: "terminal", terminalId: `${Date.now()}` })}
        >
          Terminal
        </MenuItem>
        <If when={gitWorkspace()}>
          <MenuItem icon={FileDiffIcon} onSelect={() => openInGroup({ kind: "changes_tree" })}>
            Changes
          </MenuItem>
        </If>
        <MenuItem icon={FilesIcon} onSelect={() => openInGroup({ kind: "files" })}>
          Files
        </MenuItem>
        <If when={gitWorkspace()}>
          <MenuItem
            icon={GitPullRequestIcon}
            onSelect={() => openInGroup({ kind: "pull_request" })}
          >
            Pull request
          </MenuItem>
        </If>
        <MenuItem
          icon={GlobeIcon}
          onSelect={() => openInGroup({ kind: "browser", browserId: `${Date.now()}` })}
        >
          Browser
        </MenuItem>
        <MenuItem
          icon={WrenchIcon}
          disabled={!shell.store.activeWorkspaceId()}
          onSelect={() => {
            const workspaceId = shell.store.activeWorkspaceId();
            if (workspaceId) openInGroup({ kind: "setup", workspaceId });
          }}
        >
          Setup
        </MenuItem>
        <If when={profiles().length > 0}>
          <>
            <MenuSeparator />
            <MenuGroupLabel>Terminal profiles</MenuGroupLabel>
            <Each of={profiles()} key={(p) => p.id}>
              {(profile) => (
                <MenuItem
                  icon={SquareTerminalIcon}
                  onSelect={() =>
                    openInGroup({ kind: "terminal", terminalId: `${profile().id}-${Date.now()}` })
                  }
                >
                  {profile().name}
                </MenuItem>
              )}
            </Each>
          </>
        </If>
      </MenuContent>
    </Menu>
  );
}

export function TabDialogs() {
  const shell = useShell();
  const terminalRenamePort = TerminalRenamePortContext();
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
    (closeConfirm() ?? []).filter((p) => isArchivingWorkingRootAgent(shell.store, p, shell.mode())).length;
  const ending = () =>
    (closeConfirm() ?? []).filter((p) => endingTerminal(shell.store, p) !== undefined).length;
  const closeTitle = () => {
    if (working() > 0) return "Archive a working agent?";
    return ending() > 1 ? "Close terminals?" : "Close terminal?";
  };
  const closeText = () => {
    const parts: string[] = [];
    if (working() > 0) {
      parts.push(
        `${working()} agent${working() === 1 ? " is" : "s are"} still working. Closing the tab of a main agent archives it.`,
      );
    }
    if (ending() > 1 || (ending() > 0 && working() > 0)) {
      parts.push(
        `${ending()} terminal${ending() === 1 ? "" : "s"} will close. Any running process in a closed terminal will be stopped immediately.`,
      );
    } else if (ending() > 0) {
      parts.push("Any running process in this terminal will be stopped immediately.");
    }
    return parts.join(" ");
  };
  const confirmClose = () => {
    const panels = closeConfirm();
    const options = closeConfirmOptions();
    setCloseConfirm(null);
    if (panels) shell.closeNow(panels, options);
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

      <RenameTerminalDialog
        open={renameTerminal() != null}
        initialTitle={renameTerminal()?.title ?? ""}
        onOpenChange={(open) => {
          if (!open) setRenameTerminal(null);
        }}
        onSubmit={async (title) => {
          const target = renameTerminal();
          if (!target) return;
          if (!terminalRenamePort) {
            throw new Error("Terminal rename is not available on this host.");
          }
          await terminalRenamePort.rename(target.serverId, target.id, title);
        }}
      />

      <AlertDialog
        open={closeConfirm() != null}
        onOpenChange={(open) => {
          if (!open) setCloseConfirm(null);
        }}
        onAction={(id) => {
          if (id === "close") confirmClose();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{closeTitle()}</AlertDialogTitle>
            <AlertDialogDescription>{closeText()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="close" role="destructive">
              {working() > 0 ? "Close and archive" : "Close"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </View>
  );
}
