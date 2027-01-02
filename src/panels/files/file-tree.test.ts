import { describe, expect, open, test } from "nsh/test";

import { formatPanelError, isConnectionError } from "./path";

describe("panel disconnect error formatting", () => {
  test("humanizes raw daemon/Hub connection errors and preserves technical detail", () => {
    const raw = new Error("Daemon connection closed (1006): Hub session closed (1006).");
    expect(isConnectionError(raw)).toBe(true);
    expect(formatPanelError(raw)).toEqual({
      summary: "Reconnecting…",
      detail: "Daemon connection closed (1006): Hub session closed (1006).",
      isConnectionIssue: true,
    });

    const coded = Object.assign(new Error("transport reset"), { code: "core_connection_lost" });
    expect(formatPanelError(coded).summary).toBe("Reconnecting…");
    expect(formatPanelError(coded).detail).toBe("transport reset");

    const regular = new Error("Permission denied");
    expect(isConnectionError(regular)).toBe(false);
    expect(formatPanelError(regular)).toEqual({
      summary: "Permission denied",
      isConnectionIssue: false,
    });
  });
});

test("rows stop at the header, and the first one is not under it", async () => {
  const app = await open("../../../scripts/shots/showcase.fixture.tsx", {
    width: 420,
    height: 300,
    storage: { "shots.scene": "files" },
  });
  await app.waitFor("id:scene-files");
  await app.waitFor("text:nsh.json");
  const refresh = app.layout("label:Refresh")!;
  const list = app.layout("id:file-tree-list")!;
  const first = app.layout("text:docs")!;
  expect(refresh.y + refresh.height <= list.y).toBe(true);
  expect(first.y >= list.y + 8).toBe(true);
  app.dispose();
});

test("disconnect shows Reconnecting without covering the first row and clears on reconnect", async () => {
  const app = await open("./file-tree.fixture.tsx", { width: 320, height: 360, platform: "linux" });
  await app.waitFor("text:apps");
  await app.waitFor("text:nsh.json");

  await app.press("id:trigger-disconnect");
  await app.press("label:Refresh");
  await app.waitFor("id:file-tree-notice");

  const texts = app.texts();
  expect(texts).toContain("Reconnecting…");
  expect(texts.join("\n")).not.toContain("Daemon connection closed");
  expect(texts).toContain("apps");
  expect(texts).toContain("nsh.json");

  const notice = app.layout("id:file-tree-notice")!;
  const list = app.layout("id:file-tree-list")!;
  const first = app.layout("text:apps")!;
  expect(notice.y + notice.height <= list.y).toBe(true);
  expect(first.y >= notice.y + notice.height).toBe(true);

  await app.press("id:trigger-reconnect");
  await app.waitFor("id:file-tree-notice", { state: "gone" });
  expect(app.texts()).toContain("apps");
  app.dispose();
});
