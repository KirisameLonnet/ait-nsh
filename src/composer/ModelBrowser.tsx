// Hierarchical, searchable model browser matching upstream Ait's navigation and states,
// styled to NSH's borderless translucent menu rules (`menuEdgeMask`, `PANE_ROW`, no dividers).

import type { JSX } from "nsh";
import { batch, computed, linkedSignal, Scroll, signal, Text, token, View } from "nsh";

import type {
  AgentOrchestrationConfiguration,
  AgentProfile,
  ModelPreset,
  ProviderModelOption,
} from "@/contracts";
import { isMobileLayout } from "@/theme";
import { PANE_ROW } from "@/theme/surface-gate";
import {
  BookmarkIcon,
  Button,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  createScrollEdgeBounds,
  EyeIcon,
  hasProviderIcon,
  Icon,
  menuEdgeMask,
  ScrollEdgeFade,
  PencilIcon,
  profileIcon,
  ProviderIcon,
  SearchIcon,
  SearchInput,
  SettingsIcon,
  SparklesIcon,
  Spinner,
  tooltipBubble,
  TriangleAlertIcon,
} from "@/ui";

import {
  buildOrchestrationConfigRows,
  buildProviderQualifiedDescription,
  filterAndRankModelRows,
  filterProfilesForProviders,
  formatModelCount,
  formatProfileSummary,
  getProviderModelRows,
  groupModelRows,
  isModelReference,
  normalizeSearchQuery,
  partitionShownModels,
  resolveModelBrowserAllView,
  resolveProviderPresetRows,
  type BrowserProvider,
  type ModelBrowserRow,
  type ModelBrowserView,
  type ModelConnection,
  type ProviderPresetRow,
} from "./model-browser-logic";
import {
  groupPresetsBySource,
  PRESET_CONTEXT_UNAVAILABLE,
  PRESET_OWNER_ONLY,
  PRESET_REQUIRES_UPGRADE,
  samePresetIdentity,
  type ModelPresetIdentity,
} from "./model-presets";

export interface ModelBrowserController {
  readonly view: () => ModelBrowserView;
  readonly query: () => string;
  readonly searchFocused: () => boolean;
  readonly prepareToOpen: (initial: ModelBrowserView) => void;
  readonly showAll: () => void;
  readonly drillDown: (providerId: string, providerLabel: string, connection?: ModelConnection) => void;
  readonly resetSearch: () => void;
  readonly setQuery: (value: string) => void;
  readonly setSearchFocused: (focused: boolean) => void;
}

export function createModelBrowserController(): ModelBrowserController {
  const viewSig = signal<ModelBrowserView>({ kind: "all" });
  const querySig = signal("");
  const focusedSig = signal(false);

  const resetSearch = () => {
    batch(() => {
      querySig.set("");
      focusedSig.set(false);
    });
  };

  return {
    view: () => viewSig(),
    query: () => querySig(),
    searchFocused: () => focusedSig(),
    prepareToOpen: (initial) => {
      batch(() => {
        viewSig.set(initial);
        querySig.set("");
        focusedSig.set(false);
      });
    },
    showAll: () => {
      batch(() => {
        viewSig.set({ kind: "all" });
        querySig.set("");
        focusedSig.set(false);
      });
    },
    drillDown: (providerId, providerLabel, connection) => {
      batch(() => {
        viewSig.set({ kind: "provider", providerId, providerLabel, connection });
        querySig.set("");
        focusedSig.set(false);
      });
    },
    resetSearch,
    setQuery: (value) => querySig.set(value),
    setSearchFocused: (focused) => focusedSig.set(focused),
  };
}

export function ProviderGlyph(props: {
  readonly providerId: string;
  readonly size: number;
  readonly tint: string;
}) {
  return (
    <If
      when={hasProviderIcon(props.providerId)}
      else={<Icon icon={SparklesIcon} size={props.size} tint={props.tint} />}
    >
      <ProviderIcon providerId={props.providerId} size={props.size} tint={props.tint} />
    </If>
  );
}

const rowClass = (selected = false) =>
  `${
    isMobileLayout()
      ? "min-h-[44px] flex-row items-center gap-2.5 rounded-xl px-3 py-2.5"
      : "min-h-[34px] flex-row items-center gap-2 rounded-lg px-2.5 py-1.5"
  } ${selected ? PANE_ROW.selected : PANE_ROW.hover} ${PANE_ROW.pressed}`;

function EmptyState(props: {
  readonly testID?: string;
  readonly icon: "alert" | "search";
  readonly title: string;
  readonly hint?: string;
  readonly actionLabel?: string;
  readonly actionDisabled?: boolean;
  readonly onAction?: () => void;
}) {
  return (
    <View testID={props.testID} class="items-center gap-2 px-3 py-5">
      <Icon
        icon={props.icon === "alert" ? TriangleAlertIcon : SearchIcon}
        size={16}
        tint={token("muted-foreground")}
      />
      <Text class="text-center text-sm text-muted-foreground">{props.title}</Text>
      <If when={props.hint}>
        {(hint) => <Text class="text-center text-xs text-muted-foreground">{hint()}</Text>}
      </If>
      <If when={props.actionLabel && props.onAction}>
        <Button
          size="sm"
          variant="secondary"
          disabled={props.actionDisabled}
          onPress={() => props.onAction?.()}
        >
          {props.actionLabel ?? "Retry"}
        </Button>
      </If>
    </View>
  );
}

function ModelRowItem(props: {
  readonly row: ModelBrowserRow;
  readonly selected: boolean;
  readonly showProviderLabel?: boolean;
  readonly onSelect: (providerId: string, modelId: string, model?: ProviderModelOption) => void;
}) {
  const description = () =>
    props.showProviderLabel
      ? buildProviderQualifiedDescription(props.row)
      : props.row.description;

  return (
    <View
      role="button"
      testID={`model-row-${props.row.providerId}-${props.row.modelId}`}
      accessibilityLabel={
        description() ? `${props.row.modelLabel}, ${description()}` : props.row.modelLabel
      }
      accessibilityState={{ selected: props.selected }}
      onPress={() => props.onSelect(props.row.providerId, props.row.modelId, props.row.model)}
      class={rowClass(props.selected)}
    >
      <View class="w-4 shrink-0 items-center justify-center">
        <ProviderGlyph
          providerId={props.row.providerId}
          size={14}
          tint={token(props.selected ? "foreground" : "muted-foreground")}
        />
      </View>
      <View class="min-w-0 flex-1 flex-row items-baseline gap-2">
        <Text class="min-w-0 shrink truncate text-sm text-foreground">{props.row.modelLabel}</Text>
        <If when={description()}>
          {(desc) => (
            <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">{desc()}</Text>
          )}
        </If>
      </View>
      <If when={props.selected}>
        <View class="w-4 shrink-0 items-center justify-center">
          <Icon icon={CheckIcon} size={13} tint={token("primary")} />
        </View>
      </If>
    </View>
  );
}

function ProfilesSection(props: {
  readonly profiles: readonly AgentProfile[];
  readonly providers: readonly BrowserProvider[];
  readonly onApplyProfile?: (profile: AgentProfile) => void;
  readonly onEditProfiles?: () => void;
}) {
  return (
    <View class="gap-0.5 pb-2">
      <View class="flex-row items-center justify-between px-2.5 pt-1 pb-1">
        <Text class="text-xs font-medium text-muted-foreground">Profiles</Text>
        <If when={props.onEditProfiles}>
          <View
            role="button"
            testID="model-profiles-edit"
            accessibilityLabel="Edit agent profiles"
            tooltip={tooltipBubble("Edit agent profiles")}
            onPress={() => props.onEditProfiles?.()}
            class={`h-6 w-6 items-center justify-center rounded-md ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
          >
            <Icon icon={PencilIcon} size={12} tint={token("muted-foreground")} />
          </View>
        </If>
      </View>
      <Each of={props.profiles} key={(p) => p.id}>
        {(profile) => {
          const summary = computed(() => formatProfileSummary(profile(), props.providers));
          return (
            <View
              role="button"
              testID={`model-profile-row-${profile().id}`}
              accessibilityLabel={
                summary() ? `${profile().name}, ${summary()}` : profile().name
              }
              onPress={() => props.onApplyProfile?.(profile())}
              class={rowClass(false)}
            >
              <View class="w-4 shrink-0 items-center justify-center">
                <Icon
                  icon={profileIcon(profile().icon)}
                  size={14}
                  tint={token("muted-foreground")}
                />
              </View>
              <View class="min-w-0 flex-1 flex-row items-baseline gap-2">
                <Text class="shrink-0 text-sm text-foreground">{profile().name}</Text>
                <If when={summary()}>
                  {(text) => (
                    <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">
                      {text()}
                    </Text>
                  )}
                </If>
              </View>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

function ProviderDrillRow(props: {
  readonly provider: BrowserProvider;
  readonly onDrillDown: (providerId: string, providerLabel: string) => void;
}) {
  const statusKind = () => {
    const sel = props.provider.selection;
    if (sel.kind === "loading") return "loading" as const;
    if (sel.kind === "error" || (sel.kind === "models" && sel.error)) return "error" as const;
    return "models" as const;
  };
  const countText = () =>
    props.provider.selection.kind === "models"
      ? formatModelCount(props.provider.selection.rows.length)
      : "";

  return (
    <View
      role="button"
      testID={`model-provider-${props.provider.id}`}
      accessibilityLabel={
        statusKind() === "models"
          ? `${props.provider.label}, ${countText()}`
          : `${props.provider.label}, ${statusKind() === "loading" ? "Loading" : "Error"}`
      }
      onPress={() => props.onDrillDown(props.provider.id, props.provider.label)}
      class={rowClass(false)}
    >
      <View class="w-4 shrink-0 items-center justify-center">
        <ProviderGlyph providerId={props.provider.id} size={15} tint={token("foreground")} />
      </View>
      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{props.provider.label}</Text>
      <View class="shrink-0 flex-row items-center gap-1.5">
        <If when={statusKind() === "models"}>
          <Text class="text-xs text-muted-foreground">{countText()}</Text>
        </If>
        <If when={statusKind() === "loading"}>
          <View class="flex-row items-center gap-1">
            <Spinner size="sm" tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">Loading</Text>
          </View>
        </If>
        <If when={statusKind() === "error"}>
          <View class="flex-row items-center gap-1">
            <Icon icon={TriangleAlertIcon} size={12} tint={token("muted-foreground")} />
            <Text class="text-xs text-muted-foreground">Error</Text>
          </View>
        </If>
        <Icon icon={ChevronRightIcon} size={13} tint={token("muted-foreground")} />
      </View>
    </View>
  );
}

export interface ModelBrowserProps {
  readonly controller: ModelBrowserController;
  readonly providers: readonly BrowserProvider[];
  readonly selectedProviderId: string;
  readonly selectedModelId: string;
  readonly isLoading?: boolean;
  readonly profiles?: readonly AgentProfile[];
  readonly presets?: readonly ModelPreset[];
  /** Selected preset by full identity `(providerId, source, name)`. */
  readonly activePreset?: ModelPresetIdentity | null;
  /** Legacy preset id fallback for callers/fixtures that do not track source identity. */
  readonly activePresetId?: string | null;
  /** False on hosts that predate `agent.model_preset.select.request`. */
  readonly presetSelectionSupported?: boolean;
  /** False while preset selection context is still loading or unknown (hides model checkmark). */
  readonly presetSelectionKnown?: boolean;
  /** True when a shared guest cannot inspect presets, yet the host reports one is active. */
  readonly presetActive?: boolean;
  /** True when `agent.model_preset.context.request` failed or the selected preset no longer exists. */
  readonly presetContextUnavailable?: boolean;
  /** Require an explicit `source` on presets before allowing selection (real Host selection). */
  readonly requirePresetSource?: boolean;
  readonly presetPermissionDenied?: boolean;
  readonly orchestrationConfig?: AgentOrchestrationConfiguration | null;
  readonly canSwitchProvider?: boolean;
  readonly locked?: boolean;
  readonly lockedMessage?: string;
  readonly searchAllOnFocus?: boolean;
  readonly rootBrowseContent?: JSX.Element;
  readonly showProfilesSection?: boolean;
  readonly isRetryingProvider?: boolean;
  readonly maxListHeight?: number;
  readonly onSelectModel: (providerId: string, modelId: string, model?: ProviderModelOption) => void;
  readonly onApplyProfile?: (profile: AgentProfile) => void;
  readonly onEditProfiles?: () => void;
  readonly onApplyPreset?: (preset: ModelPreset) => void;
  readonly onEditPreset?: (preset: ModelPreset) => void;
  readonly onRetryProvider?: (providerId: string) => void;
  readonly onOpenProviderSettings?: (providerId: string) => void;
}

export function ModelBrowser(props: ModelBrowserProps) {
  const scrollBounds = createScrollEdgeBounds();
  const normalizedQuery = computed(() => normalizeSearchQuery(props.controller.query()));
  const view = () => props.controller.view();
  const providerView = computed(() => {
    const v = view();
    return v.kind === "provider" ? v : null;
  });

  // Reset "show all models" whenever the viewed provider changes.
  const showAllModels = linkedSignal(() => {
    providerView()?.providerId;
    return false;
  });

  const activeProvider = computed(() => {
    const pv = providerView();
    if (!pv) return null;
    return props.providers.find((entry) => entry.id === pv.providerId) ?? null;
  });

  const visibleProfiles = computed(() =>
    filterProfilesForProviders(props.profiles ?? [], props.providers),
  );

  const providerProfiles = computed(() => {
    const pv = providerView();
    if (!pv) return [];
    return visibleProfiles().filter((profile) => profile.providerId === pv.providerId);
  });

  const allView = computed(() =>
    resolveModelBrowserAllView({
      providers: props.providers,
      normalizedQuery: normalizedQuery(),
      isSearchFocused: props.searchAllOnFocus === true && props.controller.searchFocused(),
    }),
  );

  // Partition checked (`shownModels`) vs folded models in a provider view.
  const partitioned = computed(() => {
    const prov = activeProvider();
    const pv = providerView();
    if (!prov || !pv) return { primary: [] as readonly ModelBrowserRow[], folded: [] as readonly ModelBrowserRow[] };
    return partitionShownModels(
      getProviderModelRows(prov),
      prov.shownModels,
      pv.providerId === props.selectedProviderId ? props.selectedModelId : "",
      (row) => row.modelId,
    );
  });

  const folding = computed(() => {
    const pv = providerView();
    return Boolean(
      pv &&
        !pv.connection &&
        normalizedQuery().length === 0 &&
        partitioned().folded.length > 0,
    );
  });

  const groupedProviderModels = computed(() => {
    const prov = activeProvider();
    const pv = providerView();
    if (!prov || !pv) return { connections: [], rows: [] as readonly ModelBrowserRow[] };
    const source =
      folding() && !showAllModels() ? partitioned().primary : getProviderModelRows(prov);
    const filtered = filterAndRankModelRows(source, normalizedQuery());
    return groupModelRows(filtered, pv.connection);
  });

  const presetRows = computed(() => {
    const prov = activeProvider();
    const pv = providerView();
    if (!prov || !pv || pv.connection || props.presetPermissionDenied) return [];
    return resolveProviderPresetRows(props.presets ?? [], prov, normalizedQuery());
  });

  const duplicatePresetNames = computed(() => {
    const counts = new Map<string, number>();
    for (const row of presetRows()) {
      counts.set(row.preset.name, (counts.get(row.preset.name) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) dups.add(name);
    }
    return dups;
  });

  const presetGroups = computed(() => groupPresetsBySource(presetRows()));

  const isPresetRowSelected = (row: ProviderPresetRow): boolean => {
    if (props.presetContextUnavailable || props.presetSelectionKnown === false) return false;
    if (props.activePreset !== undefined) {
      return samePresetIdentity(props.activePreset, {
        providerId: row.preset.providerId,
        name: row.preset.name,
        source: row.preset.source,
      });
    }
    if (props.activePresetId) {
      return props.activePresetId === row.preset.id || props.activePresetId === row.key;
    }
    return false;
  };

  const orchestrationRows = computed(() => {
    const pv = providerView();
    if (!pv || normalizedQuery().length > 0 || pv.providerId !== props.selectedProviderId) return [];
    return buildOrchestrationConfigRows(props.orchestrationConfig);
  });

  const presetOwnsSelection = () =>
    Boolean(props.activePreset && props.activePreset.providerId === props.selectedProviderId) ||
    Boolean(props.activePresetId) ||
    props.presetActive === true ||
    props.presetSelectionKnown === false;

  const isRowSelected = (row: ModelBrowserRow) =>
    !presetOwnsSelection() &&
    row.providerId === props.selectedProviderId &&
    isModelReference(row.modelId, props.selectedModelId);

  const canGoBack = () => {
    const pv = providerView();
    if (!pv) return false;
    if (pv.connection) return true;
    return props.canSwitchProvider !== false && props.providers.length > 1;
  };

  const goBack = () => {
    const pv = providerView();
    if (!pv) return;
    if (pv.connection) {
      props.controller.drillDown(pv.providerId, pv.providerLabel);
      return;
    }
    props.controller.showAll();
  };

  const searchPlaceholder = () => {
    if (providerView()) return "Search models";
    return props.canSwitchProvider === false ? "Search models" : "Search all models";
  };

  const handleDrillDown = (providerId: string, providerLabel: string) => {
    props.controller.drillDown(providerId, providerLabel);
    props.onRetryProvider?.(providerId);
  };

  const showProfiles = () => props.showProfilesSection !== false;
  const noProviders = () =>
    !props.isLoading && props.providers.length === 0 && props.rootBrowseContent == null;

  return (
    <View class="gap-2">
      <If
        when={!props.locked}
        else={
          <Text class="px-2 py-1 text-xs text-muted-foreground">
            {props.lockedMessage ?? "Start a new session to choose a different model."}
          </Text>
        }
      >
        <If when={providerView()}>
          {(pv) => (
            <View class="flex-row items-center gap-1.5 px-1">
              <If when={canGoBack()}>
                <View
                  role="button"
                  testID="model-browser-back"
                  accessibilityLabel="Back"
                  onPress={goBack}
                  class={`h-7 w-7 shrink-0 items-center justify-center rounded-md ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                >
                  <Icon icon={ChevronLeftIcon} size={14} tint={token("muted-foreground")} />
                </View>
              </If>
              <View class="min-w-0 flex-1 flex-row items-center gap-2 px-1">
                <ProviderGlyph providerId={pv().providerId} size={14} tint={token("foreground")} />
                <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {pv().connection?.name ?? pv().providerLabel}
                </Text>
              </View>
              <If when={props.onOpenProviderSettings}>
                <View
                  role="button"
                  testID={`selector-header-settings-${pv().providerId}`}
                  accessibilityLabel={`Open ${pv().providerLabel} settings`}
                  tooltip={tooltipBubble(`Open ${pv().providerLabel} settings`)}
                  onPress={() => props.onOpenProviderSettings?.(pv().providerId)}
                  class={`h-7 w-7 shrink-0 items-center justify-center rounded-md ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                >
                  <Icon icon={SettingsIcon} size={13} tint={token("muted-foreground")} />
                </View>
              </If>
            </View>
          )}
        </If>

        <SearchInput
          size="sm"
          testID={providerView() ? "model-search-input" : "model-search-all-input"}
          placeholder={searchPlaceholder()}
          accessibilityLabel={searchPlaceholder()}
          value={props.controller.query()}
          onValueChange={(value) => props.controller.setQuery(value)}
          onFocus={() => props.controller.setSearchFocused(true)}
          onBlur={() => props.controller.setSearchFocused(false)}
        />

        <View class="relative">
          <Scroll
            style={{ ...menuEdgeMask(scrollBounds), maxHeight: props.maxListHeight ?? 336 }}
            onScroll={scrollBounds.onScroll}
            onLayout={scrollBounds.onLayout}
          >
            <View class="gap-0.5" onLayout={scrollBounds.onContentLayout}>
              <If
                when={providerView()}
                else={
                  /* Level 1: all providers or cross-provider search results */
                  <View class="gap-0.5">
                    <If when={allView().kind === "noSearchMatches"}>
                      <EmptyState
                        testID="model-search-empty"
                        icon="search"
                        title={`No models match "${props.controller.query().trim()}"`}
                      />
                    </If>

                    <If when={allView().kind === "searchResults"}>
                      <Each
                        of={
                          allView().kind === "searchResults"
                            ? (allView() as Extract<ReturnType<typeof allView>, { kind: "searchResults" }>).rows
                            : []
                        }
                        key={(row) => row.key}
                      >
                        {(row) => (
                          <ModelRowItem
                            row={row()}
                            selected={isRowSelected(row())}
                            showProviderLabel
                            onSelect={props.onSelectModel}
                          />
                        )}
                      </Each>
                    </If>

                    <If when={allView().kind === "browse"}>
                      <If when={showProfiles() && visibleProfiles().length > 0}>
                        <ProfilesSection
                          profiles={visibleProfiles()}
                          providers={props.providers}
                          onApplyProfile={props.onApplyProfile}
                          onEditProfiles={props.onEditProfiles}
                        />
                      </If>

                      <If
                        when={props.rootBrowseContent == null}
                        else={props.rootBrowseContent}
                      >
                        <If when={props.providers.length > 0}>
                          <View class="gap-0.5">
                            <If when={showProfiles() && visibleProfiles().length > 0}>
                              <Text class="px-2.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                                Providers
                              </Text>
                            </If>
                            <Each of={props.providers} key={(p) => p.id}>
                              {(provider) => (
                                <ProviderDrillRow
                                  provider={provider()}
                                  onDrillDown={handleDrillDown}
                                />
                              )}
                            </Each>
                          </View>
                        </If>

                        <If when={noProviders()}>
                          <EmptyState
                            testID="model-browser-no-providers"
                            icon="alert"
                            title="No Agent is available on this host"
                            hint="Install an Agent CLI such as Claude Code or Codex on this host, then open Settings → Providers and press Refresh."
                          />
                        </If>
                      </If>
                    </If>
                  </View>
                }
              >
                {(pv) => (
                  /* Level 2 (provider) & Level 3 (connection) */
                  <View class="gap-0.5">
                    <If
                      when={activeProvider()}
                      else={<EmptyState icon="search" title="No models match your search" />}
                    >
                      {(provider) => (
                        <View class="gap-0.5">
                          <If when={provider().selection.kind === "loading"}>
                            <View class="items-center gap-2 py-6" testID="model-provider-loading">
                              <Spinner size="sm" tint={token("muted-foreground")} />
                              <Text class="text-xs text-muted-foreground">Loading</Text>
                            </View>
                          </If>

                          <If when={provider().selection.kind === "error"}>
                            <EmptyState
                              testID="model-provider-error"
                              icon="alert"
                              title={
                                provider().selection.kind === "error"
                                  ? (provider().selection as { kind: "error"; message: string }).message
                                  : "Failed to load models"
                              }
                              actionLabel={props.isRetryingProvider ? "Retrying…" : "Retry"}
                              actionDisabled={props.isRetryingProvider}
                              onAction={
                                props.onRetryProvider
                                  ? () => props.onRetryProvider?.(pv().providerId)
                                  : undefined
                              }
                            />
                          </If>

                          <If when={provider().selection.kind === "models"}>
                            <View class="gap-0.5">
                              <If
                                when={
                                  provider().selection.kind === "models"
                                    ? (provider().selection as { kind: "models"; error?: string }).error
                                    : undefined
                                }
                              >
                                {(errMsg) => (
                                  <EmptyState
                                    testID="model-provider-inline-error"
                                    icon="alert"
                                    title={errMsg()}
                                    actionLabel={props.isRetryingProvider ? "Retrying…" : "Retry"}
                                    actionDisabled={props.isRetryingProvider}
                                    onAction={
                                      props.onRetryProvider
                                        ? () => props.onRetryProvider?.(pv().providerId)
                                        : undefined
                                    }
                                  />
                                )}
                              </If>

                              <If
                                when={
                                  !pv().connection &&
                                  (props.presetPermissionDenied ||
                                    props.presetContextUnavailable ||
                                    presetRows().length > 0)
                                }
                              >
                                <View
                                  class="gap-0.5 pb-1.5"
                                  testID={`provider-model-presets-${pv().providerId}`}
                                >
                                  <Text class="px-2.5 pt-1 pb-1 text-xs font-medium text-muted-foreground">
                                    Model presets
                                  </Text>

                                  <If when={props.presetPermissionDenied}>
                                    <Text
                                      testID="preset-permission-denied"
                                      class="px-2.5 py-1 text-xs text-muted-foreground"
                                    >
                                      {PRESET_OWNER_ONLY}
                                    </Text>
                                  </If>

                                  <If when={!props.presetPermissionDenied && props.presetContextUnavailable}>
                                    <Text
                                      testID="preset-context-unavailable"
                                      class="px-2.5 py-1 text-xs text-muted-foreground"
                                    >
                                      {PRESET_CONTEXT_UNAVAILABLE}
                                    </Text>
                                  </If>

                                  <If
                                    when={
                                      !props.presetPermissionDenied &&
                                      props.presetSelectionSupported === false &&
                                      presetRows().length > 0
                                    }
                                  >
                                    <Text
                                      testID="preset-requires-upgrade"
                                      class="px-2.5 py-0.5 text-xs text-muted-foreground"
                                    >
                                      {PRESET_REQUIRES_UPGRADE}
                                    </Text>
                                  </If>

                                  <Each of={presetGroups().groups} key={(group) => group.source}>
                                    {(group) => (
                                      <View class="gap-0.5">
                                        <If when={presetGroups().showHeaders}>
                                          <Text
                                            testID={`preset-source-group-${group().source}`}
                                            class="px-2.5 pt-1 pb-0.5 text-[11px] font-medium text-muted-foreground"
                                          >
                                            {group().label}
                                          </Text>
                                        </If>
                                        <Each of={group().items} key={(item) => item.key}>
                                          {(item) => {
                                            const selected = () => isPresetRowSelected(item());
                                            const missingSource = () =>
                                              props.requirePresetSource === true &&
                                              !item().preset.source;
                                            const unsupported = () =>
                                              props.presetSelectionSupported === false ||
                                              missingSource();
                                            const disabled = () =>
                                              item().unresolved ||
                                              unsupported() ||
                                              props.presetPermissionDenied === true;
                                            const detailText = () =>
                                              unsupported()
                                                ? `${item().summary} · ${PRESET_REQUIRES_UPGRADE}`
                                                : item().summary;
                                            const rowTestId = () =>
                                              duplicatePresetNames().has(item().preset.name)
                                                ? `provider-model-preset-${item().preset.providerId}-${item().preset.source ?? "unknown"}-${item().preset.name}`
                                                : `provider-model-preset-${item().preset.providerId}-${item().preset.name}`;
                                            const canEdit = () =>
                                              item().preset.editable !== false &&
                                              item().preset.source !== "project";
                                            return (
                                              <View class="flex-row items-center gap-0.5">
                                                <View
                                                  role="button"
                                                  testID={rowTestId()}
                                                  disabled={disabled()}
                                                  accessibilityLabel={`${item().preset.name}, ${detailText()}`}
                                                  accessibilityState={{
                                                    selected: selected(),
                                                    disabled: disabled(),
                                                  }}
                                                  onPress={() => {
                                                    if (!disabled()) {
                                                      props.onApplyPreset?.(item().preset);
                                                    }
                                                  }}
                                                  class={`min-w-0 flex-1 ${rowClass(selected())} ${disabled() ? "opacity-50" : ""}`}
                                                >
                                                  <View class="w-4 shrink-0 items-center justify-center">
                                                    <Icon
                                                      icon={BookmarkIcon}
                                                      size={13}
                                                      tint={token(selected() ? "foreground" : "muted-foreground")}
                                                    />
                                                  </View>
                                                  <View class="min-w-0 flex-1 flex-row items-baseline gap-2">
                                                    <Text class="shrink-0 text-sm text-foreground">
                                                      {item().preset.name}
                                                    </Text>
                                                    <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">
                                                      {detailText()}
                                                    </Text>
                                                  </View>
                                                  <If when={selected()}>
                                                    <View class="w-4 shrink-0 items-center justify-center">
                                                      <Icon
                                                        icon={CheckIcon}
                                                        size={13}
                                                        tint={token("primary")}
                                                      />
                                                    </View>
                                                  </If>
                                                </View>
                                                <If when={props.onEditPreset}>
                                                  <View
                                                    role="button"
                                                    testID={`provider-model-preset-edit-${item().preset.providerId}-${item().preset.source ?? "unknown"}-${item().preset.name}`}
                                                    accessibilityLabel={
                                                      canEdit()
                                                        ? `Edit preset ${item().preset.name}`
                                                        : `View preset ${item().preset.name}`
                                                    }
                                                    tooltip={tooltipBubble(
                                                      canEdit() ? "Edit preset" : "View preset",
                                                    )}
                                                    onPress={() =>
                                                      props.onEditPreset?.(item().preset)
                                                    }
                                                    class={`h-7 w-7 shrink-0 items-center justify-center rounded-md ${PANE_ROW.hover} ${PANE_ROW.pressed}`}
                                                  >
                                                    <Icon
                                                      icon={canEdit() ? PencilIcon : EyeIcon}
                                                      size={12}
                                                      tint={token("muted-foreground")}
                                                    />
                                                  </View>
                                                </If>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              </If>

                              <If
                                when={
                                  normalizedQuery().length === 0 &&
                                  !pv().connection &&
                                  showProfiles() &&
                                  providerProfiles().length > 0
                                }
                              >
                                <ProfilesSection
                                  profiles={providerProfiles()}
                                  providers={props.providers}
                                  onApplyProfile={props.onApplyProfile}
                                  onEditProfiles={props.onEditProfiles}
                                />
                              </If>

                              <If
                                when={
                                  !pv().connection &&
                                  presetRows().length > 0 &&
                                  groupedProviderModels().rows.length > 0
                                }
                              >
                                <Text class="px-2.5 pt-1 pb-1 text-xs font-medium text-muted-foreground">
                                  Default model
                                </Text>
                              </If>

                              <Each of={groupedProviderModels().connections} key={(c) => c.id}>
                                {(conn) => (
                                  <View
                                    role="button"
                                    testID={`model-connection-${conn().id}`}
                                    onPress={() =>
                                      props.controller.drillDown(pv().providerId, pv().providerLabel, {
                                        id: conn().id,
                                        name: conn().name,
                                      })
                                    }
                                    class={rowClass(false)}
                                  >
                                    <View class="w-4 shrink-0 items-center justify-center">
                                      <ProviderGlyph
                                        providerId={pv().providerId}
                                        size={14}
                                        tint={token("muted-foreground")}
                                      />
                                    </View>
                                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                                      {conn().name}
                                    </Text>
                                    <View class="shrink-0 flex-row items-center gap-1.5">
                                      <Text class="text-xs text-muted-foreground">
                                        {formatModelCount(conn().count)}
                                      </Text>
                                      <Icon
                                        icon={ChevronRightIcon}
                                        size={13}
                                        tint={token("muted-foreground")}
                                      />
                                    </View>
                                  </View>
                                )}
                              </Each>

                              <Each of={groupedProviderModels().rows} key={(row) => row.key}>
                                {(row) => (
                                  <ModelRowItem
                                    row={row()}
                                    selected={isRowSelected(row())}
                                    onSelect={props.onSelectModel}
                                  />
                                )}
                              </Each>

                              <If when={folding()}>
                                <View
                                  role="button"
                                  testID="model-browser-toggle-folded"
                                  onPress={() => showAllModels.update((v) => !v)}
                                  class={rowClass(false)}
                                >
                                  <View class="w-4 shrink-0 items-center justify-center">
                                    <Icon
                                      icon={showAllModels() ? ChevronDownIcon : ChevronRightIcon}
                                      size={13}
                                      tint={token("muted-foreground")}
                                    />
                                  </View>
                                  <Text class="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                                    {showAllModels()
                                      ? "Show only checked models"
                                      : `Show all models (${partitioned().folded.length} more)`}
                                  </Text>
                                </View>
                              </If>

                              <If
                                when={
                                  groupedProviderModels().rows.length === 0 &&
                                  groupedProviderModels().connections.length === 0 &&
                                  presetRows().length === 0
                                }
                              >
                                <EmptyState icon="search" title="No models match your search" />
                              </If>

                              <If when={orchestrationRows().length > 0}>
                                <View class="gap-0.5 pt-3" testID="model-selector-orchestration-config">
                                  <Text class="px-2.5 pb-1 text-xs font-medium text-muted-foreground">
                                    Orchestrator roles
                                  </Text>
                                  <Each of={orchestrationRows()} key={(r) => r.role}>
                                    {(row) => (
                                      <View
                                        accessible
                                        testID={`model-selector-orchestration-${row().role}`}
                                        class="flex-row items-center justify-between gap-2 px-2.5 py-1"
                                      >
                                        <Text class="shrink-0 text-xs text-muted-foreground">
                                          {row().label}
                                        </Text>
                                        <Text class="min-w-0 shrink truncate text-xs text-foreground">
                                          {row().value}
                                        </Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              </If>
                            </View>
                          </If>
                        </View>
                      )}
                    </If>
                  </View>
                )}
              </If>
            </View>
          </Scroll>
          <ScrollEdgeFade edge="top" floating surfaceToken="popover" active={!scrollBounds.atTop()} />
          <ScrollEdgeFade edge="bottom" floating surfaceToken="popover" active={!scrollBounds.atBottom()} />
        </View>
      </If>
    </View>
  );
}
