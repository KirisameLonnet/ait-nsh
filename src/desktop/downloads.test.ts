import { describe, expect, test } from "nsh/test";

import {
  createFileDownloadPortFromDeps,
  isSafeRelativeFilePath,
  isUnknownOutcomeError,
  MAX_DOWNLOAD_BYTES,
  sanitizeDownloadError,
  sanitizeDownloadFileName,
} from "./downloads";

describe("desktop host file downloads", () => {
  test("sanitizes filenames and rejects path-traversal relative paths", () => {
    expect(sanitizeDownloadFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeDownloadFileName("a\\b\\report:1?.txt")).toBe("report_1_.txt");
    expect(sanitizeDownloadFileName("..")).toBe("download");
    expect(sanitizeDownloadFileName("")).toBe("download");

    expect(isSafeRelativeFilePath("src/index.ts")).toBe(true);
    expect(isSafeRelativeFilePath("../secret")).toBe(false);
    expect(isSafeRelativeFilePath("a/../../b")).toBe(false);
    expect(isSafeRelativeFilePath("/etc/passwd")).toBe(false);
    expect(isSafeRelativeFilePath("C:\\Windows\\win.ini")).toBe(false);
    expect(sanitizeDownloadError(new Error("fail token=abc123"), "abc123")).not.toContain("abc123");
  });

  test("downloads a single file with progress and exact token request fields", async () => {
    const requests: Array<{ serverId: string; cwd: string; path: string }> = [];
    const port = createFileDownloadPortFromDeps({
      async requestDownloadToken(serverId, params) {
        requests.push({ serverId, ...params });
        return { token: "secret-dl-tok", fileName: "../sub/hello.txt", size: 100, error: null };
      },
      async downloadArtifact(_s, _id, _tok, fileName, expectedSize, onProgress) {
        expect(fileName).toBe("hello.txt");
        expect(expectedSize).toBe(100);
        onProgress({ done: 50, total: 100 });
        onProgress({ done: 100, total: 100 });
        return { path: "/downloads/hello.txt", size: 100 };
      },
      cancelArtifact: () => {},
    });

    const result = await port.downloadFile({
      serverId: "s1",
      cwd: "/repo",
      path: "src/hello.txt",
    });
    expect(requests).toEqual([{ serverId: "s1", cwd: "/repo", path: "src/hello.txt" }]);
    expect(result.status).toBe("complete");
    expect(result.fileName).toBe("hello.txt");
    expect(result.savedPath).toBe("/downloads/hello.txt");
    expect(JSON.stringify(port.downloads())).not.toContain("secret-dl-tok");
  });

  test("marks disconnect/timeout as unknown and never retries automatically", async () => {
    let calls = 0;
    const port = createFileDownloadPortFromDeps({
      async requestDownloadToken() {
        calls += 1;
        const err = new Error("Connection lost");
        (err as { code?: string }).code = "core_offline";
        throw err;
      },
      async downloadArtifact() {
        throw new Error("should not reach");
      },
      cancelArtifact: () => {},
    });

    const result = await port.downloadFile({
      serverId: "s1",
      cwd: "/repo",
      path: "hello.txt",
    });
    expect(calls).toBe(1);
    expect(result.status).toBe("unknown");
    expect(result.message).toContain("outcome is unknown");
  });

  test("cancels in-flight download cleanly", async () => {
    const cancelled: string[] = [];
    let rejectDownload: ((error: unknown) => void) | null = null;
    const port = createFileDownloadPortFromDeps({
      async requestDownloadToken() {
        return { token: "tok-cancel", fileName: "big.bin", size: 1000, error: null };
      },
      downloadArtifact(_s, id) {
        return new Promise((_resolve, reject) => {
          rejectDownload = reject;
          cancelled.push(`started:${id}`);
        });
      },
      cancelArtifact(_s, id) {
        cancelled.push(`cancelled:${id}`);
        const err = new Error("Cancelled");
        (err as { code?: string }).code = "core_cancelled";
        rejectDownload?.(err);
      },
    });

    const pending = port.downloadFile({
      serverId: "s1",
      cwd: "/repo",
      path: "big.bin",
      downloadId: "dl-1",
    });
    await Promise.resolve();
    port.cancelDownload("dl-1");
    const result = await pending;
    expect(result.status).toBe("cancelled");
    expect(cancelled).toContain("cancelled:dl-1");
  });
});

describe("download limits", () => {
  test("refuses a file over the core's limit before fetching it", async () => {
    let fetched = 0;
    const port = createFileDownloadPortFromDeps({
      async requestDownloadToken() {
        return { token: "t", fileName: "big.bin", size: MAX_DOWNLOAD_BYTES + 1, error: null };
      },
      async downloadArtifact() {
        fetched += 1;
        return { path: "/d/big.bin", size: 0 };
      },
      cancelArtifact() {},
    });
    const entry = await port.downloadFile({ serverId: "s", cwd: "/repo", path: "big.bin" });
    expect(entry.status).toBe("error");
    expect(entry.message).toContain("16 MB");
    expect(fetched).toBe(0);
  });
});

describe("lost connection", () => {
  test("is an unknown outcome under the core's code", () => {
    expect(isUnknownOutcomeError({ code: "core_connection_lost" })).toBe(true);
    expect(isUnknownOutcomeError({ code: "core_io" })).toBe(false);
  });
});
