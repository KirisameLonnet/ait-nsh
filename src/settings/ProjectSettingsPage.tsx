// Project settings page: project list + per-project rename, icon, and ait.json configuration.
// Matches `vendor/ait/apps/mobile/src/screens/project-settings-screen.tsx` and
// `vendor/ait/apps/mobile/src/components/project-edit-sheet.tsx`.

import { batch, computed, effect, Image, linkedSignal, Picker, signal, Text, token, untracked, View } from "nsh";
import { AlertDialog } from "nsh/base";

import { AitStoreContext, type ProjectDescriptor } from "@/contracts";
import {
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
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  MoreIcon,
  PencilIcon,
  Spinner,
  Switch,
  toast,
} from "@/ui";

import {
  applyDraftToConfig,
  configToDraft,
  METADATA_PROMPT_KEYS,
  type MetadataPromptKey,
  nextScriptDraftId,
  type PaseoConfigRaw,
  type PaseoConfigRevision,
  type ProjectConfigDraft,
  type ProjectConfigRpcError,
  type ProjectScriptDraft,
  revertScriptEdit,
  revisionToKey,
  validateScript,
} from "./project-config-form";
import {
  isUnknownOutcomeError,
  type ProjectIconSource,
  type ProjectSettingsPort,
  projectSettingsErrorMessage,
  selectedProjectSettingsTarget,
  setSelectedProjectSettingsTarget,
  useProjectSettingsPort,
} from "./project-port";
import { isNarrow } from "./settings-ui";

const SCRIPT_SERVICE_TYPE = "service";

const METADATA_PROMPT_FIELDS: Record<
  MetadataPromptKey,
  { readonly title: string; readonly placeholder: string }
> = {
  branchName: {
    title: "Branch names",
    placeholder: "Prefix branches with feat/ or fix/, mb/ for personal branches",
  },
  commitMessage: {
    title: "Commit messages",
    placeholder: "Use Conventional Commits with a scope",
  },
  pullRequest: {
    title: "Pull requests",
    placeholder: "Lead with a one-paragraph summary, include a Test plan section",
  },
};

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

function projectMonogram(name: string): string {
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1).toUpperCase() : "?";
}

function scriptHint(script: ProjectScriptDraft): string {
  const pieces: string[] = [];
  if (script.type) pieces.push(script.type);
  if (script.portText) pieces.push(`port ${script.portText}`);
  if (script.commandText) pieces.push(script.commandText.split("\n")[0] ?? "");
  return pieces.join(" · ");
}

function readFailureCopy(kind: "transport" | ProjectConfigRpcError["code"], error: unknown) {
  if (kind === "invalid_project_config") {
    return {
      title: "ait.json couldn't be parsed",
      description: "Fix the file on disk, then reload.",
    };
  }
  if (kind === "project_not_found") {
    return {
      title: "This host doesn't have this project",
      description: "The selected host has no record of this project.",
    };
  }
  if (kind === "transport") {
    return {
      title: "Couldn't load ait.json",
      description: projectSettingsErrorMessage(error) || "The host didn't respond.",
    };
  }
  return {
    title: "Couldn't load ait.json",
    description: "Reload to try again.",
  };
}

export function ProjectSettingsSection(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const port = useProjectSettingsPort();

  const projects = computed(() =>
    store.projects(props.serverId).filter((p) => !p.superGroup),
  );

  const selectedProject = computed(() => {
    const target = selectedProjectSettingsTarget();
    if (!target || target.serverId !== props.serverId) return null;
    return projects().find((p) => p.id === target.projectId) ?? null;
  });

  const backToProjects = () => setSelectedProjectSettingsTarget(null);

  return (
    <View class="gap-6">
      <If
        when={selectedProject()}
        else={
          <ProjectListView
            serverId={props.serverId}
            projects={projects()}
            editable={Boolean(port)}
            onOpen={(projectId) =>
              setSelectedProjectSettingsTarget({ serverId: props.serverId, projectId })
            }
          />
        }
      >
        {(project) => (
          <If
            when={port}
            else={
              <View class="gap-4">
                <Button size="sm" variant="ghost" onPress={backToProjects}>
                  Back to projects
                </Button>
                <Text class="text-sm text-muted-foreground">
                  This project isn't editable on this host.
                </Text>
              </View>
            }
          >
            {(activePort) => (
              <ProjectSettingsDetail
                serverId={props.serverId}
                project={project()}
                port={activePort()}
                onBack={backToProjects}
              />
            )}
          </If>
        )}
      </If>
    </View>
  );
}

function ProjectListView(props: {
  readonly serverId: string;
  readonly projects: readonly ProjectDescriptor[];
  readonly editable: boolean;
  readonly onOpen: (projectId: string) => void;
}) {
  return (
    <View class="gap-6">
      <View class={isNarrow() ? "border-b border-border pb-4" : "pb-1"}>
        <Text class="text-xl font-bold tracking-tight text-foreground">Projects</Text>
      </View>

      <If
        when={props.projects.length > 0}
        else={
          <View class={isNarrow() ? "rounded-lg border border-border bg-card p-6" : "py-3"}>
            <Text class="text-xs text-muted-foreground">No projects registered on this host.</Text>
          </View>
        }
      >
        <View class="gap-2">
          <Each of={props.projects} key={(p) => p.id}>
            {(proj) => (
              <View
                role={props.editable ? "button" : undefined}
                onPress={() => {
                  if (props.editable) props.onOpen(proj().id);
                }}
                class={`gap-1.5 rounded-lg active:bg-muted ${
                  isNarrow() ? "border border-border bg-card p-4" : "-mx-3 px-3 py-3 hover:bg-ait-hover"
                }`}
              >
                <View class="flex-row items-center justify-between gap-2">
                  <View class="min-w-0 flex-1 flex-row items-center gap-2">
                    <Text class="truncate text-sm font-semibold text-foreground">
                      {proj().name}
                    </Text>
                    <If when={proj().pinned}>
                      <Badge size="sm" variant="outline">
                        Pinned
                      </Badge>
                    </If>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <If when={proj().defaultBranch}>
                      {(br) => (
                        <Badge size="sm" variant="outline">
                          {br()}
                        </Badge>
                      )}
                    </If>
                    <If when={props.editable}>
                      <Text class="text-xs text-muted-foreground">›</Text>
                    </If>
                  </View>
                </View>
                <Text class="truncate text-xs text-muted-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis-middle" }}>{proj().rootPath}</Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function ProjectSettingsDetail(props: {
  readonly serverId: string;
  readonly project: ProjectDescriptor;
  readonly port: ProjectSettingsPort;
  readonly onBack: () => void;
}) {
  const hostState = computed(() => props.port.host(props.serverId));
  const meta = computed(() => props.port.meta(props.serverId, props.project.id));
  const iconUri = signal<string | null>(null);
  const editOpen = signal(false);

  const loading = signal(true);
  const readError = signal<{ kind: "transport" | ProjectConfigRpcError["code"]; error: unknown } | null>(null);
  const loadedConfig = signal<PaseoConfigRaw | null>(null);
  const loadedRevision = signal<PaseoConfigRevision | null>(null);
  const hasUncommitted = signal(false);
  const configKey = signal("");

  const canEdit = computed(
    () =>
      hostState().online &&
      hostState().canManage &&
      props.project.rootPath.trim().length > 0,
  );

  let readSeq = 0;
  const loadConfig = async () => {
    const seq = ++readSeq;
    batch(() => {
      loading.set(true);
      readError.set(null);
    });
    try {
      const result = await props.port.readConfig(props.serverId, props.project.rootPath);
      if (seq !== readSeq) return;
      if (result.ok) {
        batch(() => {
          loadedConfig.set(result.config ?? {});
          loadedRevision.set(result.revision);
          hasUncommitted.set(result.hasUncommittedWorktreeSetupChanges);
          configKey.set(`${props.serverId}::${props.project.rootPath}::${revisionToKey(result.revision)}`);
          loading.set(false);
        });
      } else {
        batch(() => {
          readError.set({ kind: result.error.code, error: null });
          loadedConfig.set(null);
          loading.set(false);
        });
      }
    } catch (error) {
      if (seq !== readSeq) return;
      batch(() => {
        readError.set({ kind: "transport", error });
        loadedConfig.set(null);
        loading.set(false);
      });
    }
  };

  let iconSeq = 0;
  const loadIcon = async () => {
    if (!hostState().supportsCustomIcon || !hostState().online) {
      iconUri.set(null);
      return;
    }
    const seq = ++iconSeq;
    try {
      const icon = await props.port.getIcon(props.serverId, props.project.id);
      if (seq !== iconSeq) return;
      iconUri.set(icon ? `data:${icon.mimeType};base64,${icon.data}` : null);
    } catch {
      if (seq === iconSeq) iconUri.set(null);
    }
  };

  effect(() => {
    // Re-read whenever project or host changes.
    void props.serverId;
    void props.project.id;
    void props.project.rootPath;
    const editable = canEdit();
    queueMicrotask(() => {
      if (editable) {
        void loadConfig();
      } else {
        batch(() => {
          loading.set(false);
          readError.set(null);
          loadedConfig.set(null);
        });
      }
      void loadIcon();
    });
  });

  return (
    <View class="gap-5">
      <View class="flex-row items-center">
        <Button size="sm" variant="ghost" onPress={props.onBack}>
          ← Back to projects
        </Button>
      </View>

      <If
        when={canEdit()}
        else={
          <View class={isNarrow() ? "gap-3 rounded-lg border border-border bg-card p-5" : "gap-3 py-2"}>
            <Text class="text-sm text-muted-foreground">
              {hostState().online
                ? "This project isn't editable on this host."
                : "Host is offline. Reconnect to edit project settings."}
            </Text>
          </View>
        }
      >
        <View class="gap-5">
          <View class="flex-row items-center gap-3">
            <ProjectAvatar
              uri={iconUri()}
              name={props.project.name}
              size={36}
            />
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="truncate text-base font-semibold text-foreground">
                {props.project.name}
              </Text>
              <Text class="truncate text-xs text-muted-foreground">
                {props.project.rootPath}
              </Text>
            </View>
            <IconButton
              icon={PencilIcon}
              size="sm"
              accessibilityLabel="Edit project"
              onPress={() => editOpen.set(true)}
            />
          </View>

          <If when={loading()}>
            <View class="items-center justify-center py-10">
              <Spinner tint={token("muted-foreground")} />
            </View>
          </If>

          <If when={loading() ? null : readError()}>
            {(err) => {
              const copy = () => readFailureCopy(err().kind, err().error);
              return (
                <View class="gap-3 rounded-lg border border-destructive/40 bg-card p-4">
                  <Text class="text-sm font-semibold text-destructive">{copy().title}</Text>
                  <Text class="text-xs text-muted-foreground">{copy().description}</Text>
                  <View class="flex-row justify-start">
                    <Button size="sm" variant="outline" onPress={() => void loadConfig()}>
                      Reload
                    </Button>
                  </View>
                </View>
              );
            }}
          </If>

          <If when={loading() || readError() ? null : loadedConfig()}>
            {(cfg) => (
              <ProjectConfigForm
                configKey={configKey()}
                serverId={props.serverId}
                repoRoot={props.project.rootPath}
                port={props.port}
                baseConfig={cfg()}
                revision={loadedRevision()}
                hasUncommittedWorktreeSetupChanges={hasUncommitted()}
                onReload={() => void loadConfig()}
                onSaved={(result) => {
                  batch(() => {
                    loadedConfig.set(result.config);
                    loadedRevision.set(result.revision);
                    hasUncommitted.set(result.hasUncommittedWorktreeSetupChanges);
                  });
                }}
              />
            )}
          </If>

          <ProjectEditDialog
            open={editOpen()}
            onOpenChange={(open) => editOpen.set(open)}
            serverId={props.serverId}
            project={props.project}
            port={props.port}
            supportsCustomIcon={hostState().supportsCustomIcon}
            customName={meta().customName}
            hasCustomIcon={meta().customIconRevision !== null}
            currentIconUri={iconUri()}
            onSaved={() => void loadIcon()}
          />
        </View>
      </If>
    </View>
  );
}

function ProjectAvatar(props: {
  readonly uri: string | null;
  readonly name: string;
  readonly size: number;
}) {
  return (
    <If
      when={props.uri}
      else={
        <View
          class="items-center justify-center rounded-md border border-border bg-muted"
          style={{ width: props.size, height: props.size }}
        >
          <Text class="text-sm font-semibold text-foreground">
            {projectMonogram(props.name)}
          </Text>
        </View>
      }
    >
      {(src) => (
        <Image
          src={src()}
          class="rounded-md border border-border"
          style={{ width: props.size, height: props.size }}
        />
      )}
    </If>
  );
}

function ProjectEditDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly serverId: string;
  readonly project: ProjectDescriptor;
  readonly port: ProjectSettingsPort;
  readonly supportsCustomIcon: boolean;
  readonly customName: string | null;
  readonly hasCustomIcon: boolean;
  readonly currentIconUri: string | null;
  readonly onSaved: () => void;
}) {
  const target = signal<{ readonly serverId: string; readonly project: ProjectDescriptor } | null>(null);
  const name = signal("");
  const iconChoice = signal<"unchanged" | "automatic" | "upload">("unchanged");
  const pickedFile = signal<{ name: string; mimeType: string; data: string } | null>(null);
  const saving = signal(false);
  const error = signal<{ scope: "name" | "icon"; message: string; unknown?: boolean } | null>(null);

  effect(() => {
    if (!props.open) {
      target.set(null);
      return;
    }
    batch(() => {
      target.set({ serverId: props.serverId, project: props.project });
      name.set(props.customName ?? "");
      iconChoice.set("unchanged");
      pickedFile.set(null);
      saving.set(false);
      error.set(null);
    });
  });

  const pendingRename = computed(() => {
    const trimmed = name().trim();
    const nextCustom = trimmed.length === 0 ? null : trimmed;
    return nextCustom === props.customName ? null : { customName: nextCustom };
  });

  const pendingIcon = computed<ProjectIconSource | null>(() => {
    if (iconChoice() === "automatic") {
      return props.hasCustomIcon ? { type: "automatic" } : null;
    }
    if (iconChoice() === "upload" && pickedFile()) {
      return { type: "upload", data: pickedFile()!.data };
    }
    return null;
  });

  const previewUri = computed(() => {
    if (iconChoice() === "automatic") return null;
    const picked = pickedFile();
    if (iconChoice() === "upload" && picked) {
      return `data:${picked.mimeType};base64,${picked.data}`;
    }
    return props.currentIconUri;
  });

  const canUseAutomatic = computed(() => {
    const icon = pendingIcon();
    return icon ? icon.type !== "automatic" : props.hasCustomIcon;
  });

  const canSubmit = computed(() => Boolean(pendingRename() || pendingIcon()));

  const chooseImage = async () => {
    error.set(null);
    try {
      const [picked] = await Picker.pickImages({ multiple: false });
      if (!picked) return;
      const file = picked.file;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const data = toBase64(bytes);
      batch(() => {
        pickedFile.set({ name: file.name || "icon", mimeType: file.type || "image/png", data });
        iconChoice.set("upload");
      });
    } catch (cause) {
      error.set({ scope: "icon", message: projectSettingsErrorMessage(cause) });
    }
  };

  const submit = async () => {
    const bound = target() ?? { serverId: props.serverId, project: props.project };
    const rename = pendingRename();
    const icon = pendingIcon();
    if ((!rename && !icon) || saving()) return;
    batch(() => {
      saving.set(true);
      error.set(null);
    });
    try {
      if (rename) {
        try {
          await props.port.rename(bound.serverId, bound.project.id, rename.customName);
        } catch (cause) {
          error.set({
            scope: "name",
            message: isUnknownOutcomeError(cause)
              ? "Connection lost while saving name. Outcome is unknown — reload before trying again."
              : projectSettingsErrorMessage(cause),
            unknown: isUnknownOutcomeError(cause),
          });
          return;
        }
      }
      if (icon) {
        try {
          await props.port.setIcon(bound.serverId, bound.project.id, icon);
        } catch (cause) {
          error.set({
            scope: "icon",
            message: isUnknownOutcomeError(cause)
              ? "Connection lost while saving icon. Outcome is unknown — reload before trying again."
              : projectSettingsErrorMessage(cause),
            unknown: isUnknownOutcomeError(cause),
          });
          return;
        }
      }
      toast.success("Project updated");
      props.onSaved();
      props.onOpenChange(false);
    } finally {
      saving.set(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!saving()) props.onOpenChange(open);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit project</DialogTitle>
          <DialogDescription>Change the display name or icon for this project.</DialogDescription>
        </DialogHeader>

        <View class="gap-4">
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-foreground">Name</Text>
            <Input
              value={name()}
              placeholder={props.project.name}
              accessibilityLabel="Project name"
              disabled={saving()}
              onValueChange={(value) => {
                name.set(value);
                error.set(null);
              }}
            />
            <If when={error()?.scope === "name"}>
              <Text class="text-xs text-destructive">{error()?.message}</Text>
            </If>
          </View>

          <If when={props.supportsCustomIcon}>
            <View class="gap-2">
              <Text class="text-xs font-medium text-foreground">Icon</Text>
              <View class="flex-row flex-wrap items-center gap-2.5">
                <ProjectAvatar
                  uri={previewUri()}
                  name={props.project.name}
                  size={40}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={saving()}
                  onPress={() => void chooseImage()}
                >
                  Choose image
                </Button>
                <If when={canUseAutomatic()}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={saving()}
                    onPress={() => {
                      batch(() => {
                        pickedFile.set(null);
                        iconChoice.set(props.hasCustomIcon ? "automatic" : "unchanged");
                        error.set(null);
                      });
                    }}
                  >
                    Use automatic
                  </Button>
                </If>
              </View>
              <If when={iconChoice() === "upload" ? pickedFile() : null}>
                {(file) => (
                  <Text class="text-xs text-muted-foreground">{file().name}</Text>
                )}
              </If>
              <If when={error()?.scope === "icon"}>
                <Text class="text-xs text-destructive">{error()?.message}</Text>
              </If>
            </View>
          </If>
        </View>

        <DialogFooter>
          <Button
            variant="secondary"
            disabled={saving()}
            onPress={() => props.onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            disabled={!canSubmit() || saving()}
            onPress={() => void submit()}
          >
            {saving() ? "Saving..." : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProjectConfigForm(props: {
  readonly configKey: string;
  readonly serverId: string;
  readonly repoRoot: string;
  readonly port: ProjectSettingsPort;
  readonly baseConfig: PaseoConfigRaw;
  readonly revision: PaseoConfigRevision | null;
  readonly hasUncommittedWorktreeSetupChanges: boolean;
  readonly onReload: () => void;
  readonly onSaved: (result: {
    readonly config: PaseoConfigRaw;
    readonly revision: PaseoConfigRevision;
    readonly hasUncommittedWorktreeSetupChanges: boolean;
  }) => void;
}) {
  const draft = linkedSignal<ProjectConfigDraft>(() => {
    void props.configKey;
    return configToDraft(untracked(() => props.baseConfig));
  });
  const saving = signal(false);
  const writeError = signal<{
    kind: "stale" | "failed" | "unknown";
    message?: string;
  } | null>(null);
  const scriptEdit = signal<{ id: string; original: ProjectScriptDraft | null } | null>(null);

  const confirmRemoveScript = async (target: ProjectScriptDraft) => {
    const answer = await AlertDialog.show({
      title: "Remove script?",
      description: `Remove ${target.name || "this script"}?`,
      actions: [
        { id: "cancel", label: "Cancel", role: "cancel" },
        { id: "remove", label: "Remove", role: "destructive" },
      ],
    });
    if (answer.action !== "remove") return;
    draft.update((d) => ({
      ...d,
      scripts: d.scripts.filter((entry) => entry.id !== target.id),
    }));
  };

  const hasInvalidScripts = computed(() =>
    draft().scripts.some((script) => validateScript(script, draft().scripts).hasErrors),
  );

  const editingScript = computed(() => {
    const edit = scriptEdit();
    if (!edit) return null;
    return draft().scripts.find((entry) => entry.id === edit.id) ?? null;
  });

  const isStale = computed(() => writeError()?.kind === "stale");
  const saveDisabled = computed(() => saving() || isStale() || hasInvalidScripts());

  const save = async () => {
    if (isStale() || saving()) return;
    const config = applyDraftToConfig({ draft: draft(), base: props.baseConfig });
    batch(() => {
      saving.set(true);
      writeError.set(null);
    });
    try {
      const result = await props.port.writeConfig(
        props.serverId,
        props.repoRoot,
        config,
        props.revision,
      );
      if (result.ok) {
        toast.success("Project saved");
        props.onSaved({
          config: result.config,
          revision: result.revision,
          hasUncommittedWorktreeSetupChanges: result.hasUncommittedWorktreeSetupChanges,
        });
      } else if (result.error.code === "stale_project_config") {
        writeError.set({ kind: "stale" });
      } else {
        writeError.set({ kind: "failed" });
      }
    } catch (cause) {
      if (isUnknownOutcomeError(cause)) {
        writeError.set({
          kind: "unknown",
          message:
            "Connection lost or timed out while saving ait.json. Outcome is unknown — reload to check the latest file on disk.",
        });
      } else {
        writeError.set({ kind: "failed", message: projectSettingsErrorMessage(cause) });
      }
    } finally {
      saving.set(false);
    }
  };

  const addScript = () => {
    const id = nextScriptDraftId();
    const next: ProjectScriptDraft = {
      id,
      name: "",
      commandText: "",
      commandOriginalKind: "missing",
      type: "",
      portText: "",
      rawEntry: {},
    };
    batch(() => {
      draft.update((d) => ({ ...d, scripts: [...d.scripts, next] }));
      scriptEdit.set({ id, original: null });
    });
  };

  const cancelScriptEdit = () => {
    const edit = scriptEdit();
    if (!edit) return;
    batch(() => {
      draft.update((d) => revertScriptEdit(d, edit));
      scriptEdit.set(null);
    });
  };

  return (
    <View class="gap-6">
      {/* Worktree lifecycle hooks */}
      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">Worktree lifecycle hooks</Text>
          <Text class="text-xs text-muted-foreground">
            Commands that run when a worktree is created or torn down for this project
          </Text>
        </View>

        <View class={isNarrow() ? "gap-4 rounded-lg border border-border bg-card p-4" : "gap-4"}>
          <If when={props.hasUncommittedWorktreeSetupChanges}>
            <View class="gap-1 rounded-md border border-warning/40 bg-muted p-3">
              <Text class="text-xs font-semibold text-foreground">Commit ait.json changes</Text>
              <Text class="text-xs text-muted-foreground">
                New worktrees use the setup script from the base branch you select.
              </Text>
            </View>
          </If>

          <View class="gap-1.5">
            <Text class="text-xs font-medium text-foreground">Setup</Text>
            <Input
              multiline
              grow={3}
              value={draft().setupText}
              placeholder="npm install"
              accessibilityLabel="Worktree setup commands"
              onValueChange={(text) => draft.update((d) => ({ ...d, setupText: text }))}
            />
          </View>

          <View class="gap-1.5">
            <Text class="text-xs font-medium text-foreground">Teardown</Text>
            <Input
              multiline
              grow={3}
              value={draft().teardownText}
              placeholder="docker compose down"
              accessibilityLabel="Worktree teardown commands"
              onValueChange={(text) => draft.update((d) => ({ ...d, teardownText: text }))}
            />
          </View>
        </View>
      </View>

      {/* Scripts */}
      <View class="gap-3">
        <View class="flex-row items-center justify-between gap-2">
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-sm font-semibold text-foreground">Scripts</Text>
            <Text class="text-xs text-muted-foreground">
              Long-running services and one-off commands you can launch from any agent in this project
            </Text>
          </View>
          <Button size="sm" variant="outline" onPress={addScript}>
            Add script
          </Button>
        </View>

        <View class={isNarrow() ? "rounded-lg border border-border bg-card" : ""}>
          <If
            when={draft().scripts.length > 0}
            else={
              <View class="p-4">
                <Text class="text-xs text-muted-foreground">No scripts yet.</Text>
              </View>
            }
          >
            <Each of={draft().scripts} key={(s) => s.id}>
              {(script, index) => (
                <View
                  class={`flex-row items-center justify-between gap-3 py-3 ${
                    isNarrow() ? `px-4 ${index() > 0 ? "border-t border-border" : ""}` : ""
                  }`}
                >
                  <View
                    role="button"
                    class="min-w-0 flex-1 gap-0.5"
                    onPress={() => scriptEdit.set({ id: script().id, original: script() })}
                  >
                    <Text class="truncate text-sm font-medium text-foreground">
                      {script().name || "Untitled script"}
                    </Text>
                    <Text class="truncate text-xs text-muted-foreground">
                      {scriptHint(script())}
                    </Text>
                  </View>
                  <Menu>
                    <MenuTrigger
                      variant="ghost"
                      size="sm"
                      icon={MoreIcon}
                      accessibilityLabel="Open script menu"
                    />
                    <MenuContent align="end">
                      <MenuItem
                        onSelect={() => scriptEdit.set({ id: script().id, original: script() })}
                      >
                        Edit
                      </MenuItem>
                      <MenuItem destructive onSelect={() => void confirmRemoveScript(script())}>
                        Remove
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                </View>
              )}
            </Each>
          </If>
        </View>
      </View>

      {/* Metadata generation prompts */}
      <View class="gap-3">
        <View class="gap-0.5">
          <Text class="text-sm font-semibold text-foreground">Metadata generation</Text>
          <Text class="text-xs text-muted-foreground">
            Project-specific instructions injected into AI prompts for branch names, commit messages, and pull requests
          </Text>
        </View>

        <View class={isNarrow() ? "gap-4 rounded-lg border border-border bg-card p-4" : "gap-4"}>
          <Each of={METADATA_PROMPT_KEYS} key={(k) => k}>
            {(key) => (
              <View class="gap-1.5">
                <Text class="text-xs font-medium text-foreground">
                  {METADATA_PROMPT_FIELDS[key()].title}
                </Text>
                <Input
                  multiline
                  grow={3}
                  value={draft().metadataPrompts[key()]}
                  placeholder={METADATA_PROMPT_FIELDS[key()].placeholder}
                  accessibilityLabel={METADATA_PROMPT_FIELDS[key()].title}
                  onValueChange={(text) =>
                    draft.update((d) => ({
                      ...d,
                      metadataPrompts: { ...d.metadataPrompts, [key()]: text },
                    }))
                  }
                />
              </View>
            )}
          </Each>
        </View>
      </View>

      {/* Write error callouts */}
      <If when={writeError()?.kind === "stale"}>
        <View class="gap-3 rounded-lg border border-destructive/40 bg-card p-4">
          <Text class="text-sm font-semibold text-destructive">Config changed on disk</Text>
          <Text class="text-xs text-muted-foreground">
            Reload to fetch the latest ait.json before saving.
          </Text>
          <View class="flex-row gap-2">
            <Button size="sm" variant="outline" onPress={() => {
              writeError.set(null);
              props.onReload();
            }}>
              Reload
            </Button>
          </View>
        </View>
      </If>

      <If when={writeError()?.kind === "unknown"}>
        <View class="gap-3 rounded-lg border border-destructive/40 bg-card p-4">
          <Text class="text-sm font-semibold text-destructive">Save outcome unknown</Text>
          <Text class="text-xs text-muted-foreground">{writeError()?.message}</Text>
          <View class="flex-row gap-2">
            <Button size="sm" variant="outline" onPress={() => {
              writeError.set(null);
              props.onReload();
            }}>
              Reload
            </Button>
          </View>
        </View>
      </If>

      <If when={writeError()?.kind === "failed"}>
        <View class="gap-3 rounded-lg border border-destructive/40 bg-card p-4">
          <Text class="text-sm font-semibold text-destructive">Couldn't save ait.json</Text>
          <Text class="text-xs text-muted-foreground">
            {writeError()?.message ?? "Try again, or reload the latest version from disk."}
          </Text>
          <View class="flex-row gap-2">
            <Button size="sm" variant="outline" onPress={() => void save()}>
              Try again
            </Button>
            <Button size="sm" variant="outline" onPress={() => {
              writeError.set(null);
              props.onReload();
            }}>
              Reload
            </Button>
          </View>
        </View>
      </If>

      <View class="flex-row justify-end">
        <Button disabled={saveDisabled()} onPress={() => void save()}>
          {saving() ? "Saving..." : "Save"}
        </Button>
      </View>

      <If when={editingScript()}>
        {(script) => (
          <ScriptEditDialog
            script={script()}
            scripts={draft().scripts}
            onChange={(next) =>
              draft.update((d) => ({
                ...d,
                scripts: d.scripts.map((entry) => (entry.id === next.id ? next : entry)),
              }))
            }
            onCancel={cancelScriptEdit}
            onSave={() => scriptEdit.set(null)}
          />
        )}
      </If>
    </View>
  );
}

function ScriptEditDialog(props: {
  readonly script: ProjectScriptDraft;
  readonly scripts: readonly ProjectScriptDraft[];
  readonly onChange: (next: ProjectScriptDraft) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const touchedName = signal(false);
  const touchedCommand = signal(false);

  const validation = computed(() => validateScript(props.script, props.scripts));
  const isService = computed(() => props.script.type === SCRIPT_SERVICE_TYPE);

  const handleSave = () => {
    if (validation().hasErrors) {
      batch(() => {
        touchedName.set(true);
        touchedCommand.set(true);
      });
      return;
    }
    props.onSave();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {props.script.name ? `Edit ${props.script.name}` : "New script"}
          </DialogTitle>
        </DialogHeader>

        <View class="gap-4">
          <View class="gap-1.5">
            <Text class="text-xs font-medium text-foreground">Name</Text>
            <Input
              value={props.script.name}
              placeholder="dev"
              accessibilityLabel="Script name"
              onValueChange={(text) => {
                touchedName.set(true);
                props.onChange({ ...props.script, name: text });
              }}
            />
            <If when={touchedName() && validation().nameError}>
              <Text class="text-xs text-destructive">{validation().nameError}</Text>
            </If>
          </View>

          <View class="gap-1.5">
            <Text class="text-xs font-medium text-foreground">Command</Text>
            <Input
              multiline
              grow={4}
              value={props.script.commandText}
              placeholder="npm run dev"
              accessibilityLabel="Script command"
              onValueChange={(text) => {
                touchedCommand.set(true);
                props.onChange({ ...props.script, commandText: text });
              }}
            />
            <If when={touchedCommand() && validation().commandError}>
              <Text class="text-xs text-destructive">{validation().commandError}</Text>
            </If>
          </View>

          <View class="flex-row items-center justify-between gap-3">
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="text-sm font-medium text-foreground">Run as a service</Text>
              <Text class="text-xs text-muted-foreground">
                Ait supervises the process and assigns a port via $PASEO_PORT
              </Text>
            </View>
            <Switch
              checked={isService()}
              accessibilityLabel="Run as a service"
              onCheckedChange={(checked) =>
                props.onChange({
                  ...props.script,
                  type: checked ? SCRIPT_SERVICE_TYPE : "",
                })
              }
            />
          </View>
        </View>

        <DialogFooter>
          <Button variant="ghost" onPress={props.onCancel}>
            Cancel
          </Button>
          <Button onPress={handleSave}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
