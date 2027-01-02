import { describe, expect, open, test } from "nsh/test";

import { computeThemeSurfacesFor } from "./surface-gate";

/** Minimal pure-JS RFC 1950/1951 zlib inflate so PNG pixels can be verified inside NSH's JS runtime. */
function inflateZlib(src: Uint8Array): Uint8Array {
  let bitPos = 16; // skip 2-byte zlib header
  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i += 1) {
      const byte = src[bitPos >> 3] ?? 0;
      val |= ((byte >> (bitPos & 7)) & 1) << i;
      bitPos += 1;
    }
    return val;
  };
  const buildTree = (lengths: readonly number[]) => {
    const maxBits = Math.max(1, ...lengths);
    const blCount = new Int32Array(maxBits + 1);
    for (const l of lengths) if (l > 0) blCount[l]! += 1;
    const nextCode = new Int32Array(maxBits + 1);
    let code = 0;
    for (let bits = 1; bits <= maxBits; bits += 1) {
      code = (code + blCount[bits - 1]!) << 1;
      nextCode[bits] = code;
    }
    const table = new Map<number, number>();
    for (let sym = 0; sym < lengths.length; sym += 1) {
      const len = lengths[sym]!;
      if (len > 0) {
        const c = nextCode[len]!;
        nextCode[len] = c + 1;
        table.set((len << 16) | c, sym);
      }
    }
    return { table, maxBits };
  };
  const decodeSym = (tree: { table: Map<number, number>; maxBits: number }): number => {
    let code = 0;
    for (let len = 1; len <= tree.maxBits; len += 1) {
      code = (code << 1) | readBits(1);
      const sym = tree.table.get((len << 16) | code);
      if (sym !== undefined) return sym;
    }
    throw new Error("Invalid Huffman code");
  };

  const LEN_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
  ];
  const LEN_EXTRA = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
  ];
  const DIST_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
  ];
  const DIST_EXTRA = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
  ];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  const fixedLit = buildTree(
    Array.from({ length: 288 }, (_, i) => (i <= 143 ? 8 : i <= 255 ? 9 : i <= 279 ? 7 : 8)),
  );
  const fixedDist = buildTree(Array.from({ length: 32 }, () => 5));

  let out = new Uint8Array(65536);
  let outLen = 0;
  const ensure = (extra: number) => {
    if (outLen + extra <= out.length) return;
    let nextCap = out.length * 2;
    while (nextCap < outLen + extra) nextCap *= 2;
    const grown = new Uint8Array(nextCap);
    grown.set(out.subarray(0, outLen));
    out = grown;
  };

  let bfinal = 0;
  while (!bfinal) {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      bitPos = (bitPos + 7) & ~7;
      const bytePos = bitPos >> 3;
      const len = src[bytePos]! | (src[bytePos + 1]! << 8);
      bitPos = (bytePos + 4) << 3;
      ensure(len);
      out.set(src.subarray(bytePos + 4, bytePos + 4 + len), outLen);
      outLen += len;
      bitPos += len << 3;
    } else {
      let litTree = fixedLit;
      let distTree = fixedDist;
      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Array<number>(19).fill(0);
        for (let i = 0; i < hclen; i += 1) clLens[CL_ORDER[i]!] = readBits(3);
        const clTree = buildTree(clLens);
        const lens: number[] = [];
        while (lens.length < hlit + hdist) {
          const sym = decodeSym(clTree);
          if (sym < 16) lens.push(sym);
          else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = lens[lens.length - 1] ?? 0;
            for (let k = 0; k < rep; k += 1) lens.push(prev);
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            for (let k = 0; k < rep; k += 1) lens.push(0);
          } else {
            const rep = readBits(7) + 11;
            for (let k = 0; k < rep; k += 1) lens.push(0);
          }
        }
        litTree = buildTree(lens.slice(0, hlit));
        distTree = buildTree(lens.slice(hlit));
      }
      while (true) {
        const sym = decodeSym(litTree);
        if (sym === 256) break;
        if (sym < 256) {
          ensure(1);
          out[outLen++] = sym;
        } else {
          const li = sym - 257;
          const length = LEN_BASE[li]! + readBits(LEN_EXTRA[li]!);
          const di = decodeSym(distTree);
          const dist = DIST_BASE[di]! + readBits(DIST_EXTRA[di]!);
          ensure(length);
          for (let k = 0; k < length; k += 1) {
            out[outLen] = out[outLen - dist]!;
            outLen += 1;
          }
        }
      }
    }
  }
  return out.subarray(0, outLen);
}

/** Pure-JS PNG RGBA pixel reader for verifying real rendered colors on macOS `--target macos`. */
function decodePngRgba(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let channels = 4;
  const idatParts: Uint8Array[] = [];
  for (let at = 8; at < bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!);
    const chunk = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(0);
      height = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(4);
      channels = chunk[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") {
      idatParts.push(chunk);
    }
    at += 12 + length;
  }
  const totalLen = idatParts.reduce((s, p) => s + p.length, 0);
  const compressed = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of idatParts) {
    compressed.set(p, offset);
    offset += p.length;
  }

  const raw = inflateZlib(compressed);

  const stride = width * channels;
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels]! : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
      const corner = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const a = Math.abs(p - left);
        const b = Math.abs(p - up);
        const c = Math.abs(p - corner);
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + predicted) & 255;
    }
  }
  if (channels === 4) return { width, height, rgba: pixels };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = pixels[i * 3]!;
    rgba[i * 4 + 1] = pixels[i * 3 + 1]!;
    rgba[i * 4 + 2] = pixels[i * 3 + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

function samplePixel(
  png: { width: number; height: number; rgba: Uint8Array },
  ptX: number,
  ptY: number,
  viewportWidth: number,
): readonly [number, number, number] {
  const scale = png.width / viewportWidth;
  const px = Math.max(0, Math.min(png.width - 1, Math.round(ptX * scale)));
  const py = Math.max(0, Math.min(png.height - 1, Math.round(ptY * scale)));
  const idx = (py * png.width + px) * 4;
  return [png.rgba[idx]!, png.rgba[idx + 1]!, png.rgba[idx + 2]!];
}

function expectRgbClose(
  actual: readonly [number, number, number],
  expected: readonly [number, number, number],
  tolerance = 8,
) {
  for (let i = 0; i < 3; i += 1) {
    expect(Math.abs(actual[i]! - expected[i]!)).toBeLessThanOrEqual(tolerance);
  }
}

describe("overlay surfaces follow theme popover color", () => {
  test("apple theme surfaces disable acrylic/glass on overlays and modals", () => {
    for (const version of ["15.5", "26.0"]) {
      const surfaces = computeThemeSurfacesFor("macos", version);
      expect(surfaces?.overlay?.material).toBeNull();
      expect(surfaces?.modal?.material).toBeNull();
      expect(surfaces?.hint?.material).toBeNull();
    }
  });

  test("rendered menu, popover, and select pixels match theme popover color on macOS", async () => {
    const app = await open("./overlay-surface.fixture.tsx", {
      width: 640,
      height: 480,
      colorScheme: "dark",
    });
    try {
      let bytes: Uint8Array;
      try {
        bytes = await app.screenshot();
      } catch {
        // Headless test engine does not rasterize pixels; macOS target runs the full pixel assertions.
        return;
      }
      if (!bytes || bytes.length < 64) return;

      const verifyTheme = async (buttonLabel: string, expectedRgb: readonly [number, number, number]) => {
        await app.press(buttonLabel);

        // 1. Menu + Submenu
        await app.press("Open Menu");
        await app.waitFor("Menu Row Two");
        const menuRow = app.layout("Menu Row Two")!;
        const menuPng = decodePngRgba(await app.screenshot());
        // Sample right side of the non-hovered row (clear of text glyphs).
        const menuRgb = samplePixel(menuPng, menuRow.x + menuRow.width - 10, menuRow.y + menuRow.height / 2, 640);
        expectRgbClose(menuRgb, expectedRgb);

        await app.hover("Open Submenu");
        await app.waitFor("Submenu Row Two");
        const subRow = app.layout("Submenu Row Two")!;
        const subPng = decodePngRgba(await app.screenshot());
        const subRgb = samplePixel(subPng, subRow.x + subRow.width - 10, subRow.y + subRow.height / 2, 640);
        expectRgbClose(subRgb, expectedRgb);
        await app.keyboard.press("escape");
        await app.keyboard.press("escape");

        // 2. Popover
        await app.press("Open Popover");
        await app.waitFor("Popover Surface Sample");
        const popText = app.layout("Popover Surface Sample")!;
        const popPng = decodePngRgba(await app.screenshot());
        const popRgb = samplePixel(popPng, popText.x + 8, popText.y - 12, 640);
        expectRgbClose(popRgb, expectedRgb);
        await app.keyboard.press("escape");

        // 3. Select dropdown
        await app.press("label:Open Select");
        await app.waitFor("Select Option Beta");
        const selRow = app.layout("Select Option Beta")!;
        const selPng = decodePngRgba(await app.screenshot());
        const selRgb = samplePixel(selPng, selRow.x + selRow.width - 10, selRow.y + selRow.height / 2, 640);
        expectRgbClose(selRgb, expectedRgb);
        await app.keyboard.press("escape");
      };

      // Default dark popover is #1a1a1d = rgb(26, 26, 29)
      await verifyTheme("Theme Default", [26, 26, 29]);
      // Ghostty dark popover is #383c48 = rgb(56, 60, 72)
      await verifyTheme("Theme Ghostty", [56, 60, 72]);
    } finally {
      app.dispose();
    }
  }, 60_000);
});
