// Read-only history preview pane shown before confirming session import.
// Mirrors upstream `importSession.sessionPreview` strings and behavior.

import { computed, effect, Scroll, signal, Text, token, View } from "nsh";

import type { ImportableSession } from "@/contracts";
import { Badge, Button, Spinner } from "@/ui";

import {
  type ImportPreviewEntry,
  ImportSessionPreviewPortContext,
} from "./import-preview-port";

export interface ImportSessionPreviewProps {
  readonly serverId: string;
  readonly session: ImportableSession;
  readonly importing: boolean;
  readonly onBack: () => void;
  readonly onConfirmImport: () => void;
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
        limit: 20,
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
      <View class="flex-row items-center justify-between gap-2">
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <Button size="sm" variant="ghost" onPress={props.onBack}>
            Back
          </Button>
          <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {props.session.title || "Untitled session"}
          </Text>
          <Badge size="sm" variant="outline">
            {props.session.providerLabel ?? props.session.providerId}
          </Badge>
        </View>
      </View>

      <If when={active()}>
        <View class="rounded-md bg-muted px-3 py-2">
          <Text class="text-xs text-muted-foreground">
            This session has an unfinished turn. Preview is read-only and does not resume it.
          </Text>
        </View>
      </If>

      <Scroll class="max-h-[300px] rounded-lg border border-border bg-card">
        <View class="gap-2 p-3">
          <If
            when={supported()}
            else={
              <Text class="py-6 text-center text-xs text-muted-foreground">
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
                  <View class="items-center gap-2 py-6">
                    <Text class="text-center text-xs text-destructive">
                      {error() ?? "Could not read the session history."}
                    </Text>
                    <Button
                      size="sm"
                      variant="outline"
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
                    <Text class="py-6 text-center text-xs text-muted-foreground">
                      No displayable history in this session.
                    </Text>
                  }
                >
                  <Each of={entries()} key={(entry) => entry.key}>
                    {(entry) => (
                      <View class="gap-1">
                        <If when={entry().kind === "user"}>
                          <View class="gap-0.5 rounded-md bg-muted/60 px-3 py-2">
                            <Text class="text-[11px] font-medium text-muted-foreground">You</Text>
                            <Text class="text-xs text-foreground" style={{ userSelect: "text" }}>
                              {(entry() as Extract<ImportPreviewEntry, { kind: "user" }>).text}
                            </Text>
                          </View>
                        </If>
                        <If when={entry().kind === "assistant"}>
                          <View class="gap-0.5 px-1 py-1">
                            <Text class="text-[11px] font-medium text-muted-foreground">
                              Assistant
                            </Text>
                            <Text class="text-xs text-foreground" style={{ userSelect: "text" }}>
                              {(entry() as Extract<ImportPreviewEntry, { kind: "assistant" }>).text}
                            </Text>
                          </View>
                        </If>
                        <If when={entry().kind === "tool"}>
                          <View class="flex-row items-center gap-2 px-1 py-0.5">
                            <Text class="text-xs font-mono text-muted-foreground">
                              {(entry() as Extract<ImportPreviewEntry, { kind: "tool" }>).name}
                            </Text>
                            <Text class="text-[11px] text-muted-foreground">
                              {toolStatusLabel(
                                (entry() as Extract<ImportPreviewEntry, { kind: "tool" }>).status,
                              )}
                            </Text>
                          </View>
                        </If>
                        <If when={entry().kind === "compacted"}>
                          <Text class="py-1 text-center text-[11px] text-muted-foreground">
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

      <View class="flex-row items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onPress={props.onBack}>
          Back
        </Button>
        <Button
          size="sm"
          variant="default"
          pending={props.importing}
          disabled={props.importing}
          onPress={props.onConfirmImport}
        >
          Import
        </Button>
      </View>
    </View>
  );
}
