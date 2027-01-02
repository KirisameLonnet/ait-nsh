// Pure state and filtering logic for the hierarchical model browser.
// Ported from upstream `model-browser-view.ts`, `provider-selection.ts`, `model-curation.ts`,
// `model-pick-thinking.ts`, `model-sheet-flow.ts` and `orchestration.ts` with zero UI dependencies.

import type {
  AgentOrchestrationConfiguration,
  AgentProfile,
  ModelPreset,
  ProviderDescriptor,
  ProviderModelConnection,
  ProviderModelOption,
} from "@/contracts";

// ============================================================================
// Model reference & catalog helpers
// ============================================================================

/** A serialized `[provider, model]` route, or null for ordinary aliases and qualified names. */
export function parseModelRoute(model: string): [string, string] | null {
  if (!model.startsWith("[")) return null;
  try {
    const route: unknown = JSON.parse(model);
    if (
      Array.isArray(route) &&
      route.length === 2 &&
      route.every((part) => typeof part === "string" && part.length > 0)
    ) {
      return [route[0]!, route[1]!];
    }
  } catch {
    // Ordinary aliases and qualified names are not JSON arrays.
  }
  return null;
}

/** The current `provider/model` id of a model reference stored as a JSON route, else null. */
export function modelRouteId(reference: string): string | null {
  const route = parseModelRoute(reference);
  return route ? `${route[0]}/${route[1]}` : null;
}

/** Whether `reference`, a current id or a stored JSON route, names the model `modelId`. */
export function isModelReference(modelId: string, reference: string): boolean {
  return modelId === reference || modelId === modelRouteId(reference);
}

export function findModelByReference(
  models: readonly ProviderModelOption[] | null | undefined,
  modelId: string,
): ProviderModelOption | null {
  if (!models || models.length === 0) return null;
  const normalized = modelId.trim();
  if (!normalized) return null;
  const routeId = modelRouteId(normalized);
  return (
    models.find((model) => model.id === normalized) ??
    models.find((model) => model.aliases?.includes(normalized)) ??
    (routeId ? models.find((model) => model.id === routeId) : undefined) ??
    null
  );
}

export function filterSelectableModels(
  models: readonly ProviderModelOption[] | null | undefined,
): ProviderModelOption[] {
  return models ? models.filter((model) => model.isSelectable !== false) : [];
}

// ============================================================================
// Ranked text matching (exact > whole-word > prefix > word-start > substring > subsequence)
// ============================================================================

export interface MatchScore {
  tier: number;
  offset: number;
  spread?: number;
}

const TIER_EXACT = 0;
const TIER_WHOLE_WORD = 1;
const TIER_PREFIX = 2;
const TIER_WORD_START = 3;
const TIER_SUBSTRING = 4;
const TIER_SUBSEQUENCE = 5;

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (ch === undefined) return true;
  return !/[a-z0-9]/.test(ch);
}

function scoreSubstringMatch(query: string, text: string): MatchScore | null {
  let best: MatchScore | null = null;
  let pos = 0;
  while (pos <= text.length - query.length) {
    const found = text.indexOf(query, pos);
    if (found === -1) break;
    const before = found > 0 ? text[found - 1] : undefined;
    const after = text[found + query.length];
    const startsAtBoundary = found === 0 || isWordBoundaryChar(before);
    const endsAtBoundary = after === undefined || isWordBoundaryChar(after);
    let tier: number;
    if (startsAtBoundary && endsAtBoundary) tier = TIER_WHOLE_WORD;
    else if (found === 0) tier = TIER_PREFIX;
    else if (startsAtBoundary) tier = TIER_WORD_START;
    else tier = TIER_SUBSTRING;
    if (!best || tier < best.tier || (tier === best.tier && found < best.offset)) {
      best = { tier, offset: found };
    }
    pos = found + 1;
  }
  return best;
}

function scoreSubsequenceMatch(query: string, text: string): MatchScore | null {
  let queryIndex = 0;
  let firstIndex = -1;
  let lastIndex = -1;
  for (let textIndex = 0; textIndex < text.length && queryIndex < query.length; textIndex += 1) {
    if (/\s/u.test(text[textIndex]!)) {
      queryIndex = 0;
      firstIndex = -1;
      lastIndex = -1;
      continue;
    }
    if (text[textIndex] !== query[queryIndex]) continue;
    if (firstIndex === -1) firstIndex = textIndex;
    lastIndex = textIndex;
    queryIndex += 1;
  }
  if (queryIndex !== query.length || firstIndex === -1) return null;
  return { tier: TIER_SUBSEQUENCE, offset: firstIndex, spread: lastIndex - firstIndex + 1 };
}

export function compareMatchScores(a: MatchScore, b: MatchScore): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.offset !== b.offset) return a.offset - b.offset;
  return (a.spread ?? 0) - (b.spread ?? 0);
}

export function scoreMatch(query: string, text: string): MatchScore | null {
  if (!query) return { tier: TIER_EXACT, offset: 0 };
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (t === q) return { tier: TIER_EXACT, offset: 0 };
  return scoreSubstringMatch(q, t) ?? scoreSubsequenceMatch(q, t);
}

export function scoreTextFields(query: string, fields: readonly string[]): MatchScore | null {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return { tier: TIER_EXACT, offset: 0, spread: 0 };

  const aggregate: MatchScore = { tier: TIER_EXACT, offset: 0, spread: 0 };
  for (const token of tokens) {
    let best: MatchScore | null = null;
    for (const field of fields) {
      const score = scoreMatch(token, field);
      if (score && (!best || compareMatchScores(score, best) < 0)) {
        best = score;
      }
    }
    if (!best) return null;
    aggregate.tier += best.tier;
    aggregate.offset += best.offset;
    aggregate.spread = (aggregate.spread ?? 0) + (best.spread ?? token.length);
  }
  return aggregate;
}

// ============================================================================
// Browser providers & rows
// ============================================================================

export interface ModelConnection {
  readonly id: string;
  readonly name: string;
}

export interface ModelBrowserRow {
  readonly key: string;
  readonly providerId: string;
  readonly providerLabel: string;
  readonly modelId: string;
  readonly modelLabel: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly connection?: ProviderModelConnection;
  readonly model?: ProviderModelOption;
}

export type ProviderModelSelection =
  | { readonly kind: "models"; readonly rows: readonly ModelBrowserRow[]; readonly error?: string }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string };

export interface BrowserProvider {
  readonly id: string;
  readonly label: string;
  readonly models: readonly ProviderModelOption[];
  readonly shownModels?: readonly string[];
  readonly selection: ProviderModelSelection;
}

export type ModelBrowserView =
  | { readonly kind: "all" }
  | {
      readonly kind: "provider";
      readonly providerId: string;
      readonly providerLabel: string;
      readonly connection?: ModelConnection;
    };

export type ModelBrowserAllView =
  | { readonly kind: "browse" }
  | { readonly kind: "searchResults"; readonly rows: readonly ModelBrowserRow[] }
  | { readonly kind: "noSearchMatches" };

function buildModelRowKey(providerId: string, modelId: string): string {
  return `${providerId}:${modelId}`;
}

function buildSyntheticDefaultRow(providerId: string, providerLabel: string): ModelBrowserRow {
  return {
    key: buildModelRowKey(providerId, ""),
    providerId,
    providerLabel,
    modelId: "",
    modelLabel: "Default",
    isDefault: true,
  };
}

function buildModelRows(
  providerId: string,
  providerLabel: string,
  models: readonly ProviderModelOption[],
): ModelBrowserRow[] {
  return models.map((model) => ({
    key: buildModelRowKey(providerId, model.id),
    providerId,
    providerLabel,
    modelId: model.id,
    modelLabel: model.label,
    description: model.description,
    isDefault: model.isDefault,
    connection: model.connection,
    model,
  }));
}

function providerErrorMessage(provider: ProviderDescriptor): string {
  if (provider.errorMessage?.trim()) return provider.errorMessage.trim();
  if (provider.authState === "unauthenticated" || provider.authState === "expired") {
    return "Authentication required";
  }
  if (provider.status === "not_installed") return "Provider unavailable";
  return "Failed to load models";
}

function buildProviderSelection(provider: ProviderDescriptor): ProviderModelSelection {
  if (provider.loading && provider.models.length === 0) {
    return { kind: "loading" };
  }
  const hasProblem =
    provider.status === "error" ||
    provider.status === "not_installed" ||
    provider.authState === "unauthenticated" ||
    provider.authState === "expired";

  if (provider.models.length > 0) {
    const selectable = filterSelectableModels(provider.models);
    const rows =
      selectable.length > 0
        ? buildModelRows(provider.id, provider.name, selectable)
        : [buildSyntheticDefaultRow(provider.id, provider.name)];
    return hasProblem
      ? { kind: "models", rows, error: providerErrorMessage(provider) }
      : { kind: "models", rows };
  }
  if (!hasProblem && provider.status === "available") {
    return { kind: "models", rows: [buildSyntheticDefaultRow(provider.id, provider.name)] };
  }
  return { kind: "error", message: providerErrorMessage(provider) };
}

/**
 * Normalizes store `ProviderDescriptor`s into browser providers:
 * - Hides disabled providers and `not_installed` providers with no cached models.
 * - Retains `loading` and `error` providers so users can inspect status and retry.
 * - When `canSwitchProvider` is false (an existing session), scopes strictly to the session's provider.
 */
export function buildBrowserProviders(
  providers: readonly ProviderDescriptor[],
  options?: {
    readonly canSwitchProvider?: boolean;
    readonly selectedProviderId?: string;
  },
): BrowserProvider[] {
  const canSwitch = options?.canSwitchProvider ?? true;
  if (!canSwitch) {
    const fixed =
      providers.find((entry) => entry.id === options?.selectedProviderId) ??
      providers.find((entry) => entry.enabled && (entry.status !== "not_installed" || entry.models.length > 0)) ??
      providers[0];
    return fixed
      ? [
          {
            id: fixed.id,
            label: fixed.name,
            models: fixed.models,
            shownModels: fixed.shownModels,
            selection: buildProviderSelection(fixed),
          },
        ]
      : [];
  }

  return providers
    .filter((entry) => entry.enabled && (entry.status !== "not_installed" || entry.models.length > 0))
    .map((entry) => ({
      id: entry.id,
      label: entry.name,
      models: entry.models,
      shownModels: entry.shownModels,
      selection: buildProviderSelection(entry),
    }));
}

export function getProviderModelRows(provider: BrowserProvider): readonly ModelBrowserRow[] {
  return provider.selection.kind === "models" ? provider.selection.rows : [];
}

export function getAllProviderModelRows(providers: readonly BrowserProvider[]): ModelBrowserRow[] {
  return providers.flatMap((provider) => [...getProviderModelRows(provider)]);
}

export function normalizeSearchQuery(value: string): string {
  return value.trim().toLowerCase();
}

/** Cross-provider result rows name the provider up front. */
export function buildProviderQualifiedDescription(row: ModelBrowserRow): string {
  return row.description ? `${row.providerLabel} · ${row.description}` : row.providerLabel;
}

export function filterAndRankModelRows(
  rows: readonly ModelBrowserRow[],
  normalizedQuery: string,
): ModelBrowserRow[] {
  if (!normalizedQuery) return [...rows];
  const scored: { row: ModelBrowserRow; score: MatchScore }[] = [];
  for (const row of rows) {
    const score = scoreTextFields(normalizedQuery, [
      row.modelLabel,
      row.modelId,
      row.providerLabel,
      row.description ?? "",
    ]);
    if (score) scored.push({ row, score });
  }
  scored.sort((a, b) => {
    const cmp = compareMatchScores(a.score, b.score);
    if (cmp !== 0) return cmp;
    return a.row.modelLabel.localeCompare(b.row.modelLabel);
  });
  return scored.map((entry) => entry.row);
}

// ============================================================================
// Navigation, view state & connection grouping
// ============================================================================

/** Older servers have no connection metadata, so their rows remain directly selectable. */
export function groupModelRows(
  rows: readonly ModelBrowserRow[],
  connection?: ModelConnection,
): {
  readonly connections: readonly (ModelConnection & { readonly count: number })[];
  readonly rows: readonly ModelBrowserRow[];
} {
  if (connection) {
    return {
      connections: [],
      rows: rows.flatMap((row) =>
        row.connection?.id === connection.id
          ? [{ ...row, modelLabel: row.connection.remoteModelId }]
          : [],
      ),
    };
  }
  if (!rows.some((row) => row.connection)) return { connections: [], rows };
  const groups = new Map<string, { id: string; name: string; count: number }>();
  const direct: ModelBrowserRow[] = [];
  for (const row of rows) {
    if (!row.connection) {
      direct.push(row);
      continue;
    }
    const { id, name } = row.connection;
    const found = groups.get(id);
    if (found) found.count += 1;
    else groups.set(id, { id, name, count: 1 });
  }
  return { connections: [...groups.values()], rows: direct };
}

/** What the root view shows: the provider drill-down, or ranked cross-provider results. */
export function resolveModelBrowserAllView({
  providers,
  normalizedQuery,
  isSearchFocused,
}: {
  readonly providers: readonly BrowserProvider[];
  readonly normalizedQuery: string;
  readonly isSearchFocused: boolean;
}): ModelBrowserAllView {
  if (!normalizedQuery && !isSearchFocused) {
    return { kind: "browse" };
  }
  const allRows = getAllProviderModelRows(providers);
  const rows = normalizedQuery ? filterAndRankModelRows(allRows, normalizedQuery) : allRows;
  if (rows.length === 0) {
    return { kind: "noSearchMatches" };
  }
  return { kind: "searchResults", rows };
}

/** Where the picker lands when it opens. A sole provider skips the redundant root view. */
export function resolveInitialModelBrowserView({
  providers,
  selectedProviderId,
  selectedModelId,
  hasProfiles,
}: {
  readonly providers: readonly BrowserProvider[];
  readonly selectedProviderId: string;
  readonly selectedModelId: string;
  readonly hasProfiles: boolean;
}): ModelBrowserView {
  if (providers.length === 1) {
    const sole = providers[0]!;
    return { kind: "provider", providerId: sole.id, providerLabel: sole.label };
  }

  if (hasProfiles) {
    return { kind: "all" };
  }

  if (selectedProviderId.length > 0 && selectedModelId.length > 0) {
    const provider = providers.find((entry) => entry.id === selectedProviderId);
    if (provider?.selection.kind === "models") {
      return { kind: "provider", providerId: provider.id, providerLabel: provider.label };
    }
  }

  return { kind: "all" };
}

/** Where the mobile model browser sub-page opens from the settings root sheet. */
export function resolveModelSheetOpening({
  canSwitchProvider,
  providers,
  selectedProviderId,
}: {
  readonly canSwitchProvider: boolean;
  readonly providers: readonly BrowserProvider[];
  readonly selectedProviderId: string;
}): ModelBrowserView {
  if (canSwitchProvider && providers.length > 1) return { kind: "all" };
  const provider = providers.find((entry) => entry.id === selectedProviderId) ?? providers[0] ?? null;
  return provider
    ? { kind: "provider", providerId: provider.id, providerLabel: provider.label }
    : { kind: "all" };
}

export function resolveSelectedModelLabel(input: {
  readonly providers: readonly BrowserProvider[];
  readonly selectedProviderId: string;
  readonly selectedModelId: string;
}): string {
  const selectedProvider = input.selectedProviderId.trim();
  if (!selectedProvider) return "Select model";

  const provider = input.providers.find((entry) => entry.id === selectedProvider);
  if (!provider) return input.selectedModelId.trim() || selectedProvider;
  if (provider.selection.kind === "loading") return input.selectedModelId.trim() || "Select model";
  if (provider.selection.kind === "error") return input.selectedModelId.trim() || "Error";

  const model = provider.selection.rows.find((entry) =>
    isModelReference(entry.modelId, input.selectedModelId),
  );
  const selectedModel = input.selectedModelId.trim();
  if (!model && selectedModel) return selectedModel;
  const defaultModel = provider.selection.rows.find((row) => row.isDefault);
  return (
    model?.modelLabel ??
    defaultModel?.modelLabel ??
    provider.selection.rows[0]?.modelLabel ??
    "Select model"
  );
}

// ============================================================================
// Shown models curation ("Show all models (N more)")
// ============================================================================

export interface ShownModelPartition<T> {
  /** What the picker lists: the checked models, plus the selected one if not checked. */
  readonly primary: readonly T[];
  /** Everything else, folded behind "Show all models (N more)". */
  readonly folded: readonly T[];
}

export function partitionShownModels<T>(
  items: readonly T[],
  shownModels: readonly string[] | undefined,
  selectedModelId: string,
  idOf: (item: T) => string,
): ShownModelPartition<T> {
  if (!shownModels || shownModels.length === 0) return { primary: [...items], folded: [] };
  const picked: T[] = [];
  for (const id of shownModels) {
    const found = items.find((item) => isModelReference(idOf(item), id));
    if (found && !picked.includes(found)) picked.push(found);
  }
  if (picked.length === 0) return { primary: [...items], folded: [] };

  const pickedSet = new Set(picked);
  const selected =
    selectedModelId.trim().length > 0
      ? items.find((item) => !pickedSet.has(item) && isModelReference(idOf(item), selectedModelId))
      : undefined;
  const primary = selected ? [...picked, selected] : picked;
  const primarySet = new Set(primary);
  return {
    primary,
    folded: items.filter((item) => !primarySet.has(item)),
  };
}

// ============================================================================
// Thinking selection wait rule
// ============================================================================

export interface ModelPickTarget {
  readonly providerId: string;
  readonly modelId: string;
}

/**
 * Whether a model pick leaves the picker open for the model's thinking level: the pick changes
 * the model, and the new model offers more than one level to choose from.
 */
export function modelPickAwaitsThinking({
  providers,
  selected,
  next,
}: {
  readonly providers: readonly BrowserProvider[];
  /** The row currently marked selected; null when none (e.g. a preset owns selection). */
  readonly selected: ModelPickTarget | null;
  readonly next: ModelPickTarget;
}): boolean {
  if (
    selected &&
    selected.providerId === next.providerId &&
    isModelReference(next.modelId, selected.modelId)
  ) {
    return false;
  }
  const models = providers.find((entry) => entry.id === next.providerId)?.models ?? null;
  return (findModelByReference(models, next.modelId)?.thinkingOptions?.length ?? 0) > 1;
}

// ============================================================================
// Profiles, presets & orchestration helpers
// ============================================================================

export function filterProfilesForProviders(
  profiles: readonly AgentProfile[],
  providers: readonly BrowserProvider[],
): AgentProfile[] {
  const allowed = new Set(providers.map((p) => p.id));
  return profiles.filter((profile) => allowed.has(profile.providerId));
}

export function formatProfileSummary(
  profile: AgentProfile,
  providers: readonly BrowserProvider[],
): string {
  const provider = providers.find((p) => p.id === profile.providerId);
  const model = profile.modelId ? findModelByReference(provider?.models, profile.modelId) : null;
  const parts = [model?.label ?? profile.modelId ?? provider?.label ?? profile.providerId];
  if (profile.thinkingOptionId) parts.push(profile.thinkingOptionId);
  return parts.filter(Boolean).join(" · ");
}

export interface ProviderPresetRow {
  readonly preset: ModelPreset;
  readonly modelLabel: string;
  readonly unresolved: boolean;
}

export function resolveProviderPresetRows(
  presets: readonly ModelPreset[],
  provider: BrowserProvider,
  normalizedQuery: string,
): ProviderPresetRow[] {
  const mine = presets.filter((preset) => preset.providerId === provider.id);
  const resolved = mine.map((preset) => {
    const model = findModelByReference(provider.models, preset.modelId);
    const unresolved = provider.models.length > 0 && !model;
    return {
      preset,
      modelLabel: unresolved ? "Unavailable" : (model?.label ?? preset.modelId),
      unresolved,
    };
  });
  if (!normalizedQuery) return resolved;
  return resolved.filter((row) =>
    Boolean(scoreTextFields(normalizedQuery, [row.preset.name, row.preset.modelId, row.modelLabel])),
  );
}

export interface OrchestrationDisplayRow {
  readonly role: "planner" | "executor";
  readonly label: string;
  readonly value: string;
}

/** Readonly planner/executor rows from host runtime info; never guesses when absent. */
export function buildOrchestrationConfigRows(
  configuration: AgentOrchestrationConfiguration | null | undefined,
): OrchestrationDisplayRow[] {
  if (!configuration) return [];
  const rows: OrchestrationDisplayRow[] = [];
  if (configuration.planner) {
    rows.push({
      role: "planner",
      label: "Planner",
      value: configuration.planner.label?.trim() || "Configured in provider",
    });
  }
  if (configuration.executor) {
    rows.push({
      role: "executor",
      label: "Executor",
      value: configuration.executor.label?.trim() || "Configured in provider",
    });
  }
  return rows;
}

/** Model count text for a provider drill-down row. */
export function formatModelCount(count: number): string {
  return count === 1 ? "1 model" : `${count} models`;
}
