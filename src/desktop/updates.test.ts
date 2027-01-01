import { describe, expect, test } from "nsh/test";

import { checkDesktopUpdate, hasConfiguredUpdater } from "./updates";

describe("desktop updates", () => {
  test("reports unconfigured when nsh.json declares no updater source", async () => {
    expect(hasConfiguredUpdater(() => ({ version: null }))).toBe(false);
    expect(hasConfiguredUpdater(() => ({ version: "0.1.0" }))).toBe(true);

    let called = false;
    const res = await checkDesktopUpdate("stable", {
      shellInfo: () => ({ version: null, build: null }),
      checkForUpdate: async () => {
        called = true;
        return null;
      },
    });
    expect(called).toBe(false);
    expect(res.status).toBe("unconfigured");
    expect(res.message).toContain("No update source");
  });

  test("distinguishes dev, available, up-to-date, and error when configured", async () => {
    const dev = await checkDesktopUpdate("stable", {
      development: true,
      shellInfo: () => ({ version: "0.1.0" }),
    });
    expect(dev.status).toBe("unavailable");

    const upToDate = await checkDesktopUpdate("stable", {
      shellInfo: () => ({ version: "0.1.0" }),
      checkForUpdate: async () => null,
    });
    expect(upToDate.status).toBe("up-to-date");

    const avail = await checkDesktopUpdate("beta", {
      shellInfo: () => ({ version: "0.1.0" }),
      checkForUpdate: async () => ({
        version: "0.2.0",
        url: "https://example.invalid/ait.tar.gz",
        canInstall: false,
        shell: false,
      }),
    });
    expect(avail.status).toBe("available");
    expect(avail.message).toContain("manual download");

    const err = await checkDesktopUpdate("stable", {
      shellInfo: () => ({ version: "0.1.0" }),
      checkForUpdate: async () => {
        throw new Error("bad signature");
      },
    });
    expect(err.status).toBe("error");
  });
});
