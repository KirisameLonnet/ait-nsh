// Searchable ACP provider catalog (original `components/provider-catalog-list.tsx`).
// Already-installed provider IDs are filtered out; adding writes once to `daemon.config.set.request`
// and offers `Check status` on unknown outcome without re-sending.

import { computed, signal, Text, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { Button, SearchInput } from "@/ui";

import { ACP_PROVIDER_CATALOG, type AcpCatalogEntry } from "./acp-catalog";
import { useProvidersPort } from "./providers-port";
import { SettingsEmpty, SettingsGroup, SettingsRow } from "./settings-ui";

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
    <SettingsGroup
      title="Add provider"
      bare={available().length === 0}
      beforeCard={
        <View class="gap-2">
          <SearchInput
            size="sm"
            value={search()}
            placeholder="Search providers"
            accessibilityLabel="Search providers"
            onValueChange={(value: string) => search.set(value)}
          />
          <If when={failure()}>
            {(text) => (
              <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-4 py-2.5">
                <Text class="min-w-0 flex-1 text-xs text-destructive">{text()}</Text>
                <Button size="sm" variant="outline" onPress={checkStatus}>
                  Check status
                </Button>
              </View>
            )}
          </If>
        </View>
      }
    >
      <If
        when={available().length > 0}
        else={<SettingsEmpty message="No providers found" />}
      >
        <Each of={available()} key={(entry) => entry.id}>
          {(entry) => (
            <SettingsRow
              title={entry().title}
              badge={
                <If when={entry().version}>
                  {(ver) => <Text class="text-xs text-muted-foreground">{ver()}</Text>}
                </If>
              }
              description={entry().description || entry().id}
              trailing={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={installingId() !== null}
                  accessibilityLabel={`Add ${entry().title}`}
                  onPress={() => void install(entry())}
                >
                  {installingId() === entry().id ? "Adding…" : "Add"}
                </Button>
              }
            />
          )}
        </Each>
      </If>
    </SettingsGroup>
  );
}
