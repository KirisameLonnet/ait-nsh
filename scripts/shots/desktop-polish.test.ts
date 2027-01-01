// Desktop Section B verification set: wide (1440x900) and narrow (900x700), light & dark,
// covering conversation stream, split panes, and file tree.
// Run as `SHOTS_TEST=scripts/shots/desktop-polish.test.ts node scripts/shots.mjs`.

import { describe, open, test } from "nsh/test";

import { SHOTS_DIR } from "./out.generated";

const SHOWCASE = "showcase.fixture.tsx";
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 900, height: 700 };

async function capture(
  name: string,
  scene: string,
  size: { width: number; height: number },
) {
  const app = await open(SHOWCASE, { ...size, colorScheme: "light", storage: { "shots.scene": scene } });
  try {
    await app.waitFor(`id:scene-${scene}`, { timeout: 10_000 });
    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      await app.screenshot(`${SHOTS_DIR}/${name}-${scheme}.png`);
    }
  } finally {
    app.dispose();
  }
}

describe("desktop polish shots", () => {
  test("wide 1440x900 running, split, files", async () => {
    await capture("desktop-1440-running", "running", WIDE);
    await capture("desktop-1440-split", "split", WIDE);
    await capture("desktop-1440-files", "files", WIDE);
  }, 180_000);

  test("narrow 900x700 running, split, files", async () => {
    await capture("desktop-900-running", "running", NARROW);
    await capture("desktop-900-split", "split", NARROW);
    await capture("desktop-900-files", "files", NARROW);
  }, 180_000);
});
