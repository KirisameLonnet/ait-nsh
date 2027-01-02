// Collapsible commit history section docked below the changed files tree.
// Matches `vendor/ait/apps/mobile/src/git/commits-section/commits-section.tsx`.

import { batch, computed, effect, Scroll, signal, Text, token, View } from "nsh";

import { diffRevision, formatPanelError } from "@/panels/files";
import {
  Button,
  Spinner,
  tooltipBubble,
  Icon,
  ChevronRightIcon,
  ChevronDownIcon,
} from "@/ui";

import { type CommitEntry, formatGitError, useGitPort } from "./git-port";

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return `${Math.floor(days / 30)}mo`;
}

export function CommitsSection(props: {
  readonly workspaceId: string;
  readonly onCommitPress: (sha: string) => void;
}) {
  const git = useGitPort();
  const collapsed = signal(true);
  const loading = signal(false);
  const error = signal<string | null>(null);
  const baseRef = signal<string | null>(null);
  const allCommits = signal<readonly CommitEntry[]>([]);
  const loaded = signal(false);

  const workspaceCommits = computed(() =>
    allCommits().filter((commit) => commit.isOnBase !== true),
  );

  let reqSeq = 0;
  const load = async () => {
    if (!git) return;
    const seq = ++reqSeq;
    batch(() => {
      loading.set(true);
      error.set(null);
    });
    try {
      const result = await git.listCommits(props.workspaceId);
      if (seq !== reqSeq) return;
      batch(() => {
        baseRef.set(result.baseRef);
        allCommits.set(result.commits);
        loaded.set(true);
        loading.set(false);
      });
    } catch (cause) {
      if (seq !== reqSeq) return;
      batch(() => {
        error.set(formatGitError(cause));
        loading.set(false);
      });
    }
  };

  effect(() => {
    void props.workspaceId;
    void diffRevision(props.workspaceId);
    if (!collapsed() && git) {
      queueMicrotask(() => void load());
    }
  });

  const toggle = () => {
    const next = !collapsed();
    collapsed.set(next);
    if (!next && git) {
      void load();
    }
  };

  return (
    <If when={git}>
      <View class="bg-background pt-2">
        <View
          role="button"
          accessibilityState={{ expanded: !collapsed() }}
          onPress={toggle}
          class="flex-row items-center gap-2 px-3 py-2 active:bg-muted"
        >
          <Icon
            icon={collapsed() ? ChevronRightIcon : ChevronDownIcon}
            size={14}
            tint={token("muted-foreground")}
          />
          <Text class="text-xs font-medium text-foreground">Commits</Text>
          <If when={loaded()}>
            <Text class="text-xs text-muted-foreground">{workspaceCommits().length}</Text>
          </If>
        </View>

        <If when={!collapsed()}>
          <View class="max-h-56 pb-2">
            <If when={loading() && !loaded()}>
              <View class="items-center justify-center py-4">
                <Spinner tint={token("muted-foreground")} />
              </View>
            </If>

            <If when={error()}>
              {(msg) => {
                const err = () => formatPanelError(msg());
                return (
                  <View class="gap-2 px-3 py-2">
                    <View
                      tooltip={err().detail ? tooltipBubble(err().detail!) : undefined}
                      class="flex-row items-center gap-1.5"
                    >
                      <If when={err().isConnectionIssue}>
                        <Spinner diameter={10} tint={token("muted-foreground")} />
                      </If>
                      <Text
                        class={`min-w-0 flex-1 text-xs ${
                          err().isConnectionIssue ? "text-muted-foreground" : "text-destructive"
                        }`}
                      >
                        {err().summary}
                      </Text>
                    </View>
                    <View class="flex-row">
                      <Button size="sm" variant="ghost" onPress={() => void load()}>
                        Retry
                      </Button>
                    </View>
                  </View>
                );
              }}
            </If>

            <If when={loaded() && !error() && workspaceCommits().length === 0}>
              <Text class="px-3 py-2 text-xs text-muted-foreground">
                {`No commits ahead of ${baseRef() ?? "base"}`}
              </Text>
            </If>

            <If when={workspaceCommits().length > 0}>
              <Scroll class="max-h-48">
                <Each of={workspaceCommits()} key={(c) => c.sha}>
                  {(commit) => (
                    <View
                      role="button"
                      onPress={() => props.onCommitPress(commit().sha)}
                      class="flex-row items-center gap-2 px-3 py-1.5 active:bg-muted"
                    >
                      <View
                        class={`size-2 rounded-full ${
                          commit().isOnRemote ? "bg-muted-foreground" : "bg-primary"
                        }`}
                      />
                      <Text class="w-16 font-mono text-xs text-muted-foreground">
                        {commit().shortSha}
                      </Text>
                      <Text class="min-w-0 flex-1 truncate text-xs text-foreground">
                        {commit().subject}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        {formatRelativeTime(commit().authorDate)}
                      </Text>
                    </View>
                  )}
                </Each>
              </Scroll>
            </If>
          </View>
        </If>
      </View>
    </If>
  );
}
