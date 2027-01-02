// The design2 review set: desktop and phone, dark and light.
// Run as `SHOTS_TEST=scripts/shots/design2.test.ts node scripts/shots.mjs`.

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

const more = async (app: App) => {
  await app.press("label:More");
  await app.waitFor("Find in conversation", { timeout: 5_000 });
};
const find = async (app: App) => {
  await more(app);
  await app.press("Find in conversation");
  await app.waitFor("label:Close find", { timeout: 5_000 });
};
const ring = async (app: App) => {
  await app.press("label:Context window details");
  await app.waitFor("Export session", { timeout: 5_000 });
};

describe("design2 shots", () => {
  for (const [form, size] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
    test(`${form} conversation`, async () => {
      await capture("idle", "shell", size);
      await capture("running", "running", size);
    }, 120_000);
    test(`${form} overlays`, async () => {
      await capture("find", "shell", size, find);
      await capture("more", "shell", size, more);
      await capture("ring", "running", size, ring);
    }, 180_000);
  }
  test("message actions open their menus", async () => {
    const app = await open(SHOWCASE, { ...DESKTOP, storage: { "shots.scene": "shell" } });
    try {
      await app.waitFor("label:Fork turn", { timeout: 10_000 });
      await app.press("label:Fork turn");
      await app.waitFor("Fork in a new workspace", { timeout: 5_000 });
      await app.keyboard.press("escape");
      await app.press("label:Rewind to this message >> nth=0");
      await app.waitFor("This action cannot be undone", { timeout: 5_000 });
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("tabs and split", async () => {
    for (const scene of ["tabs-1", "tabs-5", "tabs-15", "split"]) await capture(scene, scene, DESKTOP);
  }, 180_000);

  for (const [form, size] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
    test(`${form} settings and approvals`, async () => {
      await capture("settings-general", "settings", size);
      await capture("settings-appearance", "settings-appearance", size);
      await capture("approvals", "approvals-perm", size);
    }, 180_000);
  }
});
