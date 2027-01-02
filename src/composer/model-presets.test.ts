import { describe, expect, test } from "nsh/test";

import type { AgentFeature, HostProfile, ModelPreset, ProviderModelOption } from "@/contracts";

import {
  buildPresetFromSelection,
  extractPresetBaselineFeatureValues,
  filterNonPresetFeatures,
  formatPresetSummary,
  groupPresetsBySource,
  isModelPresetAvailable,
  isPresetOwnedFeature,
  isPresetPermissionDenied,
  isStalePresetRevisionError,
  mergeModelPresetFeatureValues,
  modelPresetConfiguration,
  presetIdentityKey,
  presetUnavailableReason,
  samePresetIdentity,
  supportsModelFallbacks,
  supportsModelRoles,
  validatePresetName,
} from "./model-presets";

const models: readonly ProviderModelOption[] = [
  {
    id: "claude-sonnet-4-6",
    providerId: "claude",
    label: "Sonnet 4.6",
    defaultThinkingOptionId: "medium",
    thinkingOptions: [
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
    ],
  },
  {
    id: "claude-opus-4-6",
    providerId: "claude",
    label: "Opus 4.6",
    thinkingOptions: [
      { id: "high", label: "High" },
      { id: "max", label: "Max" },
    ],
  },
  {
    id: "hidden-model",
    providerId: "claude",
    label: "Hidden Model",
    isSelectable: false,
  },
];

const features: readonly AgentFeature[] = [
  { type: "toggle", id: "web_search", label: "Web Search", value: true },
  {
    type: "select",
    id: "modelRole.subagent",
    label: "Subagent",
    value: "native",
    options: [
      {
        id: "native",
        label: "Native",
        isDefault: true,
        metadata: { supportsFallbacks: true },
      },
      { id: "unset", label: "Unset" },
      { id: "claude-sonnet-4-6", label: "Sonnet 4.6" },
    ],
  },
  {
    type: "select",
    id: "modelRole.small-fast",
    label: "Small fast",
    value: "native",
    options: [
      { id: "native", label: "Native", isDefault: true },
      { id: "unset", label: "Unset" },
    ],
  },
];

describe("model preset identity and source grouping", () => {
  test("keys and compares same-name presets across sources without colliding", () => {
    const kGlobal = presetIdentityKey("omp", "global", "Work");
    const kProject = presetIdentityKey("omp", "project", "Work");
    const kAit = presetIdentityKey("omp", "ait", "Work");
    expect(new Set([kGlobal, kProject, kAit]).size).toBe(3);

    expect(
      samePresetIdentity(
        { providerId: "omp", source: "global", name: "Work" },
        { providerId: "omp", source: "project", name: "Work" },
      ),
    ).toBe(false);
    expect(
      samePresetIdentity(
        { providerId: "omp", source: "project", name: "Work" },
        { providerId: "omp", source: "project", name: "Work" },
      ),
    ).toBe(true);
  });

  test("groups presets by source layer and marks project read-only", () => {
    const singleSource = groupPresetsBySource([
      { preset: { source: "ait" as const }, name: "A" },
      { preset: { source: "ait" as const }, name: "B" },
    ]);
    expect(singleSource.showHeaders).toBe(false);
    expect(singleSource.groups).toHaveLength(1);

    const mixed = groupPresetsBySource([
      { preset: { source: "project" as const }, name: "Work" },
      { preset: { source: "global" as const }, name: "Work" },
    ]);
    expect(mixed.showHeaders).toBe(true);
    expect(mixed.groups.map((g) => [g.source, g.label, g.readOnly])).toEqual([
      ["global", "Global", false],
      ["project", "Project · read-only", true],
    ]);

    const onlyProject = groupPresetsBySource([
      { preset: { source: "project" as const }, name: "Repo" },
    ]);
    expect(onlyProject.showHeaders).toBe(true);
    expect(onlyProject.groups[0]!.readOnly).toBe(true);
  });
});

describe("availability, roles, fallbacks and baseline preservation", () => {
  test("detects unavailable model, unselectable model and unsupported thinking level", () => {
    expect(
      isModelPresetAvailable({ modelId: "claude-sonnet-4-6", thinkingOptionId: "high" }, models),
    ).toBe(true);
    expect(
      isModelPresetAvailable({ modelId: "claude-sonnet-4-6", thinkingOptionId: "medium" }, models),
    ).toBe(true);
    expect(
      presetUnavailableReason({ modelId: "retired-model", thinkingOptionId: undefined }, models),
    ).toBe("Model unavailable");
    expect(
      presetUnavailableReason({ modelId: "hidden-model", thinkingOptionId: undefined }, models),
    ).toBe("Model unavailable");
    expect(
      presetUnavailableReason({ modelId: "claude-sonnet-4-6", thinkingOptionId: "max" }, models),
    ).toBe("Thinking level unsupported");
  });

  test("expands preset role/fallback defaults while preserving unrelated features", () => {
    expect(supportsModelRoles(features)).toBe(true);
    expect(supportsModelFallbacks(features)).toBe(true);
    expect(filterNonPresetFeatures(features).map((f) => f.id)).toEqual(["web_search"]);
    expect(isPresetOwnedFeature("modelRole.subagent")).toBe(true);
    expect(isPresetOwnedFeature("modelFallback.default")).toBe(true);
    expect(isPresetOwnedFeature("web_search")).toBe(false);

    const preset: ModelPreset = {
      id: "claude:ait:Focus",
      name: "Focus",
      providerId: "claude",
      modelId: "claude-opus-4-6",
      thinkingOptionId: "max",
      source: "ait",
      featureValues: {
        "modelRole.subagent": "claude-sonnet-4-6",
        "modelRole.default": "should-be-normalized",
        unrelated_toggle: false,
      },
    };
    const config = modelPresetConfiguration(preset, features, models);
    expect(config.modelId).toBe("claude-opus-4-6");
    expect(config.thinkingOptionId).toBe("max");
    expect(config.featureValues).toEqual({
      "modelRole.subagent": "claude-sonnet-4-6",
      "modelRole.small-fast": "native",
      "modelFallback.subagent": "native",
      "modelFallback.small-fast": "native",
      "modelFallback.default": "native",
    });

    const merged = mergeModelPresetFeatureValues(
      {
        web_search: true,
        "modelRole.old": "stale",
        modelPreset: "internal",
      },
      config,
    );
    expect(merged.web_search).toBe(true);
    expect("modelRole.old" in merged).toBe(false);
    expect("modelPreset" in merged).toBe(false);
    expect(merged["modelRole.subagent"]).toBe("claude-sonnet-4-6");

    expect(
      extractPresetBaselineFeatureValues({
        web_search: true,
        "modelRole.subagent": "unset",
        "modelFallback.default": ["claude-sonnet-4-6"],
      }),
    ).toEqual({
      "modelRole.subagent": "unset",
      "modelFallback.default": ["claude-sonnet-4-6"],
    });
  });

  test("formats readable model and thinking summary", () => {
    expect(
      formatPresetSummary({ modelId: "claude-opus-4-6", thinkingOptionId: "max" }, models),
    ).toEqual({
      modelLabel: "Opus 4.6",
      thinkingLabel: "Max",
      summary: "Opus 4.6 · Max",
    });
  });
});

describe("permissions, revision errors and save validation", () => {
  const baseHost: HostProfile = {
    id: "host-local",
    name: "Local",
    isLocal: true,
    preferredKind: "directSocket",
    endpoints: [],
  };

  test("denies presets on non-node or non-operator shared hosts", () => {
    expect(isPresetPermissionDenied(baseHost, baseHost.id)).toBe(false);
    expect(isPresetPermissionDenied(null, "shared:abc")).toBe(true);
    expect(
      isPresetPermissionDenied(
        {
          ...baseHost,
          id: "shared:ws",
          preferredKind: "shared",
          sharePermission: "edit",
          share: {
            resourceKind: "workspace",
            resourceKey: "w1",
            displayName: "Shared WS",
            canSendMessage: true,
            allows: ["agent.model.set.request"],
          },
        },
        "shared:ws",
      ),
    ).toBe(true);
    expect(
      isPresetPermissionDenied(
        {
          ...baseHost,
          id: "shared:node-view",
          preferredKind: "shared",
          sharePermission: "view",
          share: {
            resourceKind: "node",
            resourceKey: "",
            displayName: "Shared Node",
            canSendMessage: false,
            allows: ["agent.list.request"],
          },
        },
        "shared:node-view",
      ),
    ).toBe(true);
    expect(
      isPresetPermissionDenied(
        {
          ...baseHost,
          id: "shared:node-op",
          preferredKind: "shared",
          sharePermission: "edit",
          share: {
            resourceKind: "node",
            resourceKey: "",
            displayName: "Shared Node",
            canSendMessage: true,
            allows: ["agent.model_preset.select.request", "agent.model_preset.context.request"],
          },
        },
        "shared:node-op",
      ),
    ).toBe(false);
  });

  test("recognizes stale configRevision and validates preset names", () => {
    expect(isStalePresetRevisionError(new Error("catalog_busy"))).toBe(true);
    expect(isStalePresetRevisionError(new Error("stale configRevision"))).toBe(true);
    expect(isStalePresetRevisionError(new Error("network unreachable"))).toBe(false);

    const existing = [
      { name: "Work", source: "global" as const },
      { name: "Work", source: "project" as const },
    ];
    expect(validatePresetName("   ", existing)).toBe("Preset name is required.");
    expect(validatePresetName("Bad\nName", existing)).toContain("control");
    expect(validatePresetName("1bad", existing, { native: true })).toContain("start with a letter");
    expect(validatePresetName("Work", existing, { targetSource: "global" })).toContain(
      "already exists",
    );
    expect(validatePresetName("Work", existing, { targetSource: "ait" })).toBeNull();
    expect(
      validatePresetName("Work", existing, { targetSource: "global", originalName: "Work" }),
    ).toBeNull();

    expect(
      buildPresetFromSelection({
        name: "  Deep  ",
        modelId: "claude-opus-4-6",
        thinkingOptionId: "max",
        featureValues: { web_search: true, "modelRole.subagent": "claude-sonnet-4-6" },
      }),
    ).toEqual({
      name: "Deep",
      model: "claude-opus-4-6",
      thinkingOptionId: "max",
      featureValues: { "modelRole.subagent": "claude-sonnet-4-6" },
    });
  });
});
