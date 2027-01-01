// Shared task inbox view (`share.task.list.request` / `share.task.submit.request`),
// ported from upstream `vendor/ait/apps/mobile/src/components/sharing/task-inbox.tsx`.
// Writes go once and never auto-retry on disconnect/timeout; unknown outcomes lock submit
// and offer "Check status".

import { computed, effect, signal, Text, token, View } from "nsh";

import { SettingsCard } from "@/settings/settings-ui";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Spinner,
} from "@/ui";

import type { ShareTask } from "./port";
import {
  createShareWriter,
  shareErrorCode,
  shareErrorMessage,
  useSharingPort,
} from "./state";

function formatTaskTime(value?: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString();
}

export function TaskInbox(props: {
  readonly serverId: string;
  readonly hostName: string;
  readonly canSubmit: boolean;
  readonly onBack: () => void;
}) {
  const port = useSharingPort();
  const writer = createShareWriter();

  const tasks = signal<readonly ShareTask[]>([]);
  const loading = signal(false);
  const listError = signal<string | null>(null);
  const unsupported = signal(false);

  const provider = signal<"codex" | "claude">("codex");
  const workspaceId = signal("");
  const prompt = signal("");

  const hostInfo = computed(() => port.host(props.serverId));
  const online = computed(() => hostInfo().online);

  let loadSeq = 0;
  const loadTasks = async (clearUnknownOnSuccess = false) => {
    const seq = ++loadSeq;
    if (!port.host(props.serverId).online) {
      listError.set("This Host is unavailable. Connect to it to view tasks.");
      loading.set(false);
      return;
    }
    loading.set(true);
    listError.set(null);
    unsupported.set(false);
    try {
      const next = await port.listTasks(props.serverId);
      if (seq !== loadSeq) return;
      tasks.set(next);
      if (clearUnknownOnSuccess) writer.clear();
    } catch (cause) {
      if (seq !== loadSeq) return;
      if (shareErrorCode(cause) === "not_implemented") {
        unsupported.set(true);
      } else {
        listError.set(shareErrorMessage(cause) || "Could not load submitted tasks.");
      }
    } finally {
      if (seq === loadSeq) loading.set(false);
    }
  };

  // Reload only when serverId or online status changes (ignore latency heartbeats).
  const loadKey = computed(() => `${props.serverId}:${online() ? "1" : "0"}`);
  let lastKey: string | null = null;
  effect(() => {
    const key = loadKey();
    if (key === lastKey) return;
    lastKey = key;
    void loadTasks(false);
  });

  const submit = async () => {
    const text = prompt().trim();
    if (!props.canSubmit || !online() || !text || writer.locked()) return;
    const ok = await writer.run("Could not submit task", async () => {
      const result = await port.submitTask(props.serverId, {
        prompt: text,
        provider: provider(),
        ...(workspaceId().trim() ? { workspaceId: workspaceId().trim() } : {}),
      });
      tasks.update((current) => [
        {
          id: result.id || `pending-${Date.now()}`,
          title: text.split("\n")[0] ?? text,
          status: "initializing",
          createdAt: new Date().toISOString(),
        },
        ...current,
      ]);
      prompt.set("");
    });
    if (ok) void loadTasks(false);
  };

  const canSend = computed(
    () =>
      props.canSubmit &&
      online() &&
      !unsupported() &&
      !writer.locked() &&
      prompt().trim().length > 0,
  );

  return (
    <View class="gap-5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Button size="sm" variant="ghost" onPress={() => props.onBack()}>
            Back
          </Button>
          <Text class="text-sm font-semibold text-foreground">{`Tasks · ${props.hostName}`}</Text>
        </View>
        <Button
          size="sm"
          variant="ghost"
          disabled={loading() || !online()}
          onPress={() => void loadTasks(false)}
        >
          Refresh
        </Button>
      </View>

      <Text class="text-xs text-muted-foreground">
        {props.canSubmit
          ? "Submitted tasks start an agent on the Host. You can see only tasks submitted through this share."
          : "Read-only access: viewing submitted tasks only."}
      </Text>

      <If when={writer.problem()}>
        {(problem) => (
          <View class="items-start gap-2">
            <Text class="text-xs text-destructive">
              {`${problem().title}: ${problem().message}`}
            </Text>
            <If when={problem().unknown}>
              <Button
                size="sm"
                variant="outline"
                onPress={() => void loadTasks(true)}
              >
                Check status
              </Button>
            </If>
          </View>
        )}
      </If>

      <If when={unsupported()}>
        <SettingsCard class="p-4">
          <Text class="text-xs text-muted-foreground">
            This Host does not support shared task submission.
          </Text>
        </SettingsCard>
      </If>

      <If when={listError()}>
        {(msg) => (
          <View class="items-start gap-2">
            <Text class="text-xs text-destructive">{msg()}</Text>
            <If when={online()}>
              <Button size="sm" variant="outline" onPress={() => void loadTasks(false)}>
                Retry
              </Button>
            </If>
          </View>
        )}
      </If>

      <If when={!unsupported()}>
        <View class="gap-2">
          <Text class="text-sm font-semibold text-foreground">Your tasks</Text>
          <SettingsCard class="px-5 py-1">
            <If when={loading() && tasks().length === 0}>
              <View class="min-h-[64px] items-center justify-center">
                <Spinner tint={token("muted-foreground")} />
              </View>
            </If>
            <If when={!loading() && tasks().length === 0 && listError() == null}>
              <View class="py-4">
                <Text class="text-xs text-muted-foreground">No tasks submitted yet.</Text>
              </View>
            </If>
            <If when={tasks().length > 0}>
              <Each of={tasks()} key={(task) => task.id}>
                {(task, index) => (
                  <View>
                    <If when={index() > 0}>
                      <Separator />
                    </If>
                    <View class="gap-0.5 py-3">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="truncate text-sm font-medium text-foreground">
                          {task().title || task().id}
                        </Text>
                        <Text class="shrink-0 text-xs text-muted-foreground">
                          {task().status}
                        </Text>
                      </View>
                      <If when={task().createdAt}>
                        {(at) => (
                          <Text class="text-xs text-muted-foreground">
                            {formatTaskTime(at())}
                          </Text>
                        )}
                      </If>
                    </View>
                  </View>
                )}
              </Each>
            </If>
          </SettingsCard>
        </View>
      </If>

      <If when={props.canSubmit && !unsupported()}>
        <SettingsCard class="gap-3 p-4">
          <View class="flex-row flex-wrap items-center gap-2">
            <View class="w-[140px]">
              <Select
                value={provider()}
                disabled={writer.locked() || !online()}
                onValueChange={(next) => {
                  if (next === "codex" || next === "claude") provider.set(next);
                }}
              >
                <SelectTrigger size="sm" class="w-full" accessibilityLabel="Task provider">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="codex">Codex</SelectItem>
                  <SelectItem value="claude">Claude</SelectItem>
                </SelectContent>
              </Select>
            </View>
            <View class="min-w-[140px] flex-1">
              <Input
                size="sm"
                accessibilityLabel="Workspace ID (optional)"
                placeholder="Workspace ID (optional)"
                value={workspaceId()}
                disabled={writer.locked() || !online()}
                onValueChange={(next) => workspaceId.set(next)}
              />
            </View>
          </View>
          <Input
            size="sm"
            accessibilityLabel="Task prompt"
            placeholder="Describe the task…"
            value={prompt()}
            disabled={writer.locked() || !online()}
            onValueChange={(next) => prompt.set(next)}
          />
          <View class="flex-row justify-end">
            <Button
              size="sm"
              disabled={!canSend()}
              pending={writer.busy()}
              onPress={() => void submit()}
            >
              Submit task
            </Button>
          </View>
        </SettingsCard>
      </If>
    </View>
  );
}
