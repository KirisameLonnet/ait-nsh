import { describe, open, test } from "nsh/test";

import { SHOTS_DIR } from "../../scripts/shots/out.generated";

const FIXTURE = "./image-viewer.fixture.tsx";

async function snap(
  name: string,
  buttonId: string,
  viewports: readonly { readonly label: string; readonly width: number; readonly height: number }[],
) {
  for (const vp of viewports) {
    const app = await open(FIXTURE, {
      width: vp.width,
      height: vp.height,
      colorScheme: "dark",
    });
    try {
      await app.waitFor(`id:${buttonId}`);
      await app.press(`id:${buttonId}`);
      await app.waitFor("id:image-viewer-close");
      await app.waitUntil(() => {
        const box = app.layout("id:image-viewer-image-frame");
        return box != null && !box.hidden && box.width > 100 && box.height > 100;
      }, { timeout: 5000 });
      for (const scheme of ["dark", "light"] as const) {
        await app.setColorScheme(scheme);
        await app.screenshot(`${SHOTS_DIR}/${name}-${vp.label}-${scheme}.png`);
      }
    } finally {
      app.dispose();
    }
  }
}

describe("image-viewer shots", () => {
  test("wide", async () => {
    await snap("wide", "open-wide", [
      { label: "1280", width: 1280, height: 800 },
      { label: "760", width: 760, height: 600 },
    ]);
  }, 60_000);

  test("tall", async () => {
    await snap("tall", "open-tall", [
      { label: "1280", width: 1280, height: 800 },
      { label: "760", width: 760, height: 600 },
    ]);
  }, 60_000);

  test("gallery", async () => {
    await snap("gallery", "open-gallery", [
      { label: "1280", width: 1280, height: 800 },
    ]);
  }, 60_000);
});
