// Modal flows opened from rows and the sidebar header. `SidebarDialogs` is mounted once by the shell,
// outside the drawer, so a dialog survives the drawer (or the sidebar column) going away.

import { batch, computed, effect, linkedSignal, resource, Scroll, signal, Text, token, untracked, View } from "nsh";
import { FileDialog, isAvailable as desktopAvailable } from "nsh/desktop";

import { AitStoreContext, DaemonClientContext, type ImportableSession, type ProjectDescriptor, type WorkspaceLabel } from "@/contracts";
import { AddHostMethodModal } from "@/hosts";
import { closeShareSheet, ShareResourceSheet, shareSheetTarget, type ShareResourceTarget } from "@/sharing";
import { PANE_ROW } from "@/theme";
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
  BotIcon,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EyeIcon,
  hasProviderIcon,
  Icon,
  IconButton,
  Input,
  ProviderIcon,
  RefreshCwIcon,
  SearchInput,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  toast,
  tooltipBubble,
} from "@/ui";

import { IconX } from "./icons";
import {
  formatImportDirectory,
  hasMoreImportSessions,
  IMPORT_ALL_PROVIDERS,
  IMPORT_INITIAL_LIMIT,
  nextImportPageLimit,
  resolveImportEmptyMessage,
  resolveImportTarget,
  sessionDisplayTitle,
} from "./import-model";
import { ImportSessionPreview } from "./ImportSessionPreview";
import { SUPER_WORKSPACE_MAX_PROJECTS } from "./isolation";
import { archiveWarning, relativeTime } from "./model";
import {
  buildDirectoryChoices,
  CreateDirectoryForm,
  DirectorySuggestionList,
  GithubCloneForm,
  normalizeDirectoryPath,
  recommendedParentDirectories,
} from "./NewProjectModes";
import { ChoiceRow, NewWorkspaceLaunches, RecoveryDialog } from "./NewWorkspaceFlow";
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
  openNewWorkspace,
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
      <NewWorkspaceLaunches />
      <RenameDialog />
      <ArchiveDialog />
      <LabelManagerDialog />
      <NewProjectDialog />
      <RemoveProjectDialog />
      <MembersDialog />
      <ImportSessionDialog />
      <ShareWorkspaceDialog />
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

  return (
    <Dialog
      open={archiveTarget() != null}
      onOpenChange={(open) => {
        if (!open) setArchiveTarget(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`Archive ${archiveTarget()?.title ?? "workspace"}?`}</DialogTitle>
          <DialogDescription>{description()}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onPress={() => setArchiveTarget(null)}>
            Cancel
          </Button>
          <Button variant="destructive" onPress={confirm}>
            Archive
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LabelManagerDialog() {
  const store = AitStoreContext();
  const boundServerId = computed<string | undefined>(() => {
    if (!labelManagerOpen()) return undefined;
    const explicit = labelManagerServerId();
    return untracked(() => explicit ?? store.activeServerId() ?? store.hosts()[0]?.id ?? undefined);
  });
  const draft = linkedSignal(() => {
    labelManagerOpen();
    labelManagerServerId();
    return "";
  });
  const editingId = linkedSignal<string | null>(() => {
    labelManagerOpen();
    labelManagerServerId();
    return null;
  });
  const editingName = linkedSignal(() => {
    labelManagerOpen();
    labelManagerServerId();
    return "";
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
  const addHostOpen = signal(false);

  const onlineHosts = computed(() =>
    store.hosts().filter((h) => store.hostSnapshot(h.id)?.status === "online"),
  );

  const hostId = linkedSignal<string | null>(() => {
    if (!newProjectOpen()) return null;
    return untracked(() => {
      const online = onlineHosts();
      const active = store.activeServerId();
      return (
        (active && online.some((h) => h.id === active) ? active : null) ??
        online[0]?.id ??
        null
      );
    });
  });
  const mode = linkedSignal<"existing" | "github" | "directory">(() => {
    newProjectOpen();
    return "existing";
  });
  const rootPath = linkedSignal(() => {
    newProjectOpen();
    return "";
  });
  const debouncedPath = linkedSignal(() => {
    newProjectOpen();
    return "";
  });
  const submitting = linkedSignal(() => {
    newProjectOpen();
    return false;
  });
  const error = linkedSignal<string | null>(() => {
    newProjectOpen();
    return null;
  });

  effect(() => {
    const next = rootPath();
    const timer = setTimeout(() => debouncedPath.set(next), 200);
    return () => clearTimeout(timer);
  });

  const selectedHost = computed(() => onlineHosts().find((h) => h.id === hostId()) ?? null);
  const portHost = computed(() => {
    const id = hostId();
    return createPort && id ? createPort.host(id) : null;
  });

  const existingProjectPaths = computed(() => {
    const id = hostId();
    return id ? store.projects(id).map((p) => p.rootPath) : [];
  });
  const recommendedPaths = computed(() => [
    ...existingProjectPaths(),
    ...recommendedParentDirectories(existingProjectPaths()),
  ]);
  const dirSuggestions = resource(
    () => {
      const id = hostId();
      if (!newProjectOpen() || mode() !== "existing" || !id || !daemon.suggestHostDirectories) {
        return null;
      }
      return `${id}\n${debouncedPath()}`;
    },
    async (key) => {
      const [srv, q] = key.split("\n") as [string, string];
      try {
        return (await daemon.forServer(srv).suggestHostDirectories?.(srv, q, 30)) ?? [];
      } catch {
        return [];
      }
    },
  );
  const directoryChoices = computed(() =>
    buildDirectoryChoices({
      query: rootPath(),
      recommended: recommendedPaths(),
      serverPaths: dirSuggestions.error() ? [] : (dirSuggestions() ?? []),
      existingPaths: existingProjectPaths(),
    }),
  );
  const pathAlreadyExists = computed(() => {
    const normalized = normalizeDirectoryPath(rootPath());
    if (!normalized) return false;
    return existingProjectPaths().some((p) => normalizeDirectoryPath(p) === normalized);
  });

  const finishAndOpenWorkspace = (srvId: string, created: ProjectDescriptor | null, fallbackPath: string) => {
    setNewProjectOpen(false);
    toast.success(`Added project ${created?.name ?? fallbackPath}`);
    if (created) {
      openNewWorkspace({ serverId: srvId, projectId: created.id });
    }
  };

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
    if (!srvId || !path || submitting() || pathAlreadyExists()) return;
    batch(() => {
      submitting.set(true);
      error.set(null);
    });
    try {
      const client = srvId !== store.activeServerId() ? daemon.forServer(srvId) : daemon;
      const created = await client.addProject(path);
      store.upsertProject(created);
      finishAndOpenWorkspace(srvId, created, path);
    } catch (cause) {
      error.set(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submitting.set(false);
    }
  };

  return (
    <>
      <Dialog open={newProjectOpen()} onOpenChange={(open) => setNewProjectOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add project</DialogTitle>
            <DialogDescription>Register a directory on a Host as an Ait project.</DialogDescription>
          </DialogHeader>
          <If
            when={onlineHosts().length > 0}
            else={
              <View class="items-center gap-3 py-4">
                <Text class="text-sm font-medium text-foreground">No connected hosts</Text>
                <Text class="text-center text-xs text-muted-foreground">
                  Connect a host before adding a project.
                </Text>
                <Button
                  size="sm"
                  onPress={() => {
                    setNewProjectOpen(false);
                    addHostOpen.set(true);
                  }}
                >
                  Add host
                </Button>
              </View>
            }
          >
            <View class="gap-3">
              <If when={onlineHosts().length > 1}>
                <View class="gap-1">
                  <Text class="text-xs text-muted-foreground">Host</Text>
                  <Each of={onlineHosts()} key={(h) => h.id}>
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
                        <SearchInput
                          autoFocus
                          placeholder="Search directories or enter a path..."
                          accessibilityLabel="Project directory path"
                          value={rootPath()}
                          onValueChange={(v) => {
                            rootPath.set(v);
                            error.set(null);
                          }}
                          onSubmit={() => void submit()}
                        />
                      </View>
                      <If when={desktopAvailable && selectedHost()?.isLocal}>
                        <Button size="sm" variant="outline" onPress={() => void browseFolder()}>
                          Browse…
                        </Button>
                      </If>
                    </View>
                    <If when={pathAlreadyExists()}>
                      <Text class="text-xs text-destructive">Already exists</Text>
                    </If>
                    <DirectorySuggestionList
                      choices={directoryChoices()}
                      loading={dirSuggestions.loading()}
                      selectedPath={rootPath()}
                      onSelect={(path) => {
                        rootPath.set(path);
                        error.set(null);
                      }}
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
                    onCreated={(created, path) => finishAndOpenWorkspace(hostId()!, created, path)}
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
                    onCreated={(created, path) => finishAndOpenWorkspace(hostId()!, created, path)}
                  />
                )}
              </If>
            </View>
          </If>
          <If when={onlineHosts().length > 0 && mode() === "existing"}>
            <DialogFooter>
              <Button variant="ghost" onPress={() => setNewProjectOpen(false)}>
                Cancel
              </Button>
              <Button
                testID="add-project-submit"
                pending={submitting()}
                disabled={!rootPath().trim() || !hostId() || pathAlreadyExists()}
                onPress={() => void submit()}
              >
                Add project
              </Button>
            </DialogFooter>
          </If>
        </DialogContent>
      </Dialog>
      <AddHostMethodModal open={addHostOpen()} onOpenChange={(open) => addHostOpen.set(open)} />
    </>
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
  const pending = linkedSignal(() => {
    membersTarget();
    return false;
  });
  const error = linkedSignal<string | null>(() => {
    membersTarget();
    return null;
  });
  /** The member asked to be removed: its worktree and uncommitted changes go with it. */
  const removing = linkedSignal<string | null>(() => {
    membersTarget();
    return null;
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
  const pinned = computed<{
    readonly serverId: string;
    readonly workspaceId: string | undefined;
    readonly cwd: string | undefined;
  } | null>(() => {
    const target = importSessionTarget();
    if (!target) return null;
    return untracked(() => {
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
      return {
        serverId: srvId,
        workspaceId: wsId,
        cwd:
          target.cwd ??
          resolvedWs?.path ??
          (target.serverId == null ? sameHostActive?.path : undefined),
      };
    });
  });

  const query = linkedSignal(() => {
    importSessionTarget();
    return "";
  });
  const showAll = linkedSignal(() => {
    importSessionTarget();
    return false;
  });
  const selectedProvider = linkedSignal(() => {
    importSessionTarget();
    return IMPORT_ALL_PROVIDERS;
  });
  const limit = linkedSignal(() => {
    importSessionTarget();
    return IMPORT_INITIAL_LIMIT;
  });
  const refreshTick = signal(0);
  const importingId = signal<string | null>(null);
  const previewing = linkedSignal<ImportableSession | null>(() => {
    importSessionTarget();
    return null;
  });
  const error = linkedSignal<string | null>(() => {
    importSessionTarget();
    return null;
  });

  const serverId = computed(() => pinned()?.serverId ?? "");
  const scopedCwd = computed(() => pinned()?.cwd);
  const effectiveCwd = computed(() => (showAll() ? undefined : scopedCwd()));
  const hostOnline = computed(() => {
    const sid = serverId();
    if (!sid) return false;
    const snap = store.hostSnapshot(sid);
    return snap == null || snap.status === "online";
  });
  const hostLabel = computed(
    () => store.hosts().find((h) => h.id === serverId())?.name ?? serverId(),
  );

  const importableProviders = computed(() => {
    const list = store
      .providers(serverId())
      .filter((p) => p.enabled !== false && p.supportsSessionImport !== false && p.status !== "not_installed");
    return list;
  });

  const sessions = resource(
    () =>
      pinned() != null && hostOnline()
        ? `${serverId()}|${effectiveCwd() ?? ""}|${selectedProvider()}|${query()}|${limit()}|${refreshTick()}`
        : null,
    async () => {
      const bound = pinned();
      const srvId = bound?.serverId ?? "";
      const client = srvId ? daemon.forServer(srvId) : daemon;
      const prov = selectedProvider();
      return client.listImportableSessions({
        cwd: effectiveCwd(),
        providerIds: prov !== IMPORT_ALL_PROVIDERS ? [prov] : undefined,
        query: query().trim() || undefined,
        limit: limit(),
      });
    },
  );

  const providerLabelById = computed(() => {
    const map = new Map<string, string>();
    for (const p of store.providers(serverId())) map.set(p.id, p.name);
    for (const e of sessions()?.entries ?? []) {
      if (e.providerLabel) map.set(e.providerId, e.providerLabel);
    }
    return map;
  });
  const providerOptions = computed(() => {
    const map = new Map<string, string>();
    for (const p of importableProviders()) map.set(p.id, p.name);
    for (const e of sessions()?.entries ?? []) {
      if (!map.has(e.providerId)) map.set(e.providerId, e.providerLabel ?? e.providerId);
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }));
  });

  const entries = computed(() => sessions()?.entries ?? []);
  const providerErrors = computed(() => sessions()?.providerErrors ?? []);
  const canLoadMore = computed(() => hasMoreImportSessions(entries().length, limit()));
  const hostProjects = computed(() => store.projects(serverId()));
  const hasImportableProviders = computed(
    () => store.providers(serverId()).length === 0 || importableProviders().length > 0 || entries().length > 0,
  );
  const emptyMessage = computed(() => {
    const prov = selectedProvider();
    return resolveImportEmptyMessage({
      hostOnline: hostOnline(),
      hasImportableProviders: hasImportableProviders(),
      query: query(),
      selectedProviderLabel:
        prov !== IMPORT_ALL_PROVIDERS ? (providerLabelById().get(prov) ?? prov) : undefined,
      filteredAlreadyImportedCount: sessions()?.filteredAlreadyImportedCount ?? 0,
    });
  });

  const handleImport = async (entry: ImportableSession) => {
    if (importingId()) return;
    const bound = pinned();
    const srvId = bound?.serverId ?? "";
    const target = resolveImportTarget({
      entryCwd: entry.cwd,
      workspaceCwd: bound?.cwd,
      workspaceId: bound?.workspaceId,
      isScopedListing: Boolean(effectiveCwd()),
    });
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
        workspaceId: target.workspaceId,
      });
      store.upsertAgent(agent);
      previewing.set(null);
      setImportSessionTarget(null);
      if ((target.crossWorkspace || !store.activeWorkspaceId()) && agent.workspaceId) {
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
      <DialogContent width={640}>
        <DialogHeader>
          <View class="flex-row items-center justify-between gap-2">
            <View class="min-w-0 flex-1 gap-0.5">
              <DialogTitle>
                {previewing()
                  ? "Session preview"
                  : scopedCwd() && !showAll()
                    ? "Import session"
                    : "Import from host"}
              </DialogTitle>
              <DialogDescription>
                {previewing()
                  ? "Read-only preview of session history."
                  : scopedCwd() && !showAll()
                    ? "This workspace"
                    : `Sessions on ${hostLabel()}`}
              </DialogDescription>
            </View>
            <If when={!previewing()}>
              <IconButton
                size="sm"
                variant="ghost"
                icon={RefreshCwIcon}
                accessibilityLabel="Refresh sessions"
                tooltip={tooltipBubble("Refresh sessions")}
                disabled={sessions.loading()}
                onPress={() => refreshTick.update((n) => n + 1)}
              />
            </If>
          </View>
        </DialogHeader>
        <If
          when={previewing()}
          else={
            <View class="gap-3">
              {/* Single aligned filter row: Search + Provider filter + Show all */}
              <View class="flex-row flex-wrap items-center gap-2">
                <View class="min-w-[180px] flex-1">
                  <SearchInput
                    autoFocus
                    size="md"
                    placeholder="Search sessions..."
                    accessibilityLabel="Filter external sessions"
                    value={query()}
                    onValueChange={(v) => {
                      query.set(v);
                      limit.set(IMPORT_INITIAL_LIMIT);
                    }}
                  />
                </View>
                <If when={providerOptions().length > 1}>
                  <View class="shrink-0" style={{ width: 152 }}>
                    <Select
                      value={selectedProvider()}
                      onValueChange={(val) => {
                        selectedProvider.set(val ?? IMPORT_ALL_PROVIDERS);
                        limit.set(IMPORT_INITIAL_LIMIT);
                      }}
                    >
                      <SelectTrigger size="md" accessibilityLabel="Filter by provider">
                        <SelectValue placeholder="All providers" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={IMPORT_ALL_PROVIDERS}>All providers</SelectItem>
                        <Each of={providerOptions()} key={(p) => p.id}>
                          {(prov) => <SelectItem value={prov().id}>{prov().label}</SelectItem>}
                        </Each>
                      </SelectContent>
                    </Select>
                  </View>
                </If>
                <If when={scopedCwd() != null}>
                  <Button
                    size="md"
                    variant={showAll() ? "secondary" : "ghost"}
                    onPress={() => {
                      showAll.update((v) => !v);
                      limit.set(IMPORT_INITIAL_LIMIT);
                    }}
                  >
                    Show all
                  </Button>
                </If>
              </View>

              <If when={error()}>
                {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
              </If>

              <If when={providerErrors().length > 0}>
                <View class="gap-1.5 rounded-xl bg-muted/45 px-3 py-2.5">
                  <Each of={providerErrors()} key={(e) => e.providerId}>
                    {(provErr) => (
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="min-w-0 flex-1 text-xs text-destructive">
                          {`Could not load ${providerLabelById().get(provErr().providerId) ?? provErr().providerId} sessions`}
                        </Text>
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => refreshTick.update((n) => n + 1)}
                        >
                          Retry
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              <Scroll class="max-h-[380px]">
                <If
                  when={!(sessions.loading() && entries().length === 0)}
                  else={
                    <View class="items-center gap-2 py-8">
                      <Spinner size="sm" tint={token("muted-foreground")} />
                      <Text class="text-xs text-muted-foreground">Loading recent sessions…</Text>
                    </View>
                  }
                >
                  <If
                    when={entries().length > 0}
                    else={
                      <View class="items-center gap-2 py-8">
                        <Text class="text-center text-xs text-muted-foreground">
                          {emptyMessage()}
                        </Text>
                      </View>
                    }
                  >
                    <View class="gap-1">
                      <Each of={entries()} key={(s) => `${s.providerId}:${s.providerHandleId}`}>
                        {(entry) => {
                          const isImporting = () => importingId() === entry().providerHandleId;
                          const dirLabel = () => formatImportDirectory(entry().cwd, hostProjects());
                          const metaLine = () =>
                            [
                              dirLabel(),
                              entry().messageCount != null ? `${entry().messageCount} msgs` : null,
                              relativeTime(entry().updatedAt, Date.now()),
                            ]
                              .filter(Boolean)
                              .join(" · ");

                          return (
                            <View
                              class={`flex-row items-center gap-2 rounded-xl px-3 py-2.5 ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                            >
                              <View
                                role="button"
                                accessibilityLabel={`Import ${sessionDisplayTitle(entry())}`}
                                disabled={importingId() != null}
                                onPress={() => void handleImport(entry())}
                                class="min-w-0 flex-1 flex-row items-start gap-2.5"
                              >
                                <View class="mt-0.5 shrink-0">
                                  <If
                                    when={hasProviderIcon(entry().providerId)}
                                    else={<Icon icon={BotIcon} size={14} tint={token("muted-foreground")} />}
                                  >
                                    <ProviderIcon
                                      providerId={entry().providerId}
                                      size={14}
                                      tint={String(token("muted-foreground"))}
                                    />
                                  </If>
                                </View>
                                <View class="min-w-0 flex-1 gap-0.5">
                                  <View class="flex-row items-center gap-2">
                                    <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                                      {sessionDisplayTitle(entry())}
                                    </Text>
                                    <If when={isImporting()}>
                                      <Text class="shrink-0 text-xs text-muted-foreground">
                                        Importing…
                                      </Text>
                                    </If>
                                  </View>
                                  <If when={entry().lastPrompt}>
                                    {(prompt) => (
                                      <Text class="truncate text-xs text-muted-foreground">
                                        {prompt()}
                                      </Text>
                                    )}
                                  </If>
                                  <Text class="truncate text-xs text-muted-foreground/75">
                                    {metaLine()}
                                  </Text>
                                </View>
                              </View>
                              <IconButton
                                size="sm"
                                variant="ghost"
                                icon={EyeIcon}
                                accessibilityLabel={`Preview ${sessionDisplayTitle(entry())}`}
                                tooltip={tooltipBubble("Preview session history (read-only)")}
                                disabled={importingId() != null}
                                onPress={() => previewing.set(entry())}
                              />
                            </View>
                          );
                        }}
                      </Each>

                      <If when={canLoadMore()}>
                        <View class="items-center pt-2 pb-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={sessions.loading()}
                            onPress={() => limit.update((cur) => nextImportPageLimit(cur))}
                          >
                            {sessions.loading() ? "Loading…" : "Load more"}
                          </Button>
                        </View>
                      </If>
                    </View>
                  </If>
                </If>
              </Scroll>
            </View>
          }
        >
          {(selected) => (
            <ImportSessionPreview
              serverId={serverId()}
              session={selected()}
              onBack={() => {
                error.set(null);
                previewing.set(null);
              }}
            />
          )}
        </If>
      </DialogContent>
    </Dialog>
  );
}

function ShareWorkspaceDialog() {
  const ws = () => shareTarget();
  const target = computed<ShareResourceTarget | null>(() => {
    const current = ws();
    if (!current) return null;
    return {
      serverId: current.serverId,
      resourceKind: "workspace",
      resourceKey: current.id,
      displayName: current.title,
      projectName: current.projectName,
    };
  });

  return (
    <>
      <ShareResourceSheet
        open={target() != null}
        target={target()}
        onClose={() => setShareTarget(null)}
      />
      <ShareResourceSheet
        open={shareSheetTarget() != null}
        target={shareSheetTarget()}
        onClose={() => closeShareSheet()}
      />
    </>
  );
}
