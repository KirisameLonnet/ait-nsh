import { describe, expect, open, test } from "nsh/test";

import {
  computeFittedImageSize,
  computeStageInsets,
  formatImageCaption,
  isHashOnlyFileName,
} from "./image-viewer";

const HASH_FILE = "12b5a033b18bfd3b54ad2c97c9bd5a473874eb3f94157680a4a1d6b673431170.png";

describe("image viewer helpers", () => {
  test("hides hash-only and generic names while keeping human captions", () => {
    expect(isHashOnlyFileName(HASH_FILE)).toBe(true);
    expect(isHashOnlyFileName("d41d8cd98f00b204e9800998ecf8427e.jpg")).toBe(true);
    expect(isHashOnlyFileName("550e8400-e29b-41d4-a716-446655440000.png")).toBe(true);
    expect(isHashOnlyFileName("img_0123456789abcdef0123456789abcdef.webp")).toBe(true);
    expect(formatImageCaption(HASH_FILE)).toBeNull();
    expect(formatImageCaption("Image")).toBeNull();
    expect(formatImageCaption("   ")).toBeNull();

    expect(isHashOnlyFileName("Release telemetry banner.png")).toBe(false);
    expect(formatImageCaption("Release telemetry banner.png")).toBe("Release telemetry banner.png");
    expect(formatImageCaption("architecture-diagram.png")).toBe("architecture-diagram.png");
    expect(formatImageCaption("OK chart")).toBe("OK chart");
  });

  test("fits wide, tall, tiny and huge pictures inside 1280 and 760 windows without upscaling", () => {
    const windows = [
      { width: 1280, height: 800 },
      { width: 760, height: 600 },
    ] as const;
    const pictures = [
      { name: "wide", width: 1200, height: 360 },
      { name: "tall", width: 360, height: 1200 },
      { name: "tiny", width: 48, height: 32 },
      { name: "huge", width: 2400, height: 1600 },
    ] as const;

    for (const vp of windows) {
      const insets = computeStageInsets({
        viewportWidth: vp.width,
        mobile: false,
        hasMultiple: true,
        hasCaption: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        titleBarHeight: 44,
      });
      const availW = vp.width - insets.left - insets.right;
      const availH = vp.height - insets.top - insets.bottom;
      expect(insets.top).toBeGreaterThanOrEqual(64);

      for (const pic of pictures) {
        const fitted = computeFittedImageSize(pic, vp, insets);
        expect(fitted.width).toBeLessThanOrEqual(availW);
        expect(fitted.height).toBeLessThanOrEqual(availH);
        // Never enlarged past intrinsic dimensions.
        expect(fitted.width).toBeLessThanOrEqual(pic.width);
        expect(fitted.height).toBeLessThanOrEqual(pic.height);
        if (pic.name === "tiny") {
          expect(fitted).toEqual({ width: 48, height: 32 });
        }
      }
    }
  });
});

describe("ImageViewer UI", () => {
  test("fits wide, tall, tiny and huge images inside 1280 and 760 windows with clear close button and full backdrop", async () => {
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 760, height: 600 },
    ] as const) {
      const app = await open("./image-viewer.fixture.tsx", {
        width: vp.width,
        height: vp.height,
        platform: "linux",
      });

      for (const kind of ["wide", "tall", "tiny", "huge"] as const) {
        await app.press(`id:open-${kind}`);
        await app.waitFor("id:image-viewer-close");

        // Wait until decoded image dimensions settle (tiny stays 48x32; others match aspect ratio).
        if (kind === "tiny") {
          await app.waitUntil(() => {
            const box = app.layout("id:image-viewer-image-frame");
            return box != null && box.width === 48 && box.height === 32;
          });
        } else if (kind === "wide") {
          await app.waitUntil(() => {
            const box = app.layout("id:image-viewer-image-frame");
            return box != null && box.width > box.height * 2.5;
          });
        } else if (kind === "tall") {
          await app.waitUntil(() => {
            const box = app.layout("id:image-viewer-image-frame");
            return box != null && box.height > box.width * 2.5;
          });
        } else {
          await app.waitUntil(() => {
            const box = app.layout("id:image-viewer-image-frame");
            return box != null && Math.abs(box.width / box.height - 1.5) < 0.05;
          });
        }

        const backdrop = app.layout("id:image-viewer-backdrop")!;
        const frame = app.layout("id:image-viewer-image-frame")!;
        const close = app.layout("id:image-viewer-close")!;
        const caption = app.layout("id:image-viewer-caption")!;

        // Dim backdrop covers the whole window edge to edge.
        expect(backdrop.x).toBe(0);
        expect(backdrop.y).toBe(0);
        expect(backdrop.width).toBe(vp.width);
        expect(backdrop.height).toBe(vp.height);

        // Close button sits in the window's top-right corner, clear of the image and traffic lights.
        expect(close.x + close.width).toBeGreaterThanOrEqual(vp.width - 20);
        expect(close.y).toBeLessThanOrEqual(24);
        expect(frame.y).toBeGreaterThanOrEqual(close.y + close.height);

        // Image stays comfortably inside all four edges of the window and above the caption.
        expect(frame.x).toBeGreaterThanOrEqual(48);
        expect(frame.x + frame.width).toBeLessThanOrEqual(vp.width - 48);
        expect(frame.y).toBeGreaterThanOrEqual(60);
        expect(frame.y + frame.height).toBeLessThanOrEqual(vp.height - 68);
        expect(caption.y).toBeGreaterThanOrEqual(frame.y + frame.height);

        await app.press("label:Close");
        await app.waitUntil(() => !app.shows("id:image-viewer-close"));
      }

      app.dispose();
    }
  });

  test("closes three ways: close button, Escape key, and clicking outside on the dimmed backdrop", async () => {
    const app = await open("./image-viewer.fixture.tsx", {
      width: 1280,
      height: 800,
      platform: "linux",
    });

    // 1. Close button.
    await app.press("id:open-wide");
    await app.waitFor("label:Close");
    await app.press("label:Close");
    await app.waitUntil(() => !app.shows("label:Close"));

    // 2. Escape key.
    await app.press("id:open-wide");
    await app.waitFor("label:Close");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("label:Close"));

    // 3. Clicking outside the image on the dimmed backdrop.
    await app.press("id:open-wide");
    await app.waitFor("id:image-viewer-backdrop");
    await app.press("id:image-viewer-backdrop", { position: { x: 16, y: 16 } });
    await app.waitUntil(() => !app.shows("label:Close"));

    app.dispose();
  });

  test("steps through multiple pictures with quiet arrows and count, hides hash-only filenames, and runs Copy/Save", async () => {
    const app = await open("./image-viewer.fixture.tsx", {
      width: 1280,
      height: 800,
      platform: "linux",
    });

    // Single hash-named image shows no visible caption.
    await app.press("id:open-hash");
    await app.waitFor("label:Close");
    expect(app.shows("id:image-viewer-caption")).toBe(false);
    expect(app.texts().join("\n")).not.toContain(HASH_FILE);
    await app.press("label:Close");
    await app.waitUntil(() => !app.shows("label:Close"));

    // Multi-image gallery: stepping + count + caption + hash suppression + Copy/Save.
    await app.press("id:open-gallery");
    await app.waitFor("id:image-viewer-count");
    expect(app.texts("id:image-viewer-count")).toEqual(["1 / 3"]);
    expect(app.texts("id:image-viewer-caption")).toEqual(["Release telemetry banner.png"]);
    expect(app.enabled("label:Previous image")).toBe(false);
    expect(app.enabled("label:Next image")).toBe(true);

    // Copy and Save quiet action buttons work.
    await app.press("label:Copy image");
    await app.press("label:Save image");
    await app.waitUntil(() => app.texts("id:viewer-log").join("").includes("save:Release telemetry banner.png"));
    expect(app.texts("id:viewer-log").join("")).toContain("copy:Release telemetry banner.png");

    // Step to #2 (hash-only filename -> caption hidden).
    await app.press("label:Next image");
    await app.waitUntil(() => app.texts("id:image-viewer-count")[0] === "2 / 3");
    expect(app.shows("id:image-viewer-caption")).toBe(false);
    expect(app.enabled("label:Previous image")).toBe(true);
    expect(app.enabled("label:Next image")).toBe(true);

    // Step to #3 (last image -> Next disabled, caption returns).
    await app.press("label:Next image");
    await app.waitUntil(() => app.texts("id:image-viewer-count")[0] === "3 / 3");
    expect(app.texts("id:image-viewer-caption")).toEqual(["Vertical architecture flow.png"]);
    expect(app.enabled("label:Next image")).toBe(false);

    // Step back to #2.
    await app.press("label:Previous image");
    await app.waitUntil(() => app.texts("id:image-viewer-count")[0] === "2 / 3");

    app.dispose();
  });
});
