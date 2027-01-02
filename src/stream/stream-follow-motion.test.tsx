import { describe, expect, open, test } from "nsh/test";

import { MOTION } from "@/ui";

import {
  computeBoundedGlideDistance,
  evaluateSpringState,
  MAX_STREAM_FOLLOW_LAG,
} from "./stream-follow-motion";

const ENTRY = "stream-follow-motion.fixture.tsx";
const LIST = "id:agent-timeline";
const JUMP = "label:Scroll to bottom";
const OPEN_OPTS = { width: 800, height: 600, platform: "linux", clock: {} } as const;

async function readProbeShift(app: Awaited<ReturnType<typeof open>>): Promise<number> {
  await app.press("text:probe-read");
  const raw = app.texts("id:probe-readout")[0] ?? "shift:0";
  return Number.parseFloat(raw.replace("shift:", ""));
}

describe("stream-follow-motion math", () => {
  test("critically damped follow spring moves monotonically without overshoot and keeps velocity on retarget", () => {
    const spec = MOTION.layout.spring.enter;
    const s0 = evaluateSpringState(1000, 1100, 0, spec, 0);
    const s50 = evaluateSpringState(1000, 1100, 0, spec, 50);
    const s120 = evaluateSpringState(1000, 1100, 0, spec, 120);
    const s360 = evaluateSpringState(1000, 1100, 0, spec, 360);

    expect(s0.pos).toBe(1000);
    expect(s50.pos).toBeGreaterThan(1000);
    expect(s50.pos).toBeLessThan(s120.pos);
    expect(s120.pos).toBeLessThanOrEqual(1100);
    expect(s360.pos).toBeGreaterThan(1099);
    expect(s360.pos).toBeLessThanOrEqual(1100.01);
    expect(s50.vel).toBeGreaterThan(0);

    // Retargeting mid-flight to 1180 carries positive velocity forward immediately.
    const nextFromMoving = evaluateSpringState(s50.pos, 1180, s50.vel, spec, 16);
    const nextFromRest = evaluateSpringState(s50.pos, 1180, 0, spec, 16);
    expect(nextFromMoving.pos).toBeGreaterThan(nextFromRest.pos);
  });

  test("caps long-distance jump-to-bottom glide distance strictly below List MIN_OVERSCAN", () => {
    expect(computeBoundedGlideDistance(0, 600)).toBe(0);
    expect(computeBoundedGlideDistance(60, 600)).toBe(60);
    expect(computeBoundedGlideDistance(150, 600)).toBe(150);
    expect(computeBoundedGlideDistance(15_000, 600)).toBe(MAX_STREAM_FOLLOW_LAG);
    expect(MAX_STREAM_FOLLOW_LAG).toBeLessThan(200);
  });
});

describe("message-stream follow scroll motion (virtual clock)", () => {
  test("native UI-thread spring glides through start/mid/end, preserves velocity on mid-flight retarget, cancels on user scroll-up, and settles immediately under reduceMotion", async () => {
    const app = await open(ENTRY, OPEN_OPTS);
    const reduced = await open(ENTRY, { ...OPEN_OPTS, reducedMotion: true });
    try {
      await app.waitFor("id:probe-readout");
      await reduced.waitFor("id:probe-readout");

      // Pause virtual clock and grow tail by 80pt: shiftY starts at +80pt (0px visual jump).
      app.clock!.pause();
      await app.press("text:probe-grow-80");
      const shiftStart = await readProbeShift(app);
      expect(shiftStart).toBeCloseTo(80, 0);

      // Mid-flight at 64ms: strictly between 80 and 0 (gliding smoothly upward).
      await app.clock!.runFor(64);
      const shiftMid1 = await readProbeShift(app);
      expect(shiftMid1).toBeLessThan(shiftStart - 10);
      expect(shiftMid1).toBeGreaterThan(10);

      // Another 80pt arrives mid-flight: shiftY increases by +80 atomically (cancelling -80 scroll -> 0px jump),
      // and the next 32ms advances faster than starting from zero velocity (carried momentum).
      await app.press("text:probe-grow-80");
      const shiftAfterRetarget = await readProbeShift(app);
      expect(shiftAfterRetarget).toBeCloseTo(shiftMid1 + 80, 1);

      await app.clock!.runFor(32);
      const shiftMid2 = await readProbeShift(app);
      const distanceMovedIn32ms = shiftAfterRetarget - shiftMid2;
      const fromRestIn32ms = 160 - (evaluateSpringState(0, 160, 0, MOTION.layout.spring.enter, 32).pos);
      expect(shiftMid2).toBeLessThan(shiftAfterRetarget);
      expect(distanceMovedIn32ms).toBeGreaterThan(160 - fromRestIn32ms);

      // Settle completely to 0.
      await app.clock!.runFor(520);
      expect(await readProbeShift(app)).toBeCloseTo(0, 1);

      // Long-distance jump (14,500pt away) caps initial visual glide at MAX_STREAM_FOLLOW_LAG (180pt).
      await app.press("text:probe-jump-far");
      const jumpStart = await readProbeShift(app);
      expect(jumpStart).toBeCloseTo(MAX_STREAM_FOLLOW_LAG, 0);
      await app.clock!.runFor(64);
      const jumpMid = await readProbeShift(app);
      expect(jumpMid).toBeLessThan(jumpStart - 20);
      expect(jumpMid).toBeGreaterThan(20);

      // User scrolls up mid-flight -> immediately cancels spring and clears shift to 0.
      await app.press("text:probe-user-up");
      expect(await readProbeShift(app)).toBeCloseTo(0, 1);
      await app.clock!.runFor(200);
      expect(await readProbeShift(app)).toBeCloseTo(0, 1);

      // Reduced motion keeps shift at 0 immediately for both growth and jump-to-bottom.
      reduced.clock!.pause();
      await reduced.press("text:probe-grow-80");
      expect(await readProbeShift(reduced)).toBeCloseTo(0, 1);
      await reduced.press("text:probe-jump-far");
      expect(await readProbeShift(reduced)).toBeCloseTo(0, 1);
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("AgentStreamView streaming growth settles to exact reduced-motion resting layout", async () => {
    const app = await open(ENTRY, OPEN_OPTS);
    const reduced = await open(ENTRY, { ...OPEN_OPTS, reducedMotion: true });
    try {
      await app.waitFor("text:Message 135.");
      await reduced.waitFor("text:Message 135.");

      const anchor = "text:Message 135.";
      const yStart = app.layout(anchor)!.y;
      expect(yStart).toBeCloseTo(reduced.layout(anchor)!.y, 1);

      app.clock!.pause();
      await app.press("text:stream-chunk");
      await app.clock!.runFor(48);
      await app.press("text:stream-chunk");
      await app.clock!.runFor(450);

      reduced.clock!.pause();
      await reduced.press("text:stream-chunk");
      await reduced.press("text:stream-chunk");

      expect(app.layout(anchor)!.y).toBeLessThan(yStart);
      expect(app.layout(anchor)!.y).toBeCloseTo(reduced.layout(anchor)!.y, 1);
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("scrolling up mid-flight detaches immediately without fighting scroll, and scrolling back to bottom resumes follow", async () => {
    const app = await open(ENTRY, OPEN_OPTS);
    try {
      await app.waitFor("text:Message 135.");

      // Trigger follow growth, then scroll up mid-flight.
      app.clock!.pause();
      await app.press("text:add-row");
      await app.clock!.runFor(32);

      await app.wheel(LIST, { x: 0, y: -420 });
      await app.clock!.runFor(32);
      expect(app.shows(JUMP)).toBe(true);

      // Detached: new rows do not move the visible message being read.
      const detachedRow = "text:Message 130.";
      const yDetached = app.layout(detachedRow)!.y;
      await app.press("text:add-row");
      await app.press("text:add-row");
      await app.clock!.runFor(400);
      expect(app.shows(JUMP)).toBe(true);
      expect(app.layout(detachedRow)!.y).toBeCloseTo(yDetached, 1);

      // Scroll back to bottom -> resumes following and hides jump button.
      await app.wheel(LIST, { x: 0, y: 2000 });
      await app.clock!.runFor(64);
      expect(app.shows(JUMP)).toBe(false);

      // Next growth follows cleanly again.
      const tailBefore = app.layout("text:Message 142.")!.y;
      await app.press("text:add-row");
      await app.clock!.runFor(450);
      expect(app.layout("text:Message 142.")!.y).toBeLessThan(tailBefore);
      expect(app.shows("text:Message 143.")).toBe(true);
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("Scroll to bottom on a 520-row conversation settles cleanly without long fly-scroll, supports mid-flight user detach, and matches reduceMotion", async () => {
    const app = await open(ENTRY, OPEN_OPTS);
    const reduced = await open(ENTRY, { ...OPEN_OPTS, reducedMotion: true });
    try {
      await app.press("text:load-520");
      await app.waitFor("text:Row 519.");
      await reduced.press("text:load-520");
      await reduced.waitFor("text:Row 519.");

      const restingY = app.layout("text:Row 519.")!.y;
      expect(restingY).toBeCloseTo(reduced.layout("text:Row 519.")!.y, 1);

      // Scroll far up (> 20 screens away) in both normal and reduced-motion instances.
      await app.wheel(LIST, { x: 0, y: -15_000 });
      await app.waitFor(JUMP);
      await reduced.wheel(LIST, { x: 0, y: -15_000 });
      await reduced.waitFor(JUMP);

      // Mid-flight user scroll-up during jump-to-bottom detaches immediately without fighting.
      app.clock!.pause();
      await app.press(JUMP);
      await app.clock!.runFor(48);
      await app.wheel(LIST, { x: 0, y: -420 });
      await app.clock!.runFor(48);
      expect(app.shows(JUMP)).toBe(true);

      // Press Scroll to bottom again: settles cleanly to exact restingY within one spring cycle.
      await app.press(JUMP);
      await app.clock!.runFor(520);
      expect(app.shows("text:Row 519.")).toBe(true);
      expect(app.layout("text:Row 519.")!.y).toBeCloseTo(restingY, 1);
      expect(app.shows(JUMP)).toBe(false);

      // Reduced motion: lands directly at t = 0 with identical resting layout.
      reduced.clock!.pause();
      await reduced.press(JUMP);
      expect(reduced.shows("text:Row 519.")).toBe(true);
      expect(reduced.layout("text:Row 519.")!.y).toBeCloseTo(restingY, 1);
      expect(reduced.shows(JUMP)).toBe(false);
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);
});
