import { mount, signal, View } from "nsh";
import { Window } from "nsh/desktop";

import type { AgentFeature } from "@/contracts";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { AgentFeaturePage, AgentFeatureRows, type AgentFeaturesProps } from "./AgentFeatures";

initThemeBus([...BUILTIN_THEME_PRESETS]);

const MODELS = ["Use Claude Code setting", ...Array.from({ length: 23 }, (_, i) => `claude-sonnet-${i}-20270101`)].map(
  (label, i) => ({ id: i === 0 ? "" : label, label }),
);
const select = (id: string, label: string): AgentFeature => ({ type: "select", id, label, value: "", options: MODELS });
const FEATURES: AgentFeature[] = [
  select("subagent", "Subagent model"),
  select("workflow", "Workflow agent model"),
  select("fast", "Small/fast model"),
  select("opus", "Opus alias"),
  { type: "toggle", id: "web", label: "Web search", value: true },
];

/** The model popover's feature part, at the popover's inner width. */
function AgentFeaturesFixture() {
  const page = signal<string | null>(null);
  const values = signal<Record<string, unknown>>({});
  const props = (): AgentFeaturesProps => ({
    features: FEATURES,
    valueOf: (feature) => values()[feature.id] ?? feature.value,
    onPick: (id, value) => values.set({ ...values(), [id]: value }),
    page: page(),
    onPage: (next) => page.set(next),
  });
  return (
    <View class="flex-1 bg-background p-4">
      <View testID="card" class="rounded-xl bg-popover p-3" style={{ width: 340 }}>
        <If when={page() == null} else={<AgentFeaturePage {...props()} />}>
          <AgentFeatureRows {...props()} />
        </If>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Provider features">
    {() => <AgentFeaturesFixture />}
  </Window>
));
