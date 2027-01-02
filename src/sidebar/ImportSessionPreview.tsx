// Strictly read-only history preview pane for external provider sessions.
// Mirrors upstream `session-preview-sheet.tsx`: no import, resume, or writer activation here.

import { computed, effect, Scroll, signal, Text, token, View } from "nsh";
import { TextView } from "nsh/base";

import type { ImportableSession } from "@/contracts";
import { ArrowLeftIcon, Badge, Button, EyeIcon, Icon, Spinner } from "@/ui";

import {
  type ImportPreviewEntry,
  ImportSessionPreviewPortContext,
} from "./import-preview-port";

export interface ImportSessionPreviewProps {
  readonly serverId: string;
  readonly session: ImportableSession;
  readonly onBack: () => void;
}

function toolStatusLabel(status: Extract<ImportPreviewEntry, { kind: "tool" }>["status"]): string {
  switch (status) {
    case "running":
      return "running";
    case "failed":
      return "failed";
    case "canceled":
      return "canceled";
    default:
      return "completed";
  }
}

export function ImportSessionPreview(props: ImportSessionPreviewProps) {
  const port = ImportSessionPreviewPortContext();
  const entries = signal<readonly ImportPreviewEntry[]>([]);
  const active = signal(false);
  const olderCursor = signal<string | null>(null);
  const hasOlder = signal(false);
  const loading = signal(false);
  const loadingOlder = signal(false);
  const error = signal<string | null>(null);
  const retryTick = signal(0);
  let generation = 0;

  const supported = computed(() => Boolean(port?.canPreview(props.serverId)));

  const fetchPage = async (cursor?: string) => {
    if (!port || !supported()) return;
    const reqGen = ++generation;
    const isOlder = cursor != null;
    if (isOlder) loadingOlder.set(true);
    else {
      loading.set(true);
      error.set(null);
      entries.set([]);
      olderCursor.set(null);
      hasOlder.set(false);
      active.set(false);
    }

    try {
      const result = await port.loadPreview({
        serverId: props.serverId,
        providerId: props.session.providerId,
        providerHandleId: props.session.providerHandleId,
        cwd: props.session.cwd,
        cursor,
        limit: 50,
      });
      if (reqGen !== generation) return;
      entries.set(isOlder ? [...result.entries, ...entries()] : result.entries);
      active.set(result.active);
      olderCursor.set(result.olderCursor);
      hasOlder.set(result.hasOlder);
      error.set(null);
    } catch (cause) {
      if (reqGen !== generation) return;
      error.set(cause instanceof Error ? cause.message : "Could not read the session history.");
    } finally {
      if (reqGen === generation) {
        loading.set(false);
        loadingOlder.set(false);
      }
    }
  };

  effect(() => {
    void retryTick();
    void props.serverId;
    void props.session.providerId;
    void props.session.providerHandleId;
    void props.session.cwd;
    if (!supported()) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void fetchPage();
    });
    return () => {
      cancelled = true;
      generation += 1;
    };
  });

  return (
    <View class="gap-3">
      <View class="flex-row items-center gap-2">
        <Button size="sm" variant="ghost" icon={ArrowLeftIcon} onPress={props.onBack}>
          Back
        </Button>
        <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {props.session.title || "Untitled session"}
        </Text>
        <Badge size="sm" tone="neutral">
          {props.session.providerLabel ?? props.session.providerId}
        </Badge>
      </View>

      <If when={active()}>
        <View class="flex-row items-center gap-2 rounded-lg bg-muted/45 px-3 py-2">
          <Icon icon={EyeIcon} size={14} tint={token("muted-foreground")} />
          <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
            This session has an unfinished turn. Preview is read-only and does not resume it.
          </Text>
        </View>
      </If>

      <Scroll class="max-h-[380px] rounded-xl bg-muted/35">
        <View class="gap-3 p-3.5">
          <If
            when={supported()}
            else={
              <Text class="py-8 text-center text-xs text-muted-foreground">
                This host does not support read-only session previews.
              </Text>
            }
          >
            <If
              when={!loading()}
              else={
                <View class="items-center gap-2 py-8">
                  <Spinner size="sm" tint={token("muted-foreground")} />
                  <Text class="text-xs text-muted-foreground">Loading session preview…</Text>
                </View>
              }
            >
              <If
                when={!error()}
                else={
                  <View class="items-center gap-2 py-8">
                    <Text class="text-center text-xs text-destructive">
                      {error() ?? "Could not read the session history."}
                    </Text>
                    <Button
                      size="sm"
                      variant="secondary"
                      onPress={() => retryTick.update((n) => n + 1)}
                    >
                      Retry
                    </Button>
                  </View>
                }
              >
                <If when={hasOlder() ? olderCursor() : null}>
                  {(cursor) => (
                    <View class="items-center pb-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={loadingOlder()}
                        onPress={() => void fetchPage(cursor())}
                      >
                        {loadingOlder() ? "Loading older messages..." : "Load older messages"}
                      </Button>
                    </View>
                  )}
                </If>
                <If
                  when={entries().length > 0}
                  else={
                    <Text class="py-8 text-center text-xs text-muted-foreground">
                      No displayable history in this session.
                    </Text>
                  }
                >
                  <Each of={entries()} key={(entry) => entry.key}>
                    {(entry) => (
                      <View class="gap-1">
                        <If when={entry().kind === "user"}>
                          <View class="gap-0.5 rounded-lg bg-muted/60 px-3 py-2">
                            <Text class="text-xs font-medium text-muted-foreground">You</Text>
                            <Text class="text-sm text-foreground" style={{ userSelect: "text" }}>
                              {(entry() as Extract<ImportPreviewEntry, { kind: "user" }>).text}
                            </Text>
                          </View>
                        </If>
                        <If when={entry().kind === "assistant"}>
                          <View class="gap-1 px-1 py-0.5">
                            <Text class="text-xs font-medium text-muted-foreground">
                              Assistant
                            </Text>
                            <TextView
                              markdown={
                                (entry() as Extract<ImportPreviewEntry, { kind: "assistant" }>).text
                              }
                              selectable
                            />
                          </View>
                        </If>
                        <If when={entry().kind === "reasoning"}>
                          <View class="px-2 py-1">
                            <Text
                              class="text-xs italic text-muted-foreground"
                              style={{ userSelect: "text" }}
                            >
                              {(entry() as Extract<ImportPreviewEntry, { kind: "reasoning" }>).text}
                            </Text>
                          </View>
                        </If>
                        <If when={entry().kind === "todo"}>
                          <View class="gap-0.5 px-2 py-1">
                            <Each
                              of={
                                (entry() as Extract<ImportPreviewEntry, { kind: "todo" }>).items
                              }
                              key={(item, idx) => item.id ?? String(idx)}
                            >
                              {(todo) => (
                                <Text class="text-xs text-muted-foreground">
                                  {`${todo().completed ? "• " : "◦ "}${todo().text}`}
                                </Text>
                              )}
                            </Each>
                          </View>
                        </If>
                        <If when={entry().kind === "tool"}>
                          <View class="flex-row items-center gap-2 px-1 py-0.5">
                            <Text class="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                              {(entry() as Extract<ImportPreviewEntry, { kind: "tool" }>).name}
                            </Text>
                            <Text class="shrink-0 text-xs text-muted-foreground">
                              {toolStatusLabel(
                                (entry() as Extract<ImportPreviewEntry, { kind: "tool" }>).status,
                              )}
                            </Text>
                          </View>
                        </If>
                        <If when={entry().kind === "compacted"}>
                          <Text class="py-1 text-center text-xs text-muted-foreground">
                            Earlier context was compacted
                          </Text>
                        </If>
                        <If when={entry().kind === "notice"}>
                          <Text class="px-1 py-0.5 text-xs text-destructive">
                            {(entry() as Extract<ImportPreviewEntry, { kind: "notice" }>).text}
                          </Text>
                        </If>
                      </View>
                    )}
                  </Each>
                </If>
              </If>
            </If>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
