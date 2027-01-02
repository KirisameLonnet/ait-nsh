import { describe, expect, test } from "nsh/test";

import { toProviders } from "./convert/catalog";
import { createProvidersPort } from "./providers";
import { recordingCore } from "./testing";

describe("providers port", () => {
  test("writes send the provider methods with the fields the Host reads", async () => {
    const { core, sent } = recordingCore();
    const reloaded: string[] = [];
    const port = createProvidersPort(core, (serverId, name) => reloaded.push(`${serverId}:${name}`));
    await port.patchProvider("s1", "codex", { enabled: false });
    await port.removeProvider("s1", "my-acp");
    await port.addCatalogProvider("s1", {
      id: "amp-acp",
      title: "Amp",
      description: "ACP wrapper",
      version: "0.7.0",
      installLink: "https://example.test",
      command: ["amp-acp"],
    });
    await port.diagnostic("s1", "codex");
    await port.refresh("s1", "codex");
    await port.savePreset("s1", "codex", { name: "Fast", model: "m1" }, "Old");
    await port.deletePreset("s1", "codex", "Fast");
    await port.saveConnection(
      "s1",
      "ait-agent",
      { name: "main", api: "deepseek", baseUrl: "https://x.test", apiKey: "k", model: "m1", additionalModels: ["m2"] },
      "c1",
    );
    const of = (method: string) => sent.filter((one) => one.method === method).map((one) => one.params);
    expect(of("daemon.config.set.request")).toEqual([
      { config: { providers: { codex: { enabled: false } } } },
      { config: { removeProviders: ["my-acp"] } },
      {
        config: {
          providers: {
            "amp-acp": {
              extends: "acp",
              label: "Amp",
              description: "ACP wrapper",
              command: ["amp-acp"],
              env: {},
            },
          },
        },
      },
    ]);
    expect(of("provider.diagnostic.request")).toEqual([{ provider: "codex" }]);
    expect(of("provider.snapshot.refresh.request")).toEqual([
      { providers: ["amp-acp"] },
      { providers: ["codex"] },
    ]);
    expect(of("provider.presets.save.request")).toEqual([
      { provider: "codex", preset: { name: "Fast", model: "m1" }, original: "Old" },
    ]);
    expect(of("provider.presets.delete.request")).toEqual([{ provider: "codex", name: "Fast" }]);
    expect(of("provider.connection.request")).toEqual([
      {
        provider: "ait-agent",
        action: {
          type: "save",
          connection: { name: "main", api: "deepseek", baseUrl: "https://x.test", apiKey: "k", model: "m1", additionalModels: ["m2"] },
          replaceId: "c1",
        },
      },
    ]);
    // Every write re-reads what it may have changed, whether it answered or not.
    expect(reloaded).toContain("s1:providers");
    expect(reloaded).toContain("s1:config");
  });

  test("an existing preset stays visible even when the store cannot create new ones", async () => {
    const { core } = recordingCore();
    const port = createProvidersPort(core, () => {});
    const store = await port.presetStore("s1", "codex");
    expect(store.error).toBeNull();
    expect(store.presets).toHaveLength(1);
    expect(store.presets[0]).toMatchObject({ name: "fast", model: "m1", source: "ait" });
    expect(store.descriptor.canCreate).toBe(false);
  });

  test("keeps draft permissions scoped to the provider snapshot", () => {
    const [codex, other] = toProviders({
      entries: [
        { provider: "codex", defaultModeId: "auto", modes: [
          { id: "read-only", label: "Read Only", description: "No edits" },
          { id: "auto", label: "Auto" },
          { label: "Missing id" },
        ] },
        { provider: "other" },
      ],
    });
    expect(codex?.defaultModeId).toBe("auto");
    expect(codex?.modes?.map((mode) => mode.id)).toEqual(["read-only", "auto"]);
    expect(codex?.modes?.[0]?.description).toBe("No edits");
    expect(other?.modes).toEqual([]);
    expect(other?.defaultModeId).toBeUndefined();
  });

  test("toProviders applies daemon config enabled override and preserves source", () => {
    const snapshot = {
      entries: [
        { provider: "codex", status: "unavailable", enabled: true, source: "builtin", error: "missing" },
        { provider: "my-acp", status: "ready", enabled: true, source: "custom" },
      ],
    };
    const config = { config: { providers: { codex: { enabled: false } } } };
    const result = toProviders(snapshot, config);
    expect(result[0]?.enabled).toBe(false);
    expect(result[0]?.status).toBe("disabled");
    expect(result[0]?.source).toBe("builtin");
    expect(result[1]?.enabled).toBe(true);
    expect(result[1]?.source).toBe("custom");
  });
});
