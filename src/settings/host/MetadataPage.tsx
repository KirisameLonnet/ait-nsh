// Which model writes titles, branch names, commit messages and pull request drafts:
// `metadataGeneration.providers` of the Host's configuration, first entry first.

import { computed, signal, View } from "nsh";

import { AitStoreContext } from "@/contracts";
import { SegmentedControl, SegmentedControlItem } from "@/ui";

import { ConfigGate, HostCard, HostRow, HostSectionHeader } from "./common";
import { ChoiceSelect } from "./select";
import { useDaemonConfig } from "./state";
import { SettingsDivider } from "../settings-ui";

/** Joins a provider and its model into one select value. */
const key = (provider: string, model: string) => `${provider}\n${model}`;

export function HostMetadataSettingsPage(props: { readonly serverId: string }) {
  const store = AitStoreContext();
  const host = useDaemonConfig(props.serverId);
  const configured = () => host.config()?.metadataGeneration?.providers ?? [];
  const first = () => configured()[0];
  // "Manual" with no model chosen yet saves nothing.
  const manual = signal(false);
  const mode = () => (first() || manual() ? "preferred" : "automatic");

  const models = computed(() => {
    const options = store
      .providers(props.serverId)
      .filter((provider) => provider.enabled !== false && (provider.status !== "not_installed" || provider.models.length > 0))
      .flatMap((provider) =>
        provider.models.map((model) => ({
          value: key(provider.id, model.id),
          label: `${provider.name} · ${model.label}`,
        })),
      );
    const chosen = first();
    if (!chosen) return options;
    const value = key(chosen.provider, chosen.model ?? "");
    if (options.some((one) => one.value === value)) return options;
    const name = chosen.model ? `${chosen.provider} · ${chosen.model}` : chosen.provider;
    return [{ value, label: name }, ...options];
  });

  const save = async (providers: readonly { provider: string; model?: string }[]) => {
    const saved = await host.patch("Unable to update metadata generation", { metadataGeneration: { providers } });
    if (!saved) manual.set(false);
  };

  return (
    <View class="gap-7">
      <HostSectionHeader description="Choose the model Ait uses for workspace titles, branch names, commit messages, and pull request drafts" />
      <ConfigGate config={host} unavailable="Connect to this host to manage metadata generation">
        <HostCard class="px-5 py-2">
          <HostRow
            title="Model selection"
            description={mode() === "automatic" ? "Ait picks a fast available model" : "Choose the model Ait uses"}
            trailing={
              <SegmentedControl
                size="sm"
                disabled={host.writer.busy()}
                value={mode()}
                onValueChange={(next) => {
                  manual.set(next === "preferred");
                  if (next === "automatic") void save([]);
                }}
              >
                <SegmentedControlItem value="automatic">Automatic</SegmentedControlItem>
                <SegmentedControlItem value="preferred">Manual</SegmentedControlItem>
              </SegmentedControl>
            }
          />
          <If when={mode() === "preferred"}>
            <SettingsDivider />
            <HostRow
              title="Model"
              description="If it is unavailable, Ait falls back to another available model"
              trailing={
                <View class="w-64">
                  <ChoiceSelect
                    label="Model"
                    placeholder="Select a model"
                    disabled={host.writer.busy()}
                    value={first() ? key(first()!.provider, first()!.model ?? "") : null}
                    options={models()}
                    onChange={(next) => {
                      const [provider = "", model = ""] = next.split("\n");
                      void save([{ provider, ...(model ? { model } : {}) }, ...configured().slice(1)]);
                    }}
                  />
                </View>
              }
            />
          </If>
        </HostCard>
      </ConfigGate>
    </View>
  );
}
