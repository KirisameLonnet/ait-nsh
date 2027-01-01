// The per-provider settings sheet: refresh, which models are listed first, custom model IDs and
// presets. Every control writes through the Host and shows what the Host holds after it answers;
// nothing is kept only on this side.

import { Clipboard, computed, horizontalSizeClass, Loading, platform, resource, signal, Text, token, View } from "nsh";

import { AitStoreContext, type ProviderModelOption } from "@/contracts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Separator,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  Spinner,
  Switch,
  toast,
} from "@/ui";

import { AitConnections } from "./AitConnections";
import { errorText, type ProviderPreset, type ProviderPresetStore, useProvidersPort } from "./providers-port";

const UNKNOWN_OUTCOME = "The Host did not confirm the change. Reload to see what it holds.";

/** Only presets the Host lets this client write: Ait's own and the global store's. */
function writable(preset: ProviderPreset): boolean {
  return preset.editable === true && (preset.source === "global" || preset.source === "ait");
}

export interface ProviderSheetProps {
  readonly open: boolean;
  readonly serverId: string;
  readonly providerId: string | null;
  readonly onOpenChange: (open: boolean) => void;
}

/** A sheet on a phone and a dialog on a desktop window, as the original shows them. */
export function ProviderSheet(props: ProviderSheetProps) {
  const isCompact = computed(() => !platform.desktop || horizontalSizeClass() === "compact");
  const store = AitStoreContext();
  const title = () => store.providers(props.serverId).find((one) => one.id === props.providerId)?.name ?? "Provider";

  return (
    <If
      when={isCompact()}
      else={
        <Dialog open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
          <DialogContent width={520}>
            <DialogHeader>
              <DialogTitle>{title()}</DialogTitle>
              <DialogDescription>Models, presets and connections.</DialogDescription>
            </DialogHeader>
            <ProviderSheetBody serverId={props.serverId} providerId={props.providerId} />
            <DialogFooter>
              <Button size="sm" onPress={() => props.onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      }
    >
      <Sheet open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
        <SheetContent side="bottom" detents={["large"]}>
          <SheetHeader>
            <SheetTitle>{title()}</SheetTitle>
            <SheetDescription>Models, presets and connections.</SheetDescription>
          </SheetHeader>
          <View class="px-4 py-2">
            <ProviderSheetBody serverId={props.serverId} providerId={props.providerId} />
          </View>
          <SheetFooter>
            <Button size="sm" onPress={() => props.onOpenChange(false)}>Done</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </If>
  );
}

function ProviderSheetBody(props: { serverId: string; providerId: string | null }) {
  const store = AitStoreContext();
  const port = useProvidersPort();
  const provider = () => store.providers(props.serverId).find((one) => one.id === props.providerId) ?? null;
  const config = resource(
    () => (props.providerId ? props.serverId : null),
    (serverId) => port.config(serverId),
  );
  const entry = () => (props.providerId ? config()?.[props.providerId] : undefined);
  const presets = computed(() => props.providerId !== null && port.supports(props.serverId, "providerPresets"));
  const connections = computed(
    () => props.providerId === "ait-agent" && port.supports(props.serverId, "providerConnections"),
  );
  const busy = signal(false);
  const failure = signal<string | null>(null);

  /** Sends one write. The view shows the Host's config after it, whatever the answer was. */
  const act = async (work: () => Promise<unknown>, text: string, done?: () => void): Promise<boolean> => {
    if (busy()) return false;
    busy.set(true);
    failure.set(null);
    try {
      await work();
      done?.();
      return true;
    } catch {
      failure.set(`${text} ${UNKNOWN_OUTCOME}`);
      return false;
    } finally {
      busy.set(false);
      config.refetch();
    }
  };

  return (
    <If when={provider()} else={<Text class="text-xs text-muted-foreground">This provider is no longer listed.</Text>}>
      {(prov) => (
        <View class="gap-4">
          <RefreshRow serverId={props.serverId} providerId={props.providerId ?? ""} busy={busy} act={act} />
          <DiagnosticSection serverId={props.serverId} providerId={props.providerId ?? ""} />

          <Loading fallback={<Spinner tint={token("muted-foreground")} />}>
            <If
              when={config.error()}
              else={
                <View class="gap-4">
                  <ModelsList
                    serverId={props.serverId}
                    providerId={props.providerId ?? ""}
                    models={() => prov().models}
                    shown={() => entry()?.shownModels ?? []}
                    busy={busy}
                    act={act}
                  />
                  <CustomModels
                    serverId={props.serverId}
                    providerId={props.providerId ?? ""}
                    models={() => prov().models}
                    additional={() => entry()?.additionalModels ?? []}
                    busy={busy}
                    act={act}
                  />
                </View>
              }
            >
              {(error) => (
                <View class="gap-2">
                  <Text class="text-xs text-destructive">{errorText(error())}</Text>
                  <Button size="sm" variant="outline" onPress={() => config.refetch()}>Retry</Button>
                </View>
              )}
            </If>
          </Loading>

          <If when={failure()}>
            {(text) => (
              <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2">
                <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
                <Button size="sm" variant="outline" onPress={() => { failure.set(null); config.refetch(); }}>
                  Check status
                </Button>
              </View>
            )}
          </If>

          <If when={presets()}>
            <PresetsSection
              serverId={props.serverId}
              providerId={props.providerId ?? ""}
              models={() => prov().models}
              busy={busy}
              act={act}
            />
          </If>

          <If when={connections()}>
            <View class="gap-4">
              <Separator />
              <AitConnections serverId={props.serverId} providerId="ait-agent" />
            </View>
          </If>
        </View>
      )}
    </If>
  );
}

type Act = (work: () => Promise<unknown>, text: string, done?: () => void) => Promise<boolean>;

function RefreshRow(props: { serverId: string; providerId: string; busy: () => boolean; act: Act }) {
  const port = useProvidersPort();
  return (
    <View class="flex-row items-center justify-between gap-2">
      <Text class="text-xs text-muted-foreground">Ask the host to discover models again.</Text>
      <Button
        size="sm"
        variant="outline"
       
        disabled={props.busy()}
        onPress={() =>
          void props.act(
            () => port.refresh(props.serverId, props.providerId),
            "Could not refresh the model list.",
          )
        }>Refresh</Button>
    </View>
  );
}

function DiagnosticSection(props: { serverId: string; providerId: string }) {
  const port = useProvidersPort();
  const open = signal(false);
  const loading = signal(false);
  const output = signal<string | null>(null);
  const error = signal<string | null>(null);

  const run = async () => {
    if (loading()) return;
    open.set(true);
    loading.set(true);
    error.set(null);
    try {
      output.set(await port.diagnostic(props.serverId, props.providerId));
    } catch (err) {
      output.set(null);
      error.set(errorText(err) || "Failed to fetch diagnostic");
    } finally {
      loading.set(false);
    }
  };

  const copy = () => {
    const text = output();
    if (!text) return;
    void Clipboard.writeText(text).then(
      () => toast.success("Copied diagnostic"),
      () => toast.error("Failed to copy diagnostic"),
    );
  };

  return (
    <View class="gap-2">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs font-semibold text-muted-foreground">Diagnostic</Text>
        <View class="flex-row items-center gap-2">
          <If when={output()}>
            <Button
              size="sm"
              variant="ghost"
              accessibilityLabel="Copy diagnostic"
              onPress={copy}
            >
              Copy
            </Button>
          </If>
          <Button
            size="sm"
            variant="outline"
            disabled={loading()}
            accessibilityLabel={loading() ? "Refreshing diagnostic" : "Refresh diagnostic"}
            onPress={() => void run()}
          >
            {loading() ? "Running..." : open() ? "Refresh" : "Diagnostic"}
          </Button>
        </View>
      </View>

      <If when={open()}>
        <View class="gap-2 rounded-md bg-muted p-3">
          <If when={loading()}>
            <Text class="text-xs text-muted-foreground">Running diagnostic...</Text>
          </If>
          <If when={!loading() && error()}>
            {(msg) => <Text class="text-xs text-destructive">{msg()}</Text>}
          </If>
          <If when={!loading() && !error()}>
            <Text class="text-xs text-foreground">
              {output() ? output() : "No diagnostic available"}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}

function ModelsList(props: {
  serverId: string;
  providerId: string;
  models: () => readonly ProviderModelOption[];
  shown: () => readonly string[];
  busy: () => boolean;
  act: Act;
}) {
  const port = useProvidersPort();
  // An empty list shows every model; the first change makes the list explicit.
  const shownIds = () => (props.shown().length === 0 ? props.models().map((model) => model.id) : [...props.shown()]);
  const isShown = (id: string) => props.shown().length === 0 || props.shown().includes(id);
  const toggle = (id: string, on: boolean) => {
    if (isShown(id) === on) return;
    const next = on ? [...shownIds().filter((one) => one !== id), id] : shownIds().filter((one) => one !== id);
    // The list never becomes empty, which would mean "every model" again.
    if (next.length === 0) return;
    void props.act(
      () => port.patchProvider(props.serverId, props.providerId, { shownModels: next }),
      "Could not update the model list.",
    );
  };

  return (
    <View class="gap-2">
      <Text class="text-xs font-semibold text-muted-foreground">Models ({props.models().length})</Text>
      <If when={props.models().length > 0} else={<Text class="text-xs text-muted-foreground">No models registered.</Text>}>
        <View class="gap-1.5">
          <Each of={props.models()} key={(model) => model.id}>
            {(model) => (
              <View class="flex-row items-center justify-between gap-2 py-1">
                <View class="min-w-0 flex-1 flex-row items-center gap-2">
                  <Text class="line-clamp-1 text-sm text-foreground">{model().label}</Text>
                  <If when={model().contextWindow}>
                    {(tokens) => <Text class="text-xs text-muted-foreground">{`${Math.round(tokens() / 1000)}k ctx`}</Text>}
                  </If>
                </View>
                <Switch
                  checked={isShown(model().id)}
                  disabled={props.busy() || (isShown(model().id) && shownIds().length === 1)}
                  accessibilityLabel={`Show ${model().label}`}
                  onCheckedChange={(checked: boolean) => toggle(model().id, checked)}
                />
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function CustomModels(props: {
  serverId: string;
  providerId: string;
  models: () => readonly ProviderModelOption[];
  additional: () => readonly { readonly id: string; readonly label: string }[];
  busy: () => boolean;
  act: Act;
}) {
  const port = useProvidersPort();
  const modelId = signal("");
  const label = signal("");
  const trimmed = () => modelId().trim();
  const canAdd = () =>
    trimmed() !== "" &&
    !props.models().some((model) => model.id === trimmed()) &&
    !props.additional().some((model) => model.id === trimmed());

  const add = () => {
    if (!canAdd()) return;
    const next = { id: trimmed(), label: label().trim() || trimmed() };
    void props.act(
      () => port.patchProvider(props.serverId, props.providerId, { additionalModels: [...props.additional(), next] }),
      "Could not add the model.",
      () => {
        modelId.set("");
        label.set("");
      },
    );
  };
  const remove = (id: string) => {
    void props.act(
      () =>
        port.patchProvider(props.serverId, props.providerId, {
          additionalModels: props.additional().filter((model) => model.id !== id),
        }),
      "Could not remove the model.",
    );
  };

  return (
    <View class="gap-2">
      <Text class="text-xs font-semibold text-muted-foreground">Custom models</Text>
      <If when={props.additional().length > 0}>
        <View class="gap-1.5">
          <Each of={props.additional()} key={(model) => model.id}>
            {(model) => (
              <View class="flex-row items-center justify-between gap-2">
                <Text class="line-clamp-1 min-w-0 flex-1 text-sm text-foreground">{`${model().label} · ${model().id}`}</Text>
                <Button size="sm" variant="ghost" disabled={props.busy()} onPress={() => remove(model().id)}>Remove</Button>
              </View>
            )}
          </Each>
        </View>
      </If>
      <View class="gap-2">
        <Input size="sm" value={modelId()} placeholder="model-id" onValueChange={(value: string) => modelId.set(value)} />
        <Input
          size="sm"
          value={label()}
          placeholder="Display label (optional)"
          onValueChange={(value: string) => label.set(value)}
        />
        <View class="flex-row justify-end">
          <Button size="sm" variant="outline" disabled={!canAdd() || props.busy()} onPress={add}>Add model</Button>
        </View>
      </View>
    </View>
  );
}

function PresetsSection(props: {
  serverId: string;
  providerId: string;
  models: () => readonly ProviderModelOption[];
  busy: () => boolean;
  act: Act;
}) {
  const port = useProvidersPort();
  const stores = resource(
    () => props.providerId || null,
    (): Promise<ProviderPresetStore> => port.presetStore(props.serverId, props.providerId),
  );
  const editing = signal<string | null>(null);
  const name = signal("");
  const model = signal("");
  const confirmingDelete = signal<string | null>(null);

  const trimmed = () => name().trim();
  const clash = () =>
    (stores()?.presets ?? []).some((preset) => preset.name === trimmed() && preset.name !== editing());
  const allowed = () => {
    const descriptor = stores()?.descriptor;
    if (!descriptor) return false;
    return editing() ? descriptor.canEdit : descriptor.canCreate;
  };
  const canSave = () => allowed() && trimmed() !== "" && model() !== "" && !clash() && !props.busy();

  const reset = () => {
    editing.set(null);
    name.set("");
    model.set("");
  };
  const edit = (preset: ProviderPreset) => {
    editing.set(preset.name);
    name.set(preset.name);
    model.set(preset.model);
  };
  const save = () => {
    if (!canSave()) return;
    void props.act(
      () =>
        port.savePreset(
          props.serverId,
          props.providerId,
          { name: trimmed(), model: model() },
          editing() ?? undefined,
        ),
      "Could not save the preset.",
      reset,
    ).then(() => stores.refetch());
  };
  const remove = (preset: ProviderPreset) => {
    if (confirmingDelete() !== preset.name) {
      confirmingDelete.set(preset.name);
      return;
    }
    confirmingDelete.set(null);
    void props.act(
      () => port.deletePreset(props.serverId, props.providerId, preset.name),
      "Could not delete the preset.",
    ).then(() => stores.refetch());
  };

  return (
    <View class="gap-2">
      <Text class="text-xs font-semibold text-muted-foreground">Model presets</Text>
      <Loading fallback={<Spinner tint={token("muted-foreground")} />}>
        <If
          when={stores.error()}
          else={
            <View class="gap-2">
              <If when={stores()?.error}>{(reason) => <Text class="text-xs text-destructive">{reason()}</Text>}</If>
              <If when={stores()?.descriptor.reason}>
                {(reason) => <Text class="text-xs text-muted-foreground">{reason()}</Text>}
              </If>
              <If
                when={(stores()?.presets ?? []).length > 0}
                else={<Text class="text-xs text-muted-foreground">No presets yet.</Text>}
              >
                <View class="gap-1.5">
                  <Each of={stores()?.presets ?? []} key={(preset) => preset.name}>
                    {(preset) => (
                      <View class="flex-row items-center justify-between gap-2">
                        <View class="min-w-0 flex-1 flex-row items-center gap-2">
                          <Text class="line-clamp-1 text-sm text-foreground">{preset().name}</Text>
                          <Badge size="sm" variant="outline">{preset().model}</Badge>
                        </View>
                        <If when={writable(preset()) && stores()?.descriptor.canEdit}>
                          <Button size="sm" variant="ghost" disabled={props.busy()} onPress={() => edit(preset())}>Edit</Button>
                        </If>
                        <If when={writable(preset()) && stores()?.descriptor.canDelete}>
                          <Button
                            size="sm"
                            variant="destructive"
                           
                            disabled={props.busy()}
                            onPress={() => remove(preset())}>{confirmingDelete() === preset().name ? "Confirm" : "Delete"}</Button>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              <If when={allowed()}>
                <View class="gap-2">
                  <Text class="text-xs font-semibold text-muted-foreground">{editing() ? "Edit preset" : "New preset"}</Text>
                  <Input
                    size="sm"
                    value={name()}
                    placeholder="Preset name"
                    invalid={clash()}
                    onValueChange={(value: string) => name.set(value)}
                  />
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={props.models()} key={(option) => option.id}>
                      {(option) => (
                        <Button
                          size="sm"
                          variant={model() === option().id ? "default" : "outline"}
                         
                          onPress={() => model.set(option().id)}>{option().label}</Button>
                      )}
                    </Each>
                  </View>
                  <View class="flex-row justify-end gap-2">
                    <If when={editing()}>
                      <Button size="sm" variant="ghost" onPress={reset}>Cancel</Button>
                    </If>
                    <Button size="sm" variant="outline" disabled={!canSave()} onPress={save}>{editing() ? "Save preset" : "Create preset"}</Button>
                  </View>
                </View>
              </If>
            </View>
          }
        >
          {(error) => (
            <View class="gap-2">
              <Text class="text-xs text-destructive">{errorText(error())}</Text>
              <Button size="sm" variant="outline" onPress={() => stores.refetch()}>Retry</Button>
            </View>
          )}
        </If>
      </Loading>
    </View>
  );
}
