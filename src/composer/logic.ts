import type {
  AgentStatus,
  ComposerAttachment,
  ComposerSendBehavior,
  ProviderDescriptor,
  ProviderModelOption,
} from "@/contracts";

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

/** Keeps the current thinking level when the next model also offers it. */
export function pickThinking(
  model: ProviderModelOption,
  current: string | undefined,
): string | undefined {
  const options = model.thinkingOptions ?? [];
  if (!options.length) return undefined;
  return (options.find((o) => o.id === current) ?? options[0]).id;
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
