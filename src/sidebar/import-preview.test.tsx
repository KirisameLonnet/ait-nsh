import { describe, expect, open, test } from "nsh/test";

import { createImportSessionPreviewPort, toPreviewEntry } from "../runtime/import-preview";

const OPEN = { width: 800, height: 700, platform: "linux" } as const;

describe("import session preview port", () => {
  test("checks feature flag, sends preview request, and decodes reasoning & todo items", async () => {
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
              { key: "k2", timestamp: "2026-01-01T00:00:01Z", item: { type: "reasoning", text: "Thinking" } },
              {
                key: "k3",
                timestamp: "2026-01-01T00:00:02Z",
                item: { type: "todo", items: [{ id: "1", text: "Ship", completed: true }] },
              },
              { key: "k4", timestamp: "2026-01-01T00:00:03Z", item: { type: "assistant_message", text: "Hello" } },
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
    expect(res.entries).toHaveLength(4);
    expect(res.entries[1]).toEqual({
      key: "k2",
      kind: "reasoning",
      text: "Thinking",
      timestamp: "2026-01-01T00:00:01Z",
    });
    expect(res.entries[2]).toEqual({
      key: "k3",
      kind: "todo",
      items: [{ id: "1", text: "Ship", completed: true }],
      timestamp: "2026-01-01T00:00:02Z",
    });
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
  test("renders read-only preview with reasoning, todo, older pagination, single Back, and no Import button", async () => {
    const app = await open("./import-preview.fixture.tsx", OPEN);
    await app.waitFor("Fix lexer bug");
    const texts = app.texts();
    expect(texts).toContain("Checking token boundary handling");
    expect(texts).toContain("• Inspect lexer state");
    expect(texts).toContain("◦ Add regression test");
    expect(texts).toContain(
      "This session has an unfinished turn. Preview is read-only and does not resume it.",
    );
    // Strictly read-only: no Import button, only one Back button.
    expect(texts).not.toContain("Import");
    expect(texts.filter((t) => t === "Back")).toHaveLength(1);

    await app.press("Load older messages");
    await app.waitFor("Earlier prompt");

    await app.press("Back");
    await app.waitUntil(() => app.texts().join("\n").includes("back"));

    await app.press("toggle-supported");
    await app.waitFor("This host does not support read-only session previews.");
    app.dispose();
  });
});
