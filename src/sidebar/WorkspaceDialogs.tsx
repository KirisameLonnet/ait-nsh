// Modal flows opened from rows and the sidebar header. `SidebarDialogs` is mounted once by the shell,
// outside the drawer, so a dialog survives the drawer (or the sidebar column) going away.

import { batch, computed, effect, linkedSignal, resource, Scroll, signal, Text, token, untracked, View } from "nsh";
import { FileDialog, isAvailable as desktopAvailable } from "nsh/desktop";

import { AitStoreContext, DaemonClientContext, type ImportableSession, type WorkspaceLabel } from "@/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  IconButton,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Spinner,
  toast,
} from "@/ui";

import { IconX } from "./icons";
import { ImportSessionPreview } from "./ImportSessionPreview";
import { SUPER_WORKSPACE_MAX_PROJECTS } from "./isolation";
import { archiveWarning, relativeTime } from "./model";
import { CreateDirectoryForm, GithubCloneForm } from "./NewProjectModes";
import { ChoiceRow, NewWorkspaceFlow, RecoveryDialog } from "./NewWorkspaceFlow";
import { useProjectCreatePort } from "./project-create-port";
import {
  archiveTarget,
  archiveWithUndo,
  copyText,
  createLabel,
  deleteLabel,
  effectiveLabels,
  importSessionTarget,
  LABEL_COLOR_TOKENS,
  labelManagerOpen,
  labelManagerServerId,
  membersTarget,
  newProjectOpen,
  removeProjectTarget,
  renameTarget,
  setArchiveTarget,
  setImportSessionTarget,
  setLabelManagerOpen,
  setMembersTarget,
  setNewProjectOpen,
  setRemoveProjectTarget,
  setRenameTarget,
  setShareTarget,
  shareTarget,
  updateLabel,
} from "./state";
import { labelDotClass } from "./WorkspaceRow";

export function SidebarDialogs() {
  return (
    <>
      <RenameDialog />
      <ArchiveDialog />
      <LabelManagerDialog />
      <NewProjectDialog />
      <RemoveProjectDialog />
      <MembersDialog />
      <ImportSessionDialog />
      <ShareWorkspaceDialog />
      <NewWorkspaceFlow />
      <RecoveryDialog />
    </>
  );
}

function RenameDialog() {
  const store = AitStoreContext();
  const draft = linkedSignal(() => renameTarget()?.title ?? "");

  const submit = () => {
    const target = renameTarget();
    const title = draft().trim();
    if (target && title) store.renameWorkspace(target.id, title, target.serverId);
    setRenameTarget(null);
  };

  return (
    <Dialog
      open={renameTarget() != null}
      onOpenChange={(open) => {
        if (!open) setRenameTarget(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename workspace</DialogTitle>
        </DialogHeader>
        <Input
          autoFocus
          testID="rename-workspace"
          maxLength={200}
          accessibilityLabel="Workspace name"
          value={draft()}
          onValueChange={(value) => draft.set(value)}
          onSubmit={submit}
        />
        <DialogFooter>
          <Button variant="ghost" onPress={() => setRenameTarget(null)}>
            Cancel
          </Button>
          <Button disabled={!draft().trim()} onPress={submit}>
            Rename
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ArchiveDialog() {
  const store = AitStoreContext();
  const description = () => {
    const target = archiveTarget();
    const warning = target ? archiveWarning(target) : null;
    if (target && (target.isolation === "super-workspace" || target.isolatedSourceDirectory)) {
      return warning ?? "";
    }
    const base = "It leaves the sidebar and can be restored from Archived workspaces.";
    return warning ? `${warning} ${base}` : base;
  };
  const confirm = () => {
    const target = archiveTarget();
    setArchiveTarget(null);
    if (target) archiveWithUndo(store, target);
  };

  // The platform draws this box: title, message and buttons are all it takes.
  return (
    <AlertDialog
      open={archiveTarget() != null}
      onOpenChange={(open) => {
        if (!open) setArchiveTarget(null);
      }}
      onAction={(id) => {
        if (id === "archive") confirm();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Archive ${archiveTarget()?.title ?? "workspace"}?`}</AlertDialogTitle>
          <AlertDialogDescription>{description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction id="archive" role="destructive">
            Archive
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LabelManagerDialog() {
  const store = AitStoreContext();
  const draft = signal("");
  const editingId = signal<string | null>(null);
  const editingName = signal("");
  const boundServerId = signal<string | undefined>(undefined);

  effect(() => {
    if (!labelManagerOpen()) {
      boundServerId.set(undefined);
      return;
    }
    const explicit = labelManagerServerId();
    untracked(() => {
      batch(() => {
        boundServerId.set(explicit ?? store.activeServerId() ?? store.hosts()[0]?.id ?? undefined);
        draft.set("");
        editingId.set(null);
        editingName.set("");
      });
    });
  });

  const serverId = () => boundServerId();

  const add = () => {
    createLabel(store, draft(), undefined, serverId());
    draft.set("");
  };

  const commitRename = (label: WorkspaceLabel) => {
    const next = editingName().trim();
    if (next && next !== label.name) {
      updateLabel(store, label.id, { name: next }, serverId());
    }
    editingId.set(null);
  };

  const cycleColor = (label: WorkspaceLabel) => {
    const idx = LABEL_COLOR_TOKENS.indexOf(label.colorToken);
    const nextColor = LABEL_COLOR_TOKENS[(idx + 1) % LABEL_COLOR_TOKENS.length] ?? "chart-1";
    updateLabel(store, label.id, { colorToken: nextColor }, serverId());
  };

  return (
    <Dialog open={labelManagerOpen()} onOpenChange={(open) => setLabelManagerOpen(open)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Manage labels</DialogTitle>
          <DialogDescription>Click a color dot to recolor, or a name to rename.</DialogDescription>
        </DialogHeader>
        <View class="gap-1">
          <Each of={effectiveLabels(store, serverId())} key={(label) => label.id}>
            {(label) => (
              <View class="flex-row items-center gap-2 py-1">
                <View
                  role="button"
                  accessibilityLabel={`Change color for ${label().name}`}
                  onPress={() => cycleColor(label())}
                  class="items-center justify-center p-1"
                >
                  <View class={labelDotClass(label().colorToken)} />
                </View>
                <If
                  when={editingId() === label().id}
                  else={
                    <View
                      role="button"
                      onPress={() => {
                        editingId.set(label().id);
                        editingName.set(label().name);
                      }}
                      class="min-w-0 flex-1"
                    >
                      <Text class="truncate text-sm text-foreground">{label().name}</Text>
                    </View>
                  }
                >
                  <View class="flex-1">
                    <Input
                      autoFocus
                      size="sm"
                      accessibilityLabel="Rename label"
                      value={editingName()}
                      onValueChange={(v) => editingName.set(v)}
                      onSubmit={() => commitRename(label())}
                      onBlur={() => commitRename(label())}
                    />
                  </View>
                </If>
                <IconButton
                  size="sm"
                  icon={IconX}
                  accessibilityLabel={`Delete label ${label().name}`}
                  onPress={() => deleteLabel(store, label().id, serverId())}
                />
              </View>
            )}
          </Each>
          <If when={effectiveLabels(store, serverId()).length === 0}>
            <Text class="text-sm text-muted-foreground">No labels yet.</Text>
          </If>
        </View>
        <View class="flex-row items-center gap-2">
          <View class="flex-1">
            <Input
              placeholder="New label"
              accessibilityLabel="New label name"
              value={draft()}
              onValueChange={(value) => draft.set(value)}
              onSubmit={add}
            />
          </View>
          <Button variant="secondary" disabled={!draft().trim()} onPress={add}>
            Add
          </Button>
        </View>
      </DialogContent>
    </Dialog>
  );
}

function NewProjectDialog() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const createPort = useProjectCreatePort();
  const hostId = signal<string | null>(null);
  const mode = signal<"existing" | "github" | "directory">("existing");
  const rootPath = signal("");
  const projectName = signal("");
  const submitting = signal(false);
  const error = signal<string | null>(null);

  effect(() => {
    if (!newProjectOpen()) return;
    batch(() => {
      hostId.set(store.activeServerId() ?? store.hosts()[0]?.id ?? null);
      mode.set("existing");
      rootPath.set("");
      projectName.set("");
      submitting.set(false);
      error.set(null);
    });
  });

  const selectedHost = computed(() => store.hosts().find((h) => h.id === hostId()) ?? null);
  const portHost = computed(() => {
    const id = hostId();
    return createPort && id ? createPort.host(id) : null;
  });

  const browseFolder = async () => {
    if (!desktopAvailable || !selectedHost()?.isLocal) return;
    try {
      const picked = await FileDialog.openFolder({ title: "Select project folder" });
      if (picked) rootPath.set(picked);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const submit = async () => {
    const srvId = hostId();
    const path = rootPath().trim();
    if (!srvId || !path || submitting()) return;
    batch(() => {
      submitting.set(true);
      error.set(null);
    });
    try {
      const client = srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;
      const created = await client.addProject(path, {
        name: projectName().trim() || undefined,
      });
      store.upsertProject(created);
      setNewProjectOpen(false);
      toast.success(`Added project ${created.name}`);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submitting.set(false);
    }
  };

  return (
    <Dialog open={newProjectOpen()} onOpenChange={(open) => setNewProjectOpen(open)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>Register a directory on a Host as an Ait project.</DialogDescription>
        </DialogHeader>
        <View class="gap-3">
          <If when={store.hosts().length > 1}>
            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">Host</Text>
              <Each of={store.hosts()} key={(h) => h.id}>
                {(host) => (
                  <ChoiceRow
                    title={host().name}
                    selected={hostId() === host().id}
                    onPress={() => hostId.set(host().id)}
                  />
                )}
              </Each>
            </View>
          </If>

          <If when={portHost() && (portHost()!.supportsGithubClone || portHost()!.supportsCreateDirectory) ? portHost() : null}>
            {(caps) => (
              <SegmentedControl
                value={mode()}
                onValueChange={(value) => {
                  if (value === "existing" || value === "github" || value === "directory") {
                    mode.set(value);
                  }
                }}
              >
                <SegmentedControlItem value="existing">Existing</SegmentedControlItem>
                <If when={caps().supportsGithubClone}>
                  <SegmentedControlItem value="github">GitHub</SegmentedControlItem>
                </If>
                <If when={caps().supportsCreateDirectory}>
                  <SegmentedControlItem value="directory">New folder</SegmentedControlItem>
                </If>
              </SegmentedControl>
            )}
          </If>

          <If when={mode() === "existing"}>
            <View class="gap-3">
              <View class="gap-1.5">
                <Text class="text-xs text-muted-foreground">Directory path</Text>
                <View class="flex-row items-center gap-2">
                  <View class="flex-1">
                    <Input
                      autoFocus
                      placeholder="/path/to/repository"
                      accessibilityLabel="Project directory path"
                      value={rootPath()}
                      onValueChange={(v) => rootPath.set(v)}
                      onSubmit={() => void submit()}
                    />
                  </View>
                  <If when={desktopAvailable && selectedHost()?.isLocal}>
                    <Button size="sm" variant="outline" onPress={() => void browseFolder()}>
                      Browse…
                    </Button>
                  </If>
                </View>
              </View>

              <View class="gap-1.5">
                <Text class="text-xs text-muted-foreground">Name (optional)</Text>
                <Input
                  placeholder="Derived from folder name"
                  accessibilityLabel="Project name"
                  value={projectName()}
                  onValueChange={(v) => projectName.set(v)}
                  onSubmit={() => void submit()}
                />
              </View>

              <If when={error()}>
                {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
              </If>
            </View>
          </If>

          <If when={mode() === "github" && createPort && hostId() ? createPort : null}>
            {(port) => (
              <GithubCloneForm
                serverId={hostId()!}
                isLocal={selectedHost()?.isLocal === true}
                port={port()}
                onCancel={() => setNewProjectOpen(false)}
                onCreated={(created, path) => {
                  setNewProjectOpen(false);
                  toast.success(`Added project ${created?.name ?? path}`);
                }}
              />
            )}
          </If>

          <If when={mode() === "directory" && createPort && hostId() ? createPort : null}>
            {(port) => (
              <CreateDirectoryForm
                serverId={hostId()!}
                isLocal={selectedHost()?.isLocal === true}
                port={port()}
                onCancel={() => setNewProjectOpen(false)}
                onCreated={(created, path) => {
                  setNewProjectOpen(false);
                  toast.success(`Created project ${created?.name ?? path}`);
                }}
              />
            )}
          </If>
        </View>
        <If when={mode() === "existing"}>
          <DialogFooter>
            <Button variant="ghost" onPress={() => setNewProjectOpen(false)}>
              Cancel
            </Button>
            <Button pending={submitting()} disabled={!rootPath().trim() || !hostId()} onPress={() => void submit()}>
              Add project
            </Button>
          </DialogFooter>
        </If>
      </DialogContent>
    </Dialog>
  );
}

function RemoveProjectDialog() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const confirm = () => {
    const project = removeProjectTarget();
    setRemoveProjectTarget(null);
    if (!project) return;
    daemon
      .removeProject(project.serverId, project.id)
      .then(() => store.dropProject(project.serverId, project.id))
      .catch((error: unknown) => {
        toast.error("Could not remove the project", {
          description: error instanceof Error ? error.message : String(error),
        });
      });
  };

  return (
    <AlertDialog
      open={removeProjectTarget() != null}
      onOpenChange={(open) => {
        if (!open) setRemoveProjectTarget(null);
      }}
      onAction={(id) => {
        if (id === "remove") confirm();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove project?</AlertDialogTitle>
          <AlertDialogDescription>
            {`Remove "${removeProjectTarget()?.name ?? ""}" from the sidebar? Files on disk will not be changed.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction id="remove" role="destructive">
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The projects a super workspace spans, each with its own worktree in the workspace directory. */
function MembersDialog() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  // The live row: the Host's update changes the list under the open dialog.
  const workspace = computed(() => {
    const target = membersTarget();
    return target ? (store.workspaceById(target.id, target.serverId) ?? target) : undefined;
  });
  const members = () => workspace()?.members ?? [];
  const pending = signal(false);
  const error = signal<string | null>(null);
  /** The member asked to be removed: its worktree and uncommitted changes go with it. */
  const removing = signal<string | null>(null);

  effect(() => {
    if (!membersTarget()) return;
    batch(() => {
      pending.set(false);
      error.set(null);
      removing.set(null);
    });
  });

  const canEdit = () =>
    workspace()?.viewerOnly !== true &&
    store.hostSnapshot(workspace()?.serverId ?? "")?.features.workspaceSuperMembers === true;
  const projectName = (projectId: string, fallback: string) =>
    store.projects(workspace()?.serverId).find((p) => p.id === projectId)?.name ?? fallback;
  const candidates = () => {
    const joined = new Set(members().map((member) => member.projectId));
    return store
      .projects(workspace()?.serverId ?? "")
      .filter((p) => p.git && !p.superGroup && !joined.has(p.id));
  };

  const edit = async (kind: "add" | "remove", projectId: string) => {
    const target = workspace();
    if (!target || pending()) return;
    batch(() => {
      pending.set(true);
      error.set(null);
      removing.set(null);
    });
    try {
      await daemon.forServer(target.serverId).editSuperMember(target.id, kind, projectId);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.set(false);
    }
  };

  return (
    <Dialog
      open={membersTarget() != null}
      onOpenChange={(open) => {
        if (!open) setMembersTarget(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Projects</DialogTitle>
        </DialogHeader>
        <View class="gap-1">
          <Each of={members()} key={(member) => member.projectId}>
            {(member) => (
              <View class="flex-row items-center gap-3 py-1.5">
                <View class="min-w-0 flex-1">
                  <Text class="truncate text-sm text-foreground">
                    {projectName(member().projectId, member().name)}
                  </Text>
                  <Text class="truncate text-xs text-muted-foreground">
                    {removing() === member().projectId
                      ? "Uncommitted changes will be lost. The branch stays."
                      : `${member().name} · ${member().branch}`}
                  </Text>
                </View>
                <If when={canEdit()}>
                  <If
                    when={removing() === member().projectId}
                    else={
                      <IconButton
                        size="sm"
                        icon={IconX}
                        disabled={pending() || members().length === 1}
                        accessibilityLabel={`Remove ${projectName(member().projectId, member().name)}`}
                        onPress={() => removing.set(member().projectId)}
                      />
                    }
                  >
                    <Button
                      size="sm"
                      variant="destructive"
                      onPress={() => void edit("remove", member().projectId)}
                    >
                      Remove
                    </Button>
                  </If>
                </If>
              </View>
            )}
          </Each>
        </View>
        <If when={canEdit() && candidates().length > 0 && members().length < SUPER_WORKSPACE_MAX_PROJECTS}>
          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">Add project</Text>
            <Each of={candidates()} key={(p) => p.id}>
              {(project) => (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={pending()}
                  onPress={() => void edit("add", project().id)}
                >
                  {`Add ${project().name}`}
                </Button>
              )}
            </Each>
          </View>
        </If>
        <If when={workspace() && !canEdit()}>
          <Text class="text-xs text-muted-foreground">This host cannot change the projects.</Text>
        </If>
        <If when={error()}>
          {(message) => <Text class="text-xs text-destructive">{message()}</Text>}
        </If>
        <DialogFooter>
          <Button variant="ghost" onPress={() => setMembersTarget(null)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportSessionDialog() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const query = signal("");
  const importingId = signal<string | null>(null);
  const previewing = signal<ImportableSession | null>(null);
  const error = signal<string | null>(null);
  const pinned = signal<{
    readonly serverId: string;
    readonly workspaceId: string | undefined;
    readonly cwd: string | undefined;
  } | null>(null);

  effect(() => {
    const target = importSessionTarget();
    if (!target) {
      pinned.set(null);
      return;
    }
    untracked(() => {
      const targetWs = target.workspaceId
        ? store.workspaceById(target.workspaceId, target.serverId)
        : undefined;
      const srvId =
        target.serverId ??
        targetWs?.serverId ??
        store.activeServerId() ??
        store.hosts()[0]?.id ??
        "";
      const activeWs = store.activeWorkspace();
      const sameHostActive = activeWs && activeWs.serverId === srvId ? activeWs : undefined;
      const wsId =
        target.workspaceId ??
        (target.serverId == null ? sameHostActive?.id : undefined);
      const resolvedWs = wsId ? store.workspaceById(wsId, srvId) : undefined;
      batch(() => {
        pinned.set({
          serverId: srvId,
          workspaceId: wsId,
          cwd:
            target.cwd ??
            resolvedWs?.path ??
            (target.serverId == null ? sameHostActive?.path : undefined),
        });
        query.set("");
        previewing.set(null);
        error.set(null);
      });
    });
  });

  const serverId = computed(() => pinned()?.serverId ?? "");
  const cwd = computed(() => pinned()?.cwd);

  const sessions = resource(
    () => (pinned() != null ? `${serverId()}|${cwd() ?? ""}|${query()}` : null),
    async () => {
      const bound = pinned();
      const srvId = bound?.serverId ?? "";
      const client = srvId ? daemon.forServer(srvId) : daemon;
      return client.listImportableSessions({
        cwd: bound?.cwd,
        query: query().trim() || undefined,
        limit: 30,
      });
    },
  );

  const handleImport = async (entry: ImportableSession) => {
    if (importingId()) return;
    const bound = pinned();
    const srvId = bound?.serverId ?? "";
    const wsId = bound?.workspaceId;
    batch(() => {
      importingId.set(entry.providerHandleId);
      error.set(null);
    });
    try {
      const client = srvId ? daemon.forServer(srvId) : daemon;
      const agent = await client.importSession({
        providerId: entry.providerId,
        providerHandleId: entry.providerHandleId,
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        workspaceId: wsId,
      });
      store.upsertAgent(agent);
      previewing.set(null);
      setImportSessionTarget(null);
      // From History with no workspace selected there is no tab bar yet to open it in.
      if (!store.activeWorkspaceId() && agent.workspaceId) {
        store.selectWorkspace(agent.serverId, agent.workspaceId);
      }
      store.openWorkspaceTarget(
        { kind: "agent", agentId: agent.id },
        "center",
        agent.workspaceId ? { serverId: agent.serverId, workspaceId: agent.workspaceId } : undefined,
      );
      toast.success(`Imported ${agent.title}`);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      importingId.set(null);
    }
  };

  return (
    <Dialog
      open={importSessionTarget() != null}
      onOpenChange={(open) => {
        if (!open) {
          previewing.set(null);
          setImportSessionTarget(null);
        }
      }}
    >
      <DialogContent width={560}>
        <DialogHeader>
          <DialogTitle>{previewing() ? "Session preview" : "Import external session"}</DialogTitle>
          <DialogDescription>
            {previewing()
              ? "Review the read-only history before importing into this workspace."
              : "Bring an existing Claude Code or Codex session into this workspace."}
          </DialogDescription>
        </DialogHeader>
        <If
          when={previewing()}
          else={
            <View class="gap-3">
              <Input
                autoFocus
                size="sm"
                placeholder="Filter sessions…"
                accessibilityLabel="Filter external sessions"
                value={query()}
                onValueChange={(v) => query.set(v)}
              />
              <If when={error()}>
                {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
              </If>
              <Scroll class="max-h-[340px]">
                <If
                  when={!sessions.loading()}
                  else={
                    <View class="items-center py-6">
                      <Spinner size="sm" tint={token("muted-foreground")} />
                    </View>
                  }
                >
                  <If
                    when={(sessions()?.entries.length ?? 0) > 0}
                    else={
                      <Text class="py-6 text-center text-xs text-muted-foreground">
                        No importable sessions found.
                      </Text>
                    }
                  >
                    <View class="gap-1.5">
                      <Each of={sessions()?.entries ?? []} key={(s) => `${s.providerId}:${s.providerHandleId}`}>
                        {(entry) => (
                          <View class="flex-row items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
                            <View
                              role="button"
                              accessibilityLabel={`Preview ${entry().title}`}
                              onPress={() => previewing.set(entry())}
                              class="min-w-0 flex-1 gap-0.5"
                            >
                              <View class="flex-row items-center gap-2">
                                <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                                  {entry().title}
                                </Text>
                                <Badge size="sm" variant="outline">
                                  {entry().providerLabel ?? entry().providerId}
                                </Badge>
                              </View>
                              <If when={entry().lastPrompt}>
                                {(prompt) => (
                                  <Text class="truncate text-xs text-muted-foreground">{prompt()}</Text>
                                )}
                              </If>
                              <Text class="text-[11px] text-muted-foreground">
                                {[
                                  entry().messageCount != null ? `${entry().messageCount} msgs` : null,
                                  relativeTime(entry().updatedAt, Date.now()),
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="ghost"
                                accessibilityLabel={`Preview session ${entry().title}`}
                                onPress={() => previewing.set(entry())}
                              >
                                Preview
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                pending={importingId() === entry().providerHandleId}
                                disabled={importingId() != null}
                                onPress={() => void handleImport(entry())}
                              >
                                Import
                              </Button>
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </If>
              </Scroll>
            </View>
          }
        >
          {(selected) => (
            <View class="gap-2">
              <If when={error()}>
                {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
              </If>
              <ImportSessionPreview
                serverId={serverId()}
                session={selected()}
                importing={importingId() === selected().providerHandleId}
                onBack={() => {
                  error.set(null);
                  previewing.set(null);
                }}
                onConfirmImport={() => void handleImport(selected())}
              />
            </View>
          )}
        </If>
      </DialogContent>
    </Dialog>
  );
}

function ShareWorkspaceDialog() {
  const store = AitStoreContext();
  const ws = () => shareTarget();
  const host = computed(() => store.hosts().find((h) => h.id === ws()?.serverId) ?? null);
  const shareRef = computed(() => {
    const current = ws();
    if (!current) return "";
    return `ait://share/${current.serverId}/${current.id}`;
  });

  return (
    <Dialog
      open={ws() != null}
      onOpenChange={(open) => {
        if (!open) setShareTarget(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`Share ${ws()?.title ?? "workspace"}`}</DialogTitle>
          <DialogDescription>
            Share read-only or collaborator access through your Ait Host relay.
          </DialogDescription>
        </DialogHeader>
        <If when={ws()}>
          {(current) => (
            <View class="gap-3">
              <View class="gap-1 rounded-md bg-muted px-3 py-2">
                <Text class="text-xs font-medium text-foreground">{host()?.name ?? current().serverId}</Text>
                <Text class="font-mono text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {shareRef()}
                </Text>
              </View>
              <If when={(host()?.shareGrants?.length ?? 0) > 0}>
                <View class="gap-1">
                  <Text class="text-xs text-muted-foreground">Active grants</Text>
                  <Each of={host()?.shareGrants ?? []} key={(g) => g.shareId}>
                    {(grant) => (
                      <View class="flex-row items-center justify-between py-1">
                        <Text class="text-xs text-foreground">{grant().center}</Text>
                        <Text class="text-xs text-muted-foreground">
                          {`${grant().scope}${grant().readonly ? " · read-only" : ""}`}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>
          )}
        </If>
        <DialogFooter>
          <Button
            variant="ghost"
            onPress={() => {
              const current = ws();
              setShareTarget(null);
              if (current) store.openSettings("sharing", current.serverId);
            }}
          >
            Sharing settings
          </Button>
          <Button
            onPress={() => {
              copyText(shareRef(), "share link");
              setShareTarget(null);
            }}
          >
            Copy link
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
