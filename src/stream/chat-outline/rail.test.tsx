import { describe, expect, open, test } from "nsh/test";

const WIDE = { width: 1200, height: 800, platform: "linux", clock: {} } as const;
const NARROW = { width: 880, height: 800, platform: "linux", clock: {} } as const;

describe("ChatOutlineRail", () => {
  test("hides on narrow width (< 918), hides with < 2 prompts, and respects chatOutlineEnabled", async () => {
    const narrowApp = await open("rail.fixture.tsx", NARROW);
    try {
      await narrowApp.waitFor("text:Prompt #200: Review timeline rail behavior and edge clamping for long sessions");
      expect(narrowApp.shows("id:chat-outline-rail")).toBe(false);
    } finally {
      narrowApp.dispose();
    }

    const wideApp = await open("rail.fixture.tsx", WIDE);
    try {
      await wideApp.waitFor("id:chat-outline-rail");
      expect(wideApp.shows("id:chat-outline-tick-1")).toBe(true);
      expect(wideApp.shows("id:chat-outline-tick-399")).toBe(true);

      await wideApp.press("text:one prompt");
      await wideApp.waitUntil(() => !wideApp.shows("id:chat-outline-rail"));

      await wideApp.press("text:200 prompts");
      await wideApp.waitFor("id:chat-outline-rail");

      await wideApp.press("text:disable outline");
      await wideApp.waitUntil(() => !wideApp.shows("id:chat-outline-rail"));

      await wideApp.press("text:enable outline");
      await wideApp.waitFor("id:chat-outline-rail");
    } finally {
      wideApp.dispose();
    }
  });

  test("activates preview after 150ms hover, magnifies local ticks, clamps top edge, and skips magnification under reducedMotion", async () => {
    const app = await open("rail.fixture.tsx", WIDE);
    try {
      await app.waitFor("id:chat-outline-rail");

      // Hovering middle tick: not active before 150ms.
      await app.hover("id:chat-outline-tick-199");
      await app.wait(100); // virtual time
      expect(app.shows("id:chat-outline-preview")).toBe(false);

      await app.wait(60); // virtual time
      await app.waitFor("id:chat-outline-preview");
      expect(app.texts("id:chat-outline-preview")[0]).toContain("Prompt #100:");

      const previewBox = app.layout("id:chat-outline-preview")!;
      expect(previewBox.width).toBe(260);
      expect(previewBox.clipped).toBe(false);
      const previewStyle = app.viewStyle("id:chat-outline-preview")!;
      expect(previewStyle.borderWidths ?? null).toBeNull();
      expect((previewStyle.boxShadow ?? []).length).toBeGreaterThan(0);

      // Center pill magnifies to 26x4; neighbors scale smoothly; far tick stays 10x2.
      const centerPill = app.layout("id:chat-outline-pill-199")!;
      const neighborPill = app.layout("id:chat-outline-pill-197")!;
      const farPill = app.layout("id:chat-outline-pill-1")!;
      expect(Math.round(centerPill.width)).toBe(26);
      expect(Math.round(centerPill.height)).toBe(4);
      expect(neighborPill.width).toBeGreaterThan(10);
      expect(neighborPill.width).toBeLessThan(26);
      expect(Math.round(farPill.width)).toBe(10);
      expect(Math.round(farPill.height)).toBe(2);

      // Moving to topmost tick while active updates preview immediately and stays unclipped.
      await app.hover("id:chat-outline-tick-1");
      expect(app.texts("id:chat-outline-preview")[0]).toContain("Prompt #1:");
      const topPreview = app.layout("id:chat-outline-preview")!;
      expect(topPreview.y).toBeGreaterThanOrEqual(8);
      expect(topPreview.clipped).toBe(false);
    } finally {
      app.dispose();
    }

    const reducedApp = await open("rail.fixture.tsx", { ...WIDE, reducedMotion: true });
    try {
      await reducedApp.waitFor("id:chat-outline-rail");
      await reducedApp.hover("id:chat-outline-tick-199");
      await reducedApp.wait(160); // virtual time
      await reducedApp.waitFor("id:chat-outline-preview");
      // Reduced motion shows the preview without magnifying the pill.
      const pill = reducedApp.layout("id:chat-outline-pill-199")!;
      expect(Math.round(pill.width)).toBe(10);
      expect(Math.round(pill.height)).toBe(2);
    } finally {
      reducedApp.dispose();
    }
  });

  test("jumps to unloaded prompt, stays detached without snapping back, and returns via Scroll to bottom", async () => {
    const app = await open("rail.fixture.tsx", WIDE);
    try {
      await app.waitFor("id:chat-outline-rail");
      await app.waitFor("text:Prompt #200: Review timeline rail behavior and edge clamping for long sessions");

      // Click prompt #25 (seq 49, not in loaded 181..200 tail).
      await app.press("id:chat-outline-tick-49");
      await app.waitFor("text:Prompt #25: Review timeline rail behavior and edge clamping for long sessions");
      expect(app.texts("id:outline-events")[0]).toContain("jump:49");

      // Must stay detached (Scroll to bottom button shown, not snapped back to #200).
      await app.waitFor("label:Scroll to bottom");
      expect(app.shows("text:Prompt #25: Review timeline rail behavior and edge clamping for long sessions")).toBe(true);

      // Clicking Scroll to bottom reloads latest and hides jump button.
      await app.press("label:Scroll to bottom");
      await app.waitFor("text:Prompt #200: Review timeline rail behavior and edge clamping for long sessions");
      await app.waitUntil(() => !app.shows("label:Scroll to bottom"));
      expect(app.texts("id:outline-events")[0]).toContain("latest");

      // Failing jump shows an error toast.
      await app.press("text:fail jump");
      await app.press("id:chat-outline-tick-1");
      await app.waitFor("Couldn't load agent history");
    } finally {
      app.dispose();
    }
  });

  test("updates the active tick to match the turn at the top of the viewport while scrolling", async () => {
    const app = await open("rail.fixture.tsx", WIDE);
    try {
      await app.waitFor("id:chat-outline-rail");
      await app.waitFor("text:Prompt #200: Review timeline rail behavior and edge clamping for long sessions");

      const selectedLabel = () => {
        const rail = app.accessibility("id:chat-outline-rail");
        const selected = rail?.children.find((node) => node.selected);
        return selected?.label ?? null;
      };

      await app.waitUntil(() => selectedLabel() !== null);
      const initial = selectedLabel();
      expect(initial).not.toBeNull();

      await app.wheel("id:agent-timeline", { x: 0, y: -1200 });
      await app.waitUntil(() => selectedLabel() !== null && selectedLabel() !== initial);
      const afterScroll = selectedLabel()!;
      expect(afterScroll).not.toBe(initial);

      // The active tick pill widens to 18pt at rest.
      const match = afterScroll.match(/^(\d+) of 200:/);
      expect(match).not.toBeNull();
      const activeSeq = Number(match![1]) * 2 - 1;
      const activePill = app.layout(`id:chat-outline-pill-${activeSeq}`)!;
      expect(Math.round(activePill.width)).toBe(18);
    } finally {
      app.dispose();
    }
  });
});
