import { describe, expect, open, test } from "nsh/test";

import {
  collectPinnedUsageItems,
  groupPinnedUsageByProvider,
  resolveUsageProviderIconId,
  usageTone,
} from "./UsageWidgets";

describe("quota popover grouping & provider logo helpers", () => {
  test("groups windows by provider, strips duplicate provider prefix, and hides single model group", () => {
    const items = collectPinnedUsageItems([
      {
        serverId: "s1",
        providerId: "antigravity",
        providerName: "Antigravity",
        planBadge: "Pro",
        updatedAt: 1,
        windows: [
          { id: "w1", label: "Antigravity · Gemini Models · Weekly", used: 12, limit: 100, unit: "percent", pinned: true },
          { id: "w2", label: "Antigravity · Gemini Models · 5 hours", used: 30, limit: 100, unit: "percent", pinned: true },
        ],
        history: [],
      },
      {
        serverId: "s1",
        providerId: "claude",
        providerName: "Claude",
        planBadge: "Max",
        updatedAt: 1,
        windows: [
          { id: "c1", label: "Claude · Sonnet · Weekly", used: 40, limit: 100, unit: "percent", pinned: true },
          { id: "c2", label: "Claude · Opus · Weekly", used: 80, limit: 100, unit: "percent", pinned: true },
        ],
        history: [],
      },
    ]);

    const groups = groupPinnedUsageByProvider(items);
    expect(groups).toHaveLength(2);
    // Single model group ("Gemini Models"): hidden so rows show concise window names only.
    expect(groups[0]!.providerName).toBe("Antigravity");
    expect(groups[0]!.planBadge).toBe("Pro");
    expect(groups[0]!.windows.map((w) => w.displayLabel)).toEqual(["Weekly", "5 hours"]);

    // Multiple model groups ("Sonnet" vs "Opus"): model group prefix kept, provider prefix stripped.
    expect(groups[1]!.providerName).toBe("Claude");
    expect(groups[1]!.planBadge).toBe("Max");
    expect(groups[1]!.windows.map((w) => w.displayLabel)).toEqual([
      "Sonnet · Weekly",
      "Opus · Weekly",
    ]);
  });

  test("maps provider IDs to logos and derives warning/critical usage tones", () => {
    expect(resolveUsageProviderIconId("antigravity")).toBe("antigravity");
    expect(resolveUsageProviderIconId("anthropic")).toBe("claude");
    expect(resolveUsageProviderIconId("claude")).toBe("claude");
    expect(resolveUsageProviderIconId("openai")).toBe("codex");
    expect(resolveUsageProviderIconId("codex")).toBe("codex");
    expect(resolveUsageProviderIconId("github-copilot")).toBe("copilot");
    expect(resolveUsageProviderIconId("unknown-provider")).toBe(null);

    expect(usageTone(12, false)).toBe("normal");
    expect(usageTone(75, false)).toBe("warning");
    expect(usageTone(90, false)).toBe("critical");
    expect(usageTone(40, true)).toBe("critical");
  });
});

describe("Quota Windows popover layout & zero-overflow", () => {
  test("never overflows long titles/percentages in a narrow sidebar and aligns Show left flush", async () => {
    const app = await open("./quota-popover.fixture.tsx", {
      width: 600,
      height: 700,
      platform: "linux",
    });
    try {
      await app.waitFor("id:sidebar-usage-trigger");
      // The whole row lights up under the pointer, as a layer that shows over any base.
      const resting = app.viewStyle("id:sidebar-usage-trigger")?.backgroundColor;
      await app.hover("id:sidebar-usage-trigger");
      const hovered = app.viewStyle("id:sidebar-usage-trigger")?.backgroundColor;
      expect(hovered).toBeDefined();
      expect(hovered).not.toEqual(resting);
      await app.press("id:sidebar-usage-trigger");
      await app.waitFor("id:quota-popover-body");
      // It stays lit, a step stronger, while its card is open.
      expect(app.viewStyle("id:sidebar-usage-trigger")?.backgroundColor).not.toEqual(hovered);
      await app.waitFor("text:12% used");
      await app.waitFor("text:82% used");
      await app.waitFor("text:95% used");
      await app.waitFor("text:44% used");

      const body = app.layout("id:quota-popover-body")!;
      expect(body).not.toBeNull();
      const bodyRight = body.x + body.width;
      // The card floats clear of the quota row it opened from.
      expect(app.layout("id:sidebar-usage-trigger")!.y - (body.y + body.height)).toBeGreaterThanOrEqual(8);

      // Every percentage readout stays strictly inside the card right edge.
      for (const metric of ["12% used", "82% used", "95% used", "44% used"]) {
        const box = app.layout(`text:${metric}`);
        expect(box).not.toBeNull();
        expect(box!.x + box!.width).toBeLessThanOrEqual(bodyRight + 1);
      }

      // Provider names & plan labels stay inside the card too.
      for (const badge of ["Ultra", "Max"]) {
        const box = app.layout(`text:${badge}`);
        expect(box).not.toBeNull();
        expect(box!.x + box!.width).toBeLessThanOrEqual(bodyRight + 1);
      }

      // "Show left" sits on the same line as "Quota Windows" and aligns flush with the numbers column.
      // A long model group gives way; which window it is stays whole, left of the number.
      const windowBox = app.layout("text: · Weekly >> nth=1")!;
      expect(windowBox.width).toBeGreaterThan(40);
      expect(windowBox.x + windowBox.width).toBeLessThanOrEqual(app.layout("text:82% used")!.x);

      const titleBox = app.layout("text:Quota Windows")!;
      const toggleTextBox = app.layout("text:Show left")!;
      const metricBox = app.layout("text:12% used")!;
      expect(Math.abs(toggleTextBox.y - titleBox.y)).toBeLessThanOrEqual(8);
      expect(Math.abs((toggleTextBox.x + toggleTextBox.width) - (metricBox.x + metricBox.width))).toBeLessThanOrEqual(6);

      // Single model group under Claude ("Sonnet") is simplified to "5 hours" and "Weekly".
      const texts = app.texts();
      expect(texts).toContain("5 hours");
      expect(texts).toContain("Weekly");
      expect(texts).not.toContain("Claude · Sonnet · 5 hours");

      // Toggle to remaining mode and verify still no overflow.
      await app.press("id:quota-toggle-display");
      await app.waitFor("text:88% left");
      const leftBox = app.layout("text:88% left")!;
      expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(bodyRight + 1);

      // Footer action opens Usage settings.
      await app.press("Open Usage Settings");
      await app.waitFor("text:opened:host-local");
    } finally {
      app.dispose();
    }
  });
});
