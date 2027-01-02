import { describe, expect, open, test } from "nsh/test";

import { createAssistantImagePort, MAX_IMAGE_PREVIEW_BYTES } from "../runtime/assistant-image";
import {
  encodeBytesToBase64,
  localFileSourceToPath,
  MAX_IMAGE_DATA_URI_CHARS,
  resolveAssistantImageSource,
  toImageDataUri,
} from "./assistant-image";

const OPEN = { width: 800, height: 700, platform: "linux" } as const;

describe("assistant image helpers and port", () => {
  test("resolves direct URLs, local paths, and rejects unsafe schemes or traversal", () => {
    expect(resolveAssistantImageSource("https://example.com/a.png")).toEqual({
      kind: "direct",
      uri: "https://example.com/a.png",
    });
    expect(resolveAssistantImageSource("data:image/png;base64,AA==")).toEqual({
      kind: "direct",
      uri: "data:image/png;base64,AA==",
    });
    expect(resolveAssistantImageSource(`data:image/png;base64,${"A".repeat(MAX_IMAGE_DATA_URI_CHARS)}`)).toBeNull();
    expect(resolveAssistantImageSource("javascript:alert(1)")).toBeNull();
    expect(resolveAssistantImageSource("data:text/html,<script>")).toBeNull();
    expect(resolveAssistantImageSource("../secret.png", "/repo")).toBeNull();
    expect(localFileSourceToPath("file:///repo/img%201.png")).toBe("/repo/img 1.png");
    expect(resolveAssistantImageSource("~/Pictures/shot.png")).toEqual({
      kind: "file_rpc",
      cwd: "~",
      path: "~/Pictures/shot.png",
    });
    expect(resolveAssistantImageSource("./docs/a.png", "/repo")).toEqual({
      kind: "file_rpc",
      cwd: "/repo",
      path: "docs/a.png",
    });
    expect(resolveAssistantImageSource("/repo/docs/a.png", "/repo")).toEqual({
      kind: "file_rpc",
      cwd: "/repo",
      path: "docs/a.png",
    });
  });

  test("encodes bytes to base64 data URI", () => {
    const bytes = new Uint8Array([72, 101, 108, 108, 111]);
    expect(encodeBytesToBase64(bytes)).toBe("SGVsbG8=");
    expect(toImageDataUri(bytes, "image/png")).toBe("data:image/png;base64,SGVsbG8=");
  });

  test("port sends binary readFile request with maxBytes and rejects non-images and oversized files", async () => {
    const seen: unknown[] = [];
    const port = createAssistantImagePort({
      host: () => ({
        readFile: async (params: unknown) => {
          seen.push(params);
          if ((params as { path: string }).path === "huge.png") {
            return {
              bytes: new Uint8Array([1, 2, 3]),
              mime: "image/png",
              modifiedAt: "2026-01-01T00:00:00Z",
              size: MAX_IMAGE_PREVIEW_BYTES + 1,
            };
          }
          return {
            bytes: new Uint8Array([1, 2, 3]),
            mime: "text/plain",
            modifiedAt: "2026-01-01T00:00:00Z",
            size: 3,
          };
        },
      }),
    } as never);

    await expect(port.readImage("s1", "/repo", "notes.txt")).rejects.toThrow("not an image");
    await expect(port.readImage("s1", "/repo", "huge.png")).rejects.toThrow("too large");
    expect(seen[0]).toEqual({
      cwd: "/repo",
      path: "notes.txt",
      mode: "file",
      acceptBinary: true,
      maxBytes: MAX_IMAGE_PREVIEW_BYTES,
    });
  });
});

describe("AssistantReplyImage", () => {
  test("renders direct, cached, and rpc images, shows sync/async errors, and retries flaky load", async () => {
    const app = await open("./assistant-image.fixture.tsx", OPEN);
    await app.waitFor("label:Zoom OK chart");
    await app.waitFor("label:Zoom Direct chart");
    await app.waitFor("Image file not found");
    await app.waitFor("Temporary read failure");
    await app.waitFor("Image unavailable");
    await app.waitFor("Host unavailable to load local image");
    expect(app.texts().join("\n")).toContain("s1|/repo|assets/ok.png");

    await app.press("Mount cached");
    await app.waitFor("label:Zoom Cached OK chart");
    // Cache hit must not trigger a second readImage RPC for assets/ok.png.
    const callsText = app.texts().find((t) => t.startsWith("calls:")) ?? "";
    expect(callsText.split("s1|/repo|assets/ok.png").length - 1).toBe(1);

    await app.press("Retry >> nth=1");
    await app.waitFor("label:Zoom Flaky chart");
    app.dispose();
  });
});
