// Frames of the edge blur while its content scrolls; run by `mac-blur.mjs`.

import { open, test } from "nsh/test";

import { BLUR_DIR, BLUR_FRAMES, BLUR_STEP } from "./mac-blur.generated";

test("edge blur frames", async () => {
  const app = await open("mac-blur.fixture.tsx", { width: 400, height: 500 });
  await app.scroll("label:stripes", 100);
  // The first picture may be taken before an effect has drawn its first frame.
  await app.screenshot(`${BLUR_DIR}/warm-up.png`);
  for (let frame = 0; frame < BLUR_FRAMES; frame += 1) {
    await app.screenshot(`${BLUR_DIR}/frame-${frame}.png`);
    await app.scroll("label:stripes", BLUR_STEP);
  }
  app.dispose();
});
