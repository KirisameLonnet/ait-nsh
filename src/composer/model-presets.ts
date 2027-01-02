// Pure model-preset identity, availability, baseline, permission and grouping logic.
// Mirrors upstream `agent-controls/model-presets.ts` and `agent-controls/preset-permission.ts`
// with zero UI dependencies.

import type {
  AgentFeature,
  AgentFeatureValues,
  HostProfile,
  ModelPreset,
  ModelPresetSelection,
  ModelPresetSource,
  ProviderModelOption,
} from "@/contracts";

import { findModelByReference } from "./model-ref";

const ROLE_PREFIX = "modelRole.";
const FALLBACK_PREFIX = "modelFallback.";
const INTERNAL_PRESET_FIELDS = new Set([
  "modelPreset",
  "modelPresetThinking",
  "modelPresetRoles",
  "modelPresetFallbacks",
]);

export const PRESET_REQUIRES_UPGRADE = "Update host to select presets";
export const PRESET_EDIT_IN_SETTINGS = "Edit this preset in preset settings";
export const PRESET_CONTEXT_UNAVAILABLE =
  "Preset selection is unavailable or the selected preset no longer exists.";
export const PRESET_OWNER_ONLY = "Model presets are unavailable for this shared resource.";
export const PRESET_CONTROLLED_HINT = "Controlled by preset";
export const PRESET_STALE_REVISION_HINT =
  "Preset configuration changed elsewhere. Refreshed to latest state.";

/** Canonical preset identity across provider + source + name (never collides on name alone). */
export interface ModelPresetIdentity {
  readonly providerId: string;
  readonly name: string;
  readonly source?: ModelPresetSource;
}

/** A preset replaces the model, thinking and complete role/fallback snapshot in one operation. */
export interface ModelPresetConfiguration {
  readonly modelId: string;
  readonly thinkingOptionId: string | null;
  readonly featureValues: Record<string, unknown>;
}

/** Stable identity key incorporating provider, source layer and name. */
export function presetIdentityKey(
  providerId: string,
  source: ModelPresetSource | undefined,
  name: string,
): string {
  return `${providerId}:${source ?? "unknown"}:${name}`;
}

/** Whether two preset identities refer to the exact same `(provider, source, name)` entry. */
export function samePresetIdentity(
  a: ModelPresetIdentity | null | undefined,
  b: ModelPresetIdentity | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (a.providerId !== b.providerId || a.name !== b.name) return false;
  if (a.source && b.source) return a.source === b.source;
  return a.source === b.source;
}

/** Fields owned by a selected model preset (`modelRole.*` and `modelFallback.*`). */
export function isPresetOwnedFeature(id: string): boolean {
  return id.startsWith(ROLE_PREFIX) || id.startsWith(FALLBACK_PREFIX);
}

/** Removes preset-owned role/fallback controls from the regular composer features menu. */
export function filterNonPresetFeatures(features: readonly AgentFeature[]): AgentFeature[] {
  return features.filter((feature) => !isPresetOwnedFeature(feature.id));
}

/** Whether the provider's discovered controls support model-role assignments. */
export function supportsModelRoles(features: readonly AgentFeature[] | undefined): boolean {
  return Boolean(
    features?.some((feature) => feature.type === "select" && feature.id.startsWith(ROLE_PREFIX)),
  );
}

/** Whether the provider's discovered role controls advertise ordered fallback chains. */
export function supportsModelFallbacks(features: readonly AgentFeature[] | undefined): boolean {
  return Boolean(
    features?.some(
      (feature) =>
        feature.type === "select" &&
        feature.id.startsWith(ROLE_PREFIX) &&
        feature.options.find((option) => option.id === "native")?.metadata?.supportsFallbacks ===
          true,
    ),
  );
}

/** Why a preset cannot be applied against `models`, or `null` when it is usable. */
export function presetUnavailableReason(
  preset: Pick<ModelPreset, "modelId" | "thinkingOptionId">,
  models: readonly ProviderModelOption[],
): string | null {
  const model = findModelByReference(models, preset.modelId);
  if (!model || model.isSelectable === false) {
    return "Model unavailable";
  }
  if (
    preset.thinkingOptionId &&
    preset.thinkingOptionId !== model.defaultThinkingOptionId &&
    !model.thinkingOptions?.some((option) => option.id === preset.thinkingOptionId)
  ) {
    return "Thinking level unsupported";
  }
  return null;
}

/** Unknown models or unsupported thinking options stay viewable/editable but cannot be selected. */
export function isModelPresetAvailable(
  preset: Pick<ModelPreset, "modelId" | "thinkingOptionId">,
  models: readonly ProviderModelOption[],
): boolean {
  return presetUnavailableReason(preset, models) === null;
}

/** Clear omitted roles and fallbacks from both the live catalog and older stored role sets. */
export function withModelPresetRoleDefaults(
  configuration: ModelPresetConfiguration,
  features: readonly AgentFeature[],
): ModelPresetConfiguration {
  const defaults: Record<string, unknown> = {};
  const hasFallbacks = supportsModelFallbacks(features);
  for (const feature of features) {
    if (feature.type !== "select" || !feature.id.startsWith(ROLE_PREFIX)) continue;
    defaults[feature.id] = feature.options.find((option) => option.isDefault)?.id ?? "native";
    if (hasFallbacks) {
      defaults[`${FALLBACK_PREFIX}${feature.id.slice(ROLE_PREFIX.length)}`] = "native";
    }
  }
  if (hasFallbacks) {
    defaults[`${FALLBACK_PREFIX}default`] = "native";
  }
  const featureValues = { ...defaults, ...configuration.featureValues };
  if ("modelRole.default" in featureValues) {
    featureValues["modelRole.default"] = defaults["modelRole.default"] ?? "native";
  }
  return { ...configuration, featureValues };
}

/** Expand a preset into the model, thinking and role/fallback patch it applies. */
export function modelPresetConfiguration(
  preset: Pick<ModelPreset, "modelId" | "thinkingOptionId" | "featureValues">,
  features: readonly AgentFeature[],
  models: readonly ProviderModelOption[] = [],
): ModelPresetConfiguration {
  const resolvedModel = models.length > 0 ? findModelByReference(models, preset.modelId) : null;
  const featureValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(preset.featureValues ?? {})) {
    if (key === "modelRole.default") continue;
    if (key.startsWith(ROLE_PREFIX) || key.startsWith(FALLBACK_PREFIX)) {
      featureValues[key] = value;
    }
  }
  return withModelPresetRoleDefaults(
    {
      modelId: resolvedModel?.id ?? preset.modelId,
      thinkingOptionId: preset.thinkingOptionId ?? null,
      featureValues,
    },
    features,
  );
}

/** Preserve unrelated current settings while replacing the complete role and fallback snapshot. */
export function mergeModelPresetFeatureValues(
  current: AgentFeatureValues | undefined,
  configuration: ModelPresetConfiguration,
): Record<string, unknown> {
  const retained = Object.fromEntries(
    Object.entries(current ?? {}).filter(
      ([key]) =>
        !key.startsWith(ROLE_PREFIX) &&
        !key.startsWith(FALLBACK_PREFIX) &&
        !INTERNAL_PRESET_FIELDS.has(key),
    ),
  );
  return { ...retained, ...configuration.featureValues };
}

/** Extracts only preset-owned (`modelRole.*` / `modelFallback.*`) values for baseline restoration. */
export function extractPresetBaselineFeatureValues(
  featureValues: AgentFeatureValues | undefined,
): Record<string, unknown> {
  if (!featureValues) return {};
  return Object.fromEntries(
    Object.entries(featureValues).filter(([key]) => isPresetOwnedFeature(key)),
  );
}

/**
 * Shared hosts may use presets only when their grant covers the whole node with operator rights.
 * Matches upstream `isPresetPermissionDenied` and daemon `GuestTarget::HostOperator`.
 */
export function isPresetPermissionDenied(
  host: Pick<HostProfile, "id" | "preferredKind" | "sharePermission" | "share"> | null | undefined,
  serverId?: string | null,
): boolean {
  const isShared = Boolean(
    serverId?.startsWith("shared:") ||
      host?.id.startsWith("shared:") ||
      host?.preferredKind === "shared" ||
      host?.sharePermission != null ||
      host?.share != null,
  );
  if (!isShared) return false;
  if (!host?.share) return true;
  if (host.share.resourceKind !== "node") return true;
  if (host.share.allows.length > 0) {
    return (
      !host.share.allows.includes("agent.model_preset.select.request") ||
      !host.share.allows.includes("agent.model_preset.context.request")
    );
  }
  return host.sharePermission !== "edit";
}

/** Human-readable label for a preset's storage source layer. */
export function presetSourceLabel(source: ModelPresetSource | undefined): string {
  switch (source) {
    case "ait":
      return "Ait";
    case "global":
      return "Global";
    case "project":
      return "Project · read-only";
    default:
      return "Source unknown";
  }
}

const SOURCE_ORDER: readonly (ModelPresetSource | "unknown")[] = [
  "ait",
  "global",
  "project",
  "unknown",
];

export interface PresetSourceGroup<T> {
  readonly source: ModelPresetSource | "unknown";
  readonly label: string;
  readonly readOnly: boolean;
  readonly items: readonly T[];
}

/**
 * Groups preset rows by source layer (`ait` -> `global` -> `project` -> `unknown`).
 * `showHeaders` is true when multiple sources are present or when a project-scoped (read-only)
 * layer exists, so same-name presets across layers never look ambiguous.
 */
export function groupPresetsBySource<T extends { readonly preset: Pick<ModelPreset, "source"> }>(
  rows: readonly T[],
): {
  readonly showHeaders: boolean;
  readonly groups: readonly PresetSourceGroup<T>[];
} {
  const buckets = new Map<ModelPresetSource | "unknown", T[]>();
  for (const row of rows) {
    const key = row.preset.source ?? "unknown";
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  const groups: PresetSourceGroup<T>[] = [];
  for (const source of SOURCE_ORDER) {
    const items = buckets.get(source);
    if (!items || items.length === 0) continue;
    groups.push({
      source,
      label: presetSourceLabel(source === "unknown" ? undefined : source),
      readOnly: source === "project" || source === "unknown",
      items,
    });
  }
  const showHeaders =
    groups.length > 1 || groups.some((group) => group.source === "project");
  return { showHeaders, groups };
}

/** Formats the resolved model label and thinking level for a preset row or hover tooltip. */
export function formatPresetSummary(
  preset: Pick<ModelPreset, "modelId" | "thinkingOptionId">,
  models: readonly ProviderModelOption[],
): {
  readonly modelLabel: string;
  readonly thinkingLabel: string | null;
  readonly summary: string;
} {
  const model = findModelByReference(models, preset.modelId);
  const modelLabel = model?.label ?? preset.modelId;
  const thinkingOption = preset.thinkingOptionId
    ? model?.thinkingOptions?.find((opt) => opt.id === preset.thinkingOptionId)
    : undefined;
  const thinkingLabel = preset.thinkingOptionId
    ? (thinkingOption?.label ?? preset.thinkingOptionId)
    : null;
  const summary = thinkingLabel ? `${modelLabel} · ${thinkingLabel}` : modelLabel;
  return { modelLabel, thinkingLabel, summary };
}

/** Whether an error indicates a stale `configRevision` / concurrent preset mutation on the Host. */
export function isStalePresetRevisionError(error: unknown): boolean {
  const text = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    text.includes("catalog_busy") ||
    text.includes("revision") ||
    text.includes("stale") ||
    text.includes("conflict") ||
    text.includes("concurrent")
  );
}

/** Validates a preset name before saving, matching `domain::preset::valid_text` and native rules. */
export function validatePresetName(
  rawName: string,
  existingPresets: readonly Pick<ModelPreset, "name" | "source">[],
  options?: {
    readonly targetSource?: ModelPresetSource;
    readonly native?: boolean;
    readonly originalName?: string;
  },
): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return "Preset name is required.";
  if (new TextEncoder().encode(trimmed).byteLength > 256 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return "Name must be 1–256 bytes without control characters.";
  }
  if (options?.native && !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(trimmed)) {
    return "Name must start with a letter and contain only letters, numbers, - or _.";
  }
  const targetSource = options?.targetSource;
  const clash = existingPresets.some((preset) => {
    if (preset.name !== trimmed) return false;
    if (options?.originalName && preset.name === options.originalName) return false;
    if (targetSource && preset.source && preset.source !== targetSource) return false;
    return true;
  });
  if (clash) return `Preset "${trimmed}" already exists.`;
  return null;
}

/** Builds a clean `ProviderPresetSaveInput` from the composer's current selection. */
export function buildPresetFromSelection(input: {
  readonly name: string;
  readonly modelId: string;
  readonly thinkingOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
}): {
  readonly name: string;
  readonly model: string;
  readonly thinkingOptionId?: string;
  readonly featureValues?: Record<string, unknown>;
} {
  const owned = extractPresetBaselineFeatureValues(input.featureValues);
  return {
    name: input.name.trim(),
    model: input.modelId,
    ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
    ...(Object.keys(owned).length > 0 ? { featureValues: owned } : {}),
  };
}

/** Converts a `ModelPresetSelection` + `providerId` into a full `ModelPresetIdentity`. */
export function toPresetIdentity(
  providerId: string,
  selection: ModelPresetSelection | null | undefined,
): ModelPresetIdentity | null {
  if (!selection || !providerId) return null;
  return { providerId, name: selection.name, source: selection.source };
}
