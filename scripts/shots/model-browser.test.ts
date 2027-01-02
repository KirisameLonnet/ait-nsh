// Captures dark & light verification screenshots of the redesigned ModelBrowser / ModelSelector.
// Run as `SHOTS_TEST=scripts/shots/model-browser.test.ts node scripts/shots.mjs`.

import { describe, open, test } from "nsh/test";

const FIXTURE = "../../src/composer/model-browser.fixture.tsx";
const OUT_DIR = "/home/KirisameLonnet/Developers/ait-nsh/worktrees/notes/shots/0102/model-browser";
const DESKTOP = { width: 900, height: 680 };
const MOBILE = { width: 390, height: 820 };
const SCHEMES = ["dark", "light"] as const;

async function snap(
  name: string,
  size: { width: number; height: number },
  storage: Record<string, string>,
  prepare: (app: Awaited<ReturnType<typeof open>>) => Promise<void>,
) {
  const app = await open(FIXTURE, { ...size, colorScheme: "dark", storage });
  try {
    await prepare(app);
    for (const scheme of SCHEMES) {
      await app.setColorScheme(scheme);
      await app.screenshot(`${OUT_DIR}/${name}-${scheme}.png`);
    }
  } finally {
    app.dispose();
  }
}

describe("model browser screenshots", () => {
  test("level1, level2, search, error, existing, mobile (dark & light)", async () => {
    // 1. Level 1: root with Profiles + Providers (icons, counts, Loading, Error)
    await snap("level1", DESKTOP, { "shots.scene": "selector-profiles" }, async (app) => {
      await app.waitFor("label:Model: Sonnet 4.6 · High");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-provider-codex");
    });

    // 2. Level 2: Claude Code models, presets, checked fold, orchestrator roles, thinking
    await snap("level2", DESKTOP, { "shots.scene": "selector-multi" }, async (app) => {
      await app.waitFor("label:Model: Sonnet 4.6 · High");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
    });

    // 3. Cross-provider search results
    await snap("search", DESKTOP, { "shots.scene": "selector-profiles" }, async (app) => {
      await app.waitFor("label:Model: Sonnet 4.6 · High");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-search-all-input");
      await app.type("id:model-search-all-input", "opus");
      await app.waitFor("id:model-row-copilot-copilot-opus");
    });

    // 4. Provider error state with Retry button
    await snap("error", DESKTOP, { "shots.scene": "selector-profiles" }, async (app) => {
      await app.waitFor("label:Model: Sonnet 4.6 · High");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-provider-pi");
      await app.press("id:model-provider-pi");
      await app.waitFor("id:model-provider-error");
    });

    // 5. Existing session locked to single provider (no back button, no other providers, with speed & features)
    await snap("existing", DESKTOP, { "shots.scene": "controls-existing" }, async (app) => {
      await app.waitFor("label:Sonnet 4.6 High");
      await app.press("label:Sonnet 4.6 High");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
    });

    // 6. Mobile width: Agent settings bottom sheet
    await snap("mobile", MOBILE, { "shots.scene": "controls-draft" }, async (app) => {
      await app.waitFor("label:Sonnet 4.6 High");
      await app.press("label:Sonnet 4.6 High");
      await app.waitFor("Agent settings");
      await app.waitFor("id:agent-controls-model");
    });
  }, 120_000);
});
