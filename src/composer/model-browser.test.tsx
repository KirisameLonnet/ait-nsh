import { type LayoutTreeNode, describe, expect, open, test } from "nsh/test";

const desktop = { width: 960, height: 700, platform: "linux" as const };
const phone = { width: 390, height: 820, platform: "linux" as const };
const log = (app: Awaited<ReturnType<typeof open>>) => app.texts("id:log").join("");

function findNode(nodes: LayoutTreeNode[], id: string): LayoutTreeNode | undefined {
  for (const node of nodes) {
    if (node.testID === id) return node;
    const child = findNode(node.children, id);
    if (child) return child;
  }
  return undefined;
}

describe("ModelBrowser & ModelSelector UI behavior checklist", () => {
  for (const [width, height, fontScale] of [[900, 600, 21 / 13], [380, 560, 21 / 13]]) {
    test(`model versions and all thinking choices stay inside the picker at ${width}pt`, async () => {
      const app = await open("./model-browser.fixture.tsx", {
        ...desktop, width, height, fontScale, storage: { "shots.scene": "selector-dense" },
      });
      try {
        await app.waitFor("label:Model: GPT-6.3-Astra · xhigh");
        await app.press("label:Model: GPT-6.3-Astra · xhigh");
        await app.waitFor("id:model-row-codex-gpt-6.3-astra");
        await app.type("id:model-search-input", "Astra");
        await app.waitUntil(() => !app.shows("id:model-row-codex-gpt-5.6-lite"));
        const tree = app.layoutTree();
        const row = findNode(tree, "model-row-codex-gpt-6.3-astra")!;
        const [name] = row.children[1]!.children;
        expect(name!.frame.width).toBeGreaterThan(180);
        expect(row.children[1]!.children.length).toBe(1);
        expect(app.texts()).not.toContain("A model for coding and long-running tasks across large projects and repositories.");
        const bounds = findNode(tree, "agent-thinking-selector")!.frame;
        for (const id of ["low", "medium", "high", "xhigh", "max", "ultra", "persist"]) {
          const item = findNode(tree, `agent-thinking-option-${id}`)!;
          expect(item.frame.x).toBeGreaterThanOrEqual(bounds.x - 1);
          expect(item.frame.x + item.frame.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
          expect(item.frame.y + item.frame.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
        }
        for (const id of ["low", "medium", "high", "xhigh", "max", "ultra", "persist"]) {
          await app.press(`id:agent-thinking-option-${id}`);
          expect(app.shows(`label:Model: GPT-6.3-Astra · ${id}`)).toBe(true);
        }
        expect(app.shows("label:Model: GPT-6.3-Astra · persist")).toBe(true);
      } finally {
        app.dispose();
      }
    });
  }

  test("initial level, back navigation, checked models fold, and orchestrator roles", async () => {
    const app = await open("./model-browser.fixture.tsx", desktop);
    try {
      // No profiles + selected model on Claude -> opens directly at level 2 (Claude Code)
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("Claude Code");
      expect(app.shows("id:model-browser-back")).toBe(true);
      expect(app.shows("id:model-row-claude-claude-sonnet-4-6")).toBe(true);
      expect(app.shows("id:model-row-claude-claude-opus-4-6")).toBe(true);
      // Folded models hidden behind Show all models (2 more)
      expect(app.shows("id:model-row-claude-claude-haiku-4-5")).toBe(false);
      expect(app.texts()).toContain("Show all models (2 more)");
      // Orchestrator roles shown at bottom of current provider
      expect(app.shows("id:model-selector-orchestration-config")).toBe(true);
      expect(app.texts()).toContain("Orchestrator roles");
      expect(app.texts()).toContain("Planner");
      expect(app.texts()).toContain("Executor");

      // Expand folded models
      await app.press("id:model-browser-toggle-folded");
      await app.waitFor("Haiku 4.5");
      expect(app.texts()).toContain("Show only checked models");

      // Second-level search finds folded models even when collapsed and hides fold toggle
      await app.press("id:model-browser-toggle-folded");
      await app.type("id:model-search-input", "haiku");
      await app.waitFor("Haiku 4.5");
      expect(app.shows("id:model-browser-toggle-folded")).toBe(false);
      expect(app.shows("id:model-selector-orchestration-config")).toBe(false);

      // Back returns to level 1 (all providers) and clears search
      await app.press("id:model-browser-back");
      await app.waitFor("id:model-provider-codex");
      expect(app.shows("id:model-provider-claude")).toBe(true);
      expect(app.shows("id:model-provider-opencode")).toBe(true);
      expect(app.shows("id:model-provider-pi")).toBe(true);
      expect(app.shows("id:model-provider-copilot")).toBe(true);
      // Disabled and empty not_installed providers stay hidden
      expect(app.shows("id:model-provider-disabled-provider")).toBe(false);
      expect(app.shows("id:model-provider-missing-provider")).toBe(false);
      // Model count, Loading, Error status shown on provider rows
      expect(app.texts()).toContain("4 models");
      expect(app.texts()).toContain("2 models");
      expect(app.texts()).toContain("Loading");
      expect(app.texts()).toContain("Error");
    } finally {
      app.dispose();
    }
  });

  test("cross-provider search, empty query message, and dismiss vs thinking stay-open flow", async () => {
    const app = await open("./model-browser.fixture.tsx", desktop);
    try {
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-browser-back");
      await app.press("id:model-browser-back");
      await app.waitFor("id:model-search-all-input");

      // Cross-provider search finds models across providers and ignores loading/error providers
      await app.type("id:model-search-all-input", "opus");
      await app.waitFor("id:model-row-claude-claude-opus-4-6");
      expect(app.shows("id:model-row-copilot-copilot-opus")).toBe(true);
      expect(app.shows("id:model-provider-claude")).toBe(false);

      // Unmatched search reports query
      await app.clear("id:model-search-all-input");
      await app.type("id:model-search-all-input", "zzzz");
      await app.waitFor("id:model-search-empty");
      expect(app.texts()).toContain('No models match "zzzz"');

      // Picking a different model with >1 thinking options keeps popover open for thinking choice
      await app.clear("id:model-search-all-input");
      await app.type("id:model-search-all-input", "gpt-5.4");
      await app.waitFor("id:model-row-codex-gpt-5.4");
      await app.press("id:model-row-codex-gpt-5.4");
      expect(log(app)).toContain("pick:codex:gpt-5.4");
      expect(app.shows("id:agent-thinking-selector")).toBe(true);

      // Choosing a thinking option closes the popover
      await app.press("id:agent-thinking-option-low");
      await app.waitUntil(() => !app.shows("id:agent-thinking-selector"));
      expect(log(app)).toContain("think:low");

      // Re-open -> changing thinking level directly (without switching model) keeps popover open
      await app.press("label:Model: GPT-5.4 · Low");
      await app.waitFor("id:agent-thinking-option-high");
      await app.press("id:agent-thinking-option-high");
      expect(log(app)).toContain("think:high");
      expect(app.shows("id:agent-thinking-selector")).toBe(true);

      // Selecting the already selected model closes immediately
      await app.press("id:model-row-codex-gpt-5.4");
      await app.waitUntil(() => !app.shows("id:model-row-codex-gpt-5.4"));

      // Switch back to Claude Sonnet 4.6 (keeps open for thinking) -> re-press active High closes it
      await app.press("label:Model: GPT-5.4 · High");
      await app.waitFor("id:model-browser-back");
      await app.press("id:model-browser-back");
      await app.press("id:model-provider-claude");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
      await app.press("id:model-row-claude-claude-sonnet-4-6");
      expect(app.shows("id:agent-thinking-selector")).toBe(true);
      await app.press("id:agent-thinking-option-high");
      await app.waitUntil(() => !app.shows("id:agent-thinking-selector"));

      // Re-open -> picking a model with no thinking options closes immediately
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-browser-back");
      await app.press("id:model-browser-back");
      await app.press("id:model-provider-codex");
      await app.waitFor("id:model-row-codex-gpt-5.4-mini");
      await app.press("id:model-row-codex-gpt-5.4-mini");
      await app.waitUntil(() => !app.shows("id:model-row-codex-gpt-5.4-mini"));
      expect(log(app)).toContain("pick:codex:gpt-5.4-mini");
    } finally {
      app.dispose();
    }
  });

  test("loading, error, inline cached error, retry, and no-providers states", async () => {
    const app = await open("./model-browser.fixture.tsx", desktop);
    try {
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-browser-back");
      await app.press("id:model-browser-back");

      // Drill into loading provider
      await app.press("id:model-provider-opencode");
      await app.waitFor("id:model-provider-loading");
      expect(log(app)).toContain("retry:opencode");

      // Drill into error provider and retry
      await app.press("id:model-browser-back");
      await app.press("id:model-provider-pi");
      await app.waitFor("id:model-provider-error");
      expect(app.texts()).toContain("pi CLI is not installed on example.com");
      await app.press("text:Retry");
      expect(log(app)).toContain("retry:pi");

      // Drill into unavailable provider with cached models -> inline error + model row
      await app.press("id:model-browser-back");
      await app.press("id:model-provider-copilot");
      await app.waitFor("id:model-provider-inline-error");
      expect(app.shows("id:model-row-copilot-copilot-opus")).toBe(true);

      // Retrying state disables Retry button and shows Retrying…
      await app.keyboard.press("escape");
      await app.press("label:Toggle retrying");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-browser-back");
      await app.press("id:model-browser-back");
      await app.press("id:model-provider-pi");
      await app.waitFor("Retrying…");
      expect(app.enabled("text:Retrying…")).toBe(false);
      await app.keyboard.press("escape");
      await app.press("label:Toggle retrying");

      // No providers empty state
      await app.press("label:Scene empty");
      await app.press("label:Model: Select model");
      await app.waitFor("id:model-browser-no-providers");
      expect(app.texts()).toContain("No Agent is available on this host");

      // Hidden while host is still loading providers
      await app.keyboard.press("escape");
      await app.press("label:Scene loading empty");
      await app.press("label:Model: Select model");
      await app.waitFor("id:model-search-all-input");
      expect(app.shows("id:model-browser-no-providers")).toBe(false);
    } finally {
      app.dispose();
    }
  });

  test("profiles, presets, preset permissions, single provider, and AIT connections", async () => {
    const app = await open("./model-browser.fixture.tsx", desktop);
    try {
      // Profiles present with multiple providers -> opens at level 1
      await app.press("label:Scene profiles");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-profile-row-prof-architect");
      expect(app.shows("id:model-provider-claude")).toBe(true);
      expect(app.shows("id:model-profiles-edit")).toBe(true);

      // Edit profiles closes and calls callback
      await app.press("id:model-profiles-edit");
      await app.waitUntil(() => !app.shows("id:model-profiles-edit"));
      expect(log(app)).toContain("editProfiles");

      // Apply profile closes immediately
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-profile-row-prof-builder");
      await app.press("id:model-profile-row-prof-builder");
      await app.waitUntil(() => !app.shows("id:model-profile-row-prof-builder"));
      expect(log(app)).toContain("profile:prof-builder");

      // Presets inside provider view (unresolved disabled, active preset applies & closes)
      await app.press("label:Scene multi");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:provider-model-preset-claude-Deep review");
      expect(app.texts()).toContain("Model presets");
      expect(app.texts()).toContain("Default model");
      expect(app.shows("id:provider-model-preset-claude-Retired preset")).toBe(true);
      await app.press("id:provider-model-preset-claude-Deep review");
      await app.waitUntil(() => !app.shows("id:provider-model-preset-claude-Deep review"));
      expect(log(app)).toContain("preset:claude:Deep review");

      // Preset permission denied hides presets
      await app.press("label:Scene preset denied");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("Model presets are unavailable for this shared resource.");
      expect(app.shows("id:provider-model-preset-claude-Deep review")).toBe(false);

      // Single provider opens directly on level 2 with no back button even with profiles
      await app.keyboard.press("escape");
      await app.press("label:Scene single");
      await app.press("label:Model: Sonnet 4.6 · High");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
      expect(app.shows("id:model-browser-back")).toBe(false);

      // AIT connections drill down & back even as sole outer provider
      await app.keyboard.press("escape");
      await app.press("label:Scene connections");
      await app.press("label:Model: Team Primary · shared-model");
      await app.waitFor("id:model-connection-c1");
      expect(app.shows("id:model-connection-c2")).toBe(true);
      expect(app.shows("id:model-browser-back")).toBe(false);
      await app.press("id:model-connection-c2");
      await app.waitFor("id:model-row-ait-agent-conn-2-shared");
      expect(app.shows("id:model-browser-back")).toBe(true);
      await app.press("id:model-browser-back");
      await app.waitFor("id:model-connection-c1");
      expect(app.shows("id:model-browser-back")).toBe(false);
    } finally {
      app.dispose();
    }
  });

  test("existing session cannot switch provider, draft & schedule form can, and mobile sheet works", async () => {
    const app = await open("./model-browser.fixture.tsx", desktop);
    try {
      // Existing session: single fixed provider (claude), no back button, no Codex
      await app.press("label:Scene existing");
      await app.press("label:Sonnet 4.6 High");
      await app.waitFor("id:model-row-claude-claude-sonnet-4-6");
      expect(app.shows("id:model-browser-back")).toBe(false);
      expect(app.shows("id:model-provider-codex")).toBe(false);
      // Only Claude's profile shown, not Codex's
      expect(app.shows("id:model-profile-row-prof-architect")).toBe(true);
      expect(app.shows("id:model-profile-row-prof-builder")).toBe(false);

      // Draft session: can switch providers (opens at level 1 with profiles + all providers)
      await app.keyboard.press("escape");
      await app.press("label:Scene draft");
      await app.press("label:Sonnet 4.6 High");
      await app.waitFor("id:model-provider-codex");
      expect(app.shows("id:model-provider-claude")).toBe(true);

      // Schedule form uses the same unified ModelSelector
      await app.keyboard.press("escape");
      await app.press("label:Scene schedule");
      await app.waitFor("New Schedule");
      await app.press("label:Schedule model");
      await app.waitFor("id:model-provider-codex");
      await app.press("id:model-provider-codex");
      await app.waitFor("id:model-row-codex-gpt-5.4-mini");
      await app.press("id:model-row-codex-gpt-5.4-mini");
      await app.waitUntil(() => !app.shows("id:model-row-codex-gpt-5.4-mini"));
      expect(app.texts()).toContain("GPT-5.4 Mini");
    } finally {
      app.dispose();
    }

    // Mobile sheet: root search + pushed model browser sub-page
    const mobile = await open("./model-browser.fixture.tsx", phone);
    try {
      await mobile.press("label:Scene draft");
      await mobile.press("label:Sonnet 4.6 High");
      await mobile.waitFor("Model settings");
      expect(mobile.shows("id:agent-controls-model")).toBe(true);

      // Tap Model row -> opens model browser sub-page with providers
      await mobile.press("id:agent-controls-model");
      await mobile.waitFor("id:agent-controls-model-browser-sheet");
      expect(mobile.shows("id:model-provider-codex")).toBe(true);
      await mobile.press("id:model-provider-codex");
      await mobile.waitFor("id:model-row-codex-gpt-5.4-mini");
      await mobile.press("id:model-row-codex-gpt-5.4-mini");
      // Returns to settings root
      await mobile.waitFor("id:agent-controls-model");
      expect(mobile.texts()).toContain("GPT-5.4 Mini");
    } finally {
      mobile.dispose();
    }
  });
});
