// What the Providers settings need from the Host: one call per `provider.*` / `daemon.config.*`
// method it uses. A write is sent once; a lost connection or timeout is never sent again, and the
// caller re-reads to learn the result. Credentials (`apiKey`) go to the Host only: no view keeps,
// logs or repeats them.

import { context } from "nsh";

import type { AcpCatalogEntry } from "./acp-catalog";

export type ModelConnectionApi =
  | "openai-completions"
  | "openai-responses"
  | "deepseek"
  | "anthropic-messages"
  | "azure-openai-responses"
  | "google-generative-ai"
  | "google-vertex"
  | "bedrock-converse-stream";

/** One provider's entry in the Host's mutable config (`daemon.config.get`). */
export interface ProviderConfigEntry {
  readonly enabled?: boolean;
  /** Models the picker lists first. Empty lists every model. */
  readonly shownModels: readonly string[];
  readonly additionalModels: readonly { readonly id: string; readonly label: string }[];
}

export interface ProviderConfigPatch {
  readonly enabled?: boolean;
  readonly shownModels?: readonly string[];
  readonly additionalModels?: readonly { readonly id: string; readonly label: string }[];
}

export interface ProviderPresetDescriptor {
  readonly backend: "native" | "ait";
  readonly canCreate: boolean;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canRename: boolean;
  readonly reason?: string;
}

export interface ProviderPreset {
  readonly name: string;
  readonly model: string;
  readonly thinkingOptionId?: string;
  readonly source?: "ait" | "global" | "project";
  readonly editable?: boolean;
}

export interface ProviderPresetStore {
  readonly descriptor: ProviderPresetDescriptor;
  readonly presets: readonly ProviderPreset[];
  /** The store refused to list; the descriptor still explains why. */
  readonly error: string | null;
}

export interface ProviderPresetInput {
  readonly name: string;
  readonly model: string;
  readonly thinkingOptionId?: string;
}

/** A model connection of the Ait agent (`provider.connection.request`). Secrets are never read back. */
export interface ModelConnection {
  readonly id: string;
  readonly name: string;
  readonly api?: ModelConnectionApi;
  readonly baseUrl: string;
  readonly model: string;
  readonly models: readonly string[];
  readonly manual: boolean;
}

export interface ModelConnectionInput {
  readonly name: string;
  readonly api: ModelConnectionApi;
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Set only for manual configuration; omitted lets the Host discover the models. */
  readonly model?: string;
  readonly additionalModels?: readonly string[];
}

export interface ProvidersPort {
  /** Whether the Host advertises a capability (`providerPresets`, `providerConnections`, ...). */
  supports(serverId: string, feature: string): boolean;
  config(serverId: string): Promise<Readonly<Record<string, ProviderConfigEntry>>>;
  /** Writes one provider's fields; the other providers and fields stay as they are. */
  patchProvider(serverId: string, providerId: string, patch: ProviderConfigPatch): Promise<void>;
  /** Removes a custom provider entry from the Host's config.json. */
  removeProvider(serverId: string, providerId: string): Promise<void>;
  /** Adds an ACP catalog provider to the Host's config and triggers discovery. */
  addCatalogProvider(serverId: string, entry: AcpCatalogEntry): Promise<void>;
  /** Asks the Host for a diagnostic report on one provider. */
  diagnostic(serverId: string, providerId: string): Promise<string>;
  /** Asks the Host to probe the provider again; resolves when the Host acknowledges. */
  refresh(serverId: string, providerId: string): Promise<void>;
  /** Re-reads the provider snapshot from the Host without sending a write. */
  reloadProviders(serverId: string): void;

  presetStore(serverId: string, providerId: string): Promise<ProviderPresetStore>;
  /** `original` names the preset being edited, so a rename replaces it. */
  savePreset(serverId: string, providerId: string, preset: ProviderPresetInput, original?: string): Promise<void>;
  deletePreset(serverId: string, providerId: string, name: string): Promise<void>;

  connections(serverId: string, providerId: string): Promise<readonly ModelConnection[]>;
  saveConnection(
    serverId: string,
    providerId: string,
    input: ModelConnectionInput,
    replaceId?: string,
  ): Promise<readonly ModelConnection[]>;
  testConnection(serverId: string, providerId: string, input: ModelConnectionInput): Promise<void>;
  refreshConnection(serverId: string, providerId: string, id: string): Promise<readonly ModelConnection[]>;
  deleteConnection(serverId: string, providerId: string, id: string): Promise<readonly ModelConnection[]>;
}

export const ProvidersPortContext = context<ProvidersPort | undefined>(undefined);

export function useProvidersPort(): ProvidersPort {
  const port = ProvidersPortContext();
  if (!port) throw new Error("ProvidersPortContext is not provided");
  return port;
}

/** What a failed read shows: the error's own text. Only reads fail this way; writes say so themselves. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
