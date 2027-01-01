// Priority polish review set: desktop ring/split, phone settings & phone running.
// Run as `SHOTS_TEST=scripts/shots/polish-priority.test.ts node scripts/shots.mjs`.

import { describe, open, test } from "nsh/test";

import { SHOTS_DIR } from "./out.generated";

const SHOWCASE = "showcase.fixture.tsx";
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

type App = Awaited<ReturnType<typeof open>>;

async function capture(
  name: string,
  scene: string,
  size: { width: number; height: number },
  prepare?: (app: App) => Promise<void>,
) {
  const app = await open(SHOWCASE, { ...size, colorScheme: "light", storage: { "shots.scene": scene } });
  try {
    await app.waitFor(`id:scene-${scene}`, { timeout: 10_000 });
    if (prepare) await prepare(app);
    const form = size.width > 600 ? "desktop" : "phone";
    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      await app.screenshot(`${SHOTS_DIR}/${name}-${form}-${scheme}.png`);
    }
  } finally {
    app.dispose();
  }
}

describe("polish priority shots", () => {
  test("desktop idle, running (84%), and split narrow pane", async () => {
    await capture("idle", "shell", DESKTOP);
    await capture("running", "running", DESKTOP);
    await capture("split", "split", DESKTOP);
  }, 180_000);

  test("phone settings general/appearance and running", async () => {
    await capture("settings-general", "settings", PHONE);
    await capture("settings-appearance", "settings-appearance", PHONE);
    await capture("running", "running", PHONE);
  }, 180_000);
});
