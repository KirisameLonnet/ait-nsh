// `ProvidersPort` on the `provider.*` and `daemon.config.*` methods. Writes are sent once: a lost
// answer is never repeated, and the affected resources are read again so the views show what the
// Host now holds, whatever the outcome was.

import { buildAcpProviderConfigPatch } from "../settings/acp-catalog";
import type {
  ModelConnection,
  ModelConnectionInput,
  ProviderConfigEntry,
  ProviderPreset,
  ProviderPresetStore,
  ProvidersPort,
} from "../settings/providers-port";
import { type CorePort, request } from "./host";
import { list, obj, str } from "./wire";

const entryOf = (raw: unknown, id: string): ProviderConfigEntry => {
  const one = obj(raw);
  return {
    enabled: typeof one.enabled === "boolean" ? one.enabled : undefined,
    shownModels: list(one.shownModels).map(str).filter((value): value is string => value !== undefined),
    additionalModels: list(one.additionalModels)
      .map((model) => ({ id: str(obj(model).id) ?? "", label: str(obj(model).label) ?? str(obj(model).id) ?? id }))
      .filter((model) => model.id !== ""),
  };
};

const connectionOf = (raw: unknown): ModelConnection => {
  const one = obj(raw);
  return {
    id: str(one.id) ?? "",
    name: str(one.name) ?? "",
    api: str(one.api) as ModelConnection["api"],
    baseUrl: str(one.baseUrl) ?? "",
    model: str(one.model) ?? "",
    models: list(one.models).map(str).filter((value): value is string => value !== undefined),
    manual: one.manual === true,
  };
};

const presetOf = (raw: unknown): ProviderPreset => {
  const one = obj(raw);
  const source = str(one.source);
  return {
    name: str(one.name) ?? "",
    model: str(one.model) ?? "",
    thinkingOptionId: str(one.thinkingOptionId),
    source: source === "ait" || source === "global" || source === "project" ? source : undefined,
    editable: typeof one.editable === "boolean" ? one.editable : undefined,
  };
};

export function createProvidersPort(core: CorePort, reload: (serverId: string, name: string) => void): ProvidersPort {
  const send = (serverId: string, method: string, params: Record<string, unknown>) =>
    request(core, serverId, method, params);

  /** Sends one write and re-reads the resources it may have changed, whether it succeeded or not. */
  const write = async <T>(serverId: string, names: readonly string[], action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } finally {
      for (const name of names) reload(serverId, name);
    }
  };

  const connectionRequest = async (
    serverId: string,
    providerId: string,
    action: Record<string, unknown>,
  ): Promise<readonly ModelConnection[]> => list((await send(serverId, "provider.connection.request", { provider: providerId, action })).connections).map(connectionOf);

  const connectionInput = (input: ModelConnectionInput) => ({
    name: input.name,
    api: input.api,
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    ...(input.model ? { model: input.model } : {}),
    ...(input.additionalModels?.length ? { additionalModels: [...input.additionalModels] } : {}),
  });

  return {
    supports(serverId, feature) {
      return core.hosts().find((view) => view.serverId === serverId)?.features.includes(feature) ?? false;
    },

    async config(serverId) {
      const answer = obj(await send(serverId, "daemon.config.get.request", {}));
      const providers = obj(obj(answer.config ?? answer).providers);
      return Object.fromEntries(Object.entries(providers).map(([id, raw]) => [id, entryOf(raw, id)]));
    },
    patchProvider(serverId, providerId, patch) {
      return write(serverId, ["config", "providers"], async () => {
        await send(serverId, "daemon.config.set.request", { config: { providers: { [providerId]: patch } } });
      });
    },
    removeProvider(serverId, providerId) {
      return write(serverId, ["config", "providers"], async () => {
        await send(serverId, "daemon.config.set.request", { config: { removeProviders: [providerId] } });
      });
    },
    addCatalogProvider(serverId, entry) {
      return write(serverId, ["config", "providers"], async () => {
        await send(serverId, "daemon.config.set.request", { config: buildAcpProviderConfigPatch(entry) });
        await send(serverId, "provider.snapshot.refresh.request", { providers: [entry.id] });
      });
    },
    async diagnostic(serverId, providerId) {
      const answer = await send(serverId, "provider.diagnostic.request", { provider: providerId });
      return str(answer.diagnostic) ?? "";
    },
    reloadProviders(serverId) {
      reload(serverId, "config");
      reload(serverId, "providers");
    },
    refresh(serverId, providerId) {
      return write(serverId, ["providers"], async () => {
        await send(serverId, "provider.snapshot.refresh.request", { providers: [providerId] });
      });
    },

    async presetStore(serverId, providerId): Promise<ProviderPresetStore> {
      const [described, listed] = await Promise.all([
        send(serverId, "provider.presets.describe.request", { provider: providerId }),
        send(serverId, "provider.presets.list.request", { provider: providerId }),
      ]);
      const descriptor = obj(described.descriptor);
      return {
        descriptor: {
          backend: str(descriptor.backend) === "ait" ? "ait" : "native",
          canCreate: descriptor.canCreate === true,
          canEdit: descriptor.canEdit === true,
          canDelete: descriptor.canDelete === true,
          canRename: descriptor.canRename === true,
          reason: str(descriptor.reason),
        },
        presets: list(listed.presets).map(presetOf),
        error: str(listed.error) ?? null,
      };
    },
    savePreset(serverId, providerId, preset, original) {
      return write(serverId, ["providers"], async () => {
        await send(serverId, "provider.presets.save.request", {
          provider: providerId,
          preset: {
            name: preset.name,
            model: preset.model,
            ...(preset.thinkingOptionId ? { thinkingOptionId: preset.thinkingOptionId } : {}),
          },
          ...(original ? { original } : {}),
        });
      });
    },
    deletePreset(serverId, providerId, name) {
      return write(serverId, ["providers"], async () => {
        await send(serverId, "provider.presets.delete.request", { provider: providerId, name });
      });
    },

    connections: (serverId, providerId) => connectionRequest(serverId, providerId, { type: "list" }),
    saveConnection(serverId, providerId, input, replaceId) {
      return write(serverId, ["providers"], () =>
        connectionRequest(serverId, providerId, {
          type: "save",
          connection: connectionInput(input),
          ...(replaceId ? { replaceId } : {}),
        }),
      );
    },
    async testConnection(serverId, providerId, input) {
      await connectionRequest(serverId, providerId, { type: "test", connection: connectionInput(input) });
    },
    refreshConnection(serverId, providerId, id) {
      return write(serverId, ["providers"], () => connectionRequest(serverId, providerId, { type: "refresh", id }));
    },
    deleteConnection(serverId, providerId, id) {
      return write(serverId, ["providers"], () => connectionRequest(serverId, providerId, { type: "delete", id }));
    },
  };
}
