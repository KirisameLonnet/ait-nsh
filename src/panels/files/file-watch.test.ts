import { describe, expect, test } from "nsh/test";

import { createFileWatchPort } from "../../runtime/file-watch";

describe("file watch port", () => {
  test("subscribes to fs.file.subscribe.request and notifies on updates and deletions", () => {
    const calls: { method: string; params: unknown }[] = [];
    let emit: ((event: unknown) => void) | undefined;
    let stopped = false;

    const port = createFileWatchPort({
      host: () => ({
        subscribe: (method: string, params: unknown, listener: (event: unknown) => void) => {
          calls.push({ method, params });
          emit = listener;
          return () => {
            stopped = true;
          };
        },
      }),
    } as never);

    let changes = 0;
    let deletes = 0;
    const stop = port.watchFile(
      "s1",
      "/repo",
      "src/app.ts",
      () => {
        changes += 1;
      },
      () => {
        deletes += 1;
      },
    );

    expect(calls[0]).toEqual({
      method: "fs.file.subscribe.request",
      params: { cwd: "/repo", path: "src/app.ts" },
    });

    // First snapshot is initial state (no reload needed).
    emit?.({ type: "snapshot", result: { initial: { status: "ready" } } });
    expect(changes).toBe(0);
    expect(deletes).toBe(0);

    // File updated externally.
    emit?.({ type: "update", params: { version: { status: "ready" } } });
    expect(changes).toBe(1);

    // File deleted externally.
    emit?.({ type: "update", params: { version: { status: "missing" } } });
    expect(deletes).toBe(1);

    // Reconnect snapshot triggers reload.
    emit?.({ type: "snapshot", result: { initial: { status: "ready" } } });
    expect(changes).toBe(2);

    stop();
    expect(stopped).toBe(true);
  });
});
