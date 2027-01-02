import { describe, expect, open, test } from "nsh/test";

describe("ProvidersPage", () => {
  test("the switch writes the Host's enabled flag and shows what the Host then holds", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 600, platform: "linux" });
    await app.waitFor("Codex");
    await app.press("label:Enable Codex");
    await app.waitFor("text:last:codex=false");
    await app.waitFor("text:Disabled");
    app.dispose();
  });

  test("uninstalled providers show errorMessage, keep Configure, and can be disabled and re-enabled", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 700, platform: "linux" });
    await app.waitFor("Not installed");
    await app.waitFor("Claude Code");
    await app.waitFor("CLI binary `claude` not found in PATH");
    expect(app.count("label:Enable Claude Code")).toBe(0);
    expect(app.texts().some((text) => text.includes("not_installed"))).toBe(false);

    // Install dialog works.
    await app.press("label:Install Claude Code");
    await app.waitFor("text:Install Claude Code");
    await app.press("Done");
    await app.waitUntil(() => !app.shows("text:Install Claude Code"));

    // Configure entry (ProviderSheet) stays reachable for uninstalled providers.
    await app.press("label:Configure Claude Code");
    await app.waitFor("label:Refresh diagnostic");
    await app.press("Done");
    await app.waitUntil(() => !app.shows("label:Refresh diagnostic"));

    // Disable from row menu moves it to Available (off switch) so it can be re-enabled.
    await app.press("label:More actions for Claude Code");
    await app.waitFor("label:Disable Claude Code");
    await app.press("label:Disable Claude Code");
    await app.waitFor("text:last:claude=false");
    await app.waitFor("label:Enable Claude Code");
    await app.press("label:Enable Claude Code");
    await app.waitFor("text:last:claude=true");
    await app.waitFor("label:Install Claude Code");
    app.dispose();
  });

  test("only custom providers offer Remove in the row menu, and removing asks for confirmation", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 600, platform: "linux" });
    await app.waitFor("My ACP");
    expect(app.count("label:More actions for Codex")).toBe(0);
    expect(app.count("label:More actions for My ACP")).toBe(1);
    app.onDialog((dialog) => (dialog.title === "Remove My ACP?" ? "Remove" : null));
    await app.press("label:More actions for My ACP");
    await app.waitFor("text:Remove");
    await app.press("text:Remove");
    await app.waitFor("text:last:remove:my-acp");
    await app.waitUntil(() => !app.texts().includes("My ACP"));
    expect(app.dialogs().at(-1)?.title).toBe("Remove My ACP?");
    app.dispose();
  });

  test("empty state distinguishes offline host from no providers", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 600, platform: "linux" });
    await app.waitFor("Codex");
    await app.press("Set offline");
    await app.waitFor("Connect to this host to see providers");
    await app.press("Set empty");
    await app.waitFor("No providers available on this host.");
    await app.press("Check status");
    await app.waitFor("text:last:reloaded");
    app.dispose();
  });

  test("filters and adds an ACP provider from the catalog", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 900, platform: "linux" });
    await app.waitFor("Add provider");
    await app.type("label:Search providers", "goose");
    await app.waitFor("label:Add goose");
    await app.press("label:Add goose");
    await app.waitFor("text:last:catalog:goose");
    app.dispose();
  });

  test("runs provider diagnostic inside ProviderSheet", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 900, platform: "linux" });
    await app.waitFor("Codex");
    await app.press("label:Configure Codex");
    await app.waitFor("label:Refresh diagnostic");
    await app.press("label:Refresh diagnostic");
    await app.waitUntil(() => app.texts().join("\n").includes("diag ok for codex@s1"));
    app.dispose();
  });

  test("remove confirmation and ProviderSheet stay bound to the host they opened on", async () => {
    const app = await open("providers.fixture.tsx", { width: 800, height: 900, platform: "linux" });
    await app.waitFor("My ACP");

    // ProviderSheet opened on s1 keeps targeting s1 even if serverId changes to s2.
    await app.press("Switch on diagnostic");
    await app.press("label:Configure Codex");
    await app.waitFor("label:Refresh diagnostic");
    await app.press("label:Refresh diagnostic");
    await app.waitFor("text:shown:s2");
    const diagnosed = () => app.texts().join("\n").match(/diag ok for codex@(s\d) #(\d+)/);
    const first = Number((await app.waitUntil(() => diagnosed() !== null), diagnosed())![2]);
    await app.press("label:Refresh diagnostic");
    await app.waitUntil(() => Number(diagnosed()?.[2]) > first);
    expect(diagnosed()![1]).toBe("s1");
    await app.press("Done");
    await app.waitUntil(() => !app.shows("label:Refresh diagnostic"));

    // Switch back to s1 and open Remove there; the Host moves to s2 while it asks.
    await app.press("Switch host");
    await app.press("Switch on confirm");
    app.onDialog(() => "Remove");
    await app.press("label:More actions for My ACP");
    await app.waitFor("text:Remove");
    await app.press("text:Remove");
    await app.waitFor("text:shown:s2");
    await app.waitFor("text:last:remove:my-acp");
    await app.waitFor("text:last-server:s1");
    app.dispose();
  });
});
