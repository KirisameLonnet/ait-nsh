import { describe, expect, open, test } from "nsh/test";

import { createImportSessionPreviewPort, toPreviewEntry } from "../runtime/import-preview";

const OPEN = { width: 800, height: 700, platform: "linux" } as const;

describe("import session preview port", () => {
  test("checks feature flag and sends provider.sessions.preview.get.request", async () => {
    const calls: { serverId: string; method: string; params: unknown }[] = [];
    const core = {
      hosts: () => [
        { serverId: "s1", status: "online", features: ["importSessionPreview"] },
        { serverId: "s2", status: "online", features: [] },
      ],
      host: (serverId: string) => ({
        request: async (method: string, params: unknown) => {
          calls.push({ serverId, method, params });
          return {
            providerId: "claude-code",
            providerHandleId: "h1",
            cwd: "/repo",
            title: "Session 1",
            lastActivityAt: "2026-01-01T00:00:00Z",
            active: false,
            entries: [
              { key: "k1", timestamp: "2026-01-01T00:00:00Z", item: { type: "user_message", text: "Hi" } },
              { key: "k2", timestamp: "2026-01-01T00:00:01Z", item: { type: "assistant_message", text: "Hello" } },
            ],
            olderCursor: "c1",
            hasOlder: true,
          };
        },
      }),
    };

    const port = createImportSessionPreviewPort(core as never);
    expect(port.canPreview("s1")).toBe(true);
    expect(port.canPreview("s2")).toBe(false);

    const res = await port.loadPreview({
      serverId: "s1",
      providerId: "claude-code",
      providerHandleId: "h1",
      cwd: "/repo",
      limit: 15,
    });
    expect(calls[0]).toEqual({
      serverId: "s1",
      method: "provider.sessions.preview.get.request",
      params: { providerId: "claude-code", providerHandleId: "h1", cwd: "/repo", limit: 15 },
    });
    expect(res.entries).toHaveLength(2);
    expect(res.hasOlder).toBe(true);
    expect(res.olderCursor).toBe("c1");
    expect(toPreviewEntry({ key: "c", timestamp: "", item: { type: "compaction" } })).toEqual({
      key: "c",
      kind: "compacted",
      timestamp: "",
    });
  });
});

describe("ImportSessionPreview view", () => {
  test("loads messages, paginates older history, handles unsupported and confirm import", async () => {
    const app = await open("./import-preview.fixture.tsx", OPEN);
    await app.waitFor("Fix lexer bug");
    expect(app.texts()).toContain("Found the issue in token.ts");
    expect(app.texts()).toContain(
      "This session has an unfinished turn. Preview is read-only and does not resume it.",
    );

    await app.press("Load older messages");
    await app.waitFor("Earlier prompt");

    await app.press("Import");
    await app.waitUntil(() => app.texts().join("\n").includes("import"));

    await app.press("toggle-supported");
    await app.waitFor("This host does not support read-only session previews.");
    app.dispose();
  });
});
