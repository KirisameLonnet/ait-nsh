// GitHub clone, Create Directory, and shared host-directory suggestion helpers for Add Project.
// Matches `vendor/ait/apps/mobile/src/components/add-project-flow.tsx` and
// `vendor/ait/apps/mobile/src/i18n/resources/en/add-project-flow.ts`.

import { batch, cleanup, computed, effect, resource, Scroll, signal, Text, token, View } from "nsh";
import { FileDialog, isAvailable as desktopAvailable } from "nsh/desktop";

import { AitStoreContext, DaemonClientContext, type ProjectDescriptor } from "@/contracts";
import { Badge, Button, FolderIcon, Icon, Input, Progress, SearchInput, Spinner } from "@/ui";

import {
  type CloneProgressEvent,
  type CloneProgressPhase,
  formatProjectCreateError,
  type GithubRepository,
  type ProjectCreatePort,
} from "./project-create-port";

const CLONE_PHASE_LABELS: Record<CloneProgressPhase, string> = {
  starting: "Starting clone...",
  counting: "Counting objects...",
  compressing: "Compressing objects...",
  receiving: "Receiving objects...",
  resolving: "Resolving deltas...",
  checkout: "Checking out files...",
  registering: "Registering project...",
};

/** Remembers the last clone parent folder per host across dialog openings. */
const lastCloneParentByHost = new Map<string, string>();

/** Normalizes trailing slashes (except root `/` or drive root) for path comparisons. */
export function normalizeDirectoryPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return trimmed;
  return trimmed.replace(/[/\\]+$/, "");
}

/** Returns the parent directory of an absolute path, or null when none applies. */
export function parentDirectoryOf(raw: string): string | null {
  const normalized = normalizeDirectoryPath(raw);
  if (!normalized || normalized === "/") return null;
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (slash <= 0) return slash === 0 ? "/" : null;
  return normalized.slice(0, slash);
}

/** Joins a parent directory and a child folder name cleanly. */
export function joinDirectoryPath(parent: string, name: string): string {
  const base = normalizeDirectoryPath(parent);
  const child = name.trim().replace(/^[/\\]+/, "");
  if (!base) return child;
  if (!child) return base;
  return base === "/" ? `/${child}` : `${base}/${child}`;
}

/** Extracts the final path segment (e.g. `repo` from `owner/repo` or `https://.../owner/repo.git`). */
export function repositoryFolderName(repo: string): string {
  const cleaned = repo.trim().replace(/\.git$/i, "").replace(/[/\\]+$/, "");
  const segment = cleaned.split(/[/\\:]/).filter(Boolean).pop() ?? "";
  return segment;
}

/** Validates a new folder name; returns an error message or null when valid. */
export function validateDirectoryName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "Enter a directory name";
  if (name === "." || name === ".." || /[/\\]/.test(name)) {
    return "Directory name cannot be '.', '..', or contain '/' or '\\'";
  }
  return null;
}

/** Derives deduplicated parent directories from existing projects, putting `lastParent` first. */
export function recommendedParentDirectories(
  existingProjectPaths: readonly string[],
  lastParent?: string | null,
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (dir: string | null | undefined) => {
    if (!dir) return;
    const normalized = normalizeDirectoryPath(dir);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };
  push(lastParent);
  for (const path of existingProjectPaths) {
    push(parentDirectoryOf(path));
  }
  return out;
}

export interface DirectorySuggestionChoice {
  readonly path: string;
  readonly alreadyExists: boolean;
  readonly targetPath?: string;
}

/**
 * Merges server directory suggestions with recommended paths, filtering by query and marking
 * paths that already exist on the host (or whose `<parent>/<childName>` already exists).
 */
export function buildDirectoryChoices(input: {
  readonly query: string;
  readonly recommended: readonly string[];
  readonly serverPaths: readonly string[];
  readonly existingPaths: readonly string[];
  readonly childName?: string;
}): readonly DirectorySuggestionChoice[] {
  const existingSet = new Set(input.existingPaths.map(normalizeDirectoryPath).filter(Boolean));
  const query = input.query.trim().toLowerCase();
  const seen = new Set<string>();
  const ordered: string[] = [];

  for (const candidate of [...input.serverPaths, ...input.recommended]) {
    const normalized = normalizeDirectoryPath(candidate);
    if (!normalized || seen.has(normalized)) continue;
    if (query && !normalized.toLowerCase().includes(query)) continue;
    seen.add(normalized);
    ordered.push(normalized);
  }

  return ordered.map((path) => {
    const targetPath = input.childName ? joinDirectoryPath(path, input.childName) : undefined;
    const checkPath = targetPath ? normalizeDirectoryPath(targetPath) : path;
    return {
      path,
      targetPath,
      alreadyExists: existingSet.has(checkPath),
    };
  });
}

/** Builds manual HTTPS/SSH clone options when the user types an `owner/repo` string directly. */
export function manualGithubChoices(query: string): readonly {
  readonly id: string;
  readonly repo: string;
  readonly protocol?: "https" | "ssh";
  readonly label: string;
}[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  if (/^(?:https?:\/\/|git@|ssh:\/\/)/i.test(trimmed)) {
    return [{ id: `url:${trimmed}`, repo: trimmed, label: `Clone ${trimmed}` }];
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return [
      { id: `https:${trimmed}`, repo: trimmed, protocol: "https", label: `${trimmed} via HTTPS` },
      { id: `ssh:${trimmed}`, repo: trimmed, protocol: "ssh", label: `${trimmed} via SSH` },
    ];
  }
  return [];
}

/** Shared suggestion list for host directories across Existing / GitHub / New Directory modes. */
export function DirectorySuggestionList(props: {
  readonly choices: readonly DirectorySuggestionChoice[];
  readonly loading: boolean;
  readonly selectedPath: string;
  readonly onSelect: (path: string) => void;
}) {
  return (
    <If when={props.loading || props.choices.length > 0}>
      <Scroll class="max-h-36">
        <View class="gap-0.5">
          <If when={props.loading}>
            <View class="flex-row items-center gap-2 px-2 py-1.5">
              <Spinner size="sm" tint={token("muted-foreground")} />
              <Text class="text-xs text-muted-foreground">Searching directories…</Text>
            </View>
          </If>
          <Each of={props.choices} key={(item) => item.path}>
            {(item) => {
              const selected = () =>
                normalizeDirectoryPath(props.selectedPath) === normalizeDirectoryPath(item().path);
              return (
                <View
                  role="button"
                  accessibilityState={{ disabled: item().alreadyExists }}
                  onPress={() => {
                    if (!item().alreadyExists) props.onSelect(item().path);
                  }}
                  class="flex-row items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-ait-hover"
                  classList={{
                    "bg-ait-selected": selected(),
                    "opacity-55": item().alreadyExists,
                  }}
                >
                  <Icon icon={FolderIcon} size={14} tint={token("muted-foreground")} />
                  <View class="min-w-0 flex-1">
                    <Text class="truncate text-xs text-foreground">
                      {item().targetPath ?? item().path}
                    </Text>
                    <If when={item().targetPath}>
                      <Text class="truncate text-[11px] text-muted-foreground">
                        Parent directory: {item().path}
                      </Text>
                    </If>
                  </View>
                  <If when={item().alreadyExists}>
                    <Badge size="sm" variant="outline">
                      Already exists
                    </Badge>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </If>
  );
}

export function GithubCloneForm(props: {
  readonly serverId: string;
  readonly isLocal: boolean;
  readonly port: ProjectCreatePort;
  readonly onCreated: (project: ProjectDescriptor | null, path: string) => void;
  readonly onCancel: () => void;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const query = signal("");
  const debouncedQuery = signal("");
  const selectedRepo = signal("");
  const selectedProtocol = signal<"https" | "ssh" | undefined>(undefined);
  const targetDirectory = signal(lastCloneParentByHost.get(props.serverId) ?? "");
  const searching = signal(false);
  const repos = signal<readonly GithubRepository[]>([]);
  const searchNotice = signal<string | null>(null);
  const cloning = signal(false);
  const progress = signal<CloneProgressEvent | null>(null);
  const elapsedSeconds = signal(0);
  const error = signal<string | null>(null);

  // Debounce repository query for live search (no explicit Search button).
  effect(() => {
    const next = query();
    const timer = setTimeout(() => debouncedQuery.set(next), 250);
    return () => clearTimeout(timer);
  });

  // Track elapsed clone duration while cloning is active.
  effect(() => {
    if (!cloning()) {
      elapsedSeconds.set(0);
      return;
    }
    const startedAt = Date.now();
    elapsedSeconds.set(0);
    const timer = setInterval(() => {
      elapsedSeconds.set(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  });

  let searchSeq = 0;
  const search = async (searchText: string) => {
    const q = searchText.trim();
    const seq = ++searchSeq;
    batch(() => {
      searching.set(true);
      searchNotice.set(null);
    });
    try {
      const result = await props.port.searchGithubRepos(props.serverId, q, 20);
      if (seq !== searchSeq) return;
      if (result.status === "success") {
        batch(() => {
          repos.set(result.repositories);
          searching.set(false);
        });
      } else {
        batch(() => {
          repos.set([]);
          searchNotice.set(result.error);
          searching.set(false);
        });
      }
    } catch (cause) {
      if (seq !== searchSeq) return;
      batch(() => {
        repos.set([]);
        searchNotice.set(formatProjectCreateError(cause));
        searching.set(false);
      });
    }
  };

  effect(() => {
    const srv = props.serverId;
    const q = debouncedQuery();
    void srv;
    queueMicrotask(() => void search(q));
  });

  const existingPaths = computed(() =>
    store.projects(props.serverId).map((p) => p.rootPath),
  );
  const recommendedParents = computed(() =>
    recommendedParentDirectories(existingPaths(), lastCloneParentByHost.get(props.serverId)),
  );
  const dirSuggestions = resource(
    () => (daemon.suggestHostDirectories ? `${props.serverId}\n${targetDirectory()}` : null),
    async (key) => {
      const [srv, q] = key.split("\n") as [string, string];
      try {
        return (await daemon.forServer(srv).suggestHostDirectories?.(srv, q, 20)) ?? [];
      } catch {
        return [];
      }
    },
  );
  const repoValue = () => selectedRepo().trim() || query().trim();
  const repoFolder = () => repositoryFolderName(repoValue());

  const parentChoices = computed(() =>
    buildDirectoryChoices({
      query: targetDirectory(),
      recommended: recommendedParents(),
      serverPaths: dirSuggestions.error() ? [] : (dirSuggestions() ?? []),
      existingPaths: [...existingPaths(), ...(dirSuggestions.error() ? [] : (dirSuggestions() ?? []))],
      childName: repoFolder() || undefined,
    }),
  );

  const destinationConflict = computed(() => {
    const target = targetDirectory().trim();
    const folder = repoFolder();
    if (!target || !folder) return false;
    const dest = normalizeDirectoryPath(joinDirectoryPath(target, folder));
    return existingPaths().some((p) => normalizeDirectoryPath(p) === dest);
  });

  const manualOptions = computed(() => {
    const q = query().trim().toLowerCase();
    const exact = repos().some(
      (r) => r.nameWithOwner.toLowerCase() === q || r.cloneUrl.toLowerCase() === q,
    );
    return exact ? [] : manualGithubChoices(query());
  });

  const browseTarget = async () => {
    if (!desktopAvailable || !props.isLocal) return;
    try {
      const picked = await FileDialog.openFolder({ title: "Choose destination directory" });
      if (picked) targetDirectory.set(picked);
    } catch (cause) {
      error.set(formatProjectCreateError(cause));
    }
  };

  const submit = async () => {
    const repo = repoValue();
    const target = targetDirectory().trim();
    if (!repo || !target || cloning() || destinationConflict()) return;
    batch(() => {
      cloning.set(true);
      error.set(null);
      progress.set({ repo, phase: "starting", percent: 0 });
    });
    try {
      const result = await props.port.cloneGithubRepo(props.serverId, {
        repo,
        targetDirectory: target,
        cloneProtocol: selectedProtocol(),
        onProgress: (ev) => progress.set(ev),
      });
      lastCloneParentByHost.set(props.serverId, target);
      if (result.project) store.upsertProject(result.project);
      props.onCreated(result.project, result.checkoutPath);
    } catch (cause) {
      error.set(formatProjectCreateError(cause));
    } finally {
      cloning.set(false);
    }
  };

  const cloneDestinationPreview = () => {
    const target = targetDirectory().trim();
    const folder = repoFolder();
    if (!target) return "";
    return folder ? joinDirectoryPath(target, folder) : target;
  };

  return (
    <View class="gap-3">
      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Repository</Text>
        <SearchInput
          placeholder="Search or enter owner/repo or GitHub URL..."
          accessibilityLabel="GitHub repository"
          value={query()}
          disabled={cloning()}
          onValueChange={(value) => {
            query.set(value);
            selectedRepo.set("");
            selectedProtocol.set(undefined);
          }}
          onSubmit={() => void search(query())}
        />
      </View>

      <If when={searching()}>
        <View class="items-center justify-center py-2">
          <Spinner tint={token("muted-foreground")} />
        </View>
      </If>

      <If when={searchNotice()}>
        {(msg) => <Text class="text-xs text-muted-foreground">{msg()}</Text>}
      </If>

      <If when={!searching() && (manualOptions().length > 0 || repos().length > 0)}>
        <Scroll class="max-h-36">
          <View class="gap-1">
            <Each of={manualOptions()} key={(item) => item.id}>
              {(item) => (
                <View
                  role="button"
                  onPress={() => {
                    batch(() => {
                      selectedRepo.set(item().repo);
                      selectedProtocol.set(item().protocol);
                      error.set(null);
                    });
                  }}
                  class="flex-row items-center justify-between gap-2 rounded-md px-3 py-2 hover:bg-ait-hover"
                  classList={{
                    "bg-ait-selected":
                      selectedRepo() === item().repo && selectedProtocol() === item().protocol,
                  }}
                >
                  <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {item().label}
                  </Text>
                </View>
              )}
            </Each>
            <Each of={repos()} key={(r) => r.id}>
              {(repo) => (
                <View
                  role="button"
                  onPress={() => {
                    batch(() => {
                      selectedRepo.set(repo().nameWithOwner);
                      selectedProtocol.set(undefined);
                      query.set(repo().nameWithOwner);
                      error.set(null);
                    });
                  }}
                  class="gap-0.5 rounded-md px-3 py-2 hover:bg-ait-hover"
                  classList={{
                    "bg-ait-selected": selectedRepo() === repo().nameWithOwner,
                  }}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                      {repo().nameWithOwner}
                    </Text>
                    <Badge size="sm" variant="outline">
                      {repo().visibility}
                    </Badge>
                  </View>
                  <If when={repo().description}>
                    {(desc) => (
                      <Text class="truncate text-xs text-muted-foreground">{desc()}</Text>
                    )}
                  </If>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>

      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Destination directory</Text>
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <SearchInput
              placeholder="Search parent directories or enter a path..."
              accessibilityLabel="Clone destination directory"
              value={targetDirectory()}
              disabled={cloning()}
              onValueChange={(value) => {
                targetDirectory.set(value);
                error.set(null);
              }}
              onSubmit={() => void submit()}
            />
          </View>
          <If when={desktopAvailable && props.isLocal}>
            <Button size="sm" variant="outline" disabled={cloning()} onPress={() => void browseTarget()}>
              Browse…
            </Button>
          </If>
        </View>
        <If when={destinationConflict()}>
          <Text class="text-xs text-destructive">Already exists: {cloneDestinationPreview()}</Text>
        </If>
        <DirectorySuggestionList
          choices={parentChoices()}
          loading={dirSuggestions.loading()}
          selectedPath={targetDirectory()}
          onSelect={(path) => {
            targetDirectory.set(path);
            error.set(null);
          }}
        />
      </View>

      <If when={cloning() && progress() ? progress() : null}>
        {(ev) => (
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-xs text-muted-foreground">{CLONE_PHASE_LABELS[ev().phase]}</Text>
              <Text class="text-xs text-muted-foreground">
                {`${ev().percent}% · ${elapsedSeconds()}s`}
              </Text>
            </View>
            <If when={cloneDestinationPreview()}>
              {(dest) => (
                <Text class="truncate text-xs text-muted-foreground">
                  {ev().repo} into {dest()}
                </Text>
              )}
            </If>
            <Progress value={ev().percent} />
          </View>
        )}
      </If>

      <If when={error()}>
        {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
      </If>

      <View class="flex-row justify-end gap-2 pt-2">
        <Button variant="ghost" disabled={cloning()} onPress={props.onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!repoValue() || !targetDirectory().trim() || destinationConflict() || cloning()}
          onPress={() => void submit()}
        >
          {cloning() ? "Cloning..." : "Clone"}
        </Button>
      </View>
    </View>
  );
}

export function CreateDirectoryForm(props: {
  readonly serverId: string;
  readonly isLocal: boolean;
  readonly port: ProjectCreatePort;
  readonly onCreated: (project: ProjectDescriptor | null, path: string) => void;
  readonly onCancel: () => void;
}) {
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const parentPath = signal("");
  const name = signal("");
  const creating = signal(false);
  const error = signal<string | null>(null);

  const existingPaths = computed(() =>
    store.projects(props.serverId).map((p) => p.rootPath),
  );
  const recommendedParents = computed(() => recommendedParentDirectories(existingPaths()));
  const dirSuggestions = resource(
    () => (daemon.suggestHostDirectories ? `${props.serverId}\n${parentPath()}` : null),
    async (key) => {
      const [srv, q] = key.split("\n") as [string, string];
      try {
        return (await daemon.forServer(srv).suggestHostDirectories?.(srv, q, 20)) ?? [];
      } catch {
        return [];
      }
    },
  );
  const parentChoices = computed(() =>
    buildDirectoryChoices({
      query: parentPath(),
      recommended: recommendedParents(),
      serverPaths: dirSuggestions.error() ? [] : (dirSuggestions() ?? []),
      existingPaths: [],
    }),
  );

  const nameValidationError = computed(() => {
    const raw = name();
    return raw.length === 0 ? null : validateDirectoryName(raw);
  });
  const previewPath = computed(() => {
    const parent = parentPath().trim();
    const dirName = name().trim();
    if (!parent || !dirName || validateDirectoryName(dirName) != null) return null;
    return joinDirectoryPath(parent, dirName);
  });
  const alreadyExists = computed(() => {
    const target = previewPath();
    if (!target) return false;
    const normalized = normalizeDirectoryPath(target);
    return existingPaths().some((p) => normalizeDirectoryPath(p) === normalized);
  });

  const browseParent = async () => {
    if (!desktopAvailable || !props.isLocal) return;
    try {
      const picked = await FileDialog.openFolder({ title: "Choose parent directory" });
      if (picked) parentPath.set(picked);
    } catch (cause) {
      error.set(formatProjectCreateError(cause));
    }
  };

  const submit = async () => {
    const parent = parentPath().trim();
    const dirName = name().trim();
    if (!parent) {
      error.set("Choose a parent directory");
      return;
    }
    const invalid = validateDirectoryName(dirName);
    if (invalid) {
      error.set(invalid);
      return;
    }
    if (alreadyExists()) {
      error.set("Already exists");
      return;
    }
    if (creating()) return;
    batch(() => {
      creating.set(true);
      error.set(null);
    });
    try {
      const result = await props.port.createDirectory(props.serverId, parent, dirName);
      if (result.project) store.upsertProject(result.project);
      props.onCreated(result.project, result.directoryPath);
    } catch (cause) {
      error.set(formatProjectCreateError(cause));
    } finally {
      creating.set(false);
    }
  };

  cleanup(() => {});

  return (
    <View class="gap-3">
      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Parent directory</Text>
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <SearchInput
              placeholder="Search parent directories or enter a path..."
              accessibilityLabel="Parent directory"
              value={parentPath()}
              disabled={creating()}
              onValueChange={(value) => {
                parentPath.set(value);
                error.set(null);
              }}
            />
          </View>
          <If when={desktopAvailable && props.isLocal}>
            <Button size="sm" variant="outline" disabled={creating()} onPress={() => void browseParent()}>
              Browse…
            </Button>
          </If>
        </View>
        <DirectorySuggestionList
          choices={parentChoices()}
          loading={dirSuggestions.loading()}
          selectedPath={parentPath()}
          onSelect={(path) => {
            parentPath.set(path);
            error.set(null);
          }}
        />
      </View>

      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Directory name</Text>
        <Input
          placeholder="my-project"
          accessibilityLabel="Directory name"
          value={name()}
          disabled={creating()}
          onValueChange={(value) => {
            name.set(value);
            error.set(null);
          }}
          onSubmit={() => void submit()}
        />
        <If when={previewPath()}>
          {(path) => (
            <Text class="truncate text-xs text-muted-foreground">
              Will create: {path()}
            </Text>
          )}
        </If>
        <If when={alreadyExists()}>
          <Text class="text-xs text-destructive">Already exists</Text>
        </If>
      </View>

      <If when={error() ?? nameValidationError()}>
        {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
      </If>

      <View class="flex-row justify-end gap-2 pt-2">
        <Button variant="ghost" disabled={creating()} onPress={props.onCancel}>
          Cancel
        </Button>
        <Button
          disabled={
            !parentPath().trim() ||
            !name().trim() ||
            nameValidationError() != null ||
            alreadyExists() ||
            creating()
          }
          onPress={() => void submit()}
        >
          {creating() ? "Creating..." : "Create"}
        </Button>
      </View>
    </View>
  );
}
