// New workspace wizard (Host → Project → Base → Isolation) and the archived-workspace recovery list.

import {
  batch,
  computed,
  effect,
  horizontalSizeClass,
  resource,
  Scroll,
  signal,
  Text,
  token,
  untracked,
  View,
} from "nsh";

import {
  AitStoreContext,
  DaemonClientContext,
  type WorkspaceIsolationMode,
  type WorkspaceRecoveryStatus,
} from "@/contracts";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Spinner,
  toast,
} from "@/ui";

import {
  availableIsolations,
  effectiveIsolation,
  type IsolationAvailability,
  SUPER_WORKSPACE_MAX_PROJECTS,
} from "./isolation";
import { ISOLATION_TITLES } from "./model";
import {
  newWorkspaceOpen,
  newWorkspacePreset,
  recoveryOpen,
  setNewWorkspaceOpen,
  setRecoveryOpen,
} from "./state";

const STEPS = ["Host", "Project", "Base branch", "Isolation"] as const;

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

/** A selectable line of a wizard step or filter list. */
export function ChoiceRow(props: {
  title: string;
  hint?: string;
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
      <View class="min-w-0 flex-1">
        <Text class="text-sm text-foreground">{props.title}</Text>
        <If when={props.hint}>
          {(hint) => <Text class="text-xs text-muted-foreground">{hint()}</Text>}
        </If>
      </View>
      <If when={props.selected}>
        <View class="size-1.5 rounded-full bg-primary" />
      </If>
    </View>
  );
}

export function NewWorkspaceFlow() {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const step = signal(0);
  const serverId = signal<string | null>(null);
  const projectId = signal<string | null>(null);
  const baseBranch = signal("");
  const branchName = signal("");
  const isolation = signal<WorkspaceIsolationMode>("worktree");
  const prompt = signal("");
  const creating = signal(false);
  const error = signal<string | null>(null);
  // The host reports a created workspace some time after the RPC resolves; select it then.
  const awaiting = signal<{ serverId: string; workspaceId: string } | null>(null);
  /** The projects picked for a super workspace; null until the user picks. */
  const picked = signal<readonly string[] | null>(null);

  // Counts openings, so a request left behind by a cancelled one cannot touch the next.
  let opening = 0;
  effect(() => {
    if (!newWorkspaceOpen()) return;
    opening += 1;
    const preset = untracked(newWorkspacePreset);
    batch(() => {
      // Opened for a project: only the base and the isolation are left to choose.
      step.set(preset ? 2 : 0);
      serverId.set(preset?.serverId ?? untracked(() => store.activeServerId()));
      projectId.set(preset?.projectId ?? null);
      picked.set(null);
      baseBranch.set("");
      branchName.set("");
      prompt.set("");
      creating.set(false);
      error.set(null);
    });
  });

  effect(() => {
    const target = awaiting();
    if (!target || !store.workspaces().some((w) => w.id === target.workspaceId)) return;
    batch(() => {
      awaiting.set(null);
      store.selectWorkspace(target.serverId, target.workspaceId);
    });
  });

  const projects = computed(() => {
    const id = serverId();
    return id ? store.projects(id).filter((p) => !p.superGroup) : [];
  });
  const project = () => projects().find((p) => p.id === projectId());

  // The live status of the chosen directory; until it is read, the Host's record stands in.
  const probe = resource(
    () => {
      const found = project();
      return newWorkspaceOpen() && found?.rootPath ? `${found.serverId}\n${found.rootPath}` : null;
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
  const effective = () => effectiveIsolation(isolation(), availability());
  const copies = () => probed()?.copies === true;
  const toggleMember = (id: string) => {
    const current = members();
    if (current.includes(id)) picked.set(current.filter((one) => one !== id));
    else if (current.length < SUPER_WORKSPACE_MAX_PROJECTS) picked.set([...current, id]);
  };

  const branches = computed(() => {
    const project = projects().find((p) => p.id === projectId());
    const found = new Map<string, string | undefined>();
    if (project?.defaultBranch) found.set(project.defaultBranch, "Default branch");
    for (const ws of store.workspaces()) {
      if (ws.projectId !== projectId() || ws.serverId !== serverId() || !ws.branch) continue;
      found.set(ws.branch, ws.pr ? `PR #${ws.pr.number} · ${ws.pr.title}` : ws.title);
    }
    return [...found].map(([name, hint]) => ({ name, hint }));
  });

  const canAdvance = () => {
    if (step() === 0) return serverId() != null;
    if (step() === 1) return projectId() != null;
    if (step() === 3 && effective() === "super-workspace") return members().length > 0;
    return true;
  };

  const create = async () => {
    const host = serverId();
    const project = projectId();
    if (!host || !project || creating()) return;
    const mine = opening;
    const abandoned = () => mine !== opening || !newWorkspaceOpen();
    batch(() => {
      creating.set(true);
      error.set(null);
    });
    try {
      const { workspaceId } = await daemon.createWorkspace({
        serverId: host,
        projectId: project,
        isolation: effective(),
        // A copy and a super workspace pick their own starting point.
        baseBranch:
          copies() || effective() === "super-workspace" ? undefined : baseBranch().trim() || undefined,
        branchName:
          copies() || (effective() !== "worktree" && effective() !== "sandboxed-worktree")
            ? undefined
            : branchName().trim() || undefined,
        superProjectIds: effective() === "super-workspace" ? members() : undefined,
        initialPrompt: prompt().trim() || undefined,
      });
      // Created either way; only the wizard that asked for it closes and selects it.
      if (!abandoned()) {
        batch(() => {
          awaiting.set({ serverId: host, workspaceId });
          setNewWorkspaceOpen(false);
        });
      }
      toast("Workspace created");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (abandoned()) toast.error("Could not create the workspace", { description: message });
      else error.set(message);
    } finally {
      if (mine === opening) creating.set(false);
    }
  };

  const body = () => (
    <View class="gap-3">
      <Text class="text-xs text-muted-foreground">
        Step {step() + 1} of {STEPS.length} · {STEPS[step()]}
      </Text>
      <Scroll class="max-h-[320px]">
        <If when={step() === 0}>
          <Each of={store.hosts()} key={(h) => h.id}>
            {(host) => (
              <ChoiceRow
                title={host().name}
                hint={store.hostSnapshot(host().id)?.status ?? "offline"}
                selected={serverId() === host().id}
                onPress={() =>
                  batch(() => {
                    if (serverId() !== host().id) projectId.set(null);
                    serverId.set(host().id);
                  })
                }
              />
            )}
          </Each>
        </If>
        <If when={step() === 1}>
          <Each of={projects()} key={(p) => p.id}>
            {(project) => (
              <ChoiceRow
                title={project().name}
                hint={project().rootPath}
                selected={projectId() === project().id}
                onPress={() => {
                  projectId.set(project().id);
                  baseBranch.set(project().defaultBranch ?? "");
                }}
              />
            )}
          </Each>
          <If when={projects().length === 0}>
            <Text class="text-sm text-muted-foreground">This host has no projects yet.</Text>
          </If>
        </If>
        <If when={step() === 2}>
          <View class="gap-2">
            <Input
              placeholder="Branch name"
              accessibilityLabel="Base branch"
              value={baseBranch()}
              onValueChange={(value) => baseBranch.set(value)}
            />
            <Each of={branches()} key={(b) => b.name}>
              {(branch) => (
                <ChoiceRow
                  title={branch().name}
                  hint={branch().hint}
                  selected={baseBranch() === branch().name}
                  onPress={() => baseBranch.set(branch().name)}
                />
              )}
            </Each>
          </View>
        </If>
        <If when={step() === 3}>
          <View class="gap-2">
            <View>
              <Each of={availableIsolations(availability())} key={(mode) => mode}>
                {(mode) => {
                  const copy = () => (copies() ? COPY_TITLES[mode()] : undefined);
                  return (
                    <ChoiceRow
                      title={copy()?.[0] ?? ISOLATION_TITLES[mode()]}
                      hint={copy()?.[1] ?? ISOLATION_HINTS[mode()]}
                      selected={effective() === mode()}
                      onPress={() => isolation.set(mode())}
                    />
                  );
                }}
              </Each>
            </View>
            <If when={effective() === "super-workspace"}>
              <View class="gap-1">
                <Text class="text-xs text-muted-foreground">Projects</Text>
                <Each of={candidates()} key={(p) => p.id}>
                  {(candidate) => (
                    <Checkbox
                      checked={members().includes(candidate().id)}
                      onCheckedChange={() => toggleMember(candidate().id)}
                    >
                      {candidate().name}
                    </Checkbox>
                  )}
                </Each>
              </View>
            </If>
            <If when={!copies() && (effective() === "worktree" || effective() === "sandboxed-worktree")}>
              <Input
                placeholder="Branch name (optional)"
                accessibilityLabel="New branch name"
                value={branchName()}
                onValueChange={(value) => branchName.set(value)}
              />
            </If>
            <Input
              placeholder="First prompt (optional)"
              accessibilityLabel="First prompt"
              value={prompt()}
              onValueChange={(value) => prompt.set(value)}
            />
          </View>
        </If>
      </Scroll>
      <If when={error()}>
        {(message) => <Text class="text-sm text-destructive">{message()}</Text>}
      </If>
      <View class="flex-row items-center justify-end gap-2">
        <If when={creating()}>
          <Spinner size="sm" tint={token("muted-foreground")} />
        </If>
        <Button
          variant="ghost"
          onPress={() => {
            if (step() === 0) setNewWorkspaceOpen(false);
            else step.update((n) => n - 1);
          }}
        >
          {step() === 0 ? "Cancel" : "Back"}
        </Button>
        <Button
          disabled={!canAdvance() || creating()}
          onPress={() => {
            if (step() < STEPS.length - 1) step.update((n) => n + 1);
            else void create();
          }}
        >
          {step() === STEPS.length - 1 ? "Create" : "Next"}
        </Button>
      </View>
    </View>
  );

  return (
    <If
      when={horizontalSizeClass() === "compact"}
      else={
        <Dialog open={newWorkspaceOpen()} onOpenChange={(open) => setNewWorkspaceOpen(open)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>New workspace</DialogTitle>
            </DialogHeader>
            {body()}
          </DialogContent>
        </Dialog>
      }
    >
      <Sheet open={newWorkspaceOpen()} onOpenChange={(open) => setNewWorkspaceOpen(open)}>
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>New workspace</SheetTitle>
          </SheetHeader>
          {body()}
        </SheetContent>
      </Sheet>
    </If>
  );
}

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
                    <Text class="truncate text-sm text-foreground">
                      {ws().title}
                    </Text>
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
