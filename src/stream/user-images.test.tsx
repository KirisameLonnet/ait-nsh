import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 900, height: 1200, platform: "linux" } as const;

describe("user message images", () => {
  test("renders single image above text, opens lightbox, wraps multiple images, retries failure, omits empty bubble for image-only, and reconciles optimistic local image without RPC", async () => {
    const app = await open("./user-images.fixture.tsx", OPEN);

    // 1. Single remote image loads via host port above text and opens lightbox on press.
    await app.waitFor("id:case-single >> label:Open image");
    const singleThumb = app.layout("id:case-single >> label:Open image")!;
    const singleText = app.layout("text:Single image prompt")!;
    expect(singleThumb.width).toBe(48);
    expect(singleThumb.height).toBe(48);
    expect(singleThumb.y).toBeLessThan(singleText.y);

    await app.press("id:case-single >> label:Open image");
    await app.waitFor("label:Close");
    await app.press("label:Close");
    await app.waitUntil(() => !app.shows("label:Close"));

    // 2. Multiple images render horizontally in a row.
    await app.waitFor("id:case-multi >> label:Open image >> nth=2");
    const m0 = app.layout("id:case-multi >> label:Open image >> nth=0")!;
    const m1 = app.layout("id:case-multi >> label:Open image >> nth=1")!;
    const m2 = app.layout("id:case-multi >> label:Open image >> nth=2")!;
    expect(m0.y).toBe(m1.y);
    expect(m1.y).toBe(m2.y);
    expect(m1.x).toBeGreaterThan(m0.x);
    expect(m2.x).toBeGreaterThan(m1.x);

    // 3. Failure shows short message + Retry; oversized shows "Image too large"; Retry recovers flaky image.
    await app.waitFor("id:case-failed >> text:Image too large");
    await app.waitFor("id:case-failed >> text:Temporary read failure");
    await app.press("id:case-failed >> label:Retry loading image >> nth=0");
    await app.waitFor("id:case-failed >> label:Open image");

    // 4. Image-only message shows thumbnail without empty bubble or Copy prompt button.
    await app.waitFor("id:case-only >> label:Open image");
    expect(app.shows("id:case-only >> label:Copy prompt")).toBe(false);

    // 5. Optimistic message shows local data URI immediately without RPC, and stays intact after echo.
    await app.waitFor("id:case-optimistic >> label:Open image");
    const callsBefore = app.texts().find((t) => t.startsWith("calls:")) ?? "";
    expect(callsBefore).toContain("host-local|/host/provider-images|single.png");
    await app.press("text:echo-optimistic");
    await app.waitFor("id:case-optimistic >> label:Open image");
    const callsAfter = app.texts().find((t) => t.startsWith("calls:")) ?? "";
    expect(callsAfter).toBe(callsBefore);
    expect(app.texts().filter((t) => t === "Optimistic local pic").length).toBe(1);

    // 6. Mobile viewport keeps images visible and usable.
    await app.setViewport(390, 1200);
    await app.waitFor("id:case-single >> label:Open image");
    await app.waitFor("id:case-only >> label:Open image");

    app.dispose();
  });
});
