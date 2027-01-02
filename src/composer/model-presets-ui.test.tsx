import { describe, expect, open, test } from "nsh/test";

const desktop = { width: 960, height: 700, platform: "linux" as const };
const phone = { width: 390, height: 820, platform: "linux" as const };
const log = (app: Awaited<ReturnType<typeof open>>) => app.texts("id:log").join("");
const draftJson = (app: Awaited<ReturnType<typeof open>>) =>
  JSON.parse(app.texts("id:draft-json").join("") || "{}") as Record<string, unknown>;

describe("Model presets selection, lifecycle, and picker UI", () => {
  test("a draft changes permission lists with its provider and sends the chosen mode", async () => {
    const app = await open("./model-presets-ui.fixture.tsx", desktop);
    try {
      await app.press("label:Scene composer draft");
      await app.waitFor("label:Mode: Accept Edits");
      await app.press("label:Mode: Accept Edits");
      await app.press("text:Plan");
      await app.waitFor("label:Mode: Plan");
      await app.press("label:Sonnet 4.6 Low");
      await app.press("id:model-provider-codex");
      await app.press("id:model-row-codex-gpt-5.4");
      await app.press("id:agent-thinking-option-high");
      await app.waitFor("label:Mode: Auto");
      await app.press("label:Mode: Auto");
      await app.waitFor("text:Read Only");
      expect(app.shows("text:Accept Edits")).toBe(false);
      await app.press("text:Read Only");
      await app.waitFor("label:Mode: Read Only");
      expect(draftJson(app).modeId).toBe("read-only");
      await app.type("label:Message", "check the files");
      await app.press("label:Send");
      await app.waitUntil(() => log(app).includes("create-mode:codex:read-only"));
    } finally {
      app.dispose();
    }
  });

  test("live agent: same-name sources, select by identity, edit reflection, manual exit, stale revision & invalid presets", async () => {
    const app = await open("./model-presets-ui.fixture.tsx", desktop);
    try {
      await app.waitFor("label:Sonnet 4.6 Medium");
      expect(log(app)).toContain("context:agent-live");

      // Open selector: presets grouped by source (Global vs Project · read-only) at top of provider
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:provider-model-presets-claude");
      expect(app.shows("id:preset-source-group-global")).toBe(true);
      expect(app.shows("id:preset-source-group-project")).toBe(true);
      expect(app.texts()).toContain("Global");
      expect(app.texts()).toContain("Project · read-only");

      // Same-name presets across global & project have distinct rows
      expect(app.shows("id:provider-model-preset-claude-global-Work")).toBe(true);
      expect(app.shows("id:provider-model-preset-claude-project-Work")).toBe(true);

      // Invalid presets (missing model & unsupported thinking) are disabled, but trailing edit works
      expect(app.enabled("id:provider-model-preset-claude-Broken Model")).toBe(false);
      expect(app.enabled("id:provider-model-preset-claude-Bad Thinking")).toBe(false);
      expect(app.texts().join("\n")).toContain("Model unavailable");
      expect(app.texts().join("\n")).toContain("Thinking level unsupported");

      // Trailing edit button on broken preset opens provider settings
      await app.press("id:provider-model-preset-edit-claude-global-Broken Model");
      await app.waitUntil(() => !app.shows("id:provider-model-presets-claude"));
      expect(log(app)).toContain("openSettings:providers:host-local");

      // Select global Work preset -> sends selectAgentModelPreset by identity (name + source)
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:provider-model-preset-claude-global-Work");
      await app.press("id:provider-model-preset-claude-global-Work");
      await app.waitFor("label:Work (Opus 4.6 · Max)");
      expect(log(app)).toContain("selectPreset:agent-live:global:Work");

      // Re-open selector: Thinking capsule shows actual value, is disabled, and explains controlled by preset
      await app.press("label:Work (Opus 4.6 · Max)");
      await app.waitFor("id:thinking-preset-controlled");
      expect(app.texts()).toContain("Controlled by preset");
      expect(app.enabled("id:agent-thinking-option-max")).toBe(false);
      // Only global Work is selected (not project Work, not regular Opus)
      expect(app.accessibility("id:provider-model-preset-claude-global-Work")?.selected).toBe(true);
      expect(app.accessibility("id:provider-model-preset-claude-project-Work")?.selected).toBe(false);
      expect(app.accessibility("id:model-row-claude-claude-opus-4-6")?.selected).toBe(false);
      // Model roles are filtered out of regular composer features
      expect(app.texts()).not.toContain("Subagent");
      expect(app.texts()).not.toContain("Web Search");

      // Workflow and permissions have their own entry and leave the model preset selected.
      await app.keyboard.press("escape");
      await app.press("id:agent-options-trigger");
      await app.press("id:agent-provider-options");
      expect(app.texts()).toContain("Web Search");
      await app.press("label:Back from provider options");
      await app.press("id:agent-mode-option-plan");
      expect(app.shows("label:Work (Opus 4.6 · Max)")).toBe(true);
      await app.press("label:Work (Opus 4.6 · Max)");

      // Switch to project Work (same name, different source)
      await app.press("id:provider-model-preset-claude-project-Work");
      await app.waitFor("label:Work (Sonnet 4.6 · High)");
      expect(log(app)).toContain("selectPreset:agent-live:project:Work");

      // Switch back to global Work, then simulate editing global Work on Host -> live session updates!
      await app.press("label:Work (Sonnet 4.6 · High)");
      await app.waitFor("id:provider-model-preset-claude-global-Work");
      await app.press("id:provider-model-preset-claude-global-Work");
      await app.waitFor("label:Work (Opus 4.6 · Max)");
      await app.press("label:Simulate edit Work preset");
      await app.waitFor("label:Work (Sonnet 4.6 · Low)");

      // Stale configRevision on select -> refreshes context and surfaces hint
      await app.press("label:Fail next select stale");
      await app.press("label:Work (Sonnet 4.6 · Low)");
      await app.waitFor("id:provider-model-preset-claude-project-Work");
      await app.press("id:provider-model-preset-claude-project-Work");
      await app.waitUntil(() => app.texts("id:last-error").join("").includes("Refreshed"));

      // Manual model change exits preset without clobbering baseline thinking
      await app.press("label:Work (Sonnet 4.6 · Low)");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
      await app.press("id:model-row-claude-claude-sonnet-4-6");
      await app.waitUntil(() => log(app).includes("setModel:agent-live:claude:claude-sonnet-4-6:"));
      await app.keyboard.press("escape");
      await app.waitFor("label:Sonnet 4.6 Medium");

      // Save as preset… validates duplicate/empty and saves current selection
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:model-selector-save-preset");
      await app.press("id:model-selector-save-preset");
      await app.waitFor("id:save-preset-name");
      await app.type("id:save-preset-name", "Work");
      await app.waitFor("id:save-preset-validation-error");
      expect(app.enabled("id:save-preset-submit")).toBe(false);
      await app.clear("id:save-preset-name");
      await app.type("id:save-preset-name", "Daily");
      await app.press("id:save-preset-submit");
      await app.waitUntil(() => log(app).includes("savePreset:host-local:claude:Daily:claude-sonnet-4-6:medium"));
    } finally {
      app.dispose();
    }
  });

  test("draft: baseline restore, review #8 no resurrection on tab switch, createFromDraft with modelPreset & mobile defaultThinkingOptionId", async () => {
    const app = await open("./model-presets-ui.fixture.tsx", desktop);
    try {
      await app.press("label:Scene draft");
      await app.waitFor("label:Sonnet 4.6 Low");

      // Select global Work preset in draft -> captures baseline (modelRole.subagent: "unset", baseModelId: sonnet, baseThinking: low)
      await app.press("label:Sonnet 4.6 Low");
      await app.waitFor("id:model-provider-claude");
      await app.press("id:model-provider-claude");
      await app.waitFor("id:provider-model-preset-claude-global-Work");
      await app.press("id:provider-model-preset-claude-global-Work");
      await app.waitFor("label:Work (Opus 4.6 · Max)");

      const afterPreset = draftJson(app);
      expect(afterPreset.modelPreset).toMatchObject({
        providerId: "claude",
        name: "Work",
        source: "global",
        baseModelId: "claude-sonnet-4-6",
        baseThinkingOptionId: "low",
        baseFeatureValues: { "modelRole.subagent": "unset" },
      });

      // Switch directly to project Work -> preserves original baseline!
      await app.press("label:Work (Opus 4.6 · Max)");
      await app.waitFor("id:model-provider-claude");
      await app.press("id:model-provider-claude");
      await app.waitFor("id:provider-model-preset-claude-project-Work");
      await app.press("id:provider-model-preset-claude-project-Work");
      await app.waitFor("label:Work (Sonnet 4.6 · High)");
      expect(draftJson(app).modelPreset).toMatchObject({
        name: "Work",
        source: "project",
        baseModelId: "claude-sonnet-4-6",
        baseThinkingOptionId: "low",
        baseFeatureValues: { "modelRole.subagent": "unset" },
      });

      // Send from draft -> passes modelPreset reference to createFromDraft!
      await app.press("label:Scene composer draft");
      await app.waitFor("label:Message");
      await app.type("label:Message", "hello preset");
      await app.press("label:Send");
      await app.waitUntil(() =>
        log(app).includes(
          'createFromDraft:wks-foundation:claude:claude-sonnet-4-6:{"name":"Work","source":"project","baseFeatureValues":{"modelRole.subagent":"unset"},"baseThinkingOptionId":"low"}',
        ),
      );

      // Re-select preset on draft, then switch back to base regular model -> restores baseline AND clears presetId/modelPreset
      await app.press("label:Scene draft");
      await app.press("label:Reset draft default thinking");
      await app.waitFor("label:Sonnet 4.6 Medium");
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:model-provider-claude");
      await app.press("id:model-provider-claude");
      await app.waitFor("id:provider-model-preset-claude-global-Work");
      await app.press("id:provider-model-preset-claude-global-Work");
      await app.waitFor("label:Work (Opus 4.6 · Max)");

      // Switch to regular model Sonnet 4.6
      await app.press("label:Work (Opus 4.6 · Max)");
      await app.waitFor("id:model-provider-claude");
      await app.press("id:model-provider-claude");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
      await app.press("id:model-row-claude-claude-sonnet-4-6");
      await app.keyboard.press("escape");
      await app.waitFor("label:Sonnet 4.6 Medium");
      expect(draftJson(app).presetId).toBeUndefined();
      expect(draftJson(app).modelPreset).toBeUndefined();

      // Switch away to another draft and back (review #8 regression: preset MUST NOT resurrect!)
      await app.press("label:Scene draft other");
      await app.press("label:Scene draft");
      await app.waitFor("label:Sonnet 4.6 Medium");
      expect(draftJson(app).presetId).toBeUndefined();
      expect(draftJson(app).modelPreset).toBeUndefined();

      // Select preset again, then apply a Profile -> also clears presetId/modelPreset (review #8)
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:model-provider-claude");
      await app.press("id:model-provider-claude");
      await app.waitFor("id:provider-model-preset-claude-global-Work");
      await app.press("id:provider-model-preset-claude-global-Work");
      await app.waitFor("label:Work (Opus 4.6 · Max)");

      await app.press("label:Work (Opus 4.6 · Max)");
      await app.waitFor("id:model-profile-row-prof-codex");
      await app.press("id:model-profile-row-prof-codex");
      await app.waitFor("label:GPT-5.4 High");
      expect(draftJson(app).presetId).toBeUndefined();
      expect(draftJson(app).modelPreset).toBeUndefined();
      await app.press("label:Scene draft other");
      await app.press("label:Scene draft");
      await app.waitFor("label:GPT-5.4 High");
    } finally {
      app.dispose();
    }

    // Mobile width: Thinking capsule respects non-first defaultThinkingOptionId ("medium", not "low")
    const mobile = await open("./model-presets-ui.fixture.tsx", phone);
    try {
      await mobile.press("label:Reset draft default thinking");
      await mobile.waitFor("label:Sonnet 4.6 Medium");
      await mobile.press("label:Sonnet 4.6 Medium");
      await mobile.waitFor("Model settings");
      expect(mobile.accessibility("id:mobile-thinking-option-medium")?.pressed).toBe("true");
      expect(mobile.accessibility("id:mobile-thinking-option-low")?.pressed).toBe("false");
    } finally {
      mobile.dispose();
    }
  });

  test("old host, shared guest without permission, and missing preset context show upstream copy", async () => {
    const app = await open("./model-presets-ui.fixture.tsx", desktop);
    try {
      // Old host: presetSelectionSupported = false -> Update host copy, rows disabled
      await app.press("label:Scene old host");
      await app.waitFor("label:Sonnet 4.6 Medium");
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:preset-requires-upgrade");
      expect(app.texts()).toContain("Update host to select presets");
      expect(app.enabled("id:provider-model-preset-claude-global-Work")).toBe(false);
      await app.keyboard.press("escape");

      // Shared guest: presets hidden, owner-only copy shown, Thinking disabled because host reports hasSelectedModelPreset
      await app.press("label:Scene shared guest");
      await app.waitFor("label:Sonnet 4.6 Medium");
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:preset-permission-denied");
      expect(app.texts()).toContain("Model presets are unavailable for this shared resource.");
      expect(app.shows("id:provider-model-preset-claude-global-Work")).toBe(false);
      expect(app.enabled("id:agent-thinking-option-medium")).toBe(false);
      await app.keyboard.press("escape");

      // Context reports selectedAvailable = false -> shows context unavailable copy
      await app.press("label:Scene context missing");
      await app.waitFor("label:Sonnet 4.6 Medium");
      await app.press("label:Sonnet 4.6 Medium");
      await app.waitFor("id:preset-context-unavailable");
      expect(app.texts()).toContain(
        "Preset selection is unavailable or the selected preset no longer exists.",
      );
    } finally {
      app.dispose();
    }
  });
});
