import { describe, expect, open, test } from "nsh/test";

import { MOTION } from "@/ui";

import {
  COLLAPSE_FADE_LEAD_MS,
} from "./stream-disclosure-motion";
import {
  countStreamingSegments,
  createStreamEntranceTracker,
  resetStreamEntranceMemory,
  STREAM_ROW_ENTER_DISTANCE,
} from "./stream-enter-motion";
import type { TimelineRow } from "./work-details";

const OPEN = { width: 960, height: 960, platform: "linux", clock: {} } as const;
const OPEN_REDUCED = {
  width: 960,
  height: 960,
  platform: "linux",
  clock: {},
  reducedMotion: true,
} as const;

async function readProbes(app: Awaited<ReturnType<typeof open>>): Promise<readonly string[]> {
  await app.press("Read Probes");
  return app.texts();
}

function makeUserRow(id: string): TimelineRow {
  return {
    kind: "item",
    id,
    turnId: `turn-${id}`,
    item: {
      kind: "user_message",
      id,
      createdAt: 1000,
      turnId: `turn-${id}`,
      text: `msg ${id}`,
    },
  };
}

function makeWorkGroupRow(id: string, itemIds: readonly string[]): TimelineRow {
  return {
    kind: "work_group",
    id,
    turnId: `turn-${id}`,
    closedByFollowingItem: false,
    items: itemIds.map((itemId) => ({
      kind: "tool_call",
      id: itemId,
      createdAt: 1000,
      turnId: `turn-${id}`,
      source: "agent",
      toolName: "read",
      status: "done",
      detail: { kind: "read", path: `src/${itemId}.ts`, content: "" },
    })),
  };
}

function parseRow(texts: readonly string[]): { opacity: number; translateY: number } {
  const line = texts.find((t) => t.startsWith("row:"));
  if (!line) throw new Error(`row readout missing: ${texts.join(" | ")}`);
  const [, op, ty] = line.split(":");
  return { opacity: Number(op), translateY: Number(ty) };
}

function parseNumber(texts: readonly string[], prefix: string): number {
  const line = texts.find((t) => t.startsWith(prefix));
  if (!line) throw new Error(`${prefix} missing: ${texts.join(" | ")}`);
  return Number(line.slice(prefix.length));
}

function parsePair(
  texts: readonly string[],
  prefix: string,
): { opacity: number; boxOpen: boolean } {
  const line = texts.find((t) => t.startsWith(prefix));
  if (!line) throw new Error(`${prefix} missing: ${texts.join(" | ")}`);
  const [, op, box] = line.split(":");
  return { opacity: Number(op), boxOpen: box === "true" };
}

function parseDisc(texts: readonly string[]): {
  opacity: number;
  boxOpen: boolean;
  effectiveOpen: boolean;
  heldByFocus: boolean;
  collapsing: boolean;
} {
  const line = texts.find((t) => t.startsWith("disc:"));
  if (!line) throw new Error(`disc readout missing: ${texts.join(" | ")}`);
  const [, op, box, eff, held, col] = line.split(":");
  return {
    opacity: Number(op),
    boxOpen: box === "true",
    effectiveOpen: eff === "true",
    heldByFocus: held === "true",
    collapsing: col === "true",
  };
}

// ============================================================================
// Pure Unit Tests (Item 2 rules)
// ============================================================================

describe("Stream entrance & segment detection rules", () => {
  test("countStreamingSegments ignores per-token growth and detects block boundaries", () => {
    expect(countStreamingSegments("")).toBe(0);
    expect(countStreamingSegments("Hello")).toBe(1);
    expect(countStreamingSegments("Hello world, more tokens inside one paragraph.")).toBe(1);
    expect(countStreamingSegments("Para one.\n\nPara two.")).toBe(2);
    expect(countStreamingSegments("Para one.\n\n## Heading\n- item a\n- item b")).toBe(4);
    expect(
      countStreamingSegments("Intro\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nOutro"),
    ).toBe(3);
  });

  test("entrance tracker suppresses initial open, loading, loadOlder prepends, tab switches, and cell recycles", () => {
    resetStreamEntranceMemory();

    // 1. Initial populated open: zero entrance.
    const t1 = createStreamEntranceTracker(() => "agent-1");
    const r0 = makeUserRow("r0");
    const r1 = makeUserRow("r1");
    t1.syncRows([r0, r1], { phase: "ready" });
    expect(t1.isPendingEnter("r0")).toBe(false);
    expect(t1.isPendingEnter("r1")).toBe(false);

    // 2. Live tail row enters once, then recycling does NOT replay.
    const r2 = makeUserRow("r2");
    t1.syncRows([r0, r1, r2], { phase: "ready" });
    expect(t1.consumeEnter("r2")).toBe(true);
    expect(t1.consumeEnter("r2")).toBe(false);

    // 3. Brand-new work_group enters at row level (not double-animating initial items);
    //    subsequent live steps added to that existing group enter individually.
    const wg1 = makeWorkGroupRow("wg-1", ["step-a"]);
    t1.syncRows([r0, r1, r2, wg1], { phase: "ready" });
    expect(t1.consumeEnter("wg-1")).toBe(true);
    expect(t1.consumeEnter("step-a")).toBe(false);

    const wg1Expanded = makeWorkGroupRow("wg-1", ["step-a", "step-b"]);
    t1.syncRows([r0, r1, r2, wg1Expanded], { phase: "ready" });
    expect(t1.consumeEnter("wg-1")).toBe(false);
    expect(t1.consumeEnter("step-b")).toBe(true);
    expect(t1.consumeEnter("step-b")).toBe(false);

    // 4. loadOlder prepend (both explicit guard and shifted first row) suppresses entrance.
    t1.setPrependingOlder(true);
    const old1 = makeUserRow("old-1");
    t1.syncRows([old1, r0, r1, r2, wg1Expanded], { phase: "ready", loadingOlder: true });
    t1.setPrependingOlder(false);
    expect(t1.isPendingEnter("old-1")).toBe(false);

    const old0 = makeUserRow("old-0");
    t1.syncRows([old0, old1, r0, r1, r2, wg1Expanded], { phase: "ready" });
    expect(t1.isPendingEnter("old-0")).toBe(false);

    // 5. Switching tabs / remounting the same agentId suppresses all already-seen rows.
    const tRemount = createStreamEntranceTracker(() => "agent-1");
    tRemount.syncRows([old0, old1, r0, r1, r2, wg1Expanded], { phase: "ready" });
    expect(tRemount.isPendingEnter("r2")).toBe(false);
    expect(tRemount.isPendingEnter("step-b")).toBe(false);

    // 6. Initial loading -> ready fetch suppresses entrance.
    const tLoading = createStreamEntranceTracker(() => "agent-loading");
    tLoading.syncRows([], { phase: "loading" });
    const fetched = makeUserRow("fetched-1");
    tLoading.syncRows([fetched], { phase: "ready" });
    expect(tLoading.isPendingEnter("fetched-1")).toBe(false);
  });
});

// ============================================================================
// Virtual-Clock UI Tests (Items 2, 3, 4 & 5)
// ============================================================================

describe("Message stream motion Items 2, 3, 4 (virtual clock)", () => {
  test("Item 2: live row enters smoothly, recycled row snaps, streaming text pulses per segment only", async () => {
    const app = await open("./stream-motion-items234.fixture.tsx", OPEN);
    try {
      await app.waitFor("text:RowBody:row-init-0");
      app.clock!.pause();

      // Initial row at open sits settled at (1, 0).
      expect(parseRow(await readProbes(app))).toEqual({ opacity: 1, translateY: 0 });

      // Live appended row starts at (0, STREAM_ROW_ENTER_DISTANCE), moves strictly between at
      // midpoint, and settles at (1, 0).
      await app.press("Row Append Live");
      const start = parseRow(await readProbes(app));
      expect(start.opacity).toBeCloseTo(0, 2);
      expect(start.translateY).toBeCloseTo(STREAM_ROW_ENTER_DISTANCE, 1);

      await app.clock!.runFor(Math.round(MOTION.standard.duration.enter / 2));
      const mid = parseRow(await readProbes(app));
      expect(mid.opacity).toBeGreaterThan(0.15);
      expect(mid.opacity).toBeLessThan(0.95);
      expect(mid.translateY).toBeGreaterThan(0.2);
      expect(mid.translateY).toBeLessThan(STREAM_ROW_ENTER_DISTANCE - 0.5);

      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      const end = parseRow(await readProbes(app));
      expect(end.opacity).toBeCloseTo(1, 2);
      expect(end.translateY).toBeCloseTo(0, 2);

      // Rebinding/recycling to an already-seen row produces zero entrance animation.
      await app.press("Row Recycle Seen");
      expect(parseRow(await readProbes(app))).toEqual({ opacity: 1, translateY: 0 });

      // Streaming tokens within the same paragraph do NOT trigger the segment reveal veil.
      await app.press("Stream Token");
      expect(parseNumber(await readProbes(app), "veil:")).toBeCloseTo(0, 2);

      // Starting a new paragraph pulses the GPU opacity-only veil smoothly to 0.
      await app.press("Stream Paragraph");
      const veilStart = parseNumber(await readProbes(app), "veil:");
      expect(veilStart).toBeGreaterThan(0.5);

      await app.clock!.runFor(Math.round(MOTION.standard.duration.enter / 2));
      const veilMid = parseNumber(await readProbes(app), "veil:");
      expect(veilMid).toBeGreaterThan(0.05);
      expect(veilMid).toBeLessThan(veilStart - 0.05);

      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      expect(parseNumber(await readProbes(app), "veil:")).toBeCloseTo(0, 2);
    } finally {
      app.dispose();
    }
  });

  test("Item 3: disclosure expands with fade-in, collapses fade-out-first then height on exit spring, reverses cleanly, and protects keyboard focus", async () => {
    const app = await open("./stream-motion-items234.fixture.tsx", OPEN);
    try {
      await app.waitFor("text:Disc Open");
      app.clock!.pause();

      // 1. Expand: box opens immediately, opacity fades 0 -> 1 smoothly.
      await app.press("Disc Open");
      const expStart = parseDisc(await readProbes(app));
      expect(expStart.boxOpen).toBe(true);
      expect(expStart.opacity).toBeCloseTo(0, 2);

      await app.clock!.runFor(Math.round(MOTION.standard.duration.enter / 2));
      const expMid = parseDisc(await readProbes(app));
      expect(expMid.boxOpen).toBe(true);
      expect(expMid.opacity).toBeGreaterThan(0.15);
      expect(expMid.opacity).toBeLessThan(0.95);

      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      expect(parseDisc(await readProbes(app)).opacity).toBeCloseTo(1, 2);

      // 2. Collapse Phase 1 (fade-out first): during COLLAPSE_FADE_LEAD_MS (50ms), box stays
      //    open while opacity drops strictly below 1 (36ms = two 60Hz ticks, still < 50ms lead).
      await app.press("Disc AutoClose");
      await app.clock!.runFor(36);
      const fadeLead = parseDisc(await readProbes(app));
      expect(fadeLead.boxOpen).toBe(true);
      expect(fadeLead.opacity).toBeGreaterThan(0.05);
      expect(fadeLead.opacity).toBeLessThan(0.95);

      // 3. Mid-flight reversal during fade lead: pressing trigger cancels collapse and fades
      //    back toward 1 from the current mid-flight opacity (never snaps to 0).
      await app.press("Disc Trigger");
      const revStart = parseDisc(await readProbes(app));
      expect(revStart.boxOpen).toBe(true);
      expect(revStart.effectiveOpen).toBe(true);
      expect(revStart.opacity).toBeGreaterThan(0.05);

      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 40);
      const revAfterLead = parseDisc(await readProbes(app));
      expect(revAfterLead.boxOpen).toBe(true);
      expect(revAfterLead.opacity).toBeGreaterThan(revStart.opacity);

      await app.clock!.runFor(MOTION.standard.duration.enter);
      expect(parseDisc(await readProbes(app)).opacity).toBeCloseTo(1, 2);

      // 4. Full collapse Phase 1 -> Phase 2: after COLLAPSE_FADE_LEAD_MS, box closes AND
      //    notifies coordinator (`collapsing === true`) so scroll follow runs on exit spring.
      await app.press("Disc AutoClose");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 10);
      const phase2 = parseDisc(await readProbes(app));
      expect(phase2.boxOpen).toBe(false);
      expect(phase2.collapsing).toBe(true);

      await app.clock!.runFor(MOTION.quick.duration.exit + 40);
      expect(parseDisc(await readProbes(app)).opacity).toBeCloseTo(0, 2);

      // 5. Synchronized scroll-follow shrink on exit spring: starts at -120, mid strictly
      //    between -120 and 0, settles cleanly to 0.
      await app.press("Shrink Trigger");
      await app.clock!.runFor(16);
      const shrinkStart = parseNumber(await readProbes(app), "shrink:");
      expect(shrinkStart).toBeLessThan(-60);

      await app.clock!.runFor(100);
      const shrinkMid = parseNumber(await readProbes(app), "shrink:");
      expect(shrinkMid).toBeGreaterThan(shrinkStart);
      expect(shrinkMid).toBeLessThan(-1);

      await app.clock!.runFor(420);
      expect(Math.abs(parseNumber(await readProbes(app), "shrink:"))).toBeLessThan(0.05);

      // 6. Focus protection: auto-collapse while keyboard focus is inside holds open,
      //    blur does NOT surprise-collapse, and manual trigger press closes cleanly.
      await app.press("Disc Open");
      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      await app.press("Disc FocusIn");
      await app.press("Disc AutoClose");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 60);
      const focusedHold = parseDisc(await readProbes(app));
      expect(focusedHold.boxOpen).toBe(true);
      expect(focusedHold.effectiveOpen).toBe(true);
      expect(focusedHold.heldByFocus).toBe(true);
      expect(focusedHold.opacity).toBeCloseTo(1, 2);

      await app.press("Disc FocusOut");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 60);
      expect(parseDisc(await readProbes(app)).boxOpen).toBe(true);

      await app.press("Disc Trigger");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + MOTION.quick.duration.exit + 40);
      expect(parseDisc(await readProbes(app)).boxOpen).toBe(false);

      // 7. Display-mode switch snaps immediately with zero collapse lead.
      await app.press("Disc Open");
      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      await app.press("Disc ModeSnap");
      const snapped = parseDisc(await readProbes(app));
      expect(snapped.boxOpen).toBe(false);
      expect(snapped.opacity).toBeCloseTo(0, 2);
    } finally {
      app.dispose();
    }
  });

  test("Item 4: WorkingDot footer glides smoothly downward, retargets mid-flight, and stays single under growing AgentStreamView", async () => {
    const app = await open("./stream-motion-items234.fixture.tsx", OPEN);
    try {
      await app.waitFor("id:stream-working");
      app.clock!.pause();

      // Direct UI-thread spring glide probe on non-overflowing growth.
      await app.press("Dot Nudge");
      expect(parseNumber(await readProbes(app), "dot:")).toBeCloseTo(-48, 0);

      await app.clock!.runFor(90);
      const dotMid = parseNumber(await readProbes(app), "dot:");
      expect(dotMid).toBeGreaterThan(-47);
      expect(dotMid).toBeLessThan(-1);

      // Mid-flight retarget adds smoothly from current position instead of snapping to 0.
      await app.press("Dot Nudge");
      const dotRetarget = parseNumber(await readProbes(app), "dot:");
      expect(dotRetarget).toBeLessThan(dotMid - 35);

      await app.clock!.runFor(520);
      expect(Math.abs(parseNumber(await readProbes(app), "dot:"))).toBeLessThan(0.05);

      // End-to-end AgentStreamView: WorkingDot stays a single mounted node under all rows
      // across multiple live step & message arrivals.
      const dotBefore = app.layout("id:stream-working")!;
      expect(dotBefore).not.toBeNull();
      expect(app.layout("label:Working >> nth=1")).toBeNull();

      await app.press("E2E Append Step");
      await app.waitFor("id:tool-row-e2e-tc-live-1");
      expect(app.layout("label:Working >> nth=1")).toBeNull();

      await app.press("E2E Append Row");
      await app.waitFor("text:Live assistant update #2");
      expect(app.layout("label:Working >> nth=1")).toBeNull();

      const dotAfter = app.layout("id:stream-working")!;
      const latestMsg = app.layout("text:Live assistant update #2")!;
      expect(dotAfter.y).toBeGreaterThan(dotBefore.y);
      expect(latestMsg.y + latestMsg.height).toBeLessThanOrEqual(dotAfter.y + 1);

      // Finishing the turn hides WorkingDot and auto-collapses the Detailed work group once.
      await app.press("E2E Finish Turn");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 420);
      expect(app.layout("id:stream-working")).toBeNull();
      await app.waitFor("text:Edited 1 file, ran 1 command");
      expect(app.layout("id:tool-row-e2e-tc-live-1")).toBeNull();

      // Older history load keeps earlier rows visible without errors.
      await app.press("E2E Load Older");
      await app.waitFor("text:Earlier history prompt.");
    } finally {
      app.dispose();
    }
  });

  test("Compaction row, standalone turn_changes card, and ToolExpandedCard share the same two-phase disclosure and row entrance motion", async () => {
    const app = await open("./stream-motion-items234.fixture.tsx", OPEN);
    try {
      await app.waitFor("id:probe-compaction");
      app.clock!.pause();

      // 1. Compaction row (`TraceQuietRow`): expand fades 0 -> 1, collapse holds box open
      //    during fade lead (`36ms < COLLAPSE_FADE_LEAD_MS`) then closes after lead.
      await app.press("id:probe-compaction");
      expect(parsePair(await readProbes(app), "compact:")).toEqual({ opacity: 0, boxOpen: true });
      await app.clock!.runFor(Math.round(MOTION.standard.duration.enter / 2));
      const compMid = parsePair(await readProbes(app), "compact:");
      expect(compMid.boxOpen).toBe(true);
      expect(compMid.opacity).toBeGreaterThan(0.15);
      expect(compMid.opacity).toBeLessThan(0.95);
      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      expect(parsePair(await readProbes(app), "compact:")).toEqual({ opacity: 1, boxOpen: true });

      await app.press("id:probe-compaction");
      await app.clock!.runFor(36);
      const compFadeLead = parsePair(await readProbes(app), "compact:");
      expect(compFadeLead.boxOpen).toBe(true);
      expect(compFadeLead.opacity).toBeLessThan(0.95);
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + MOTION.quick.duration.exit + 40);
      expect(parsePair(await readProbes(app), "compact:")).toEqual({ opacity: 0, boxOpen: false });

      // 2. Tool expanded card (`ToolCallRow` -> `ToolExpandedCard`): same two-phase disclosure.
      await app.press("id:probe-tool-row");
      expect(parsePair(await readProbes(app), "toolcard:")).toEqual({ opacity: 0, boxOpen: true });
      await app.clock!.runFor(Math.round(MOTION.standard.duration.enter / 2));
      const tcMid = parsePair(await readProbes(app), "toolcard:");
      expect(tcMid.boxOpen).toBe(true);
      expect(tcMid.opacity).toBeGreaterThan(0.15);
      expect(tcMid.opacity).toBeLessThan(0.95);
      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      expect(parsePair(await readProbes(app), "toolcard:")).toEqual({ opacity: 1, boxOpen: true });
      expect(app.layout("id:probe-tool-row-card")).not.toBeNull();

      await app.press("id:probe-tool-row");
      await app.clock!.runFor(36);
      const tcFadeLead = parsePair(await readProbes(app), "toolcard:");
      expect(tcFadeLead.boxOpen).toBe(true);
      expect(tcFadeLead.opacity).toBeLessThan(0.95);
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + MOTION.quick.duration.exit + 40);
      expect(parsePair(await readProbes(app), "toolcard:")).toEqual({ opacity: 0, boxOpen: false });

      // 3. Standalone `TurnChangesCard` (`StreamBoxDisclosure`): same two-phase disclosure.
      await app.press("text:+18 >> nth=0");
      expect(parsePair(await readProbes(app), "changes:")).toEqual({ opacity: 0, boxOpen: true });
      await app.clock!.runFor(Math.round(MOTION.standard.duration.enter / 2));
      const chMid = parsePair(await readProbes(app), "changes:");
      expect(chMid.boxOpen).toBe(true);
      expect(chMid.opacity).toBeGreaterThan(0.15);
      expect(chMid.opacity).toBeLessThan(0.95);
      await app.clock!.runFor(MOTION.standard.duration.enter + 40);
      expect(parsePair(await readProbes(app), "changes:")).toEqual({ opacity: 1, boxOpen: true });

      await app.press("text:+18 >> nth=0");
      await app.clock!.runFor(36);
      const chFadeLead = parsePair(await readProbes(app), "changes:");
      expect(chFadeLead.boxOpen).toBe(true);
      expect(chFadeLead.opacity).toBeLessThan(0.95);
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + MOTION.quick.duration.exit + 40);
      expect(parsePair(await readProbes(app), "changes:")).toEqual({ opacity: 0, boxOpen: false });

      // 4. Live-appended standalone `compaction` and `turn_changes` rows inside AgentStreamView
      //    enter and render through the shared row pipeline.
      await app.press("E2E Append Cards");
      await app.waitFor("id:compaction-row-e2e-comp-live");
      await app.waitFor("text:+24");
    } finally {
      app.dispose();
    }
  });

  test("Running commands stay flat and do not collapse when the user steers mid-turn, collapsing only once the turn finishes", async () => {
    const app = await open("./stream-motion-items234.fixture.tsx", OPEN);
    try {
      await app.waitFor("id:tool-row-e2e-tc1");
      app.clock!.pause();

      // Add a second completed command in turn `e2e-t1` so the work group has multiple steps.
      await app.press("E2E Append Step");
      await app.waitFor("id:tool-row-e2e-tc-live-1");

      // User interjects while the turn is still running (`runningTurnIds: ["e2e-t1", "e2e-t2"]`):
      // already-displayed commands in `e2e-t1` must stay flat and NOT auto-collapse.
      await app.press("E2E Steer User");
      await app.waitFor("text:Also check the dark theme contrast.");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 500);
      expect(app.layout("id:tool-row-e2e-tc1")).not.toBeNull();
      expect(app.layout("id:tool-row-e2e-tc-live-1")).not.toBeNull();
      expect(app.layout("id:tool-row-e2e-tc-steer-2")).not.toBeNull();
      expect(app.layout("id:work-group-summary-work-group-e2e-t1-e2e-th1")).toBeNull();

      // Once the turn actually finishes, `e2e-t1` collapses cleanly into its 1-line summary.
      await app.press("E2E Finish Turn");
      await app.clock!.runFor(COLLAPSE_FADE_LEAD_MS + 420);
      await app.waitFor("text:Edited 1 file, ran 1 command");
      expect(app.layout("id:tool-row-e2e-tc-live-1")).toBeNull();
    } finally {
      app.dispose();
    }
  });

  test("Item 5: reduceMotion settles entrance, streaming veil, disclosure, shrink, and working dot directly", async () => {
    const app = await open("./stream-motion-items234.fixture.tsx", OPEN_REDUCED);
    try {
      await app.waitFor("text:RowBody:row-init-0");
      app.clock!.pause();

      await app.press("Row Append Live");
      expect(parseRow(await readProbes(app))).toEqual({ opacity: 1, translateY: 0 });

      await app.press("Stream Paragraph");
      expect(parseNumber(await readProbes(app), "veil:")).toBeCloseTo(0, 2);

      await app.press("Disc Open");
      const openState = parseDisc(await readProbes(app));
      expect(openState.boxOpen).toBe(true);
      expect(openState.opacity).toBeCloseTo(1, 2);

      await app.press("Disc AutoClose");
      const closeState = parseDisc(await readProbes(app));
      expect(closeState.boxOpen).toBe(false);
      expect(closeState.opacity).toBeCloseTo(0, 2);

      await app.press("Shrink Trigger");
      expect(parseNumber(await readProbes(app), "shrink:")).toBeCloseTo(0, 2);

      await app.press("Dot Nudge");
      expect(parseNumber(await readProbes(app), "dot:")).toBeCloseTo(0, 2);
    } finally {
      app.dispose();
    }
  });
});
