// Run by `node scripts/e2e.mjs account`, which starts a daemon and a local account center.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-account.generated";

describe("the account against a local center", () => {
  test(
    "cancel, failure, sign-in, devices, a host over the center, refresh and sign-out",
    async () => {
      const { center } = env as { center: string };
      const ask = (request: string) => console.log(`@@${request}`);
      const app = await open("../App.tsx", { width: 1360, height: 900, platform: "linux" });
      const slow = { timeout: 30_000 };
      const shows = (text: string) => app.texts().join("\n").includes(text);
      const step = async (name: string, run: () => Promise<void>) => {
        try {
          await run();
          console.log(`step ok: ${name}`);
        } catch (error) {
          console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
          throw error;
        }
      };
      const authorizations = () => app.openedUrls().filter((url) => url.includes("/v1/auth/authorize"));
      const signIn = async () => {
        const before = authorizations().length;
        await app.press("Sign in / Register");
        await app.waitUntil(() => authorizations().length > before, slow);
        await app.waitFor("Waiting for browser sign-in…", slow);
        return authorizations()[before]!;
      };

      // Signed in, the settings are an item of the account's menu.
      const openSettings = async () => {
        await app.press("text:Ada E2E >> nth=0");
        await app.waitFor("text:Settings", slow);
        await app.press("text:Settings");
      };

      await step("open the account sign-in", async () => {
        await app.waitFor("Welcome to Ait", slow);
        await app.press("Direct connection");
        await app.press("text:Online Service >> nth=0");
        await app.waitFor("Sign in / Register", slow);
        // The suite has no session bus, so no key store.
        await app.waitUntil(() => shows("No system keyring is available."), slow);
      });
      await step("choose the local center", async () => {
        await app.press("label:Service entry");
        await app.waitFor("Custom URL", slow);
        await app.press("Custom URL");
        await app.type("id:account-center", center);
        await app.press("Save");
      });
      await step("cancel a sign-in", async () => {
        await signIn();
        await app.press("Cancel sign-in");
        await app.waitFor("Sign in / Register", slow);
        expect(shows("Waiting for browser sign-in")).toBe(false);
      });
      await step("a refused sign-in says why", async () => {
        const url = await signIn();
        ask(`browser ${url}&fail=1`);
        await app.waitUntil(() => shows("temporarily unavailable"), slow);
      });
      await step("sign in through the browser", async () => {
        const url = await signIn();
        ask(`browser ${url}`);
      });
      await step("the account's computer is a host and connects", async () => {
        // The dialog closes by itself and the shell replaces the welcome screen.
        await app.waitFor("Seeded space", slow);
        ask("connected");
      });
      await step("the account in Online Service", async () => {
        await app.press("Seeded space");
        await openSettings();
        await app.waitFor("Online Service", slow);
        await app.press("Online Service");
        await app.waitFor("Ada E2E", slow);
        await app.waitFor("Online", slow);
        await app.waitUntil(() => shows("Login name: ada@example.invalid"), slow);
      });
      await step("the host says whether it publishes itself", async () => {
        await app.press("Connections");
        await app.waitFor("Online Service sync", slow);
        // The real daemon answered: the row no longer checks.
        await app.waitUntil(() => !shows("Checking…"), slow);
      });
      await step("devices: list and remove", async () => {
        await app.waitFor("Devices", slow);
        await app.press("Devices");
        await app.waitFor("Old phone", slow);
        await app.press("Refresh devices");
        await app.press("label:Remove Old phone");
        await app.press("label:Confirm removing Old phone");
        await app.waitUntil(() => !shows("Old phone"), slow);
      });
      await step("the refreshed token keeps the host connected", async () => {
        ask("refreshed");
        await app.press("label:Back");
        await app.waitFor("After refresh", slow);
      });
      await step("sign out", async () => {
        await openSettings();
        await app.waitFor("Online Service", slow);
        await app.press("Online Service");
        await app.press("Sign out");
        // The account's host leaves with it, and the welcome screen comes back.
        await app.waitFor("Welcome to Ait", slow);
        ask("signed-out");
        await app.press("Direct connection");
        await app.press("text:Online Service >> nth=0");
        await app.waitFor("Sign in / Register", slow);
        expect(shows("Ada E2E")).toBe(false);
      });
    },
    300_000,
  );
});
