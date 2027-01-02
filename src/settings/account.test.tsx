import { describe, expect, open, test } from "nsh/test";

import type { AccountPort } from "./account";
import { formatDeviceFingerprint, normalizeDeviceRows } from "./AccountDevices";
import { startSync, stopSync, syncBuiltIn } from "./host-sync";

const fixture = () => open("account.fixture.tsx", { width: 900, height: 1600, platform: "linux" });

describe("account screens", () => {
  test("cancel, refusal, sign-in, devices, deletion and sign-out", async () => {
    const app = await fixture();
    const shows = (text: string) => app.texts().join("\n").includes(text);
    await app.waitUntil(() => shows("No system keyring is available."));

    await app.press("Sign in / Register");
    await app.waitFor("Waiting for browser sign-in…");
    expect(app.openedUrls()).toEqual(["http://127.0.0.1:1/authorize"]);
    await app.waitFor("Cancel");
    await app.press("label:Cancel sign-in");
    await app.waitFor("Sign in / Register");

    await app.press("Sign in / Register");
    await app.press("browser refuses");
    await app.waitUntil(() => shows("temporarily unavailable"));

    await app.press("Sign in / Register");
    await app.press("browser returns");
    await app.waitFor("Ada");
    await app.waitFor("Account information");
    await app.waitFor("ada@example.invalid");
    await app.waitFor("Active");
    await app.waitFor("No end date");
    await app.waitFor("Unified login portal");
    await app.press("label:Open unified login portal in browser");
    expect(app.openedUrls()).toContain("https://ait-login.authing.cn/u");
    await app.waitFor("This device");
    await app.waitFor("Other devices");
    await app.waitUntil(() => shows("Fingerprint 1234·5678·abcd"));
    await app.press("label:Copy device ID · This computer");
    await app.waitFor("Copied");
    await app.waitFor("Old phone");
    await app.press("label:Revoke Old phone");
    expect(shows("remove b")).toBe(false);
    await app.press("label:Confirm revoking Old phone");
    await app.waitUntil(() => shows("remove b") && !shows("Old phone"));

    app.onDialog(() => "Delete account");
    await app.press("Delete account");
    await app.waitUntil(() => shows("Finish deleting your account in the browser."));
    expect(app.openedUrls()).toContain("http://127.0.0.1:1/api/v1/auth/delete/authorize");
    expect(shows("logout")).toBe(false);

    await app.press("Sign out");
    await app.waitUntil(() => shows("logout") && shows("Sign in to see your account's devices."));
  });

  test("Sign out sits by the account name and Delete account alone at the bottom", async () => {
    for (const width of [390, 900]) {
      const app = await open("account.fixture.tsx", { width, height: 1600, platform: "linux" });
      await app.press("Sign in / Register");
      await app.press("browser returns");
      await app.waitFor("Delete account");
      const at = (text: string) => app.layout(`text:${text}`)!;
      expect(Math.abs(at("Sign out").y - at("Ada").y) < 20).toBe(true);
      expect(at("Delete account").y - at("Sign out").y > 100).toBe(true);
      expect(at("Delete account").y > at("Unified login portal").y).toBe(true);
      // Nothing happens without the second step.
      app.onDialog(() => "Cancel");
      await app.press("Delete account");
      await app.waitUntil(() => app.dialogs().length === 1);
      expect(app.openedUrls()).not.toContain("http://127.0.0.1:1/api/v1/auth/delete/authorize");
      app.dispose();
    }
  });

  test("the microphone test shows the level and releases; a refusal opens nothing", async () => {
    const app = await fixture();
    const shows = (text: string) => app.texts().join("\n").includes(text);
    await app.waitFor("Not requested");
    await app.press("Test");
    await app.waitFor("Level 50%");
    await app.press("Stop");
    await app.waitUntil(() => shows("microphone released"));

    await app.press("deny microphone");
    await app.press("Test");
    await app.waitFor("Microphone access was denied.");
    expect(app.texts().join("\n").split("microphone open").length).toBe(2);
  });

  test("devices tolerates missing fingerprint, nodeId, platform, and non-function nodes port", async () => {
    expect(formatDeviceFingerprint({ nodeId: "12345678-abcd-ef00-1111" })).toBe("1234·5678·abcd");
    expect(formatDeviceFingerprint({ nodeId: "", fingerprint: "  abcd1234  " })).toBe("abcd·1234");
    expect(formatDeviceFingerprint({ nodeId: undefined as unknown as string })).toBe(null);
    expect(formatDeviceFingerprint(null)).toBe(null);

    expect(normalizeDeviceRows(null)).toEqual([]);
    expect(normalizeDeviceRows([null, { current: true }])).toEqual([
      { nodeId: "", name: "", platform: "", online: false, current: true, fingerprint: null },
    ]);

    const app = await fixture();
    try {
      const shows = (text: string) => app.texts().join("\n").includes(text);
      await app.press("malformed devices");
      await app.press("Sign in / Register");
      await app.press("browser returns");
      await app.waitFor("Unnamed device");
      await app.waitFor("Mystery");
      await app.waitFor("No platform");
      expect(shows("Desktop · unknown · Unverified")).toBe(true);
      expect(app.enabled("label:Revoke Mystery")).toBe(false);
      expect(shows("TypeError")).toBe(false);

      await app.press("partial account");
      await app.waitFor("No devices.");
      expect(shows("TypeError")).toBe(false);
    } finally {
      app.dispose();
    }

    const noRemoveApp = await fixture();
    try {
      const shows = (text: string) => noRemoveApp.texts().join("\n").includes(text);
      await noRemoveApp.press("no-remove account");
      await noRemoveApp.waitFor("Spare tablet");
      await noRemoveApp.press("label:Revoke Spare tablet");
      await noRemoveApp.press("label:Confirm revoking Spare tablet");
      await noRemoveApp.waitFor("Revoking devices is unavailable.");
      expect(shows("TypeError")).toBe(false);
    } finally {
      noRemoveApp.dispose();
    }
  });
});

describe("the state of the sync", () => {
  test("a short drop stays quiet, a lasting one is said once, and a stop shows at once", async () => {
    const app = await open("host-sync.fixture.tsx", { width: 700, height: 400, platform: "linux", clock: {} });
    const shows = (text: string) => app.texts().includes(text);
    await app.waitFor("text:Online");

    // The daemon reconnects, then the Host itself: both come back in time.
    await app.press("relay drops");
    await app.wait(10_000); // virtual time
    expect(shows("Online")).toBe(true);
    expect(shows("relay lost")).toBe(false);
    await app.press("relay returns");
    await app.wait(6_000); // virtual time
    await app.press("host drops");
    await app.wait(10_000); // virtual time
    expect(shows("Online")).toBe(true);
    await app.press("host returns");
    await app.wait(20_000); // virtual time
    expect(shows("Online")).toBe(true);

    await app.press("relay drops");
    await app.wait(25_000); // virtual time
    expect(shows("Not connected. Retrying…")).toBe(true);
    expect(shows("relay lost")).toBe(true);
    await app.press("relay returns");
    await app.wait(6_000); // virtual time
    expect(shows("Online")).toBe(true);

    await app.press("host drops");
    await app.wait(16_000); // virtual time
    expect(shows("Host disconnected")).toBe(true);
    await app.press("host returns");
    await app.waitFor("text:Online");

    await app.press("Stop syncing");
    await app.waitFor("Sync computer");
  });
});

test("a sync state that can no longer be read stops saying Online", async () => {
  const app = await open("host-sync.fixture.tsx", { width: 700, height: 400, platform: "linux", clock: {} });
  await app.waitFor("text:Online");
  await app.press("reads fail");
  await app.wait(10_000); // virtual time
  expect(app.shows("text:Online")).toBe(true);
  await app.wait(15_000); // virtual time
  expect(app.shows("text:Unknown")).toBe(true);
  expect(app.shows("text:status unavailable")).toBe(true);
});

describe("Online Service sync of a host", () => {
  const publication = (phase: string) => ({
    serverId: "srv",
    instanceId: "i",
    platform: "linux",
    management: { autonomous: true, phase },
    hub: { status: { online: false, connecting: false, error: null } },
  });
  const account = (centerUrl: string, log: string[]) =>
    ({
      view: () => ({ phase: "online", userName: "Ada", centerUrl }),
      request: async (method: string, path: string) => {
        log.push(`${method} ${path}`);
        return path.endsWith("authorize")
          ? { device_code: "a".repeat(64), user_code: "abcd-abcd-abcd", expires_in: 600, interval: 5 }
          : {};
      },
    }) as unknown as AccountPort;
  const host = (phase: () => string, log: string[]) => async (_: string, method: string, params: Record<string, unknown>) => {
    log.push(method);
    if (method === "publication.authorize.request") {
      log.push(String((params.authorization as { kind: string }).kind), String(params.mode));
    }
    return publication(phase());
  };

  test("authorizes through the official center and hands the code to the daemon", async () => {
    const log: string[] = [];
    await startSync(account("https://aitapp.cn/api", log), host(() => "unauthorized", log), "srv", "Box");
    expect(log).toEqual([
      "publication.status.request",
      "POST /v1/auth/device/authorize",
      "POST /v1/auth/device/approve",
      "publication.authorize.request",
      "device_code",
      "explicit",
    ]);
  });

  test("refuses another center, and a manual stop is not undone by default publication", async () => {
    const log: string[] = [];
    let refused = "";
    try {
      await startSync(account("http://127.0.0.1:1/api", log), host(() => "unauthorized", log), "srv", "Box");
    } catch (error) {
      refused = String(error);
    }
    expect(refused).toContain("official account service");

    log.length = 0;
    await stopSync(host(() => "connected", log), "srv");
    expect(log).toEqual(["publication.status.request", "publication.stop.request"]);
    log.length = 0;
    await syncBuiltIn(account("https://aitapp.cn/api", log), host(() => "unauthorized", log), "srv", "Box");
    expect(log).toEqual([]);
  });
});
