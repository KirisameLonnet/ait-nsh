import { describe, expect, test } from "nsh/test";

import type { ModelPreset, ProviderDescriptor, ProviderModelOption } from "@/contracts";

import {
  buildBrowserProviders,
  buildOrchestrationConfigRows,
  buildProviderQualifiedDescription,
  filterAndRankModelRows,
  filterProfilesForProviders,
  groupModelRows,
  modelPickAwaitsThinking,
  partitionShownModels,
  resolveInitialModelBrowserView,
  resolveModelBrowserAllView,
  resolveModelSheetOpening,
  resolveModelRowLabel,
  resolveProviderPresetRows,
  resolveSelectedModelLabel,
  type BrowserProvider,
  type ModelBrowserRow,
} from "./model-browser-logic";

function modelOpt(
  providerId: string,
  id: string,
  label = id,
  extra: Partial<ProviderModelOption> = {},
): ProviderModelOption {
  return { id, providerId, label, ...extra };
}

function browserProvider(
  id: string,
  label: string,
  rows: ModelBrowserRow[] = [],
  models: ProviderModelOption[] = rows.map((r) => modelOpt(id, r.modelId, r.modelLabel)),
): BrowserProvider {
  return { id, label, models, selection: { kind: "models", rows } };
}

function modelRow(
  providerId: string,
  providerLabel: string,
  modelId: string,
  modelLabel: string,
  extra: Partial<ModelBrowserRow> = {},
): ModelBrowserRow {
  return {
    key: `${providerId}:${modelId}`,
    providerId,
    providerLabel,
    modelId,
    modelLabel,
    ...extra,
  };
}

describe("readable model row labels", () => {
  test("keeps provider labels and adds a matching public ID's complete version suffix once", () => {
    expect(resolveModelRowLabel(modelRow("codex", "Codex", "gpt-6.3-astra", "GPT-6.3-Astra"))).toBe("GPT-6.3-Astra");
    expect(resolveModelRowLabel(modelRow("codex", "Codex", "gpt-6.3-astra-extended-coding-2027-01-01-preview-0127", "GPT-6.3-Astra Extended Coding"))).toBe("GPT-6.3-Astra Extended Coding · 2027-01-01-preview-0127");
    expect(resolveModelRowLabel(modelRow("claude", "Claude Code", "claude-sonnet-4-6-20270101", "Sonnet 4.6"))).toBe("Sonnet 4.6 · 20270101");
    expect(resolveModelRowLabel(modelRow("claude", "Claude Code", "claude-sonnet-4-6-20270101", "Claude Sonnet 4.6"))).toBe("Claude Sonnet 4.6 · 20270101");
  });

  test("keeps friendly names for tuple routes, qualified routes, opaque IDs, and connections", () => {
    expect(resolveModelRowLabel(modelRow("omp", "Oh My Pi", '["anthropic","sonnet"]', "Sonnet 4.6"))).toBe("Sonnet 4.6");
    expect(resolveModelRowLabel(modelRow("omp", "Oh My Pi", "anthropic/sonnet", "Sonnet 4.6"))).toBe("Sonnet 4.6");
    expect(resolveModelRowLabel(modelRow("custom", "Custom", "5b4a439e-1192-43ee-9f27-183f755d0167", "Team Model"))).toBe("Team Model");
    expect(resolveModelRowLabel(modelRow("ait-agent", "AIT Agent", "conn-2-shared", "Lab Sandbox · shared-model", {
      connection: { id: "c2", name: "Lab Sandbox", remoteModelId: "shared-model" },
    }))).toBe("Lab Sandbox · shared-model");
  });
});

describe("buildBrowserProviders", () => {
  const catalog: ProviderDescriptor[] = [
    {
      id: "claude",
      name: "Claude Code",
      status: "available",
      enabled: true,
      authState: "authenticated",
      models: [modelOpt("claude", "sonnet", "Sonnet 4.6")],
    },
    {
      id: "disabled-p",
      name: "Disabled",
      status: "disabled",
      enabled: false,
      authState: "unknown",
      models: [modelOpt("disabled-p", "m1", "M1")],
    },
    {
      id: "missing-p",
      name: "Not Installed",
      status: "not_installed",
      enabled: true,
      authState: "unknown",
      models: [],
    },
    {
      id: "cached-missing",
      name: "Cached Unavailable",
      status: "not_installed",
      enabled: true,
      authState: "unknown",
      errorMessage: "CLI removed",
      models: [modelOpt("cached-missing", "old", "Old Model")],
    },
    {
      id: "loading-p",
      name: "OpenCode",
      status: "available",
      enabled: true,
      loading: true,
      authState: "unknown",
      models: [],
    },
    {
      id: "error-p",
      name: "Codex",
      status: "error",
      enabled: true,
      authState: "unknown",
      errorMessage: "codex is not installed",
      models: [],
    },
  ];

  test("filters disabled and empty not_installed, keeps loading, error, and cached unavailable", () => {
    const built = buildBrowserProviders(catalog);
    expect(built.map((p) => p.id)).toEqual(["claude", "cached-missing", "loading-p", "error-p"]);
    expect(built[0]!.selection.kind).toBe("models");
    expect(built[1]!.selection).toMatchObject({ kind: "models", error: "CLI removed" });
    expect(built[2]!.selection).toEqual({ kind: "loading" });
    expect(built[3]!.selection).toEqual({ kind: "error", message: "codex is not installed" });
  });

  test("scopes strictly to the fixed provider when provider switching is disallowed", () => {
    const built = buildBrowserProviders(catalog, {
      canSwitchProvider: false,
      selectedProviderId: "claude",
    });
    expect(built.map((p) => p.id)).toEqual(["claude"]);

    const fallback = buildBrowserProviders(catalog, {
      canSwitchProvider: false,
      selectedProviderId: "unknown",
    });
    expect(fallback.map((p) => p.id)).toEqual(["claude"]);
  });
});

describe("initial model browser view", () => {
  const codex = browserProvider("codex", "Codex");
  const pi = browserProvider("pi", "Pi");

  test("opens a sole provider directly, even when profiles exist", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [pi],
        selectedProviderId: "",
        selectedModelId: "",
        hasProfiles: false,
      }),
    ).toEqual({ kind: "provider", providerId: "pi", providerLabel: "Pi" });

    expect(
      resolveInitialModelBrowserView({
        providers: [pi],
        selectedProviderId: "pi",
        selectedModelId: "pi-pro",
        hasProfiles: true,
      }),
    ).toEqual({ kind: "provider", providerId: "pi", providerLabel: "Pi" });
  });

  test("opens the selected provider directly when there are no profiles", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [codex, pi],
        selectedProviderId: "pi",
        selectedModelId: "pi-pro",
        hasProfiles: false,
      }),
    ).toEqual({ kind: "provider", providerId: "pi", providerLabel: "Pi" });
  });

  test("opens the root when the remembered provider is loading, errored, or missing", () => {
    for (const selection of [
      { kind: "loading" } as const,
      { kind: "error", message: "Discovery failed" } as const,
    ]) {
      expect(
        resolveInitialModelBrowserView({
          providers: [codex, { id: "omp", label: "OMP", models: [], selection }],
          selectedProviderId: "omp",
          selectedModelId: "remembered",
          hasProfiles: false,
        }),
      ).toEqual({ kind: "all" });
    }

    expect(
      resolveInitialModelBrowserView({
        providers: [codex, pi],
        selectedProviderId: "gemini",
        selectedModelId: "gemini-3",
        hasProfiles: false,
      }),
    ).toEqual({ kind: "all" });
  });

  test("opens the root so pinned profiles are reachable when multiple providers exist", () => {
    expect(
      resolveInitialModelBrowserView({
        providers: [codex, pi],
        selectedProviderId: "pi",
        selectedModelId: "pi-pro",
        hasProfiles: true,
      }),
    ).toEqual({ kind: "all" });
  });
});

describe("mobile sheet opening destination", () => {
  const codex = browserProvider("codex", "Codex");
  const claude = browserProvider("claude", "Claude");

  test("opens provider list when switching is allowed across multiple providers, else fixed provider", () => {
    expect(
      resolveModelSheetOpening({
        canSwitchProvider: true,
        providers: [codex, claude],
        selectedProviderId: "codex",
      }),
    ).toEqual({ kind: "all" });

    expect(
      resolveModelSheetOpening({
        canSwitchProvider: false,
        providers: [codex, claude],
        selectedProviderId: "claude",
      }),
    ).toEqual({ kind: "provider", providerId: "claude", providerLabel: "Claude" });
  });
});

describe("all-provider view & cross-provider search", () => {
  const claude = browserProvider("claude", "Claude Code", [
    modelRow("claude", "Claude Code", "opus-5", "Opus 5"),
    modelRow("claude", "Claude Code", "sonnet-4.6", "Sonnet 4.6"),
  ]);
  const copilot = browserProvider("copilot", "Copilot", [
    modelRow("copilot", "Copilot", "claude-opus-5", "Opus 5"),
  ]);
  const codex = browserProvider("codex", "Codex", [
    modelRow("codex", "Codex", "gpt-5.4", "GPT-5.4"),
  ]);
  const providers = [claude, copilot, codex];

  test("browses providers while query is empty and unfocused", () => {
    expect(
      resolveModelBrowserAllView({ providers, normalizedQuery: "", isSearchFocused: false }),
    ).toEqual({ kind: "browse" });
  });

  test("shows every searchable model when empty search is focused", () => {
    const view = resolveModelBrowserAllView({
      providers,
      normalizedQuery: "",
      isSearchFocused: true,
    });
    expect(view.kind).toBe("searchResults");
    expect(view.kind === "searchResults" ? view.rows.map((r) => r.key) : []).toEqual([
      "claude:opus-5",
      "claude:sonnet-4.6",
      "copilot:claude-opus-5",
      "codex:gpt-5.4",
    ]);
  });

  test("ranks matching models across every provider and matches by provider label", () => {
    const opus = resolveModelBrowserAllView({
      providers,
      normalizedQuery: "opus",
      isSearchFocused: true,
    });
    expect(opus.kind === "searchResults" ? opus.rows.map((r) => r.key) : []).toEqual([
      "claude:opus-5",
      "copilot:claude-opus-5",
    ]);

    const byProvider = resolveModelBrowserAllView({
      providers,
      normalizedQuery: "codex",
      isSearchFocused: true,
    });
    expect(byProvider.kind === "searchResults" ? byProvider.rows.map((r) => r.modelId) : []).toEqual(
      ["gpt-5.4"],
    );
  });

  test("reports noSearchMatches instead of falling back, and ignores loading/error providers", () => {
    expect(
      resolveModelBrowserAllView({ providers, normalizedQuery: "zzzz", isSearchFocused: true }),
    ).toEqual({ kind: "noSearchMatches" });

    const loading: BrowserProvider = {
      id: "opencode",
      label: "OpenCode",
      models: [],
      selection: { kind: "loading" },
    };
    const failed: BrowserProvider = {
      id: "pi",
      label: "Pi",
      models: [],
      selection: { kind: "error", message: "unavailable" },
    };
    expect(
      resolveModelBrowserAllView({
        providers: [loading, failed],
        normalizedQuery: "opus",
        isSearchFocused: true,
      }),
    ).toEqual({ kind: "noSearchMatches" });
  });

  test("formats provider-qualified description and ranks exact/prefix above substring", () => {
    const row = modelRow("claude", "Claude Code", "sonnet", "Sonnet");
    expect(buildProviderQualifiedDescription(row)).toBe("Claude Code");
    expect(buildProviderQualifiedDescription({ ...row, description: "Fast" })).toBe(
      "Claude Code · Fast",
    );

    const ranked = filterAndRankModelRows(
      [
        modelRow("a", "A", "my-pro-max", "My Pro Max"),
        modelRow("a", "A", "pro", "Pro"),
        modelRow("a", "A", "pro-mini", "Pro Mini"),
      ],
      "pro",
    );
    expect(ranked.map((r) => r.modelId)).toEqual(["pro", "pro-mini", "my-pro-max"]);
  });
});

describe("connection grouping", () => {
  test("groups AIT connection rows and drills into one connection", () => {
    const rows = [
      modelRow("ait-agent", "AIT Agent", "id1", "First · shared", {
        connection: { id: "c1", name: "First", remoteModelId: "shared" },
      }),
      modelRow("ait-agent", "AIT Agent", "id2", "Second · shared", {
        connection: { id: "c2", name: "Second", remoteModelId: "shared" },
      }),
    ];
    const root = groupModelRows(rows);
    expect(root.connections).toEqual([
      { id: "c1", name: "First", count: 1 },
      { id: "c2", name: "Second", count: 1 },
    ]);
    expect(root.rows).toEqual([]);

    const inside = groupModelRows(rows, { id: "c2", name: "Second" });
    expect(inside.connections).toEqual([]);
    expect(inside.rows.map((r) => [r.modelId, r.modelLabel])).toEqual([["id2", "shared"]]);
  });
});

describe("shown models curation", () => {
  const items = ["large", "fast", "huge", "tiny"];

  test("lists checked models in order, keeps selected model visible, and folds the rest", () => {
    const part = partitionShownModels(items, ["fast"], "large", (x) => x);
    expect(part.primary).toEqual(["fast", "large"]);
    expect(part.folded).toEqual(["huge", "tiny"]);
  });

  test("shows all items when nothing is checked or none of the checked ids exist", () => {
    expect(partitionShownModels(items, undefined, "large", (x) => x)).toEqual({
      primary: items,
      folded: [],
    });
    expect(partitionShownModels(items, ["retired"], "large", (x) => x)).toEqual({
      primary: items,
      folded: [],
    });
  });
});

describe("model pick awaiting thinking level", () => {
  const levels = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
  const providers: BrowserProvider[] = [
    browserProvider(
      "claude",
      "Claude Code",
      [],
      [
        modelOpt("claude", "sonnet", "Sonnet", { thinkingOptions: levels("low", "high") }),
        modelOpt("claude", "opus", "Opus", { thinkingOptions: levels("low", "max") }),
        modelOpt("claude", "haiku", "Haiku"),
      ],
    ),
    browserProvider(
      "omp",
      "Oh My Pi",
      [],
      [
        modelOpt("omp", "anthropic/sonnet", "Sonnet", {
          aliases: ["sonnet-latest"],
          thinkingOptions: levels("off", "low", "high"),
        }),
        modelOpt("omp", "local/tiny", "Tiny", { thinkingOptions: levels("off") }),
        modelOpt("omp", "local/plain", "Plain", { thinkingOptions: [] }),
      ],
    ),
  ];
  const selected = { providerId: "claude", modelId: "sonnet" };

  test("waits when switching to a different model with more than one thinking level", () => {
    expect(
      modelPickAwaitsThinking({
        providers,
        selected,
        next: { providerId: "claude", modelId: "opus" },
      }),
    ).toBe(true);
    expect(
      modelPickAwaitsThinking({
        providers,
        selected,
        next: { providerId: "omp", modelId: "anthropic/sonnet" },
      }),
    ).toBe(true);
  });

  test("does not wait for models with 0 or 1 levels, or unknown catalog", () => {
    for (const next of [
      { providerId: "claude", modelId: "haiku" },
      { providerId: "omp", modelId: "local/tiny" },
      { providerId: "omp", modelId: "local/plain" },
      { providerId: "omp", modelId: "missing" },
      { providerId: "unknown", modelId: "sonnet" },
    ]) {
      expect(modelPickAwaitsThinking({ providers, selected, next })).toBe(false);
    }
  });

  test("does not wait when picking the already selected model (including JSON routes)", () => {
    expect(modelPickAwaitsThinking({ providers, selected, next: selected })).toBe(false);
    expect(
      modelPickAwaitsThinking({
        providers,
        selected: { providerId: "omp", modelId: '["anthropic","sonnet"]' },
        next: { providerId: "omp", modelId: "anthropic/sonnet" },
      }),
    ).toBe(false);
  });

  test("treats same model id on another provider or null selected (preset active) as a change", () => {
    expect(
      modelPickAwaitsThinking({
        providers,
        selected: { providerId: "omp", modelId: "sonnet" },
        next: { providerId: "claude", modelId: "sonnet" },
      }),
    ).toBe(true);
    expect(modelPickAwaitsThinking({ providers, selected: null, next: selected })).toBe(true);
  });
});

describe("presets, profiles, orchestration & selected label", () => {
  const omp = browserProvider(
    "omp",
    "OMP",
    [
      modelRow("omp", "omp", "fast", "Fast"),
      modelRow("omp", "omp", "large", "Large", { isDefault: true }),
    ],
    [modelOpt("omp", "fast", "Fast"), modelOpt("omp", "large", "Large", { isDefault: true })],
  );
  const presets: ModelPreset[] = [
    { id: "omp:work", name: "Work preset", providerId: "omp", modelId: "fast" },
    { id: "omp:stale", name: "Stale preset", providerId: "omp", modelId: "retired" },
    { id: "codex:other", name: "Other", providerId: "codex", modelId: "gpt-5" },
  ];

  test("scopes presets to the provider, marks unresolved ones, and filters by query", () => {
    const all = resolveProviderPresetRows(presets, omp, "");
    expect(all.map((r) => [r.preset.name, r.unresolved])).toEqual([
      ["Work preset", false],
      ["Stale preset", true],
    ]);

    const filtered = resolveProviderPresetRows(presets, omp, "work");
    expect(filtered.map((r) => r.preset.name)).toEqual(["Work preset"]);
  });

  test("filters profiles to available providers", () => {
    const kept = filterProfilesForProviders(
      [
        { id: "p1", name: "P1", providerId: "omp" },
        { id: "p2", name: "P2", providerId: "codex" },
      ],
      [omp],
    );
    expect(kept.map((p) => p.id)).toEqual(["p1"]);
  });

  test("builds readonly orchestration rows only when reported by the host", () => {
    expect(buildOrchestrationConfigRows(undefined)).toEqual([]);
    expect(
      buildOrchestrationConfigRows({
        planner: { id: "m-plan", label: "Opus 5" },
        executor: { id: "m-exec" },
      }),
    ).toEqual([
      { role: "planner", label: "Planner", value: "Opus 5" },
      { role: "executor", label: "Executor", value: "Configured in provider" },
    ]);
  });

  test("resolves selected model label with fallbacks", () => {
    expect(
      resolveSelectedModelLabel({
        providers: [omp],
        selectedProviderId: "omp",
        selectedModelId: "fast",
      }),
    ).toBe("Fast");
    expect(
      resolveSelectedModelLabel({
        providers: [omp],
        selectedProviderId: "omp",
        selectedModelId: "",
      }),
    ).toBe("Large");
  });
});
