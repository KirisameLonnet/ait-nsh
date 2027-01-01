// Searchable ACP provider catalog (original `components/provider-catalog-list.tsx`).
// Already-installed provider IDs are filtered out; adding writes once to `daemon.config.set.request`
// and offers `Check status` on unknown outcome without re-sending.

import { computed, horizontalSizeClass, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button, Input } from "@/ui";

import { ACP_PROVIDER_CATALOG, type AcpCatalogEntry } from "./acp-catalog";
import { useProvidersPort } from "./providers-port";

const UNKNOWN_OUTCOME = "The Host did not confirm the change. Check status to see what it holds.";

function matchesSearch(entry: AcpCatalogEntry, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [entry.title, entry.id, entry.description].some((value) =>
    value.toLowerCase().includes(normalized),
  );
}

export interface ProviderCatalogListProps {
  readonly serverId: string;
}

export function ProviderCatalogList(props: ProviderCatalogListProps) {
  const store = AitStoreContext();
  const port = useProvidersPort();
  const isCompact = computed(() => horizontalSizeClass() === "compact");
  const search = signal("");
  const installingId = signal<string | null>(null);
  const failure = signal<string | null>(null);

  const installedIds = computed(
    () => new Set(store.providers(props.serverId).map((one) => one.id)),
  );
  const available = computed(() =>
    ACP_PROVIDER_CATALOG.filter((entry) => !installedIds().has(entry.id)).filter((entry) =>
      matchesSearch(entry, search()),
    ),
  );

  const checkStatus = () => {
    failure.set(null);
    port.reloadProviders(props.serverId);
  };

  const install = async (entry: AcpCatalogEntry) => {
    if (installingId()) return;
    installingId.set(entry.id);
    failure.set(null);
    try {
      await port.addCatalogProvider(props.serverId, entry);
    } catch {
      failure.set(`Unable to add ${entry.title}. ${UNKNOWN_OUTCOME}`);
    } finally {
      installingId.set(null);
    }
  };

  return (
    <View class="gap-3">
      <Text class="text-xs font-semibold text-muted-foreground">Add provider</Text>

      <Input
        size="sm"
        value={search()}
        placeholder="Search providers"
        accessibilityLabel="Search providers"
        onValueChange={(value: string) => search.set(value)}
      />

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
        when={available().length > 0}
        else={
          <View
            class={
              isCompact()
                ? "rounded-lg bg-card p-4"
                : "rounded-lg border border-border bg-card p-4"
            }
          >
            <Text class="text-xs text-muted-foreground">No providers found</Text>
          </View>
        }
      >
        <View
          class={
            isCompact()
              ? "gap-0.5 rounded-lg bg-card px-4 py-1.5"
              : "gap-0.5 rounded-lg border border-border bg-card px-5 py-2"
          }
        >
          <Each of={available()} key={(entry) => entry.id}>
            {(entry) => (
              <View class="flex-row items-center justify-between gap-3 py-2.5">
                <View class="min-w-0 flex-1 gap-0.5">
                  <View class="flex-row items-center gap-2">
                    <Text class="line-clamp-1 text-sm font-medium text-foreground">
                      {entry().title}
                    </Text>
                    <Text class="text-xs text-muted-foreground">{entry().version}</Text>
                  </View>
                  <Text class="line-clamp-1 text-xs text-muted-foreground">
                    {entry().description || entry().id}
                  </Text>
                </View>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={installingId() !== null}
                  accessibilityLabel={`Add ${entry().title}`}
                  onPress={() => void install(entry())}
                >
                  {installingId() === entry().id ? "Adding" : "Add"}
                </Button>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
