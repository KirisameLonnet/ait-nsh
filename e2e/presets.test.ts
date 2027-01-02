// Run by `node scripts/e2e.mjs presets`: against a real temporary `aitd` + offline fake Claude
// peer, creates a preset via "Save as preset…", selects it, sends turn 1, edits the preset on the
// daemon, confirms the live session reflects the updated model, and sends turn 2 so the edited
// preset takes effect on the next turn.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-presets.generated";

describe("model presets end-to-end against a real daemon", () => {
  test("create preset -> select -> send turn 1 -> edit preset -> next turn uses updated preset", async () => {
    const { port, token } = env as { port: number; token: string };
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", { width: 1360, height: 860, platform: "linux" });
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
    const idle = () => app.waitUntil(() => !app.shows("label:Stop turn"), slow);
    const ready = (button: string) =>
      app.waitUntil(() => app.shows(button) && app.enabled(button), slow);
    const send = async (text: string) => {
      await app.type("label:Message", text);
      await ready("label:Send");
      await app.press("label:Send");
    };

    try {
      await step("connect to real daemon and open new agent draft", async () => {
        await app.waitFor("Welcome to Ait", slow);
        await app.press("Direct connection");
        await app.clear("id:add-host-port");
        await app.type("id:add-host-port", String(port));
        await app.type("id:add-host-password", token);
        await app.press("Probe & Connect");
        await app.waitFor("Seeded space", slow);
        await app.press("Seeded space");
        await app.press("New agent");
        await app.waitFor("label:Message", slow);
        // Wait for provider discovery (fake Claude reports Sonnet with low/high thinking).
        await app.waitFor("label:Sonnet high", slow);
        await app.waitFor("label:Mode: Auto mode", slow);
        await app.press("label:Mode: Auto mode");
        await app.press("text:Always Ask");
        await app.waitFor("label:Mode: Always Ask", slow);
      });

      await step("save current model as preset 'Focus'", async () => {
        await app.press("label:Sonnet high");
        await app.waitFor("id:model-selector-save-preset", slow);
        await app.press("id:model-selector-save-preset");
        await app.waitFor("id:save-preset-name", slow);
        await app.type("id:save-preset-name", "Focus");
        await app.press("id:save-preset-submit");
        await app.waitUntil(() => !app.shows("id:save-preset-name"), slow);
      });

      await step("select preset 'Focus' in draft and send turn 1", async () => {
        await app.press("label:Sonnet high");
        await app.waitFor("id:provider-model-preset-claude-Focus", slow);
        await app.press("id:provider-model-preset-claude-Focus");
        await app.waitFor("label:Focus (Sonnet · high)", slow);

        await send("preset turn one");
        await see("Claude: preset turn one");
        await idle();

        // Live agent keeps preset identity selected via `agent.model_preset.context.request`.
        await app.waitFor("label:Focus (Sonnet · high)", slow);
        ask("verify-turn-1");
      });

      await step("edit preset 'Focus' -> live session reflects new model & turn 2 applies it", async () => {
        ask("edit-preset");
        await app.waitFor("Preset edited", slow);
        // Re-open selector to refresh preset context and observe the edited preset ("Default").
        await app.press("label:Focus (Sonnet · high)");
        await app.waitFor("label:Focus (Default)", slow);
        await app.keyboard.press("escape");
        expect(app.shows("label:Focus (Default)")).toBe(true);

        await send("preset turn two");
        await see("Claude: preset turn two");
        await idle();
      });
    } finally {
      app.dispose();
    }
  }, 300_000);
});
