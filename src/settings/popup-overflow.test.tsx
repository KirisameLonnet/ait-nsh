import { expect, open, test } from "nsh/test";

import { DEFAULT_UI_FONT_SIZE, MAX_UI_FONT_SIZE } from "@/contracts";

const maxScale = MAX_UI_FONT_SIZE / DEFAULT_UI_FONT_SIZE;
for (const [width, height, fontScale] of [[900, 600, 1.1], [900, 600, maxScale], [1280, 800, maxScale], [380, 560, maxScale]] as const) {
  test(`long popups stay accessible at ${width}x${height} and scale ${fontScale}`, async () => {
    const app = await open("./popup-overflow.fixture.tsx", { width, height, fontScale, platform: "linux" });
    function visible(selector: string) {
      const box = app.layout(selector);
      if (!box || box.clipped || box.hidden || box.width <= 0 || box.height <= 0 ||
        box.x < -1 || box.y < -1 || box.x + box.width > width + 1 || box.y + box.height > height + 1) {
        throw new Error(`${selector} off screen: ${JSON.stringify(box)}`);
      }
    }
    try {
      await app.press("text:Quota");
      visible("id:quota-panel");
      visible("id:quota-toggle-display");
      visible("id:quota-group-claude >> text:Resets in 2h");
      visible("id:quota-group-claude >> text:Resets in 4h");
      visible("id:quota-group-claude >> text:Runs out in 30m");
      await app.scroll("id:quota-panel", 3000);
      visible("text:Open Usage Settings");
      await app.press("text:Open Usage Settings");
      await app.waitUntil(() => !app.shows("id:quota-panel"));
      await app.press("text:Actions");
      const firstAction = "text:Workspace Action 1 — Extended Description";
      visible(firstAction);
      await app.scroll(firstAction, 4000);
      const lastAction = "text:Workspace Action 24 — Extended Description";
      visible(lastAction);
      await app.press(lastAction);
      expect(app.shows("text:action-24")).toBe(true);
      visible("text:Interface font");
      visible("text:Demo Sans Variable Extended Typography Family 1");
      await app.press("text:Demo Sans Variable Extended Typography Family 1");
      const option = (n: number) => `text:Demo Sans Variable Extended Typography Family ${n}`;
      await app.scroll(option(2), 4000);
      visible(option(28));
      await app.press(option(28));
      expect(app.shows("text:font-28")).toBe(true);
      visible(option(28));
      visible("text:Interface font");
      await app.press("text:Notify");
      visible("id:notification-toast-demo-3");
    } finally {
      app.dispose();
    }
  });
}
