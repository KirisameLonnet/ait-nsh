import { describe, expect, open, test } from "nsh/test";

import {
  bytesToBase64,
  computeFittedImageSize,
  computeStageInsets,
  formatImageCaption,
  isHashOnlyFileName,
  parseDataUri,
  suggestedSaveFileName,
  zoomAroundPoint,
} from "./image-viewer-model";

const HASH_FILE = "12b5a033b18bfd3b54ad2c97c9bd5a473874eb3f94157680a4a1d6b673431170.png";

/** Stand-in for `Image.getSize` in headless `nsh test` (which loads no images). */
function headlessPngSize(src: string): { width: number; height: number } {
  const bytes = parseDataUri(src)?.bytes;
  if (!bytes || bytes.length < 24) throw new Error(`Unsupported test URI: ${src.slice(0, 32)}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

function serializedByteLength(data: unknown): number {
  if (data instanceof Uint8Array) return data.byteLength;
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === "object") return Object.keys(data).length;
  return 0;
}

describe("image viewer model helpers", () => {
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
    expect(suggestedSaveFileName({ alt: HASH_FILE }, "image/png")).toBe("image.png");
    expect(suggestedSaveFileName({ alt: "Diagram" }, "image/webp")).toBe("Diagram.webp");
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
        expect(fitted.width).toBeLessThanOrEqual(pic.width);
        expect(fitted.height).toBeLessThanOrEqual(pic.height);
        if (pic.name === "tiny") {
          expect(fitted).toEqual({ width: 48, height: 32 });
        }
      }
    }
  });

  test("zoomAroundPoint keeps focal point fixed, clamps pan bounds, and resets at 1x", () => {
    const box = { width: 800, height: 600 };
    const vp = { width: 1280, height: 800 };
    // Zooming to 2x around (100, 50) from center shifts pan to (-100, -50), clamped to bounds.
    const z = zoomAroundPoint({ scale: 1, x: 0, y: 0 }, 2, { x: 100, y: 50 }, box, vp);
    expect(z).toEqual({ scale: 2, x: -100, y: -50 });
    // Zooming back to 1x resets pan to origin.
    expect(zoomAroundPoint(z, 1, { x: 100, y: 50 }, box, vp)).toEqual({ scale: 1, x: 0, y: 0 });
    // Zoom past MAX_ZOOM clamps to 4 and pan clamps to (box * 4 - vp) / 2.
    const clamped = zoomAroundPoint({ scale: 1, x: 0, y: 0 }, 10, { x: 9999, y: -9999 }, box, vp);
    expect(clamped.scale).toBe(4);
    expect(clamped.x).toBe(-(800 * 4 - 1280) / 2);
    expect(clamped.y).toBe((600 * 4 - 800) / 2);
  });

  test("round-trips base64 data URIs via btoa/atob", () => {
    const bytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
    const uri = `data:image/png;base64,${bytesToBase64(bytes)}`;
    const parsed = parseDataUri(uri);
    expect(parsed?.mime).toBe("image/png");
    expect(Array.from(parsed?.bytes ?? [])).toEqual(Array.from(bytes));
  });
});

describe("ImageViewer UI", () => {
  test("keeps the picture hidden until Image.getSize resolves so it never jumps on open", async () => {
    let resolveSize!: (size: { width: number; height: number }) => void;
    const app = await open("./image-viewer.fixture.tsx", {
      width: 1280,
      height: 800,
      platform: "linux",
      modules: {
        nsh: {
          "Image.getSize": () =>
            new Promise<{ width: number; height: number }>((resolve) => {
              resolveSize = resolve;
            }),
        },
      },
    });

    await app.press("id:open-wide");
    await app.waitFor("id:image-viewer-close");
    // Before dimensions arrive, the image frame stays hidden instead of flashing a placeholder box.
    const before = app.layout("id:image-viewer-image-frame");
    expect(before === null || before.hidden === true).toBe(true);

    resolveSize({ width: 1200, height: 360 });
    await app.waitUntil(() => {
      const box = app.layout("id:image-viewer-image-frame");
      return box != null && !box.hidden && box.width > box.height * 2.5;
    }, { timeout: 1500 });

    app.dispose();
  });

  const assertFittedAtViewport = async (vp: { readonly width: number; readonly height: number }) => {
    const app = await open("./image-viewer.fixture.tsx", {
      width: vp.width,
      height: vp.height,
      platform: "linux",
      modules: {
        nsh: {
          "Image.getSize": headlessPngSize,
        },
      },
    });

    try {
      for (const kind of ["wide", "tall", "tiny", "huge"] as const) {
        await app.press(`id:open-${kind}`);
        await app.waitFor("id:image-viewer-close");

        try {
          if (kind === "tiny") {
            await app.waitUntil(() => {
              const box = app.layout("id:image-viewer-image-frame");
              return box != null && !box.hidden && box.width === 48 && box.height === 32;
            }, { timeout: 1500 });
          } else if (kind === "wide") {
            await app.waitUntil(() => {
              const box = app.layout("id:image-viewer-image-frame");
              return box != null && !box.hidden && box.width > box.height * 2.5;
            }, { timeout: 1500 });
          } else if (kind === "tall") {
            await app.waitUntil(() => {
              const box = app.layout("id:image-viewer-image-frame");
              return box != null && !box.hidden && box.height > box.width * 2.5;
            }, { timeout: 1500 });
          } else {
            await app.waitUntil(() => {
              const box = app.layout("id:image-viewer-image-frame");
              return box != null && !box.hidden && Math.abs(box.width / box.height - 1.5) < 0.05;
            }, { timeout: 1500 });
          }
        } catch (err) {
          throw new Error(`${kind} @ ${vp.width}x${vp.height}: frame=${JSON.stringify(app.layout("id:image-viewer-image-frame"))} (${String(err)})`);
        }

        const backdrop = app.layout("id:image-viewer-backdrop")!;
        const frame = app.layout("id:image-viewer-image-frame")!;
        const close = app.layout("id:image-viewer-close")!;
        const caption = app.layout("id:image-viewer-caption")!;

        expect(backdrop.x).toBe(0);
        expect(backdrop.y).toBe(0);
        expect(backdrop.width).toBe(vp.width);
        expect(backdrop.height).toBe(vp.height);

        expect(close.x + close.width).toBeGreaterThanOrEqual(vp.width - 20);
        expect(close.y).toBeLessThanOrEqual(24);
        expect(frame.y).toBeGreaterThanOrEqual(close.y + close.height);

        expect(frame.x).toBeGreaterThanOrEqual(48);
        expect(frame.x + frame.width).toBeLessThanOrEqual(vp.width - 48);
        expect(frame.y).toBeGreaterThanOrEqual(60);
        expect(frame.y + frame.height).toBeLessThanOrEqual(vp.height - 68);
        expect(caption.y).toBeGreaterThanOrEqual(frame.y + frame.height);

        await app.press("label:Close");
        await app.waitUntil(() => !app.shows("id:image-viewer-close"));
      }
    } finally {
      app.dispose();
    }
  };

  test("fits wide, tall, tiny and huge images inside a 1280x800 window with clear close button and full backdrop", async () => {
    await assertFittedAtViewport({ width: 1280, height: 800 });
  });

  test("fits wide, tall, tiny and huge images inside a 760x600 window with clear close button and full backdrop", async () => {
    await assertFittedAtViewport({ width: 760, height: 600 });
  });

  test("closes three ways: close button, Escape key, and clicking outside on the dimmed backdrop", async () => {
    const app = await open("./image-viewer.fixture.tsx", {
      width: 1280,
      height: 800,
      platform: "linux",
    });

    await app.press("id:open-wide");
    await app.waitFor("label:Close");
    await app.press("label:Close");
    await app.waitUntil(() => !app.shows("label:Close"));

    await app.press("id:open-wide");
    await app.waitFor("label:Close");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("label:Close"));

    await app.press("id:open-wide");
    await app.waitFor("id:image-viewer-backdrop");
    await app.press("id:image-viewer-backdrop", { position: { x: 16, y: 16 } });
    await app.waitUntil(() => !app.shows("label:Close"));

    app.dispose();
  });

  test("steps through multiple pictures, hides hash-only filenames, and confirms Copy/Save with check mark only", async () => {
    const copied: string[] = [];
    const saved: { path: string; size: number }[] = [];
    const app = await open("./image-viewer.fixture.tsx", {
      width: 1280,
      height: 800,
      platform: "linux",
      modules: {
        nsh: {
          "Image.getSize": headlessPngSize,
          "Clipboard.writeImage": (src: string) => {
            copied.push(src);
          },
        },
        "nsh/desktop": {
          "FileDialog.saveFile": () => "/tmp/out.png",
        },
        "fs/promises": {
          writeFile: (path: string, data: unknown) => {
            saved.push({ path, size: serializedByteLength(data) });
          },
        },
      },
    });

    await app.press("id:open-hash");
    await app.waitFor("label:Close");
    expect(app.shows("id:image-viewer-caption")).toBe(false);
    expect(app.texts().join("\n")).not.toContain(HASH_FILE);
    await app.press("label:Close");
    await app.waitUntil(() => !app.shows("label:Close"));

    await app.press("id:open-gallery");
    await app.waitFor("id:image-viewer-count");
    expect(app.texts("id:image-viewer-count")).toEqual(["1 / 3"]);
    expect(app.texts("id:image-viewer-caption")).toEqual(["Release telemetry banner.png"]);
    expect(app.enabled("label:Previous image")).toBe(false);
    expect(app.enabled("label:Next image")).toBe(true);

    // Copy and Save confirm via check mark (label switches to Copied/Saved), no success toast.
    await app.press("label:Copy image");
    await app.waitFor("label:Copied image");
    expect(copied.length).toBe(1);
    expect(app.texts().join(" ")).not.toContain("Copied image");

    await app.press("label:Save image");
    await app.waitFor("label:Saved image");
    expect(saved.length).toBe(1);
    expect(saved[0]!.path).toBe("/tmp/out.png");
    expect(saved[0]!.size).toBeGreaterThan(100);
    expect(app.texts().join(" ")).not.toContain("Saved image");

    await app.press("label:Next image");
    await app.waitUntil(() => app.texts("id:image-viewer-count")[0] === "2 / 3");
    expect(app.shows("id:image-viewer-caption")).toBe(false);
    expect(app.enabled("label:Previous image")).toBe(true);
    expect(app.enabled("label:Next image")).toBe(true);

    await app.press("label:Next image");
    await app.waitUntil(() => app.texts("id:image-viewer-count")[0] === "3 / 3");
    expect(app.texts("id:image-viewer-caption")).toEqual(["Vertical architecture flow.png"]);
    expect(app.enabled("label:Next image")).toBe(false);

    await app.press("label:Previous image");
    await app.waitUntil(() => app.texts("id:image-viewer-count")[0] === "2 / 3");

    app.dispose();
  });
});
