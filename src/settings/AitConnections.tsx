// The Ait agent's model connections (original `ait-connections.tsx`). The key is typed into a
// write-only field: it is sent to the Host once with the save or test, and never shown again,
// kept in a log, or quoted in an error. A write whose answer is lost is not sent again; the list is
// read again so the view shows what the Host holds.

import { computed, Loading, resource, signal, Text, token, View } from "nsh";

import { Badge, Button, Input, PasswordInput, Separator, Spinner, Switch } from "@/ui";

import { errorText, type ModelConnection, type ModelConnectionApi, type ModelConnectionInput, useProvidersPort } from "./providers-port";

interface ApiChoice {
  readonly id: ModelConnectionApi;
  readonly label: string;
  readonly url: string;
  readonly manual?: boolean;
}

// Copied from the original's provider types (apps/mobile/.../ait-connections.tsx).
const API_CHOICES: readonly ApiChoice[] = [
  { id: "openai-completions", label: "OpenAI · Chat Completions", url: "https://api.openai.com/v1" },
  { id: "openai-responses", label: "OpenAI · Responses", url: "https://api.openai.com/v1" },
  { id: "deepseek", label: "DeepSeek", url: "https://api.deepseek.com" },
  { id: "anthropic-messages", label: "Anthropic · Messages", url: "https://api.anthropic.com" },
  { id: "azure-openai-responses", label: "Azure OpenAI · Responses", url: "", manual: true },
  { id: "google-generative-ai", label: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta" },
  { id: "google-vertex", label: "Vertex AI · Express", url: "https://aiplatform.googleapis.com/v1", manual: true },
  {
    id: "bedrock-converse-stream",
    label: "Amazon Bedrock · ConverseStream",
    url: "https://bedrock-runtime.us-east-1.amazonaws.com",
    manual: true,
  },
];

const apiChoice = (id: ModelConnectionApi): ApiChoice => API_CHOICES.find((one) => one.id === id) ?? API_CHOICES[0];

/** The Host's own words are not shown: a failed save or test names what to check, as the original does. */
const FAILED_SAVE = "Could not load models. Check the name, URL and key. If the endpoint does not support /models, enter a model ID manually.";
const FAILED_TEST = "Connection failed. Check the URL, model ID and key, or reopen settings.";
const FAILED_REFRESH = "Could not refresh the model list. Try again.";
const UNKNOWN_OUTCOME = "The Host did not confirm the change. Reload to see what it holds.";

export interface AitConnectionsProps {
  readonly serverId: string;
  readonly providerId: string;
}

export function AitConnections(props: AitConnectionsProps) {
  const port = useProvidersPort();
  const connections = resource(
    () => props.serverId || null,
    (serverId): Promise<readonly ModelConnection[]> => port.connections(serverId, props.providerId),
  );

  const api = signal<ModelConnectionApi>("openai-completions");
  const name = signal("");
  const baseUrl = signal(apiChoice("openai-completions").url);
  const apiKey = signal("");
  const model = signal("");
  const manual = signal(false);
  const editingId = signal<string | null>(null);
  const confirmingId = signal<string | null>(null);
  const busy = signal(false);
  const message = signal<{ tone: "ok" | "error"; text: string } | null>(null);

  const others = () => (connections() ?? []).filter((one) => one.id !== editingId());
  const duplicate = computed(() => {
    const wanted = name().trim().toLowerCase();
    return wanted !== "" && others().some((one) => one.name.toLowerCase() === wanted);
  });
  const valid = computed(
    () =>
      name().trim() !== "" &&
      apiKey().trim() !== "" &&
      baseUrl().trim() !== "" &&
      (!manual() || model().trim() !== "") &&
      !duplicate(),
  );

  const resetDraft = () => {
    api.set("openai-completions");
    name.set("");
    baseUrl.set(apiChoice("openai-completions").url);
    apiKey.set("");
    model.set("");
    manual.set(false);
    editingId.set(null);
  };

  const input = (): ModelConnectionInput => {
    const [first, ...rest] = model()
      .split(",")
      .map((one) => one.trim())
      .filter((one) => one !== "");
    return {
      name: name().trim(),
      api: api(),
      baseUrl: baseUrl().trim(),
      apiKey: apiKey().trim(),
      ...(manual() && first ? { model: first, additionalModels: rest } : {}),
    };
  };

  /**
   * Sends one request and reads the list again. A write whose answer is lost is reported as an
   * unknown outcome; a test changes nothing, so its failure is only the failure.
   */
  const send = async (
    work: () => Promise<unknown>,
    failure: string,
    options: { writes: boolean; success?: string; done?: () => void },
  ) => {
    if (busy()) return;
    busy.set(true);
    message.set(null);
    try {
      await work();
      options.done?.();
      if (options.success) message.set({ tone: "ok", text: options.success });
    } catch {
      message.set({ tone: "error", text: options.writes ? `${failure} ${UNKNOWN_OUTCOME}` : failure });
    } finally {
      busy.set(false);
      if (options.writes) connections.refetch();
    }
  };

  const save = () =>
    send(
      () => port.saveConnection(props.serverId, props.providerId, input(), editingId() ?? undefined),
      manual() ? FAILED_TEST : FAILED_SAVE,
      {
        writes: true,
        success: "Saved.",
        done: () => {
          apiKey.set("");
          resetDraft();
        },
      },
    );

  const test = () =>
    send(() => port.testConnection(props.serverId, props.providerId, input()), FAILED_TEST, {
      writes: false,
      success: "Connection successful",
    });

  const edit = (entry: ModelConnection) => {
    const choice = apiChoice(entry.api ?? "openai-completions");
    api.set(choice.id);
    name.set(entry.name);
    baseUrl.set(entry.baseUrl);
    apiKey.set("");
    manual.set(entry.manual || choice.manual === true);
    model.set(entry.manual ? [entry.model, ...entry.models.slice(1)].join(", ") : "");
    editingId.set(entry.id);
    message.set(null);
  };

  const chooseApi = (choice: ApiChoice) => {
    if (choice.id === api()) return;
    api.set(choice.id);
    baseUrl.set(choice.url);
    apiKey.set("");
    model.set("");
    manual.set(choice.manual === true);
  };

  const refreshOne = (entry: ModelConnection) =>
    send(() => port.refreshConnection(props.serverId, props.providerId, entry.id), FAILED_REFRESH, { writes: true });

  const removeOne = (entry: ModelConnection) => {
    if (confirmingId() !== entry.id) {
      confirmingId.set(entry.id);
      return;
    }
    confirmingId.set(null);
    void send(() => port.deleteConnection(props.serverId, props.providerId, entry.id), "Could not remove the connection.", {
      writes: true,
    });
  };

  return (
    <View class="gap-3">
      <Text class="text-xs font-semibold text-muted-foreground">Model providers</Text>

      <Loading fallback={<Spinner tint={token("muted-foreground")} />}>
        <If
          when={connections.error()}
          else={
            <If when={(connections() ?? []).length > 0} else={<Text class="text-xs text-muted-foreground">No model providers yet.</Text>}>
              <View class="gap-2">
                <Each of={connections() ?? []} key={(entry) => entry.id}>
                  {(entry) => (
                    <View class="gap-2 rounded-md bg-muted p-3">
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="line-clamp-1 text-sm font-medium text-foreground">{entry().name}</Text>
                          <Text class="line-clamp-1 text-xs text-muted-foreground">{entry().baseUrl}</Text>
                        </View>
                        <Badge size="sm" variant="outline">{entry().model || "auto"}</Badge>
                      </View>
                      <View class="flex-row flex-wrap gap-2">
                        <Button size="sm" variant="outline" onPress={() => edit(entry())} disabled={busy()}>Edit</Button>
                        <Button size="sm" variant="outline" onPress={() => void refreshOne(entry())} disabled={busy()}>Refresh models</Button>
                        <Button
                          size="sm"
                          variant="destructive"
                         
                          onPress={() => removeOne(entry())}
                          disabled={busy()}>{confirmingId() === entry().id ? "Confirm remove" : "Remove"}</Button>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          }
        >
          {(failure) => (
            <View class="gap-2">
              <Text class="text-xs text-destructive">{errorText(failure())}</Text>
              <Button size="sm" variant="outline" onPress={() => connections.refetch()}>Retry</Button>
            </View>
          )}
        </If>
      </Loading>

      <Separator />

      <Text class="text-xs font-semibold text-muted-foreground">{editingId() ? "Edit connection" : "Add model provider"}</Text>
      <View class="flex-row flex-wrap gap-2">
        <Each of={API_CHOICES} key={(choice) => choice.id}>
          {(choice) => (
            <Button
              size="sm"
              variant={api() === choice().id ? "default" : "outline"}
             
              onPress={() => chooseApi(choice())}
              disabled={busy()}>{choice().label}</Button>
          )}
        </Each>
      </View>

      <Input
        size="sm"
        value={name()}
        placeholder="Provider name"
        invalid={duplicate()}
        onValueChange={(value: string) => name.set(value)}
      />
      <Input size="sm" value={baseUrl()} placeholder="Base URL" onValueChange={(value: string) => baseUrl.set(value)} />
      <PasswordInput
        size="sm"
        value={apiKey()}
        placeholder="API key"
        accessibilityLabel="API key"
        onValueChange={(value: string) => apiKey.set(value)}
      />
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs text-muted-foreground">Enter model ID manually</Text>
        <Switch checked={manual()} onCheckedChange={(checked: boolean) => manual.set(checked)} disabled={busy()} />
      </View>
      <If when={manual()}>
        <Input
          size="sm"
          value={model()}
          placeholder="Model ID"
          onValueChange={(value: string) => model.set(value)}
        />
      </If>
      <Text class="text-xs text-muted-foreground">
        {manual()
          ? "Testing a manual model sends a short chat request that may incur a charge."
          : "Testing and saving fetch the available models without sending a chat message."}
      </Text>
      <Text class="text-xs text-muted-foreground">The host stores the key in a private, unencrypted file.</Text>

      <If when={duplicate()}>
        <Text class="text-xs text-destructive">Use a unique provider name.</Text>
      </If>
      <If when={message()}>
        {(note) => (
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Text class={`min-w-0 flex-1 text-xs ${note().tone === "ok" ? "text-muted-foreground" : "text-destructive"}`}>
              {note().text}
            </Text>
            <If when={note().tone === "error"}>
              <Button size="sm" variant="outline" onPress={() => { message.set(null); connections.refetch(); }}>
                Check status
              </Button>
            </If>
          </View>
        )}
      </If>

      <View class="flex-row flex-wrap gap-2">
        <Button size="sm" variant="outline" onPress={() => void test()} disabled={!valid() || busy()}>Test connection</Button>
        <Button size="sm" variant="default" onPress={() => void save()} disabled={!valid() || busy()}>Save</Button>
        <If when={editingId()}>
          <Button size="sm" variant="ghost" onPress={resetDraft} disabled={busy()}>Cancel</Button>
        </If>
      </View>
    </View>
  );
}
