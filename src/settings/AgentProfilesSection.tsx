// Host agent profiles management (original `agent-profiles/settings/*`).
// Supports create, edit (preserving unknown passthrough fields), duplicate, reorder, and delete
// with confirmation. Writes are sent once; failures show an unknown outcome and `Check status`.

import { computed, horizontalSizeClass, Loading, platform, resource, signal, Text, token, View } from "nsh";

import { AitStoreContext, type ProviderDescriptor } from "@/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Spinner,
} from "@/ui";

import { type AgentProfileRecord, useAgentProfilesPort } from "./agent-profiles-port";

const UNKNOWN_OUTCOME = "The Host did not confirm the change. Check status to see what it holds.";
const UNSET = "__unset__";

const ICON_KEYS = [
  "code",
  "terminal",
  "bug",
  "wrench",
  "flask",
  "search",
  "palette",
  "pencil",
  "fileText",
  "rocket",
  "cpu",
  "brain",
  "sparkles",
  "shield",
] as const;

const EDITOR_OWNED_FIELDS = new Set([
  "name",
  "icon",
  "color",
  "provider",
  "model",
  "modeId",
  "thinkingOptionId",
  "featureValues",
  "notes",
]);

function generateProfileId(): string {
  return `agent_profile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

function withoutOwnedFields(profile: AgentProfileRecord): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(profile)) {
    if (!EDITOR_OWNED_FIELDS.has(key)) kept[key] = value;
  }
  return kept;
}

function profileSummary(
  profile: AgentProfileRecord,
  providers: readonly ProviderDescriptor[],
): { readonly label: string; readonly unresolved: boolean } {
  const provider = providers.find((one) => one.id === profile.provider);
  const parts: string[] = [provider?.name ?? profile.provider];
  let unresolved = !provider;

  if (profile.model) {
    const model = provider?.models.find((one) => one.id === profile.model);
    parts.push(model?.label ?? profile.model);
    if (provider && provider.models.length > 0 && !model) unresolved = true;
  }
  if (profile.modeId) parts.push(profile.modeId);
  if (profile.thinkingOptionId) parts.push(profile.thinkingOptionId);
  const featureCount = profile.featureValues ? Object.keys(profile.featureValues).length : 0;
  if (featureCount > 0) {
    parts.push(featureCount === 1 ? "1 feature" : `${featureCount} features`);
  }
  return { label: parts.join(" · "), unresolved };
}

type EditorState =
  | { readonly mode: "create"; readonly serverId: string; readonly list: readonly AgentProfileRecord[] }
  | { readonly mode: "edit"; readonly serverId: string; readonly profile: AgentProfileRecord; readonly list: readonly AgentProfileRecord[] }
  | { readonly mode: "duplicate"; readonly serverId: string; readonly profile: AgentProfileRecord; readonly list: readonly AgentProfileRecord[] };

interface RemoveProfileTarget {
  readonly serverId: string;
  readonly profile: AgentProfileRecord;
  readonly list: readonly AgentProfileRecord[];
}

export interface AgentProfilesSectionProps {
  readonly serverId: string;
}

export function AgentProfilesSection(props: AgentProfilesSectionProps) {
  const store = AitStoreContext();
  const port = useAgentProfilesPort();
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");

  const online = computed(
    () => props.serverId.length > 0 && store.hostSnapshot(props.serverId)?.status === "online",
  );
  const supported = computed(
    () => Boolean(port && props.serverId && port.supports(props.serverId, "agentProfiles")),
  );
  const providers = computed(() => store.providers(props.serverId));

  const profilesQuery = resource(
    () => (port && online() && supported() ? props.serverId : null),
    (serverId): Promise<readonly AgentProfileRecord[]> => port!.list(serverId),
  );

  const busy = signal(false);
  const failure = signal<string | null>(null);
  const editor = signal<EditorState | null>(null);
  const confirmRemove = signal<RemoveProfileTarget | null>(null);

  const profiles = computed<readonly AgentProfileRecord[]>(() => profilesQuery() ?? []);

  const checkStatus = () => {
    failure.set(null);
    profilesQuery.refetch();
  };

  const commit = async (
    serverId: string,
    next: readonly AgentProfileRecord[],
    errorPrefix: string,
  ): Promise<boolean> => {
    if (!port || busy()) return false;
    busy.set(true);
    failure.set(null);
    try {
      await port.saveAll(serverId, next);
      profilesQuery.refetch();
      return true;
    } catch {
      failure.set(`${errorPrefix} ${UNKNOWN_OUTCOME}`);
      return false;
    } finally {
      busy.set(false);
    }
  };

  const move = (id: string, offset: -1 | 1) => {
    const current = profiles();
    const index = current.findIndex((one) => one.id === id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= current.length) return;
    const next = [...current];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    void commit(props.serverId, next, "Unable to reorder profiles.");
  };

  // The save replaces the whole list: start from the newest one, and from the copy taken when the
  // dialog opened only if the page has moved to another Host since.
  const latest = (target: { readonly serverId: string; readonly list: readonly AgentProfileRecord[] }) =>
    target.serverId === props.serverId ? profiles() : target.list;

  const remove = async (target: RemoveProfileTarget) => {
    const next = latest(target).filter((one) => one.id !== target.profile.id);
    await commit(target.serverId, next, "Unable to remove profile.");
  };

  const cardClass = () =>
    isCompact()
      ? "rounded-lg bg-card px-4 py-2"
      : "rounded-lg border border-border bg-card px-5 py-2";

  return (
    <If when={port}>
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-xs font-semibold text-muted-foreground">Agent profiles</Text>
          <If when={online() && supported()}>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy() || Boolean(profilesQuery.error())}
              accessibilityLabel="Add agent profile"
              onPress={() => editor.set({ mode: "create", serverId: props.serverId, list: profiles() })}
            >
              New profile
            </Button>
          </If>
        </View>

        <If
          when={online() && supported()}
          else={
            <View class={cardClass()}>
              <View class="py-3">
                <Text class="text-xs text-muted-foreground">
                  {online()
                    ? "This host runs a daemon that does not support agent profiles yet"
                    : "Connect to this host to manage agent profiles"}
                </Text>
              </View>
            </View>
          }
        >
          <View class={cardClass()}>
            <Loading fallback={<Spinner tint={token("muted-foreground")} />}>
              <If
                when={profilesQuery.error()}
                else={
                  <If
                    when={profiles().length > 0}
                    else={
                      <View class="items-center gap-3 py-5">
                        <Text class="text-center text-xs text-muted-foreground">
                          No profiles yet. Add one to start agents from a saved provider and model.
                        </Text>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy()}
                          onPress={() => editor.set({ mode: "create", serverId: props.serverId, list: profiles() })}
                        >
                          New profile
                        </Button>
                      </View>
                    }
                  >
                    <View class="gap-1">
                      <Each of={profiles()} key={(profile) => profile.id}>
                        {(profile, index) => {
                          const summary = computed(() => profileSummary(profile(), providers()));
                          return (
                            <View class="flex-row flex-wrap items-center justify-between gap-3 py-2.5">
                              <View class="min-w-0 flex-1 gap-0.5">
                                <View class="flex-row flex-wrap items-center gap-2">
                                  <Text class="truncate text-sm font-medium text-foreground">
                                    {profile().name}
                                  </Text>
                                  <If when={profile().icon}>
                                    {(iconKey) => (
                                      <Badge size="sm" variant="outline">
                                        {iconKey()}
                                      </Badge>
                                    )}
                                  </If>
                                </View>
                                <Text
                                  class={`truncate text-xs ${
                                    summary().unresolved ? "text-destructive" : "text-muted-foreground"
                                  }`}
                                >
                                  {summary().label}
                                </Text>
                                <If when={profile().notes}>
                                  {(notes) => (
                                    <Text class="line-clamp-2 text-xs text-muted-foreground">
                                      {notes()}
                                    </Text>
                                  )}
                                </If>
                                <If when={summary().unresolved}>
                                  <Text class="text-xs text-destructive">
                                    Not offered by this host
                                  </Text>
                                </If>
                              </View>
                              <View class="flex-row flex-wrap items-center gap-1">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy() || index() === 0}
                                  accessibilityLabel={`Move ${profile().name} up`}
                                  onPress={() => move(profile().id, -1)}
                                >
                                  ↑
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy() || index() === profiles().length - 1}
                                  accessibilityLabel={`Move ${profile().name} down`}
                                  onPress={() => move(profile().id, 1)}
                                >
                                  ↓
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy()}
                                  accessibilityLabel={`Duplicate ${profile().name}`}
                                  onPress={() =>
                                    editor.set({
                                      mode: "duplicate",
                                      serverId: props.serverId,
                                      profile: profile(),
                                      list: profiles(),
                                    })
                                  }
                                >
                                  Duplicate
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy()}
                                  accessibilityLabel={`Edit ${profile().name}`}
                                  onPress={() =>
                                    editor.set({
                                      mode: "edit",
                                      serverId: props.serverId,
                                      profile: profile(),
                                      list: profiles(),
                                    })
                                  }
                                >
                                  Edit
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy()}
                                  accessibilityLabel={`Remove ${profile().name}`}
                                  onPress={() =>
                                    confirmRemove.set({
                                      serverId: props.serverId,
                                      profile: profile(),
                                      list: profiles(),
                                    })
                                  }
                                >
                                  Remove
                                </Button>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                }
              >
                <View class="flex-row flex-wrap items-center justify-between gap-2 py-3">
                  <Text class="min-w-0 flex-1 text-xs text-destructive">
                    Unable to load agent profiles.
                  </Text>
                  <Button size="sm" variant="outline" onPress={checkStatus}>
                    Retry
                  </Button>
                </View>
              </If>
            </Loading>

            <If when={failure()}>
              {(text) => (
                <View class="mb-2 flex-row flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2">
                  <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
                  <Button size="sm" variant="outline" onPress={checkStatus}>
                    Check status
                  </Button>
                </View>
              )}
            </If>
          </View>

          <If when={editor()}>
            {(state) => (
              <AgentProfileEditorModal
                state={state()}
                isCompact={isCompact()}
                providers={providers()}
                saving={busy()}
                onSave={async (record) => {
                  const currentState = state();
                  const current = latest(currentState);
                  const next =
                    currentState.mode === "edit"
                      ? current.map((one) => (one.id === currentState.profile.id ? record : one))
                      : [...current, record];
                  const ok = await commit(currentState.serverId, next, "Unable to save profile.");
                  if (ok) editor.set(null);
                }}
                onClose={() => {
                  if (!busy()) editor.set(null);
                }}
              />
            )}
          </If>

          <AlertDialog
            open={confirmRemove() !== null}
            onOpenChange={(open) => {
              if (!open) confirmRemove.set(null);
            }}
            onAction={(id) => {
              const target = confirmRemove();
              confirmRemove.set(null);
              if (id === "remove-profile" && target) void remove(target);
            }}
          >
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove profile?</AlertDialogTitle>
                <AlertDialogDescription>
                  {`Remove "${confirmRemove()?.profile.name ?? ""}"?`}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction id="remove-profile" role="destructive">
                  Remove
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </If>
      </View>
    </If>
  );
}

function AgentProfileEditorModal(props: {
  readonly state: EditorState;
  readonly isCompact: boolean;
  readonly providers: readonly ProviderDescriptor[];
  readonly saving: boolean;
  readonly onSave: (record: AgentProfileRecord) => Promise<void>;
  readonly onClose: () => void;
}) {
  const store = AitStoreContext();
  const base =
    props.state.mode === "create" ? undefined : props.state.profile;
  const enabledProviders = computed(() => props.providers.filter((one) => one.enabled));

  const name = signal(
    props.state.mode === "duplicate"
      ? `${props.state.profile.name} copy`
      : base?.name ?? "",
  );
  const icon = signal(base?.icon ?? "");
  const providerId = signal(base?.provider ?? enabledProviders()[0]?.id ?? "");
  const modelId = signal(base?.model ?? "");
  const modeId = signal(base?.modeId ?? "");
  const thinkingId = signal(base?.thinkingOptionId ?? "");
  const notes = signal(base?.notes ?? "");

  const selectedProvider = computed(() =>
    props.providers.find((one) => one.id === providerId()),
  );
  const models = computed(() => selectedProvider()?.models ?? []);
  const selectedModel = computed(() =>
    models().find((one) => one.id === modelId()) ?? models()[0],
  );
  const thinkingOptions = computed(() => selectedModel()?.thinkingOptions ?? []);
  const modeOptions = computed(() => store.agentModes());

  const canSave = computed(() => name().trim() !== "" && providerId().trim() !== "" && !props.saving);

  const title =
    props.state.mode === "edit"
      ? "Edit agent profile"
      : props.state.mode === "duplicate"
        ? "Duplicate agent profile"
        : "Add agent profile";

  const save = () => {
    if (!canSave()) return;
    const kept =
      props.state.mode === "edit"
        ? withoutOwnedFields(props.state.profile)
        : props.state.mode === "duplicate"
          ? withoutOwnedFields(props.state.profile)
          : {};
    const record: AgentProfileRecord = {
      ...kept,
      id: props.state.mode === "edit" ? props.state.profile.id : generateProfileId(),
      name: name().trim(),
      provider: providerId().trim(),
      ...(icon().trim() ? { icon: icon().trim() } : {}),
      ...(modelId().trim() ? { model: modelId().trim() } : {}),
      ...(modeId().trim() ? { modeId: modeId().trim() } : {}),
      ...(thinkingId().trim() ? { thinkingOptionId: thinkingId().trim() } : {}),
      ...(notes().trim() ? { notes: notes().trim() } : {}),
      ...(base?.color ? { color: base.color } : {}),
      ...(base?.featureValues ? { featureValues: base.featureValues } : {}),
    };
    void props.onSave(record);
  };

  const formBody = () => (
    <View class="gap-3">
      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">Name</Text>
        <Input
          size="sm"
          value={name()}
          placeholder="UI work"
          accessibilityLabel="Profile name"
          onValueChange={(value: string) => name.set(value)}
        />
      </View>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">Provider</Text>
        <If
          when={enabledProviders().length > 0}
          else={<Text class="text-xs text-muted-foreground">No providers are available on this host</Text>}
        >
          <Select
            value={providerId() || null}
            onValueChange={(next) => {
              if (!next) return;
              providerId.set(next);
              modelId.set("");
              thinkingId.set("");
            }}
          >
            <SelectTrigger size="sm" class="w-full">
              <SelectValue placeholder="Select a provider" />
            </SelectTrigger>
            <SelectContent>
              <Each of={enabledProviders()} key={(one) => one.id}>
                {(one) => <SelectItem value={one().id}>{one().name}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </If>
      </View>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">Model</Text>
        <If
          when={models().length > 0}
          else={<Text class="text-xs text-muted-foreground">This provider has no models to choose from</Text>}
        >
          <Select
            value={modelId() || UNSET}
            onValueChange={(next) => {
              modelId.set(next && next !== UNSET ? next : "");
              thinkingId.set("");
            }}
          >
            <SelectTrigger size="sm" class="w-full">
              <SelectValue placeholder="Leave unchanged" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET}>Leave unchanged</SelectItem>
              <Each of={models()} key={(one) => one.id}>
                {(one) => <SelectItem value={one().id}>{one().label}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </If>
      </View>

      <If when={modeOptions().length > 0}>
        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">Mode</Text>
          <Select
            value={modeId() || UNSET}
            onValueChange={(next) => modeId.set(next && next !== UNSET ? next : "")}
          >
            <SelectTrigger size="sm" class="w-full">
              <SelectValue placeholder="Leave unchanged" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET}>Leave unchanged</SelectItem>
              <Each of={modeOptions()} key={(one) => one.id}>
                {(one) => <SelectItem value={one().id}>{one().label}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </View>
      </If>

      <If when={thinkingOptions().length > 0}>
        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">Thinking</Text>
          <Select
            value={thinkingId() || UNSET}
            onValueChange={(next) => thinkingId.set(next && next !== UNSET ? next : "")}
          >
            <SelectTrigger size="sm" class="w-full">
              <SelectValue placeholder="Leave unchanged" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET}>Leave unchanged</SelectItem>
              <Each of={thinkingOptions()} key={(one) => one.id}>
                {(one) => <SelectItem value={one().id}>{one().label}</SelectItem>}
              </Each>
            </SelectContent>
          </Select>
        </View>
      </If>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">Icon</Text>
        <Select
          value={icon() || UNSET}
          onValueChange={(next) => icon.set(next && next !== UNSET ? next : "")}
        >
          <SelectTrigger size="sm" class="w-full">
            <SelectValue placeholder="Leave unchanged" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={UNSET}>Default</SelectItem>
            <Each of={ICON_KEYS} key={(key) => key}>
              {(key) => <SelectItem value={key()}>{key()}</SelectItem>}
            </Each>
          </SelectContent>
        </Select>
      </View>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">When to use</Text>
        <Input
          size="sm"
          multiline
          grow={3}
          value={notes()}
          placeholder="Use for UI work — components, layout and design tokens."
          accessibilityLabel="Profile notes"
          onValueChange={(value: string) => notes.set(value)}
        />
      </View>
    </View>
  );

  const footer = () => (
    <View class="flex-row justify-end gap-2">
      <Button size="sm" variant="outline" disabled={props.saving} onPress={props.onClose}>
        Cancel
      </Button>
      <Button size="sm" disabled={!canSave()} onPress={save}>
        {props.saving ? "Saving..." : "Save"}
      </Button>
    </View>
  );

  return (
    <If
      when={props.isCompact}
      else={
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) props.onClose();
          }}
        >
          <DialogContent width={480}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>Saved provider, model and defaults for starting agents.</DialogDescription>
            </DialogHeader>
            {formBody()}
            <DialogFooter>{footer()}</DialogFooter>
          </DialogContent>
        </Dialog>
      }
    >
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
      >
        <SheetContent side="bottom" detents={["large"]}>
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>Saved provider, model and defaults for starting agents.</SheetDescription>
          </SheetHeader>
          <View class="px-4 py-2">{formBody()}</View>
          <SheetFooter>{footer()}</SheetFooter>
        </SheetContent>
      </Sheet>
    </If>
  );
}
