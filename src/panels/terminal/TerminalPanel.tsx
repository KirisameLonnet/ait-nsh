// One terminal per tab: the tab title shows the terminal name, and Links / Rename / Paste / Find /
// Clear live in the terminal context menu and the tab context menu (no inner tab bar or toolbar).

import type { AitTerminalRef } from "ait-heavy-render";
import {
  cleanup,
  Clipboard,
  computed,
  effect,
  horizontalSizeClass,
  openUrl,
  platform,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
  type TerminalProfile,
  type TerminalSummary,
} from "@/contracts";
import { notify } from "@/notifications";
import {
  CopyIcon,
  errorMessage,
  ExternalLinkIcon,
  formatPanelError,
  isReadOnly,
  SearchIcon,
} from "@/panels/files";
import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  PencilIcon,
  Spinner,
  tooltipBubble,
  Trash2Icon,
} from "@/ui";

import { KeyBar } from "./KeyBar";
import { linksIn, newTerminalRequest, selectionAfter } from "./logic";
import { TerminalRenamePortContext } from "./rename-port";
import { RenameTerminalDialog } from "./RenameTerminalDialog";
import {
  registerShownTerminal,
  registerTerminalActions,
  shownTerminalTitle,
  titleOfTerminal,
} from "./shown-terminal";
import { TerminalFindBar } from "./TerminalFindBar";
import { TerminalScreen } from "./TerminalScreen";

/** The terminal each "New terminal" target became, so that showing its panel again adds none. */
const created = new Map<string, string>();
const creating = signal(0);
const createdHere = new Set<string>();
/** Terminals created locally that have not yet appeared in a host `terminals.watch` list push. */
const pendingListing = new Set<string>();

/** The terminals this client's panels make: they already show where they were asked for. */
export const ownTerminals = {
  /** One is being made, and may be listed before its id is known. */
  pending: () => creating() > 0,
  has: (terminalId: string) => createdHere.has(terminalId),
};

export function TerminalPanel(props: { ctx: PanelRenderContext }) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const renamePort = TerminalRenamePortContext();
  const workspaceId = props.ctx.workspaceId;
  const serverId = props.ctx.serverId;
  const target = props.ctx.target;
  const targetId = target.kind === "terminal" ? target.terminalId : undefined;

  const may = (method: string) => !isReadOnly(store, workspaceId, method);
  const readOnly = computed(() => !may("terminal.input"));
  const mayCreate = () => may("terminal.create.request");
  const mayRename = () => may("terminal.rename.request");
  const present = computed(() => store.workspaces().some((item) => item.id === workspaceId));
  const terminals = daemon.terminals(workspaceId);

  const list = signal<readonly TerminalSummary[] | null>(null);
  const selected = signal<string | undefined>(undefined);
  const failure = signal("");
  const links = signal<readonly string[]>([]);
  const linksOpen = signal(false);
  const findOpen = signal(false);
  const ctrl = signal(false);
  const renaming = signal<TerminalSummary | null>(null);
  const renamedTitles = signal<Readonly<Record<string, string>>>({});
  const oscTitles = signal<Readonly<Record<string, string>>>({});
  const known = new Set<string>();
  let term: AitTerminalRef | undefined;
  let disposed = false;
  cleanup(() => {
    disposed = true;
  });

  const create = async (profile?: TerminalProfile) => {
    failure.set("");
    creating.update((count) => count + 1);
    try {
      const id = await terminals.create(profile);
      if (disposed) {
        void terminals.kill(id).catch(() => undefined);
        return undefined;
      }
      createdHere.add(id);
      pendingListing.add(id);
      selected.set(id);
      return id;
    } catch (error) {
      const msg = errorMessage(error);
      failure.set(msg);
      notify({
        id: `terminal-create:${serverId}:${workspaceId}`,
        source: "terminal",
        level: "error",
        title: "Could not start terminal",
        body: msg,
        scope: { serverId, workspaceId },
      });
      return undefined;
    } finally {
      creating.update((count) => count - 1);
    }
  };

  let opened = false;
  const open = (ids: readonly string[]) => {
    opened = true;
    const request = targetId === undefined ? undefined : newTerminalRequest(targetId);
    if (!request) {
      // Legacy "main" target opens a shell when the workspace has none, else attaches to the latest.
      if (targetId === "main" && ids.length === 0 && mayCreate()) {
        void create();
        return;
      }
      if (targetId === "main" || targetId === undefined) selected.set(ids[ids.length - 1]);
      // A tab kept from before its terminal ended never takes over another one; a shell we just
      // created may not have arrived in the list push yet.
      else if (ids.includes(targetId) || pendingListing.has(targetId)) selected.set(targetId);
      else {
        createdHere.delete(targetId);
        props.ctx.closeSelf();
      }
      return;
    }
    const slot = `${serverId}|${workspaceId}|${targetId}`;
    const made = created.get(slot);
    if (made !== undefined) {
      if (ids.includes(made) || pendingListing.has(made)) {
        selected.set(made);
        store.replaceWorkspacePanel(
          workspaceId,
          props.ctx.panelId,
          { kind: "terminal", terminalId: made },
          serverId,
        );
      } else {
        created.delete(slot);
        createdHere.delete(made);
        props.ctx.closeSelf();
      }
      return;
    }
    if (!mayCreate()) {
      return;
    }
    const profile = store.terminalProfiles(serverId).find((one) => one.id === request.profileId);
    void create(profile).then((id) => {
      if (id !== undefined) {
        created.set(slot, id);
        store.replaceWorkspacePanel(
          workspaceId,
          props.ctx.panelId,
          { kind: "terminal", terminalId: id },
          serverId,
        );
      }
    });
  };

  const onList = (next: readonly TerminalSummary[]) => {
    const previous = untracked(() => list())?.map((one) => one.id) ?? [];
    const ids = next.map((one) => one.id);
    for (const id of ids) {
      known.add(id);
      pendingListing.delete(id);
    }
    list.set(next);
    // Drop local optimistic overrides once the Host broadcasts the matching title or removes the terminal.
    const overrides = untracked(() => renamedTitles());
    if (Object.keys(overrides).length > 0) {
      const nextOverrides: Record<string, string> = {};
      for (const one of next) {
        const kept = overrides[one.id];
        if (kept && one.title !== kept) nextOverrides[one.id] = kept;
      }
      if (Object.keys(nextOverrides).length !== Object.keys(overrides).length) {
        renamedTitles.set(nextOverrides);
      }
    }
    if (!opened) untracked(() => open(ids));
    else {
      const current = untracked(() => selected());
      const ended = current !== undefined && known.has(current) && !ids.includes(current);
      // Every tab is one terminal: it closes with it, and takes no other when it has none yet
      // (its own is still being created, or failed to start).
      if (targetId === "main" || targetId === undefined) {
        selected.set(selectionAfter(current, previous, ids, known));
      } else if (ended) {
        createdHere.delete(current);
        props.ctx.closeSelf();
      }
    }
  };

  effect(() => {
    if (!present()) return;
    return untracked(() =>
      terminals.watch(onList, (message) => {
        failure.set(message);
        notify({
          id: `terminal-watch:${serverId}:${workspaceId}`,
          source: "terminal",
          level: "error",
          title: "Terminal connection failed",
          body: message,
          scope: { serverId, workspaceId },
        });
      }),
    );
  });

  const label = (one: TerminalSummary) =>
    titleOfTerminal(one, renamedTitles()[one.id], oscTitles()[one.id]);

  const submitRename = async (nextTitle: string) => {
    const targetTerm = renaming();
    if (!targetTerm || !renamePort) {
      throw new Error("Renaming terminals is unavailable on this host.");
    }
    await renamePort.rename(serverId, targetTerm.id, nextTitle);
    renamedTitles.update((prev) => ({ ...prev, [targetTerm.id]: nextTitle }));
  };

  const openLinksDialog = async () => {
    links.set(linksIn((await term?.text()) ?? ""));
    linksOpen.set(true);
  };

  const paste = async () => {
    const text = await Clipboard.readText();
    if (text) term?.paste(text);
    term?.focus();
  };

  const clearTerminal = () => {
    term?.clear();
    term?.focus();
  };

  const renameCurrent = () => {
    const current = (list() ?? []).find((one) => one.id === selected());
    if (current) renaming.set(current);
  };

  cleanup(
    registerShownTerminal({ serverId, workspaceId, targetId }, () => {
      const one = list()?.find((item) => item.id === selected());
      return one ? { id: one.id, title: label(one) } : undefined;
    }),
  );

  cleanup(
    registerTerminalActions(
      { serverId, workspaceId, targetId },
      {
        openFind: () => findOpen.set(true),
        paste,
        openLinks: openLinksDialog,
        clear: clearTerminal,
        readOnly,
      },
    ),
  );

  const toggleCtrl = () => {
    ctrl.update((armed) => !armed);
    term?.setCtrl(ctrl());
    term?.focus();
  };

  const findInTerminal = async (query: string, backwards: boolean): Promise<number> => {
    if (!term) return 0;
    try {
      return await term.find(query, backwards);
    } catch {
      return 0;
    }
  };

  const touch = () =>
    platform.os === "ios" ||
    platform.os === "android" ||
    horizontalSizeClass() === "compact";

  return (
    <View class="min-h-0 flex-1 flex-col bg-background">
      <If when={failure()}>
        {() => {
          const err = () => formatPanelError(failure());
          return (
            <View
              tooltip={err().detail ? tooltipBubble(err().detail!) : undefined}
              class="flex-row items-center gap-1.5 px-3 py-1"
            >
              <If when={err().isConnectionIssue}>
                <Spinner diameter={10} tint={token("muted-foreground")} />
              </If>
              <Text
                class={`min-w-0 flex-1 truncate text-xs ${
                  err().isConnectionIssue ? "text-muted-foreground" : "text-destructive"
                }`}
              >
                {err().summary}
              </Text>
            </View>
          );
        }}
      </If>

      <View class="relative min-h-0 flex-1 flex-col">
        <If when={list() != null && !selected()}>
          <Text class="p-4 text-sm text-muted-foreground">No terminals</Text>
        </If>

        <Each of={selected() ? [selected() as string] : []} key={(id) => id}>
          {(id) => (
            <ContextMenu>
              <ContextMenuTrigger
                role="region"
                accessible={false}
                focusable={false}
                class="min-h-0 flex-1 flex-col"
              >
                <TerminalScreen
                  terminals={terminals}
                  terminalId={id()}
                  serverId={serverId}
                  workspaceId={workspaceId}
                  readOnly={readOnly()}
                  onReady={(api) => (term = api)}
                  onGone={(api) => {
                    if (term === api) term = undefined;
                  }}
                  onCtrlUsed={() => ctrl.set(false)}
                  onTitleChange={(nextTitle) => {
                    const trimmed = nextTitle.trim();
                    if (!trimmed) return;
                    oscTitles.update((prev) =>
                      prev[id()] === trimmed ? prev : { ...prev, [id()]: trimmed },
                    );
                  }}
                />
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem icon={SearchIcon} onSelect={() => findOpen.set(true)}>
                  Find
                </ContextMenuItem>
                <If when={!readOnly()}>
                  <ContextMenuItem icon={CopyIcon} onSelect={() => void paste()}>
                    Paste
                  </ContextMenuItem>
                </If>
                <ContextMenuItem icon={ExternalLinkIcon} onSelect={() => void openLinksDialog()}>
                  Links
                </ContextMenuItem>
                <If when={renamePort != null && mayRename()}>
                  <ContextMenuSeparator />
                  <ContextMenuItem icon={PencilIcon} onSelect={renameCurrent}>
                    Rename terminal
                  </ContextMenuItem>
                </If>
                <If when={!readOnly()}>
                  <ContextMenuSeparator />
                  <ContextMenuItem icon={Trash2Icon} onSelect={clearTerminal}>
                    Clear
                  </ContextMenuItem>
                </If>
              </ContextMenuContent>
            </ContextMenu>
          )}
        </Each>

        <TerminalFindBar
          open={findOpen() && selected() != null}
          onFind={findInTerminal}
          onClose={() => {
            findOpen.set(false);
            term?.focus();
          }}
        />
      </View>

      <If when={readOnly()}>
        <View class="px-3 py-1">
          <Text class="text-xs text-muted-foreground">Read-only</Text>
        </View>
      </If>

      <If when={touch() && !readOnly() && selected() != null}>
        <KeyBar
          ctrl={ctrl()}
          onToggleCtrl={toggleCtrl}
          onSendKey={(key) => {
            term?.sendKey(key);
            ctrl.set(false);
            term?.setCtrl(false);
            term?.focus();
          }}
        />
      </If>

      <Dialog open={linksOpen()} onOpenChange={(isOpen) => linksOpen.set(isOpen)}>
        <DialogContent width={420}>
          <DialogHeader>
            <DialogTitle>Terminal links</DialogTitle>
          </DialogHeader>
          <View class="gap-1.5">
            <If
              when={links().length > 0}
              else={<Text class="text-xs text-muted-foreground">No links found.</Text>}
            >
              <Each of={links()} key={(link) => link}>
                {(link) => (
                  <Button size="sm" variant="ghost" onPress={() => void openUrl(link()).catch(() => {})}>
                    {link()}
                  </Button>
                )}
              </Each>
            </If>
          </View>
          <DialogFooter>
            <Button variant="ghost" onPress={() => linksOpen.set(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RenameTerminalDialog
        open={renaming() != null}
        initialTitle={renaming() ? label(renaming()!) : ""}
        onOpenChange={(isOpen) => {
          if (!isOpen) renaming.set(null);
        }}
        onSubmit={submitRename}
      />
    </View>
  );
}

export const terminalPanelRegistration: PanelRegistration<"terminal"> = {
  kind: "terminal",
  allowedZones: ["center", "right", "bottom"],
  closable: true,
  compactSheet: { openAsTab: true },
  title: (ctx) => {
    if (ctx.target.kind !== "terminal") return "Terminal";
    return (
      shownTerminalTitle({
        serverId: ctx.serverId,
        workspaceId: ctx.workspaceId,
        targetId: ctx.target.terminalId,
      }) ?? "Terminal"
    );
  },
  render: (ctx) => <TerminalPanel ctx={ctx} />,
};
