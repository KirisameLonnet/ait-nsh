// GitHub clone and Create Directory forms inside the New Project dialog.
// Matches `vendor/ait/apps/mobile/src/i18n/resources/en/add-project-flow.ts`.

import { batch, effect, Scroll, signal, Text, token, View } from "nsh";
import { FileDialog, isAvailable as desktopAvailable } from "nsh/desktop";

import { AitStoreContext, type ProjectDescriptor } from "@/contracts";
import { Badge, Button, Input, Progress, SegmentedControl, SegmentedControlItem, Spinner } from "@/ui";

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

export function GithubCloneForm(props: {
  readonly serverId: string;
  readonly isLocal: boolean;
  readonly port: ProjectCreatePort;
  readonly onCreated: (project: ProjectDescriptor | null, path: string) => void;
  readonly onCancel: () => void;
}) {
  const store = AitStoreContext();
  const query = signal("");
  const selectedRepo = signal("");
  const targetDirectory = signal("");
  const protocol = signal<"https" | "ssh">("https");
  const searching = signal(false);
  const repos = signal<readonly GithubRepository[]>([]);
  const searchNotice = signal<string | null>(null);
  const cloning = signal(false);
  const progress = signal<CloneProgressEvent | null>(null);
  const error = signal<string | null>(null);

  let searchSeq = 0;
  const search = async () => {
    const q = query().trim();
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
    void props.serverId;
    queueMicrotask(() => void search());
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

  const repoValue = () => selectedRepo().trim() || query().trim();

  const submit = async () => {
    const repo = repoValue();
    const target = targetDirectory().trim();
    if (!repo || !target || cloning()) return;
    batch(() => {
      cloning.set(true);
      error.set(null);
      progress.set({ repo, phase: "starting", percent: 0 });
    });
    try {
      const result = await props.port.cloneGithubRepo(props.serverId, {
        repo,
        targetDirectory: target,
        cloneProtocol: protocol(),
        onProgress: (ev) => progress.set(ev),
      });
      if (result.project) store.upsertProject(result.project);
      props.onCreated(result.project, result.checkoutPath);
    } catch (cause) {
      error.set(formatProjectCreateError(cause));
    } finally {
      cloning.set(false);
    }
  };

  return (
    <View class="gap-3">
      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Repository</Text>
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <Input
              placeholder="Search or enter owner/repo or GitHub URL..."
              accessibilityLabel="GitHub repository"
              value={query()}
              disabled={cloning()}
              onValueChange={(value) => {
                query.set(value);
                selectedRepo.set("");
              }}
              onSubmit={() => void search()}
            />
          </View>
          <Button size="sm" variant="outline" disabled={searching() || cloning()} onPress={() => void search()}>
            Search
          </Button>
        </View>
      </View>

      <If when={searching()}>
        <View class="items-center justify-center py-3">
          <Spinner tint={token("muted-foreground")} />
        </View>
      </If>

      <If when={searchNotice()}>
        {(msg) => <Text class="text-xs text-muted-foreground">{msg()}</Text>}
      </If>

      <If when={!searching() && repos().length > 0}>
        <Scroll class="max-h-36">
          <View class="gap-1">
            <Each of={repos()} key={(r) => r.id}>
              {(repo) => (
                <View
                  role="button"
                  onPress={() => {
                    batch(() => {
                      selectedRepo.set(repo().nameWithOwner);
                      query.set(repo().nameWithOwner);
                      error.set(null);
                    });
                  }}
                  class={`gap-0.5 rounded-md border px-3 py-2 ${
                    selectedRepo() === repo().nameWithOwner
                      ? "border-primary bg-accent"
                      : "border-border bg-card active:bg-muted"
                  }`}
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
        <Text class="text-xs text-muted-foreground">Clone protocol</Text>
        <SegmentedControl
          value={protocol()}
          onValueChange={(value) => {
            if (value === "https" || value === "ssh") protocol.set(value);
          }}
        >
          <SegmentedControlItem value="https">HTTPS</SegmentedControlItem>
          <SegmentedControlItem value="ssh">SSH</SegmentedControlItem>
        </SegmentedControl>
      </View>

      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Destination directory</Text>
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <Input
              placeholder="/path/to/destination"
              accessibilityLabel="Clone destination directory"
              value={targetDirectory()}
              disabled={cloning()}
              onValueChange={(value) => targetDirectory.set(value)}
              onSubmit={() => void submit()}
            />
          </View>
          <If when={desktopAvailable && props.isLocal}>
            <Button size="sm" variant="outline" disabled={cloning()} onPress={() => void browseTarget()}>
              Browse…
            </Button>
          </If>
        </View>
      </View>

      <If when={cloning() && progress() ? progress() : null}>
        {(ev) => (
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-xs text-muted-foreground">{CLONE_PHASE_LABELS[ev().phase]}</Text>
              <Text class="text-xs text-muted-foreground">{`${ev().percent}%`}</Text>
            </View>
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
          disabled={!repoValue() || !targetDirectory().trim() || cloning()}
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
  const parentPath = signal("");
  const name = signal("");
  const creating = signal(false);
  const error = signal<string | null>(null);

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
    if (!dirName) {
      error.set("Enter a directory name");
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

  return (
    <View class="gap-3">
      <View class="gap-1.5">
        <Text class="text-xs text-muted-foreground">Parent directory</Text>
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <Input
              placeholder="/path/to/parent"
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
      </View>

      <If when={error()}>
        {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
      </If>

      <View class="flex-row justify-end gap-2 pt-2">
        <Button variant="ghost" disabled={creating()} onPress={props.onCancel}>
          Cancel
        </Button>
        <Button
          disabled={!parentPath().trim() || !name().trim() || creating()}
          onPress={() => void submit()}
        >
          {creating() ? "Creating..." : "Create"}
        </Button>
      </View>
    </View>
  );
}
