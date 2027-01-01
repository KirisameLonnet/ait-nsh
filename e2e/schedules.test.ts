// Run by `node scripts/e2e.mjs schedules`: a real daemon whose Claude Code is the offline peer.
// Exercises creating a one-time schedule -> run now -> run history & open conversation ->
// pause/resume (on an active interval schedule, since the daemon marks a finished `once`
// schedule as completed) -> delete.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-schedules.generated";

const OPEN = { width: 1360, height: 1000, platform: "linux" } as const;

describe("schedules against a real daemon", () => {
  test("creates a once schedule, runs it, inspects history and opens session, pauses/resumes, deletes", async () => {
    const { port, token } = env as { port: number; token: string };
    const app = await open("../App.tsx", OPEN);
    const slow = { timeout: 30_000 };
    const step = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
        console.log(`step ok: ${name}`);
      } catch (error) {
        console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
        throw error;
      }
    };
    const shown = () => app.texts().join("\n");
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);

    await step("add host and open Schedules", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      // Open Schedules through the compact More menu (DesktopShell has no direct Schedules button).
      await app.setViewport(480, 1200);
      await app.waitFor("label:More", slow);
      await app.press("label:More");
      await app.waitFor("text:Schedules", slow);
      await app.press("text:Schedules");
      await app.waitFor("New schedule >> nth=0", slow);
    });

    await step("create a one-time schedule", async () => {
      await app.press("New schedule >> nth=0");
      await app.waitFor("label:Schedule name", slow);
      await app.type("label:Schedule name", "Once E2E");
      await app.type("label:Schedule prompt", "hello schedule");
      await app.press("Once");
      await app.clear("label:Trigger time");
      await app.type("label:Trigger time", "2030-06-01 09:00");
      await app.press("Create Schedule");
      await see("Once E2E");
    });

    await step("run now and verify history + open conversation", async () => {
      await app.press("Run now");
      await app.press("History");
      await see("Run history");
      // Wait for the fake Claude peer run to succeed and record its output.
      await see("Succeeded");
      await app.press("Details");
      await see("Claude: hello schedule");
      await see("Open agent");
      await app.press("Open agent");
      await see("hello schedule");
    });

    await step("create interval schedule, pause, resume, delete", async () => {
      await app.waitFor("label:More", slow);
      await app.press("label:More");
      await app.waitFor("text:Schedules", slow);
      await app.press("text:Schedules");
      await app.waitFor("← Back to schedules", slow);
      await app.press("← Back to schedules");
      await app.waitFor("New schedule >> nth=0", slow);

      await app.press("New schedule >> nth=0");
      await app.waitFor("label:Schedule name", slow);
      await app.type("label:Schedule name", "Loop E2E");
      await app.type("label:Schedule prompt", "loop check");
      await app.type("label:First trigger", "2030-06-02 09:00");
      await app.press("Create Schedule");
      await see("Loop E2E");

      await app.press("Pause");
      await see("Paused (1)");
      await app.press("Resume");
      await see("Upcoming (1)");
    });

    await step("delete the interval schedule", async () => {
      app.onDialog((dialog) => (dialog.title === "Delete schedule?" ? "Delete" : null));
      await app.press("Delete");
      await app.waitUntil(() => !shown().includes("Loop E2E"), slow);
      expect(app.dialogs().at(-1)?.title).toBe("Delete schedule?");
    });

    await step("delete the completed once schedule", async () => {
      await app.press("Ended (1)");
      await see("Once E2E");
      const before = app.dialogs().length;
      await app.press("Delete");
      await app.waitUntil(() => !shown().includes("Once E2E"), slow);
      expect(app.dialogs().length).toBe(before + 1);
      expect(shown()).toContain("No ended schedules");
    });

    app.dispose();
  }, 300_000);
});
