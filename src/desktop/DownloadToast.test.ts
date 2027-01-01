import { describe, expect, test } from "nsh/test";

import { downloadStatusText, formatEta, formatSpeed } from "./DownloadToast";

const entry = { id: "d", serverId: "s", fileName: "a.txt", startedAt: 0 };

describe("download toast", () => {
  test("shows progress, speed and time left as upstream", () => {
    expect(formatSpeed(1536)).toBe("1.5 KB/s");
    expect(formatEta(75)).toBe("1m 15s");
    expect(downloadStatusText({ ...entry, status: "downloading" })).toBe("Starting...");
    expect(
      downloadStatusText({
        ...entry,
        status: "downloading",
        progress: { bytesWritten: 1, totalBytes: 2, percent: 0.5, speed: 10, eta: 0.5 },
      }),
    ).toBe("50% · 10 B/s · < 1s");
    expect(downloadStatusText({ ...entry, status: "unknown", message: "Check first." })).toBe(
      "Check first.",
    );
  });
});
