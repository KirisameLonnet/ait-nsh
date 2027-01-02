import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 960, height: 900, platform: "linux" } as const;
const LIST = "id:agent-timeline";

describe("Work details interactive stream behavior", () => {
  test("switches cleanly across Compact, Standard, Detailed, and Verbose while keeping replies, errors, and approvals visible", async () => {
    const app = await open("./work-details.fixture.tsx", OPEN);
    try {
      // Default is Standard: completed turn collapsed into 1 merged group line, active turn shows live step detail,
      // error tool call & pending approval & final reply are visible.
      await app.waitFor("text:effective:standard global:standard");
      await app.waitFor("Edited 2 files, ran 2 commands");
      await app.waitFor("Edited 1 file, ran 1 command · Running npm run verify-port");
      await app.waitFor("Completed auth refactor cleanly.");
      await app.waitFor("Ran npm run integration");
      await app.waitFor("Allow once");
      expect(app.texts().join("\n")).not.toContain("Full completed reasoning body line two");

      // Switch to Compact: category summary only (no live step detail), no reasoning preview,
      // error tool call, approval, and final reply stay visible.
      await app.press("Global Compact");
      await app.waitFor("text:effective:compact global:compact");
      await app.waitFor("Edited 2 files, ran 2 commands");
      await app.waitFor("Edited 1 file, ran 1 command");
      expect(app.texts().join("\n")).not.toContain("Running npm run verify-port");
      expect(app.texts().join("\n")).not.toContain("Checking test harness environment");
      expect(app.texts().join("\n")).toContain("Ran npm run integration");
      expect(app.texts().join("\n")).toContain("Allow once");
      expect(app.texts().join("\n")).toContain("Completed auth refactor cleanly.");

      // Switch to Detailed: active turn flattens every step; completed turn stays collapsed to 1 line.
      await app.press("Global Detailed");
      await app.waitFor("text:effective:detailed global:detailed");
      await app.waitFor("Edited harness.ts");
      await app.waitFor("Ran npm run verify-port");
      await app.waitFor("Checking test harness environment");
      expect(app.texts().join("\n")).not.toContain("Live reasoning deep line two");
      // Completed turn remains collapsed to 1 line.
      expect(app.texts().join("\n")).toContain("Edited 2 files, ran 2 commands");
      expect(app.texts().join("\n")).not.toContain("Full completed reasoning body line two");

      // Switch to Verbose: everything flattens and full reasoning is expanded everywhere.
      await app.press("Global Verbose");
      await app.waitFor("text:effective:verbose global:verbose");
      await app.waitUntil(() =>
        app.texts().join("\n").includes("Full completed reasoning body line two"),
      );
      await app.waitUntil(() =>
        app.texts().join("\n").includes("Live reasoning deep line two"),
      );
      await app.waitFor("Edited auth.ts");
      await app.waitFor("Edited auth.test.ts");
    } finally {
      app.dispose();
    }
  });

  test("preserves manually expanded groups across mode switches", async () => {
    const app = await open("./work-details.fixture.tsx", OPEN);
    try {
      await app.press("Global Compact");
      await app.waitFor("Edited 2 files, ran 2 commands");
      expect(app.texts().join("\n")).not.toContain("Edited auth.ts");

      // Manually expand the completed group.
      await app.press("Edited 2 files, ran 2 commands");
      await app.waitFor("Edited auth.ts");

      // Switch through Standard -> Detailed -> Verbose -> back to Compact; group stays open.
      await app.press("Global Standard");
      await app.waitFor("text:effective:standard global:standard");
      expect(app.texts().join("\n")).toContain("Edited auth.ts");

      await app.press("Global Detailed");
      await app.waitFor("text:effective:detailed global:detailed");
      expect(app.texts().join("\n")).toContain("Edited auth.ts");

      await app.press("Global Verbose");
      await app.waitFor("text:effective:verbose global:verbose");

      await app.press("Global Compact");
      await app.waitFor("text:effective:compact global:compact");
      expect(app.texts().join("\n")).toContain("Edited auth.ts");
    } finally {
      app.dispose();
    }
  });

  test("tab overflow menu overrides current conversation temporarily without mutating global setting", async () => {
    const app = await open("./work-details.fixture.tsx", OPEN);
    try {
      await app.waitFor("text:effective:standard global:standard");

      await app.press("label:More actions");
      await app.waitFor("Work details · Standard");
      await app.press("Work details · Standard");
      await app.waitFor("Verbose");
      await app.press("Verbose");

      await app.waitFor("text:effective:verbose global:standard");
      await app.waitUntil(() =>
        app.texts().join("\n").includes("Full completed reasoning body line two"),
      );

      // Reset to global default from the same menu.
      await app.press("label:More actions");
      await app.waitFor("Work details · Verbose");
      await app.press("Work details · Verbose");
      await app.waitFor("Use default (Standard)");
      await app.press("Use default (Standard)");
      await app.waitFor("text:effective:standard global:standard");
    } finally {
      app.dispose();
    }
  });

  test("a running conversation has one sign of work, under everything else in it", async () => {
    const app = await open("./work-details.fixture.tsx", OPEN);
    try {
      // Waiting for the person is not work.
      await app.waitFor("text:Allow once");
      expect(app.layout("label:Working")).toBeNull();
      await app.press("Toggle Perm");
      await app.waitFor("id:stream-working");
      expect(app.layout("label:Working >> nth=1")).toBeNull();
      const line = app.layout("id:stream-working")!;
      for (const text of app.texts().filter((one) => one.startsWith("Ran ") || one.startsWith("Thought"))) {
        const box = app.layout(`text:${text}`);
        if (box) expect(box.y + box.height).toBeLessThanOrEqual(line.y);
      }
    } finally {
      app.dispose();
    }
  });

  test("keeps reading position anchored when switching modes while scrolled up", async () => {
    const app = await open("./work-details.fixture.tsx", {
      width: 960,
      height: 600,
      platform: "linux",
    });
    try {
      await app.press("Toggle Perm");
      await app.press("Toggle Long");
      await app.waitFor("Completed auth refactor cleanly.");

      // Scroll up into middle history so earlier turns (0..4) are off-screen above the viewport.
      // A prompt has to be the first row on screen: that is the one the list holds in place.
      await app.wheel(LIST, { x: 0, y: -1168 });
      await app.waitUntil(() => app.shows("text:History prompt 6"));
      const listTop = app.layout(LIST)!.y;
      // Pick the top-most visible user prompt (an item whose own height never changes) so any
      // expansion of turns above the viewport would push it down unless List anchors it.
      const visiblePrompts = Array.from({ length: 14 }, (_, i) => `History prompt ${i}`)
        .map((text) => ({ text, box: app.layout(`text:${text}`) }))
        .filter(
          (entry): entry is { text: string; box: NonNullable<typeof entry.box> } =>
            entry.box != null && entry.box.y >= listTop,
        )
        .sort((a, b) => a.box.y - b.box.y);
      const anchor = visiblePrompts[0]!;
      expect(anchor).toBeDefined();
      const yBefore = anchor.box.y;

      // Switch Standard -> Verbose -> Compact: rows above expand by >300px, yet the visible
      // reading position stays anchored (no jump).
      await app.press("Global Verbose");
      await app.waitFor("text:effective:verbose global:verbose");
      const yVerbose = app.layout(`text:${anchor.text}`)?.y;
      expect(yVerbose).toBeDefined();
      expect(Math.abs(yVerbose! - yBefore)).toBeLessThanOrEqual(4);

      await app.press("Global Compact");
      await app.waitFor("text:effective:compact global:compact");
      const yCompact = app.layout(`text:${anchor.text}`)?.y;
      expect(yCompact).toBeDefined();
      expect(Math.abs(yCompact! - yBefore)).toBeLessThanOrEqual(4);
    } finally {
      app.dispose();
    }
  });

  test("keeps tool group summary title and failed step text neutral when a step fails", async () => {
    const app = await open("./work-details.fixture.tsx", OPEN);
    try {
      await app.waitFor("Edited 2 files, ran 2 commands");
      await app.waitFor("Ran 1 command, read 1 file");
      await app.waitFor("Ran npm run integration");

      const neutralColor = app.spanStyle("text:Edited 2 files, ran 2 commands").color;
      expect(app.spanStyle("text:Ran 1 command, read 1 file").color).toBe(neutralColor);
      expect(app.spanStyle("text:Ran npm run integration").color).toBe(neutralColor);
    } finally {
      app.dispose();
    }
  });
});
