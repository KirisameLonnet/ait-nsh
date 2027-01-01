// The Host's providers, grouped by what the user can do about them (original
// `providers-section.tsx`). The switch writes the Host's config; Configure opens the provider sheet.
// Custom providers can be removed when the Host advertises `providerRemoval`.

import { computed, horizontalSizeClass, signal, Text, View } from "nsh";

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
  Switch,
} from "@/ui";

import { ProviderCatalogList } from "./ProviderCatalogList";
import { ProviderSheet } from "./ProviderSheet";
import { useProvidersPort } from "./providers-port";

type GroupId = "attention" | "available" | "notInstalled";
const GROUP_ORDER: readonly GroupId[] = ["attention", "available", "notInstalled"];

/** Disabled providers stay in the available group so their switch remains reachable. */
export function providerGroup(provider: Pick<ProviderDescriptor, "status" | "enabled">): GroupId {
  if (!provider.enabled) return "available";
  if (provider.status === "error") return "attention";
  if (provider.status === "available") return "available";
  return "notInstalled";
}

const GROUP_TITLE: Record<GroupId, string> = {
  attention: "Needs attention",
  available: "Available",
  notInstalled: "Not installed",
};

const UNKNOWN_OUTCOME = "The Host did not confirm the change. Check status to see what it holds.";

export interface ProvidersPageProps {
  readonly serverId: string;
}

export function ProvidersPage(props: ProvidersPageProps) {
  const store = AitStoreContext();
  const port = useProvidersPort();
  const isCompact = computed(() => horizontalSizeClass() === "compact");
  const pending = signal<string | null>(null);
  const failure = signal<string | null>(null);
  const sheetTarget = signal<{ readonly serverId: string; readonly providerId: string } | null>(null);
  const confirmRemove = signal<{ readonly serverId: string; readonly provider: ProviderDescriptor } | null>(null);

  const hasServer = computed(() => props.serverId.length > 0);
  const isOnline = computed(
    () => hasServer() && store.hostSnapshot(props.serverId)?.status === "online",
  );
  const canRemoveFeature = computed(
    () => hasServer() && port.supports(props.serverId, "providerRemoval"),
  );
  const providers = computed(() => store.providers(props.serverId));
  const groupOf = (id: GroupId) => providers().filter((one) => providerGroup(one) === id);

  const checkStatus = () => {
    failure.set(null);
    port.reloadProviders(props.serverId);
  };

  const setEnabled = async (provider: ProviderDescriptor, enabled: boolean) => {
    if (pending()) return;
    const serverId = props.serverId;
    pending.set(provider.id);
    failure.set(null);
    try {
      // The store reloads the providers after the Host answers, so the row shows the Host's state.
      await port.patchProvider(serverId, provider.id, { enabled });
    } catch {
      failure.set(`Could not update ${provider.name}. ${UNKNOWN_OUTCOME}`);
    } finally {
      pending.set(null);
    }
  };

  const removeProvider = async (serverId: string, provider: ProviderDescriptor) => {
    if (pending()) return;
    pending.set(provider.id);
    failure.set(null);
    try {
      await port.removeProvider(serverId, provider.id);
    } catch {
      failure.set(`Could not remove ${provider.name}. ${UNKNOWN_OUTCOME}`);
    } finally {
      pending.set(null);
    }
  };

  // Rows read their provider through an accessor, so a change from the Host shows at once.
  const renderRow = (provider: () => ProviderDescriptor) => (
    <View class="flex-row items-center justify-between gap-3 py-2.5">
      <View class="min-w-0 flex-1 gap-0.5">
        <View class="flex-row items-center gap-2">
          <Text class="truncate text-sm font-medium text-foreground">{provider().name}</Text>
          <Badge size="sm" variant="outline">
            {provider().enabled ? provider().status : "disabled"}
          </Badge>
        </View>
        <Text class="truncate text-xs text-muted-foreground">
          {provider().enabled && provider().errorMessage
            ? provider().errorMessage
            : `${provider().models.length} models`}
        </Text>
      </View>
      <View class="flex-row items-center gap-2">
        <Switch
          checked={provider().enabled}
          disabled={pending() !== null}
          accessibilityLabel={`Enable ${provider().name}`}
          onCheckedChange={(checked: boolean) => void setEnabled(provider(), checked)}
        />
        <If when={canRemoveFeature() && provider().source === "custom"}>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending() !== null}
            accessibilityLabel={`Remove ${provider().name}`}
            onPress={() => confirmRemove.set({ serverId: props.serverId, provider: provider() })}
          >
            Remove
          </Button>
        </If>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => sheetTarget.set({ serverId: props.serverId, providerId: provider().id })}
        >
          Configure
        </Button>
      </View>
    </View>
  );

  const emptyMessage = computed(() =>
    !isOnline()
      ? "Connect to this host to see providers"
      : "No providers available on this host.",
  );

  return (
    <View class="gap-7">
      <If when={failure()}>
        {(text) => (
          <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-md bg-muted px-3 py-2">
            <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
            <Button size="sm" variant="outline" onPress={checkStatus}>
              Check status
            </Button>
          </View>
        )}
      </If>

      <If
        when={isOnline() && providers().length > 0}
        else={
          <View
            class={
              isCompact()
                ? "gap-3 rounded-lg bg-card p-5"
                : "gap-3 rounded-lg border border-border bg-card p-5"
            }
          >
            <Text class="text-xs text-muted-foreground">{emptyMessage()}</Text>
            <If when={isOnline()}>
              <View class="flex-row">
                <Button size="sm" variant="outline" onPress={checkStatus}>
                  Check status
                </Button>
              </View>
            </If>
          </View>
        }
      >
        <Each of={GROUP_ORDER} key={(id) => id}>
          {(id) => (
            <If when={groupOf(id()).length > 0}>
              <View class="gap-2">
                <Text class="text-xs font-semibold text-muted-foreground">{GROUP_TITLE[id()]}</Text>
                <View
                  class={
                    isCompact()
                      ? "rounded-lg bg-card px-4 py-1.5"
                      : "rounded-lg border border-border bg-card px-5 py-2"
                  }
                >
                  <Each of={groupOf(id())} key={(provider) => provider.id}>
                    {(provider) => renderRow(provider)}
                  </Each>
                </View>
              </View>
            </If>
          )}
        </Each>
      </If>

      <If when={isOnline()}>
        <ProviderCatalogList serverId={props.serverId} />
      </If>

      <AlertDialog
        open={confirmRemove() !== null}
        onOpenChange={(open) => {
          if (!open) confirmRemove.set(null);
        }}
        onAction={(actionId) => {
          const target = confirmRemove();
          confirmRemove.set(null);
          if (actionId === "remove-provider" && target) {
            void removeProvider(target.serverId, target.provider);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{`Remove ${confirmRemove()?.provider.name ?? "provider"}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the provider entry from config.json. It cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction id="remove-provider" role="destructive">
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ProviderSheet
        open={sheetTarget() !== null}
        serverId={sheetTarget()?.serverId ?? props.serverId}
        providerId={sheetTarget()?.providerId ?? null}
        onOpenChange={(open) => {
          if (!open) sheetTarget.set(null);
        }}
      />
    </View>
  );
}
