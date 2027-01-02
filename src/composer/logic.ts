import type {
  AgentStatus,
  ComposerAttachment,
  ComposerSendBehavior,
  ProviderDescriptor,
  ProviderModelOption,
} from "@/contracts";

/** Pick only a mode the draft's own provider advertises, including after a catalog refresh. */
export function draftModeId(
  provider: ProviderDescriptor | null | undefined,
  selected: string | undefined,
): string | undefined {
  const modes = provider?.modes;
  if (!modes?.length) return undefined;
  return modes.find((item) => item.id === selected)?.id
    ?? modes.find((item) => item.id === provider?.defaultModeId)?.id
    ?? modes[0]?.id;
}

export function isAgentBusy(status: AgentStatus | undefined): boolean {
  return status === "running" || status === "waiting_permission";
}

export const SEND_BEHAVIOR_LABEL: Record<ComposerSendBehavior, string> = {
  queue: "Queue",
  steer: "Steer",
  interrupt: "Interrupt",
};

export interface ModelGroup {
  readonly provider: ProviderDescriptor;
  readonly models: readonly ProviderModelOption[];
}

export function groupModels(
  providers: readonly ProviderDescriptor[],
  query: string,
): readonly ModelGroup[] {
  const needle = query.trim().toLowerCase();
  return providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      provider,
      models: provider.models.filter(
        (model) =>
          !needle ||
          `${provider.name} ${model.label} ${model.id}`.toLowerCase().includes(needle),
      ),
    }))
    .filter((group) => group.models.length > 0);
}

/** Keeps the current thinking level when the next model also offers it; else uses its default. */
export function pickThinking(
  model: ProviderModelOption,
  current: string | undefined,
): string | undefined {
  const options = model.thinkingOptions ?? [];
  if (!options.length) return undefined;
  return (
    options.find((o) => o.id === current) ??
    (model.defaultThinkingOptionId
      ? options.find((o) => o.id === model.defaultThinkingOptionId)
      : undefined) ??
    options[0]
  ).id;
}

/** The composer shows only this much of a model's name: `"Claude Sonnet 4.6"` -> `"Sonnet 4.6"`. */
export function shortModelName(label: string): string {
  return label.replace(/\s*\([^)]*\)\s*$/, "").replace(/^Claude\s+/i, "") || label;
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${+(tokens / 1_000).toFixed(1)}k`;
  return String(tokens);
}

export function attachmentLabel(attachment: ComposerAttachment): string {
  switch (attachment.kind) {
    case "image":
      return attachment.name;
    case "file":
      return attachment.lineStart
        ? `${attachment.name}:${attachment.lineStart}-${attachment.lineEnd ?? attachment.lineStart}`
        : attachment.name;
    case "forge_item":
      return `${attachment.item.kind === "change_request" ? "PR" : "Issue"} #${attachment.item.number}`;
    case "quote":
      return `Quote · ${attachment.sourceLabel}`;
    case "review": {
      const count = attachment.comments.length;
      return `${count} review ${count === 1 ? "comment" : "comments"}`;
    }
    case "browser_element":
      return `<${attachment.annotation.tagName.toLowerCase()}> ${attachment.annotation.selector}`;
  }
}

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;

export function isImageName(name: string, mimeType?: string): boolean {
  return mimeType?.startsWith("image/") === true || IMAGE_EXTENSION.test(name);
}

export type ComposerToolbarTier = "full" | "compact-mode" | "icons-only" | "overflow";

export interface ComposerToolbarLayout {
  readonly tier: ComposerToolbarTier;
  readonly showModeLabel: boolean;
  readonly showModeChevron: boolean;
  readonly showModelLabel: boolean;
  readonly showThinkingLabel: boolean;
  readonly showModelChevron: boolean;
  readonly showSeparateMode: boolean;
  readonly showContextRing: boolean;
  readonly showDictate: boolean;
}

/**
 * Progressive collapse order for the desktop composer footer:
 * >= 500pt: full labels
 * 380–499pt: mode button drops its label (icon + chevron)
 * 260–379pt: mode and model buttons drop text/chevrons to icons only
 * < 260pt: secondary controls fold into the single agent settings popover so controls never overlap
 */
export function resolveComposerToolbarLayout(width: number): ComposerToolbarLayout {
  if (width <= 0 || width >= 500) {
    return {
      tier: "full",
      showModeLabel: true,
      showModeChevron: true,
      showModelLabel: true,
      showThinkingLabel: true,
      showModelChevron: true,
      showSeparateMode: true,
      showContextRing: true,
      showDictate: true,
    };
  }
  if (width >= 380) {
    return {
      tier: "compact-mode",
      showModeLabel: false,
      showModeChevron: true,
      showModelLabel: true,
      showThinkingLabel: true,
      showModelChevron: true,
      showSeparateMode: true,
      showContextRing: true,
      showDictate: true,
    };
  }
  if (width >= 260) {
    return {
      tier: "icons-only",
      showModeLabel: false,
      showModeChevron: false,
      showModelLabel: false,
      showThinkingLabel: false,
      showModelChevron: false,
      showSeparateMode: true,
      showContextRing: true,
      showDictate: true,
    };
  }
  return {
    tier: "overflow",
    showModeLabel: false,
    showModeChevron: false,
    showModelLabel: false,
    showThinkingLabel: false,
    showModelChevron: false,
    showSeparateMode: false,
    showContextRing: false,
    showDictate: false,
  };
}
