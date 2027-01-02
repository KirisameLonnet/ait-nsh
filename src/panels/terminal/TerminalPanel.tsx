// The terminals of a workspace: one tab per live terminal of the Host, which the list
// subscription keeps in step. Closing a tab ends its process, after a confirmation.

import type { AitTerminalRef } from "ait-heavy-render";
import {
  cleanup,
  Clipboard,
  computed,
  effect,
  horizontalSizeClass,
  openUrl,
  platform,
  Scroll,
  signal,
  Text,
  untracked,
  View,
} from "nsh";
import { AlertDialog } from "nsh/base";

import {
  AitStoreContext,
  DaemonClientContext,
  type PanelRegistration,
  type PanelRenderContext,
  type TerminalProfile,
  type TerminalSummary,
} from "@/contracts";
import { errorMessage, isReadOnly } from "@/panels/files";
import {
  Button,
  CloseIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  IconButton,
  PencilIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/ui";

import { KeyBar } from "./KeyBar";
import { linksIn, newTerminalRequest, selectionAfter } from "./logic";
import { TerminalRenamePortContext } from "./rename-port";
import { RenameTerminalDialog } from "./RenameTerminalDialog";
import { registerShownTerminal, titleOfTerminal } from "./shown-terminal";
import { TerminalScreen } from "./TerminalScreen";

/** The terminal each "New terminal" target became, so that showing its panel again adds none. */
const created = new Map<string, string>();
const creating = signal(0);
const createdHere = new Set<string>();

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
  const target = props.ctx.target;
  const targetId = target.kind === "terminal" ? target.terminalId : undefined;

  const may = (method: string) => !isReadOnly(store, workspaceId, method);
  const readOnly = computed(() => !may("terminal.input"));
  const mayCreate = () => may("terminal.create.request");
  const mayClose = () => may("terminal.kill.request");
  const mayRename = () => may("terminal.rename.request");
  const present = computed(() => store.workspaces().some((item) => item.id === workspaceId));
  const terminals = daemon.terminals(workspaceId);

  const list = signal<readonly TerminalSummary[] | null>(null);
  const selected = signal<string | undefined>(undefined);
  const failure = signal("");
  const links = signal<readonly string[]>([]);
  const ctrl = signal(false);
  const renaming = signal<TerminalSummary | null>(null);
  const renamedTitles = signal<Readonly<Record<string, string>>>({});
  const known = new Set<string>();
  let term: AitTerminalRef | undefined;

  const create = async (profile?: TerminalProfile) => {
    failure.set("");
    creating.update((count) => count + 1);
    try {
      const id = await terminals.create(profile);
      createdHere.add(id);
      selected.set(id);
      return id;
    } catch (error) {
      failure.set(errorMessage(error));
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
      // The dock's own "main" target opens a shell when the workspace has none.
      if (targetId === "main" && ids.length === 0 && mayCreate()) {
        void create();
        return;
      }
      selected.set(targetId !== undefined && ids.includes(targetId) ? targetId : ids[ids.length - 1]);
      return;
    }
    const slot = `${workspaceId}|${targetId}`;
    const made = created.get(slot);
    if (made !== undefined || !mayCreate()) {
      selected.set(made !== undefined && ids.includes(made) ? made : ids[ids.length - 1]);
      return;
    }
    const profile = store.terminalProfiles(props.ctx.serverId).find((one) => one.id === request.profileId);
    void create(profile).then((id) => {
      if (id !== undefined) created.set(slot, id);
    });
  };

  const onList = (next: readonly TerminalSummary[]) => {
    const previous = untracked(() => list())?.map((one) => one.id) ?? [];
    const ids = next.map((one) => one.id);
    ids.forEach((id) => known.add(id));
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
    else selected.set(selectionAfter(untracked(() => selected()), previous, ids, known));
  };

  effect(() => {
    if (!present()) return;
    return untracked(() => terminals.watch(onList, (message) => failure.set(message)));
  });

  const label = (one: TerminalSummary) => titleOfTerminal(one, renamedTitles()[one.id]);

  cleanup(
    registerShownTerminal({ serverId: props.ctx.serverId, workspaceId, targetId }, () => {
      const one = list()?.find((item) => item.id === selected());
      return one ? { id: one.id, title: label(one) } : undefined;
    }),
  );

  const submitRename = async (nextTitle: string) => {
    const targetTerm = renaming();
    if (!targetTerm || !renamePort) {
      throw new Error("Renaming terminals is unavailable on this host.");
    }
    await renamePort.rename(props.ctx.serverId, targetTerm.id, nextTitle);
    renamedTitles.update((prev) => ({ ...prev, [targetTerm.id]: nextTitle }));
  };

  const close = async (one: TerminalSummary) => {
    const answer = await AlertDialog.show({
      title: "Close terminal?",
      description: "Any running process in this terminal will be stopped immediately.",
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "close", label: "Close", role: "destructive" },
      ],
    });
    if (answer.action !== "close") return;
    try {
      await terminals.kill(one.id);
    } catch (error) {
      failure.set(errorMessage(error));
    }
  };

  const showLinks = async () => {
    links.set(linksIn((await term?.text()) ?? ""));
  };

  const paste = async () => {
    const text = await Clipboard.readText();
    if (text) term?.paste(text);
    term?.focus();
  };

  const toggleCtrl = () => {
    ctrl.update((armed) => !armed);
    term?.setCtrl(ctrl());
    term?.focus();
  };

  const touch = () =>
    platform.os === "ios" ||
    platform.os === "android" ||
    horizontalSizeClass() === "compact";

  return (
    <View class="min-h-0 flex-1 flex-col bg-background">
      <View class="min-h-10 flex-row items-center gap-2 px-2.5 py-1.5">
        <Scroll horizontal scrollbar={false} fadingEdgeLength={{ start: 10, end: 18 }} class="min-w-0 flex-1" contentClass="flex-row items-center gap-1">
          <Each of={list() ?? []} key={(one) => one.id}>
            {(one) => (
              <ContextMenu>
                <ContextMenuTrigger focusable={false}>
                  <View class="flex-row items-center">
                    <Button
                      size="sm"
                      variant={selected() === one().id ? "secondary" : "ghost"}
                      accessibilityLabel={`Show ${label(one())}`}
                      onPress={() => {
                        selected.set(one().id);
                        term?.focus();
                      }}
                    >
                      {label(one())}
                    </Button>
                    <If when={mayClose()}>
                      <IconButton
                        size="sm"
                        icon={CloseIcon}
                        accessibilityLabel={`Close ${label(one())}`}
                        onPress={() => void close(one())}
                      />
                    </If>
                  </View>
                </ContextMenuTrigger>
                <If when={mayClose() || mayRename()}>
                  <ContextMenuContent>
                    <If when={renamePort != null && mayRename()}>
                      <ContextMenuItem icon={PencilIcon} onSelect={() => renaming.set(one())}>
                        Rename terminal
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                    </If>
                    <If when={mayClose()}>
                      <ContextMenuItem icon={CloseIcon} onSelect={() => void close(one())}>
                        Close
                      </ContextMenuItem>
                    </If>
                  </ContextMenuContent>
                </If>
              </ContextMenu>
            )}
          </Each>
          <If when={mayCreate()}>
            <Button size="sm" variant="ghost" accessibilityLabel="New terminal" onPress={() => void create()}>
              +
            </Button>
          </If>
        </Scroll>
        <If when={readOnly()}>
          <Text class="text-xs text-muted-foreground">Read-only</Text>
        </If>
        <If when={selected()}>
          <Popover onOpenChange={(isOpen) => isOpen && void showLinks()}>
            <PopoverTrigger variant="ghost" size="sm" accessibilityLabel="Terminal links">
              Links
            </PopoverTrigger>
            <PopoverContent width={360} align="end">
              <If when={links().length > 0} else={<Text class="text-xs text-muted-foreground">No links</Text>}>
                <Each of={links()} key={(link) => link}>
                  {(link) => (
                    <Button size="sm" variant="ghost" onPress={() => void openUrl(link()).catch(() => {})}>
                      {link()}
                    </Button>
                  )}
                </Each>
              </If>
            </PopoverContent>
          </Popover>
          <If when={mayRename()}>
            <If when={renamePort != null}>
              <Button
                size="sm"
                variant="ghost"
                accessibilityLabel="Rename terminal"
                onPress={() => {
                  const current = (list() ?? []).find((one) => one.id === selected());
                  if (current) renaming.set(current);
                }}
              >
                Rename
              </Button>
            </If>
            <Button size="sm" variant="ghost" onPress={() => void paste()}>
              Paste
            </Button>
          </If>
        </If>
      </View>

      <If when={failure()}>
        <Text class="px-3 py-1 text-xs text-destructive">{failure()}</Text>
      </If>

      <If when={list() != null && !selected()}>
        <Text class="p-4 text-sm text-muted-foreground">No terminals</Text>
      </If>
      <Each of={selected() ? [selected() as string] : []} key={(id) => id}>
        {(id) => (
          <TerminalScreen
            terminals={terminals}
            terminalId={id()}
            readOnly={readOnly()}
            onReady={(api) => (term = api)}
            onGone={(api) => {
              if (term === api) term = undefined;
            }}
            onCtrlUsed={() => ctrl.set(false)}
          />
        )}
      </Each>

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
  allowedZones: ["bottom", "center", "right"],
  closable: true,
  compactSheet: { openAsTab: true },
  title: () => "Terminal",
  render: (ctx) => <TerminalPanel ctx={ctx} />,
};
