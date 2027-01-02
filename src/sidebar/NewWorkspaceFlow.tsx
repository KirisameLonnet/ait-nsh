// Full-page New Workspace screen (reusing ComposerBar + inline meta chips + launch target +
// recent sessions) and the archived-workspace recovery dialog.

import {
  batch,
  cleanup,
  computed,
  effect,
  horizontalSizeClass,
  type JSX,
  resource,
  Scroll,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";

import { ComposerBar, type ComposerCustomSubmitPayload } from "@/composer";
import {
  AitStoreContext,
  DaemonClientContext,
  type Agent,
  type BranchSuggestion,
  type ForgeSearchItem,
  type TerminalProfile,
  type WorkspaceIsolationMode,
  type WorkspaceRecoveryStatus,
} from "@/contracts";
import { HostStatusDot, orderHostsLocalFirst, visibleHosts } from "@/hosts";
import { isMobileLayout } from "@/theme";
import {
  Button,
  Checkbox,
  CheckIcon,
  ChevronDownIcon,
  createScrollEdgeBounds,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  FolderGit2Icon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  Icon,
  type IconNode,
  LayersIcon,
  LockIcon,
  Menu,
  MenuContent,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  ProjectIcon,
  MenuTrigger,
  MessageSquareIcon,
  OverflowText,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollEdgeFade,
  SearchInput,
  SettingsIcon,
  ShieldCheckIcon,
  Spinner,
  SquareTerminalIcon,
  toast,
  tooltipBubble,
} from "@/ui";

import {
  availableIsolations,
  effectiveIsolation,
  type IsolationAvailability,
  SUPER_WORKSPACE_MAX_PROJECTS,
} from "./isolation";
import { ISOLATION_TITLES, relativeTime } from "./model";
import {
  newWorkspaceOpen,
  newWorkspacePreset,
  recoveryOpen,
  setNewProjectOpen,
  setNewWorkspaceOpen,
  setRecoveryOpen,
} from "./state";

const ISOLATION_HINTS: Record<WorkspaceIsolationMode, string> = {
  local: "Work directly in the project checkout",
  worktree: "A separate git worktree and branch",
  "sandboxed-worktree": "A worktree with a restricted sandbox",
  "super-workspace": "One directory with a worktree of each project",
  readonly: "Explore without changing files",
};

/** Outside Git the worktree levels make a copy of the directory. */
const COPY_TITLES: Partial<Record<WorkspaceIsolationMode, readonly [string, string]>> = {
  worktree: ["Isolated copy", "A separate copy of the directory"],
  "sandboxed-worktree": ["Sandboxed copy", "A copy with a restricted sandbox"],
};

const RECENT_SESSION_LIMIT = 3;

export type LaunchTarget =
  | { readonly kind: "chat" }
  | { readonly kind: "terminal"; readonly profileId: string | null };

export type StartingRefChoice =
  | { readonly kind: "branch"; readonly name: string }
  | {
      readonly kind: "pr";
      readonly number: number;
      readonly title: string;
      readonly forge: string;
      readonly projectPath?: string;
      readonly headRefName?: string | null;
    };

export interface RecentSessionItem {
  readonly agent: Agent;
  readonly projectName: string;
}

/** Selects the most recently active non-archived agents across workspaces, newest first. */
export function selectRecentSessions(
  items: readonly RecentSessionItem[],
  limit = RECENT_SESSION_LIMIT,
): readonly RecentSessionItem[] {
  const seen = new Set<string>();
  const unique: RecentSessionItem[] = [];
  for (const item of items) {
    if (item.agent.status === "archived" || item.agent.parentAgentId) continue;
    const key = `${item.agent.serverId}:${item.agent.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  unique.sort((left, right) => right.agent.updatedAt - left.agent.updatedAt);
  return unique.slice(0, limit);
}

/** Formats a terminal profile's shell + arguments into a compact command preview. */
export function formatTerminalProfilePreview(profile: TerminalProfile): string {
  const parts = [profile.shell, ...(profile.args ?? [])].filter((part): part is string => Boolean(part));
  return parts.join(" ");
}

function isolationIcon(mode: WorkspaceIsolationMode): IconNode {
  switch (mode) {
    case "worktree":
      return GitBranchIcon;
    case "sandboxed-worktree":
      return ShieldCheckIcon;
    case "super-workspace":
      return LayersIcon;
    case "readonly":
      return LockIcon;
    case "local":
    default:
      return FolderIcon;
  }
}

/** A selectable line of a filter list or dialog picker. */
export function ChoiceRow(props: {
  title: string;
  hint?: string;
  leading?: JSX.Element;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <View
      role="radio"
      accessibilityState={{ checked: props.selected }}
      onPress={() => props.onPress()}
      class="flex-row items-center gap-2 rounded-md px-2.5 py-2 hover:bg-ait-hover"
      classList={{ "bg-ait-selected": props.selected }}
    >
      <If when={props.leading != null}>
        <View class="shrink-0">{props.leading}</View>
      </If>
      <View class="min-w-0 flex-1">
        <Text class="truncate text-sm text-foreground">{props.title}</Text>
        <If when={props.hint}>
          {(hint) => <Text class="truncate text-xs text-muted-foreground">{hint()}</Text>}
        </If>
      </View>
      <If when={props.selected}>
        <View class="size-1.5 rounded-full bg-primary" />
      </If>
    </View>
  );
}

interface PendingPostCreate {
  readonly serverId: string;
  readonly workspaceId: string;
  /** Show it. Off when the user went elsewhere while the Host was creating it. */
  readonly follow: boolean;
  readonly launch:
    | {
        readonly kind: "chat";
        readonly payload: ComposerCustomSubmitPayload;
      }
    | {
        readonly kind: "terminal";
        readonly text: string;
        readonly profile: TerminalProfile | null;
      };
}

/** Workspaces the Host has created whose first agent or terminal still has to start. */
const pendingLaunches = signal<readonly PendingPostCreate[]>([]);

/**
 * Starts what New Workspace asked for once the Host lists the new workspace. Mounted for the whole
 * session: the page closes as soon as the workspace exists, and its first message must not go with it.
 */
export function NewWorkspaceLaunches() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();

  // Execute post-creation agent or terminal launch once the workspace is available in the store.
  const runPostCreate = async (pending: PendingPostCreate) => {
    const { serverId: host, workspaceId, launch } = pending;
    const hostClient = daemon.forServer(host);
    if (pending.follow) store.selectWorkspace(host, workspaceId);
    if (launch.kind === "chat") {
      const { text, attachments, attachmentFiles, providerId, draftConfig, clear } = launch.payload;
      const trimmed = text.trim();
      const hasCustomConfig = Boolean(
        draftConfig.providerId ||
          draftConfig.modelId ||
          draftConfig.modeId ||
          draftConfig.thinkingOptionId ||
          draftConfig.speedOptionId ||
          draftConfig.profileId ||
          draftConfig.modelPreset ||
          (draftConfig.featureValues && Object.keys(draftConfig.featureValues).length > 0),
      );
      if (trimmed.length > 0 || attachments.length > 0 || hasCustomConfig) {
        try {
          const resolvedProvider = draftConfig.providerId || providerId || undefined;
          const modelPreset =
            draftConfig.modelPreset &&
            (!resolvedProvider || draftConfig.modelPreset.providerId === resolvedProvider)
              ? {
                  name: draftConfig.modelPreset.name,
                  source: draftConfig.modelPreset.source,
                  baseFeatureValues: draftConfig.modelPreset.baseFeatureValues,
                  baseThinkingOptionId: draftConfig.modelPreset.baseThinkingOptionId ?? null,
                }
              : undefined;
          const createdAgent = await hostClient.createAgent(workspaceId, {
            providerId: resolvedProvider,
            modelId: draftConfig.modelId,
            modeId: draftConfig.modeId,
            thinkingOptionId: draftConfig.thinkingOptionId,
            speedOptionId: draftConfig.speedOptionId,
            featureValues: draftConfig.featureValues,
            profileId: draftConfig.profileId,
            ...(modelPreset ? { modelPreset } : {}),
            title: trimmed ? (trimmed.length > 48 ? `${trimmed.slice(0, 48)}…` : trimmed) : undefined,
          });
          store.upsertAgent(createdAgent);
          if (trimmed.length > 0 || attachments.length > 0) {
            await hostClient.sendPrompt(createdAgent.id, {
              text: trimmed,
              attachments: attachments.length > 0 ? attachments : undefined,
              attachmentFiles,
              mode: "send",
            });
          }
          if (pending.follow) store.openWorkspaceTarget({ kind: "agent", agentId: createdAgent.id }, "center", {
            serverId: host,
            workspaceId,
          });
          clear();
        } catch (cause) {
          toast.error("Workspace created, but could not start agent", {
            description: cause instanceof Error ? cause.message : String(cause),
          });
        }
      }
      return;
    }

    // Terminal launch
    try {
      const terminals = hostClient.terminals(workspaceId);
      const terminalId = await terminals.create(launch.profile ?? undefined);
      const cmd = launch.text.trim();
      if (cmd) {
        terminals.open(terminalId).write(`${cmd}\r`);
      }
      if (pending.follow) store.openWorkspaceTarget({ kind: "terminal", terminalId }, "center", {
        serverId: host,
        workspaceId,
      });
    } catch (cause) {
      toast.error("Workspace created, but could not start terminal", {
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
  };

  effect(() => {
    const known = store.workspaces();
    const ready = pendingLaunches().filter((one) => known.some((w) => w.id === one.workspaceId));
    if (ready.length === 0) return;
    untracked(() => {
      pendingLaunches.update((all) => all.filter((one) => !ready.includes(one)));
      for (const one of ready) void runPostCreate(one);
    });
  });

  return <></>;
}

const CHIP_CLASS =
  "h-8 max-w-[240px] flex-row items-center gap-1.5 rounded-2xl px-2.5 hover:bg-ait-hover active:bg-ait-selected";

/**
 * Full-page New Workspace screen mounted in the main content area.
 * Reuses `ComposerBar` for both Chat (model/mode/thinking/speed/features/attachments)
 * and Terminal (blank or profile) launches, with inline Host / Project / Isolation /
 * Starting ref / Launch controls and a Recent sessions list below.
 */
export function NewWorkspacePage() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const bounds = createScrollEdgeBounds();
  const isCompact = () => isMobileLayout() || horizontalSizeClass() === "compact";

  const openingSig = signal(1);
  const draftId = computed(() => `new-workspace-${openingSig()}`);
  const serverId = signal<string | null>(null);
  const projectId = signal<string | null>(null);
  const isolation = signal<WorkspaceIsolationMode>("worktree");
  const picked = signal<readonly string[] | null>(null);
  const selectedRef = signal<StartingRefChoice | null>(null);
  const launchTarget = signal<LaunchTarget>({ kind: "chat" });
  const creating = signal(false);
  const error = signal<string | null>(null);

  const projectPickerOpen = signal(false);
  const projectSearch = signal("");
  const refPickerOpen = signal(false);
  const refSearch = signal("");

  const hosts = computed(() => orderHostsLocalFirst(visibleHosts(store.hosts())));

  // Re-initialize form defaults whenever New Workspace opens or preset changes.
  effect(() => {
    if (!newWorkspaceOpen()) return;
    const preset = newWorkspacePreset();
    untracked(() => {
      const allHosts = hosts();
      const activeWs = store.activeWorkspace();
      const preferredServer =
        preset?.serverId ??
        activeWs?.serverId ??
        store.activeServerId() ??
        allHosts.find((h) => store.hostSnapshot(h.id)?.status === "online")?.id ??
        allHosts[0]?.id ??
        null;
      const hostProjects = preferredServer
        ? store.projects(preferredServer).filter((p) => !p.superGroup)
        : [];
      const preferredProject =
        (preset?.projectId && hostProjects.some((p) => p.id === preset.projectId)
          ? preset.projectId
          : null) ??
        (activeWs && activeWs.serverId === preferredServer && hostProjects.some((p) => p.id === activeWs.projectId)
          ? activeWs.projectId
          : null) ??
        hostProjects[0]?.id ??
        null;
      batch(() => {
        openingSig.update((n) => n + 1);
        serverId.set(preferredServer);
        projectId.set(preferredProject);
        picked.set(null);
        selectedRef.set(null);
        projectSearch.set("");
        refSearch.set("");
        creating.set(false);
        error.set(null);
      });
    });
  });

  // Auto-select first host/project if they arrive asynchronously while the page is open.
  effect(() => {
    const currentServer = serverId();
    const allHosts = hosts();
    if (!currentServer && allHosts.length > 0) {
      serverId.set(allHosts[0]!.id);
    }
  });

  const projects = computed(() => {
    const id = serverId();
    return id ? store.projects(id).filter((p) => !p.superGroup) : [];
  });

  effect(() => {
    const list = projects();
    const current = projectId();
    if (list.length > 0 && (!current || !list.some((p) => p.id === current))) {
      projectId.set(list[0]!.id);
    }
  });

  const selectedHost = computed(() => hosts().find((h) => h.id === serverId()) ?? null);
  const project = computed(() => projects().find((p) => p.id === projectId()) ?? null);
  const terminalProfiles = computed(() => {
    const id = serverId();
    return id ? store.terminalProfiles(id) : [];
  });
  const selectedTerminalProfile = computed<TerminalProfile | null>(() => {
    const target = launchTarget();
    if (target.kind !== "terminal" || !target.profileId) return null;
    return terminalProfiles().find((p) => p.id === target.profileId) ?? null;
  });

  // Live probe of the chosen project directory.
  const probe = resource(
    () => {
      const found = project();
      return found?.rootPath ? `${found.serverId}\n${found.rootPath}` : null;
    },
    async (key) => {
      const [host, path] = key.split("\n") as [string, string];
      return daemon.probeCheckout(host, path);
    },
  );
  const probed = () => (probe.error() ? undefined : probe());

  const candidates = computed(() =>
    projects().filter((p) => {
      const live = p.id === projectId() ? probed() : undefined;
      return live ? live.worktree && !live.copies : p.git === true;
    }),
  );
  const members = computed(() => {
    const chosen = picked();
    const list = candidates();
    if (chosen) return list.filter((p) => chosen.includes(p.id)).map((p) => p.id);
    return list.some((p) => p.id === projectId()) ? [projectId()!] : [];
  });
  const availability = computed<IsolationAvailability>(() => {
    const features = store.hostSnapshot(serverId() ?? "")?.features;
    const worktree = probed()?.worktree ?? project()?.git === true;
    return {
      canCreateWorktree: worktree,
      canSandboxWorktree: features?.workspaceSandbox === true,
      canCreateSuperWorkspace: features?.workspaceSuper === true && candidates().length > 0,
      canReadOnly: features?.workspaceReadOnly === true,
    };
  });
  const isolationModes = computed(() => availableIsolations(availability()));
  const effective = computed(() => effectiveIsolation(isolation(), availability()));
  const copies = () => probed()?.copies === true;
  const showRefPicker = computed(
    () =>
      !copies() &&
      project() != null &&
      (effective() === "worktree" || effective() === "sandboxed-worktree"),
  );

  const toggleMember = (id: string) => {
    const current = members();
    if (current.includes(id)) picked.set(current.filter((one) => one !== id));
    else if (current.length < SUPER_WORKSPACE_MAX_PROJECTS) picked.set([...current, id]);
  };

  // Remote & local branch suggestions when the ref picker is opened.
  const branchSuggestions = resource(
    () => {
      const found = project();
      if (!refPickerOpen() || !found?.rootPath || !daemon.suggestBranches) return null;
      return `${found.serverId}\n${found.rootPath}\n${refSearch().trim()}`;
    },
    async (key): Promise<readonly BranchSuggestion[]> => {
      const [host, cwd, query] = key.split("\n") as [string, string, string];
      try {
        return (await daemon.forServer(host).suggestBranches?.(host, cwd, query || undefined, 40)) ?? [];
      } catch {
        return [];
      }
    },
  );

  // Open GitHub/GitLab PR suggestions when the ref picker is opened.
  const prSuggestions = resource(
    () => {
      const found = project();
      if (!refPickerOpen() || !found?.rootPath || !daemon.searchForgeByCwd) return null;
      return `${found.serverId}\n${found.rootPath}\n${refSearch().trim()}`;
    },
    async (key): Promise<readonly ForgeSearchItem[]> => {
      const [host, cwd, query] = key.split("\n") as [string, string, string];
      try {
        return (
          (await daemon.forServer(host).searchForgeByCwd?.(host, cwd, query, {
            kinds: ["change_request"],
            state: "open",
            limit: 15,
          })) ?? []
        );
      } catch {
        return [];
      }
    },
  );

  const branchChoices = computed(() => {
    const found = new Map<string, string | undefined>();
    const currentProject = project();
    if (currentProject?.defaultBranch) found.set(currentProject.defaultBranch, "Default branch");
    for (const suggestion of branchSuggestions.error() ? [] : (branchSuggestions() ?? [])) {
      if (!found.has(suggestion.name)) {
        const div = [
          suggestion.ahead ? `↑${suggestion.ahead}` : "",
          suggestion.behind ? `↓${suggestion.behind}` : "",
        ]
          .filter(Boolean)
          .join(" ");
        found.set(suggestion.name, div || undefined);
      }
    }
    for (const ws of store.workspaces()) {
      if (ws.projectId !== projectId() || ws.serverId !== serverId() || !ws.branch) continue;
      if (!found.has(ws.branch)) {
        found.set(ws.branch, ws.pr ? `PR #${ws.pr.number} · ${ws.pr.title}` : ws.title);
      }
    }
    const query = refSearch().trim().toLowerCase();
    return [...found]
      .map(([name, hint]) => ({ name, hint }))
      .filter((one) => !query || one.name.toLowerCase().includes(query) || (one.hint?.toLowerCase().includes(query) ?? false));
  });

  const prChoices = computed(() => {
    const list = prSuggestions.error() ? [] : (prSuggestions() ?? []);
    const query = refSearch().trim().toLowerCase();
    return list.filter(
      (pr) =>
        !query ||
        `#${pr.number}`.includes(query) ||
        pr.title.toLowerCase().includes(query) ||
        (pr.headRefName?.toLowerCase().includes(query) ?? false),
    );
  });

  const filteredProjects = computed(() => {
    const query = projectSearch().trim().toLowerCase();
    const list = effective() === "super-workspace" ? candidates() : projects();
    if (!query) return list;
    return list.filter(
      (p) => p.name.toLowerCase().includes(query) || p.rootPath.toLowerCase().includes(query),
    );
  });

  const recentSessions = computed(() => {
    const items: RecentSessionItem[] = [];
    for (const ws of store.workspaces()) {
      if (ws.archived) continue;
      for (const agent of store.agentsForWorkspace(ws.id, ws.serverId)) {
        items.push({ agent, projectName: ws.projectName });
      }
    }
    return selectRecentSessions(items, RECENT_SESSION_LIMIT);
  });

  const resolvedBaseBranch = (): string | undefined => {
    if (copies() || effective() === "super-workspace") return undefined;
    const chosen = selectedRef();
    if (chosen?.kind === "branch") return chosen.name.trim() || undefined;
    if (chosen?.kind === "pr") return undefined;
    return project()?.defaultBranch || undefined;
  };

  const resolvedChangeRequest = () => {
    const chosen = selectedRef();
    if (!showRefPicker() || chosen?.kind !== "pr") return undefined;
    return {
      forge: chosen.forge,
      number: chosen.number,
      projectPath: chosen.projectPath,
      headRefName: chosen.headRefName?.trim() || undefined,
    };
  };

  let closed = false;
  cleanup(() => {
    closed = true;
  });

  const createAndLaunch = async (launch: PendingPostCreate["launch"], clear: () => void) => {
    const host = serverId();
    const chosenProject = projectId();
    if (creating()) return;
    if (!host) {
      error.set("Choose a host for this project");
      return;
    }
    const mode = effective();
    if (mode === "super-workspace" && members().length === 0) {
      error.set("Choose at least one project");
      return;
    }
    if (!chosenProject) {
      error.set("Choose a project");
      return;
    }

    const opening = openingSig();
    const abandoned = () => closed || opening !== openingSig() || !newWorkspaceOpen();
    batch(() => {
      creating.set(true);
      error.set(null);
    });
    const initialPrompt =
      launch.kind === "chat" ? launch.payload.text.trim() || undefined : undefined;
    try {
      const { workspaceId } = await daemon.createWorkspace({
        serverId: host,
        projectId: chosenProject,
        isolation: mode,
        baseBranch: resolvedBaseBranch(),
        changeRequest: resolvedChangeRequest(),
        superProjectIds: mode === "super-workspace" ? members() : undefined,
        initialPrompt,
      });
      // The chat draft clears once its agent has it; a terminal command has nowhere else to fail.
      if (launch.kind === "terminal") clear();
      const follow = !abandoned();
      batch(() => {
        pendingLaunches.update((all) => [...all, { serverId: host, workspaceId, follow, launch }]);
        if (follow) setNewWorkspaceOpen(false);
      });
      toast("Workspace created");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (abandoned()) toast.error("Could not create the workspace", { description: message });
      else error.set(message);
    } finally {
      creating.set(false);
    }
  };

  const handleComposerSubmit = async (payload: ComposerCustomSubmitPayload) => {
    const target = launchTarget();
    if (target.kind === "terminal") {
      await createAndLaunch(
        { kind: "terminal", text: payload.text, profile: selectedTerminalProfile() },
        payload.clear,
      );
      return;
    }
    await createAndLaunch({ kind: "chat", payload }, payload.clear);
  };

  const projectTriggerLabel = () => {
    if (effective() === "super-workspace") {
      const names = candidates()
        .filter((p) => members().includes(p.id))
        .map((p) => p.name);
      return names.length > 0 ? names.join(", ") : "Projects";
    }
    return project()?.name ?? "Choose project";
  };

  const isolationTriggerLabel = () => {
    const mode = effective();
    if (copies() && COPY_TITLES[mode]) return COPY_TITLES[mode]![0];
    return ISOLATION_TITLES[mode];
  };

  const refTriggerLabel = () => {
    const chosen = selectedRef();
    if (chosen?.kind === "pr") return `#${chosen.number} ${chosen.title}`;
    if (chosen?.kind === "branch") return chosen.name;
    return project()?.defaultBranch ?? "Starting ref";
  };

  const launchTriggerLabel = () => (launchTarget().kind === "chat" ? "Chat" : "Terminal");

  const composerPlaceholder = () => {
    const target = launchTarget();
    if (target.kind === "chat") return "Ask anything, @ to mention…";
    const profile = selectedTerminalProfile();
    return profile
      ? `Prompt ${profile.name}`
      : "Run a command, or leave empty for a blank terminal";
  };

  const renderHostChip = () => (
    <If when={hosts().length > 1}>
      <Menu>
        <MenuTrigger
          variant="ghost"
          size="sm"
          testID="new-workspace-host-trigger"
          disabled={creating()}
          class={CHIP_CLASS}
          accessibilityLabel="Choose the host"
          tooltip={tooltipBubble("Choose the host")}
        >
          <View class="flex-row items-center gap-1.5">
            <HostStatusDot status={store.hostSnapshot(serverId() ?? "")?.status} />
            <Text class="line-clamp-1 min-w-0 shrink text-sm text-muted-foreground">
              {selectedHost()?.name ?? "Host"}
            </Text>
            <Icon icon={ChevronDownIcon} size={13} tint={token("muted-foreground")} />
          </View>
        </MenuTrigger>
        <MenuContent align="start">
          <Each of={hosts()} key={(h) => h.id}>
            {(host) => (
              <MenuItem
                icon={serverId() === host().id ? CheckIcon : undefined}
                onSelect={() => {
                  batch(() => {
                    if (serverId() !== host().id) {
                      serverId.set(host().id);
                      projectId.set(null);
                      picked.set(null);
                      selectedRef.set(null);
                      if (launchTarget().kind === "terminal") {
                        launchTarget.set({ kind: "terminal", profileId: null });
                      }
                    }
                  });
                }}
              >
                {host().name}
              </MenuItem>
            )}
          </Each>
        </MenuContent>
      </Menu>
    </If>
  );

  const renderProjectChip = () => (
    <Popover open={projectPickerOpen()} onOpenChange={(open) => projectPickerOpen.set(open)}>
      <PopoverTrigger
        variant="ghost"
        size="sm"
        testID="new-workspace-project-trigger"
        disabled={creating()}
        class={CHIP_CLASS}
        accessibilityLabel="Workspace project"
        tooltip={tooltipBubble("Choose the project")}
      >
        <View class="flex-row items-center gap-1.5">
          <If
            when={effective() !== "super-workspace" ? project() : null}
            else={<Icon icon={FolderGit2Icon} size={14} tint={token("muted-foreground")} />}
          >
            {(chosen) => (
              <ProjectIcon
                serverId={chosen().serverId}
                projectId={chosen().id}
                name={chosen().name}
                rootPath={chosen().rootPath}
                iconRevision={chosen().iconRevision}
                customIconRevision={chosen().customIconRevision}
                size={15}
              />
            )}
          </If>
          <Text class="line-clamp-1 min-w-0 shrink text-sm text-muted-foreground">
            {projectTriggerLabel()}
          </Text>
          <Icon icon={ChevronDownIcon} size={13} tint={token("muted-foreground")} />
        </View>
      </PopoverTrigger>
      <PopoverContent scrollable={false} align="start" width={280} class="gap-2 p-2">
        <SearchInput
          size="sm"
          placeholder="Search projects"
          accessibilityLabel="Search projects"
          value={projectSearch()}
          onValueChange={(v) => projectSearch.set(v)}
        />
        <Scroll class="max-h-[220px]">
          <View class="gap-0.5">
            <If
              when={effective() === "super-workspace"}
              else={
                <Each of={filteredProjects()} key={(p) => p.id}>
                  {(item) => (
                    <ChoiceRow
                      title={item().name}
                      hint={item().rootPath}
                      leading={
                        <ProjectIcon
                          serverId={item().serverId}
                          projectId={item().id}
                          name={item().name}
                          rootPath={item().rootPath}
                          iconRevision={item().iconRevision}
                          customIconRevision={item().customIconRevision}
                          size={18}
                        />
                      }
                      selected={projectId() === item().id}
                      onPress={() => {
                        batch(() => {
                          projectId.set(item().id);
                          selectedRef.set(null);
                          projectPickerOpen.set(false);
                        });
                      }}
                    />
                  )}
                </Each>
              }
            >
              <Each of={filteredProjects()} key={(p) => p.id}>
                {(candidate) => (
                  <View class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-ait-hover">
                    <ProjectIcon
                      serverId={candidate().serverId}
                      projectId={candidate().id}
                      name={candidate().name}
                      rootPath={candidate().rootPath}
                      iconRevision={candidate().iconRevision}
                      customIconRevision={candidate().customIconRevision}
                      size={16}
                    />
                    <View class="min-w-0 flex-1">
                      <Checkbox
                        checked={members().includes(candidate().id)}
                        onCheckedChange={() => toggleMember(candidate().id)}
                      >
                        {candidate().name}
                      </Checkbox>
                    </View>
                  </View>
                )}
              </Each>
            </If>
            <If when={filteredProjects().length === 0}>
              <Text class="px-2 py-3 text-center text-xs text-muted-foreground">
                No projects available.
              </Text>
            </If>
          </View>
        </Scroll>
        <View class="pt-1">
          <Button
            size="sm"
            variant="ghost"
            icon={FolderPlusIcon}
            class="w-full justify-start"
            onPress={() => {
              projectPickerOpen.set(false);
              setNewProjectOpen(true);
            }}
          >
            Add project
          </Button>
        </View>
      </PopoverContent>
    </Popover>
  );

  const renderIsolationChip = () => (
    <If when={isolationModes().length > 1}>
      <Menu>
        <MenuTrigger
          variant="ghost"
          size="sm"
          testID="new-workspace-isolation-trigger"
          disabled={creating()}
          class={CHIP_CLASS}
          accessibilityLabel="Workspace isolation"
          tooltip={tooltipBubble("Choose the isolation level")}
        >
          <View class="flex-row items-center gap-1.5">
            <Icon icon={isolationIcon(effective())} size={14} tint={token("muted-foreground")} />
            <Text class="line-clamp-1 min-w-0 shrink text-sm text-muted-foreground">
              {isolationTriggerLabel()}
            </Text>
            <Icon icon={ChevronDownIcon} size={13} tint={token("muted-foreground")} />
          </View>
        </MenuTrigger>
        <MenuContent align="start">
          <Each of={isolationModes()} key={(mode) => mode}>
            {(mode) => {
              const title = () => (copies() ? COPY_TITLES[mode()]?.[0] : undefined) ?? ISOLATION_TITLES[mode()];
              const hint = () => (copies() ? COPY_TITLES[mode()]?.[1] : undefined) ?? ISOLATION_HINTS[mode()];
              return (
                <MenuItem
                  icon={effective() === mode() ? CheckIcon : isolationIcon(mode())}
                  description={hint()}
                  onSelect={() => isolation.set(mode())}
                >
                  {title()}
                </MenuItem>
              );
            }}
          </Each>
        </MenuContent>
      </Menu>
    </If>
  );

  const renderRefChip = () => (
    <If when={showRefPicker()}>
      <Popover open={refPickerOpen()} onOpenChange={(open) => refPickerOpen.set(open)}>
        <PopoverTrigger
          variant="ghost"
          size="sm"
          testID="new-workspace-ref-trigger"
          disabled={creating() || !project()}
          class={CHIP_CLASS}
          accessibilityLabel="Starting ref"
          tooltip={tooltipBubble("Choose where to start from")}
        >
          <View class="flex-row items-center gap-1.5">
            <Icon
              icon={selectedRef()?.kind === "pr" ? GitPullRequestIcon : GitBranchIcon}
              size={14}
              tint={token("muted-foreground")}
            />
            <Text class="line-clamp-1 min-w-0 shrink text-sm text-muted-foreground">
              {refTriggerLabel()}
            </Text>
            <Icon icon={ChevronDownIcon} size={13} tint={token("muted-foreground")} />
          </View>
        </PopoverTrigger>
        <PopoverContent scrollable={false} align="start" width={300} class="gap-2 p-2">
          <SearchInput
            size="sm"
            placeholder="Search branches and PRs"
            accessibilityLabel="Search branches and PRs"
            value={refSearch()}
            onValueChange={(v) => refSearch.set(v)}
          />
          <Scroll class="max-h-[260px]">
            <View class="gap-1">
              <If when={branchSuggestions.loading() || prSuggestions.loading()}>
                <View class="flex-row items-center gap-2 px-2 py-1.5">
                  <Spinner size="sm" tint={token("muted-foreground")} />
                  <Text class="text-xs text-muted-foreground">Searching…</Text>
                </View>
              </If>
              <If when={branchChoices().length > 0}>
                <Text class="px-2 pt-1 text-[11px] font-medium text-muted-foreground">Branches</Text>
                <Each of={branchChoices()} key={(b) => b.name}>
                  {(branch) => {
                    const isSelected = () => {
                      const current = selectedRef();
                      if (current?.kind === "branch") return current.name === branch().name;
                      return current == null && project()?.defaultBranch === branch().name;
                    };
                    return (
                      <ChoiceRow
                        title={branch().name}
                        hint={branch().hint}
                        selected={isSelected()}
                        onPress={() => {
                          selectedRef.set({ kind: "branch", name: branch().name });
                          refPickerOpen.set(false);
                        }}
                      />
                    );
                  }}
                </Each>
              </If>
              <If when={prChoices().length > 0}>
                <Text class="px-2 pt-2 text-[11px] font-medium text-muted-foreground">
                  Pull requests
                </Text>
                <Each of={prChoices()} key={(pr) => String(pr.number)}>
                  {(pr) => {
                    const isSelected = () => {
                      const current = selectedRef();
                      return current?.kind === "pr" && current.number === pr().number;
                    };
                    return (
                      <ChoiceRow
                        title={`#${pr().number} ${pr().title}`}
                        hint={pr().headRefName ?? undefined}
                        selected={isSelected()}
                        onPress={() => {
                          selectedRef.set({
                            kind: "pr",
                            number: pr().number,
                            title: pr().title,
                            forge: pr().forge ?? "github",
                            projectPath: pr().projectPath,
                            headRefName: pr().headRefName,
                          });
                          refPickerOpen.set(false);
                        }}
                      />
                    );
                  }}
                </Each>
              </If>
              <If
                when={
                  !branchSuggestions.loading() &&
                  !prSuggestions.loading() &&
                  branchChoices().length === 0 &&
                  prChoices().length === 0
                }
              >
                <Text class="px-2 py-3 text-center text-xs text-muted-foreground">
                  No matching refs.
                </Text>
              </If>
            </View>
          </Scroll>
        </PopoverContent>
      </Popover>
    </If>
  );

  const renderLaunchChip = () => (
    <Menu>
      <MenuTrigger
        variant="ghost"
        size="sm"
        testID="new-workspace-launch-trigger"
        disabled={creating()}
        class={CHIP_CLASS}
        accessibilityLabel="Choose what to launch"
        tooltip={tooltipBubble("Choose what to launch")}
      >
        <View class="flex-row items-center gap-1.5">
          <Icon
            icon={launchTarget().kind === "chat" ? MessageSquareIcon : SquareTerminalIcon}
            size={14}
            tint={token("muted-foreground")}
          />
          <Text class="line-clamp-1 min-w-0 shrink text-sm text-muted-foreground">
            {launchTriggerLabel()}
          </Text>
          <If when={selectedTerminalProfile()}>
            {(profile) => (
              <Text class="line-clamp-1 min-w-0 shrink text-sm text-muted-foreground/70">
                {profile().name}
              </Text>
            )}
          </If>
          <Icon icon={ChevronDownIcon} size={13} tint={token("muted-foreground")} />
        </View>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem
          icon={launchTarget().kind === "chat" ? CheckIcon : MessageSquareIcon}
          onSelect={() => launchTarget.set({ kind: "chat" })}
        >
          Chat
        </MenuItem>
        <MenuGroupLabel>Terminal</MenuGroupLabel>
        <MenuItem
          icon={(() => {
            const target = launchTarget();
            return target.kind === "terminal" && target.profileId == null
              ? CheckIcon
              : SquareTerminalIcon;
          })()}
          onSelect={() => launchTarget.set({ kind: "terminal", profileId: null })}
        >
          Terminal
        </MenuItem>
        <Each of={terminalProfiles()} key={(p) => p.id}>
          {(profile) => {
            const preview = () => formatTerminalProfilePreview(profile());
            const isSelected = () => {
              const target = launchTarget();
              return target.kind === "terminal" && target.profileId === profile().id;
            };
            return (
              <MenuItem
                icon={isSelected() ? CheckIcon : SquareTerminalIcon}
                description={preview() || undefined}
                onSelect={() => launchTarget.set({ kind: "terminal", profileId: profile().id })}
              >
                {profile().name}
              </MenuItem>
            );
          }}
        </Each>
        <MenuSeparator />
        <MenuItem
          icon={SettingsIcon}
          onSelect={() => {
            const id = serverId();
            setNewWorkspaceOpen(false);
            if (id) store.openSettings("terminals", id);
            else store.openSettings();
          }}
        >
          Manage profiles
        </MenuItem>
      </MenuContent>
    </Menu>
  );

  const openRecentSession = (item: RecentSessionItem) => {
    const { agent } = item;
    batch(() => {
      setNewWorkspaceOpen(false);
      store.selectWorkspace(agent.serverId, agent.workspaceId);
      store.openWorkspaceTarget({ kind: "agent", agentId: agent.id }, "center", {
        serverId: agent.serverId,
        workspaceId: agent.workspaceId,
      });
    });
  };

  return (
    <View class="relative min-h-0 flex-1 bg-background" testID="new-workspace-page">
      <Scroll
        class="flex-1"
        contentStyle={{
          flexGrow: 1,
          justifyContent: isCompact() ? "flex-end" : "center",
          paddingHorizontal: isCompact() ? 16 : 32,
          paddingVertical: isCompact() ? 20 : 40,
        }}
        onScroll={bounds.onScroll}
        onLayout={bounds.onLayout}
      >
        <View class="w-full max-w-[780px] self-center">
          <View class="mb-6 px-2">
            <Text class="text-2xl font-normal text-foreground">New workspace</Text>
          </View>

          <View
            testID="new-workspace-meta-row"
            class={
              isCompact()
                ? "mb-4 flex-col items-start gap-1.5 px-1"
                : "mb-3 flex-row flex-wrap items-center gap-1.5 px-1"
            }
          >
            {renderHostChip()}
            {renderProjectChip()}
            {renderIsolationChip()}
            {renderRefChip()}
            <If when={!isCompact()}>
              <View class="flex-1" />
            </If>
            {renderLaunchChip()}
          </View>

          <ComposerBar
            draftId={draftId()}
            serverId={serverId() ?? undefined}
            cwd={project()?.rootPath}
            placeholder={composerPlaceholder()}
            allowEmptySubmit
            hideAgentControls={launchTarget().kind === "terminal"}
            submitLabel={launchTarget().kind === "terminal" ? "Launch" : "Create"}
            submitting={creating()}
            onCustomSubmit={handleComposerSubmit}
          />

          <If when={error()}>
            {(message) => (
              <Text class="mt-2 px-2 text-xs text-destructive" accessibilityLiveRegion="polite">
                {message()}
              </Text>
            )}
          </If>

          <If when={!isCompact() && recentSessions().length > 0}>
            <View class="mt-8 gap-1 px-1" testID="new-workspace-recent">
              <Text class="mb-1 px-2 text-xs font-medium text-muted-foreground">Recent</Text>
              <Each of={recentSessions()} key={(item) => `${item.agent.serverId}:${item.agent.id}`}>
                {(item) => (
                  <View
                    role="button"
                    onPress={() => openRecentSession(item())}
                    class="flex-row items-center gap-3 rounded-md px-2 py-2 hover:bg-ait-hover active:bg-ait-selected"
                  >
                    <View class="min-w-0 flex-1">
                      <OverflowText
                        text={item().agent.title || "Untitled"}
                        align="start"
                        trigger="hover"
                        class="text-sm text-foreground"
                        fadeWidth={16}
                        surfaceToken="background"
                      />
                    </View>
                    <Text class="max-w-[160px] shrink truncate text-xs text-muted-foreground">
                      {item().projectName}
                    </Text>
                    <Text class="shrink-0 text-xs text-muted-foreground/80">
                      {relativeTime(item().agent.updatedAt, Date.now())}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </Scroll>
      <ScrollEdgeFade edge="top" floating active={!bounds.atTop()} />
      <ScrollEdgeFade edge="bottom" floating active={!bounds.atBottom()} />
    </View>
  );
}

/** Backwards-compatible export alias for the full-page New Workspace view. */
export const NewWorkspaceFlow = NewWorkspacePage;

const RECOVERY_ACTIONS: Record<WorkspaceRecoveryStatus, string> = {
  unarchive: "Unarchive",
  restore: "Restore",
  needsHostUpgrade: "Host upgrade required",
  unavailable: "Unavailable",
};

export function RecoveryDialog() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const archived = computed(() => store.workspaces().filter((w) => w.archived));
  const statuses = resource(
    () => (recoveryOpen() ? archived().map((w) => w.id).join("\n") || null : null),
    async (ids) => {
      const entries = await Promise.all(
        ids.split("\n").map(async (id) => {
          try {
            return [id, await daemon.inspectWorkspaceRecovery(id)] as const;
          } catch (cause) {
            const reason = cause instanceof Error ? cause.message : String(cause);
            return [id, { status: "unavailable" as const, reason }] as const;
          }
        }),
      );
      return new Map<string, { status: WorkspaceRecoveryStatus; reason?: string }>(entries);
    },
  );

  return (
    <Dialog open={recoveryOpen()} onOpenChange={(open) => setRecoveryOpen(open)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Archived workspaces</DialogTitle>
        </DialogHeader>
        <Scroll class="max-h-[360px]">
          <If when={archived().length === 0}>
            <Text class="text-sm text-muted-foreground">Nothing is archived.</Text>
          </If>
          <Each of={archived()} key={(w) => w.id}>
            {(ws) => {
              const info = () => statuses()?.get(ws().id);
              const restorable = () =>
                info()?.status === "unarchive" || info()?.status === "restore";
              return (
                <View class="flex-row items-center gap-3 py-1.5">
                  <View class="min-w-0 flex-1">
                    <Text class="truncate text-sm text-foreground">{ws().title}</Text>
                    <Text class="truncate text-xs text-muted-foreground">
                      {info()?.reason ?? ws().path}
                    </Text>
                  </View>
                  <If when={info()} else={<Spinner size="sm" tint={token("muted-foreground")} />}>
                    {(result) => (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!restorable()}
                        onPress={() => store.restoreWorkspace(ws().id)}
                      >
                        {RECOVERY_ACTIONS[result().status]}
                      </Button>
                    )}
                  </If>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </DialogContent>
    </Dialog>
  );
}
