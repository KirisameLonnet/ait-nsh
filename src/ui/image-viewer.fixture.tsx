import { mount, signal, Text, View } from "nsh";

import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { ImageViewer, type ImageViewerImage } from "./image-viewer";
import { bytesToBase64 } from "./image-viewer-model";

initThemeBus(BUILTIN_THEME_PRESETS);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let offset = 0;
  for (let i = 0; i < blocks; i += 1) {
    const len = Math.min(maxBlock, raw.length - offset);
    const isFinal = i === blocks - 1 ? 1 : 0;
    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, offset + len), pos);
    pos += len;
    offset += len;
  }
  const checksum = adler32(raw);
  const view = new DataView(out.buffer);
  view.setUint32(pos, checksum, false);
  return out;
}

type Rgb = readonly [number, number, number];

function encodeIndexedPng(
  width: number,
  height: number,
  palette: readonly Rgb[],
  bitDepth: 1 | 4,
  raw: Uint8Array,
): string {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = 3; // indexed color
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const plte = new Uint8Array(palette.length * 3);
  for (let i = 0; i < palette.length; i += 1) {
    plte[i * 3] = palette[i]![0];
    plte[i * 3 + 1] = palette[i]![1];
    plte[i * 3 + 2] = palette[i]![2];
  }

  const idat = zlibStore(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [sig, pngChunk("IHDR", ihdr), pngChunk("PLTE", plte), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))];
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    png.set(chunk, offset);
    offset += chunk.length;
  }
  return `data:image/png;base64,${bytesToBase64(png)}`;
}

/** Generates a valid indexed PNG `data:` URI with exact pixel dimensions for tests and shots. */
function makeIndexedPng(
  width: number,
  height: number,
  palette: readonly Rgb[],
  bitDepth: 1 | 4,
  pixelAt: (x: number, y: number) => number,
): string {
  const rowBytes = bitDepth === 1 ? Math.ceil(width / 8) : Math.ceil(width / 2);
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowBytes + 1);
    raw[rowStart] = 0;
    if (bitDepth === 4) {
      for (let x = 0; x < width; x += 2) {
        const hi = pixelAt(x, y) & 0x0f;
        const lo = x + 1 < width ? pixelAt(x + 1, y) & 0x0f : 0;
        raw[rowStart + 1 + (x >> 1)] = (hi << 4) | lo;
      }
    } else {
      for (let b = 0; b < rowBytes; b += 1) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit += 1) {
          const x = b * 8 + bit;
          if (x < width && (pixelAt(x, y) & 1)) {
            byte |= 1 << (7 - bit);
          }
        }
        raw[rowStart + 1 + b] = byte;
      }
    }
  }
  return encodeIndexedPng(width, height, palette, bitDepth, raw);
}

/** Fast row-replicated 1-bit checkerboard PNG so large 2400x1600 fixtures never stall test runs. */
function makeCheckerboardPng(width: number, height: number, palette: readonly [Rgb, Rgb], tileShift: number): string {
  const rowBytes = Math.ceil(width / 8);
  const stride = rowBytes + 1;
  const evenRow = new Uint8Array(stride);
  const oddRow = new Uint8Array(stride);
  for (let b = 0; b < rowBytes; b += 1) {
    let evenByte = 0;
    let oddByte = 0;
    for (let bit = 0; bit < 8; bit += 1) {
      const x = b * 8 + bit;
      if (x < width) {
        if ((x >> tileShift) & 1) evenByte |= 1 << (7 - bit);
        else oddByte |= 1 << (7 - bit);
      }
    }
    evenRow[1 + b] = evenByte;
    oddRow[1 + b] = oddByte;
  }
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw.set((y >> tileShift) & 1 ? oddRow : evenRow, y * stride);
  }
  return encodeIndexedPng(width, height, palette, 1, raw);
}

const WIDE_PALETTE: readonly Rgb[] = [
  [24, 34, 52],
  [36, 54, 82],
  [52, 86, 128],
  [78, 132, 176],
  [120, 176, 206],
  [178, 214, 228],
  [234, 241, 245],
  [44, 152, 138],
  [92, 188, 168],
];

const TALL_PALETTE: readonly Rgb[] = [
  [244, 245, 248],
  [228, 232, 240],
  [200, 208, 222],
  [46, 54, 72],
  [78, 92, 120],
  [56, 130, 214],
  [38, 166, 154],
  [130, 102, 214],
];

type FixtureImageKey = "wide" | "tall" | "tiny" | "huge";

const uriCache: Partial<Record<FixtureImageKey, string>> = {};

function getImageUri(key: FixtureImageKey): string {
  const cached = uriCache[key];
  if (cached) return cached;
  let uri: string;
  if (key === "wide") {
    uri = makeIndexedPng(1200, 360, WIDE_PALETTE, 4, (x, y) => {
      if (y < 44) return 0;
      if (y > 316) return 1;
      const band = Math.floor((y - 44) / 46);
      if (x > 90 && x < 1110 && y > 88 && y < 272) {
        const col = Math.floor((x - 90) / 170);
        if ((x - 90) % 170 < 140) {
          return y > 130 + ((col * 29) % 80) ? 7 + (col % 2) : 6;
        }
      }
      return Math.min(5, Math.max(1, band + 1));
    });
  } else if (key === "tall") {
    uri = makeIndexedPng(360, 1200, TALL_PALETTE, 4, (x, y) => {
      if (x < 24 || x >= 336 || y < 24 || y >= 1176) return 1;
      if (y < 96) return 3;
      const card = Math.floor((y - 120) / 180);
      const localY = (y - 120) % 180;
      if (y >= 120 && localY < 148 && x >= 44 && x < 316) {
        if (localY < 28) return 5 + (card % 3);
        if (localY > 44 && localY < 60 && x < 240) return 4;
        if (localY > 72 && localY < 86 && x < 280) return 2;
        return 0;
      }
      return 1;
    });
  } else if (key === "tiny") {
    uri = makeIndexedPng(48, 32, [[30, 41, 59], [56, 189, 248], [241, 245, 249]], 4, (x, y) => {
      if (x < 4 || x >= 44 || y < 4 || y >= 28) return 0;
      return (x + y) % 8 < 4 ? 1 : 2;
    });
  } else {
    uri = makeCheckerboardPng(2400, 1600, [[28, 38, 56], [108, 164, 212]], 6);
  }
  uriCache[key] = uri;
  return uri;
}

const HASH_NAME = "12b5a033b18bfd3b54ad2c97c9bd5a473874eb3f94157680a4a1d6b673431170.png";

const scenarioCache: Record<string, readonly ImageViewerImage[]> = {};

/** Builds scenario PNGs lazily on open so the fixture's initial frame mounts immediately. */
function getScenario(key: string): readonly ImageViewerImage[] {
  const cached = scenarioCache[key];
  if (cached) return cached;
  let list: readonly ImageViewerImage[] = [];
  if (key === "wide") list = [{ src: getImageUri("wide"), alt: "Release telemetry banner.png" }];
  else if (key === "tall") list = [{ src: getImageUri("tall"), alt: "Vertical architecture flow.png" }];
  else if (key === "tiny") list = [{ src: getImageUri("tiny"), alt: "Badge sprite.png" }];
  else if (key === "huge") list = [{ src: getImageUri("huge"), alt: "High resolution capture.png" }];
  else if (key === "hash") list = [{ src: getImageUri("wide"), alt: HASH_NAME }];
  else if (key === "gallery") {
    list = [
      { src: getImageUri("wide"), alt: "Release telemetry banner.png" },
      { src: getImageUri("tiny"), alt: HASH_NAME },
      { src: getImageUri("tall"), alt: "Vertical architecture flow.png" },
    ];
  }
  scenarioCache[key] = list;
  return list;
}

function ImageViewerFixture() {
  const activeKey = signal<string | null>(null);
  const startIndex = signal(0);
  const log = signal<string[]>([]);

  const activeImages = () => {
    const key = activeKey();
    return key ? getScenario(key) : [];
  };

  const openScenario = (key: string, idx = 0) => {
    startIndex.set(idx);
    activeKey.set(key);
  };

  return (
    <View testID="fixture-root" class="flex-1 flex-row bg-ait-sidebar">
      {/* Synthetic sidebar + chat surface behind the viewer so dim scrim shots show real context. */}
      <View class="w-56 gap-2 bg-ait-sidebar p-4">
        <Text class="text-xs font-medium text-muted-foreground">example.com / workspace</Text>
        <View class="rounded-lg bg-foreground/10 px-3 py-2">
          <Text class="text-sm font-medium text-foreground">Image viewer audit</Text>
        </View>
        <Text class="px-3 py-1 text-xs text-muted-foreground">Design tokens</Text>
        <Text class="px-3 py-1 text-xs text-muted-foreground">Stream layout</Text>
      </View>

      <View class="m-2 flex-1 gap-4 rounded-xl bg-background p-6">
        <Text class="text-base font-medium text-foreground">Preview scenarios</Text>
        <Text class="text-sm text-muted-foreground">
          Sample conversation context from demo@example.com with attachments ready to inspect.
        </Text>

        <View class="flex-row flex-wrap gap-2">
          <View role="button" testID="open-wide" onPress={() => openScenario("wide")} class="rounded-md bg-muted px-3 py-1.5">
            <Text class="text-xs text-foreground">Open wide</Text>
          </View>
          <View role="button" testID="open-tall" onPress={() => openScenario("tall")} class="rounded-md bg-muted px-3 py-1.5">
            <Text class="text-xs text-foreground">Open tall</Text>
          </View>
          <View role="button" testID="open-tiny" onPress={() => openScenario("tiny")} class="rounded-md bg-muted px-3 py-1.5">
            <Text class="text-xs text-foreground">Open tiny</Text>
          </View>
          <View role="button" testID="open-huge" onPress={() => openScenario("huge")} class="rounded-md bg-muted px-3 py-1.5">
            <Text class="text-xs text-foreground">Open huge</Text>
          </View>
          <View role="button" testID="open-hash" onPress={() => openScenario("hash")} class="rounded-md bg-muted px-3 py-1.5">
            <Text class="text-xs text-foreground">Open hash</Text>
          </View>
          <View role="button" testID="open-gallery" onPress={() => openScenario("gallery", 0)} class="rounded-md bg-muted px-3 py-1.5">
            <Text class="text-xs text-foreground">Open gallery</Text>
          </View>
        </View>

        <Text testID="viewer-log" class="text-xs text-muted-foreground">
          {`log:${log().join(",")}`}
        </Text>
      </View>

      <ImageViewer
        open={activeKey() !== null}
        images={activeImages()}
        initialIndex={startIndex()}
        onClose={() => {
          log.update((prev) => [...prev, "close"]);
          activeKey.set(null);
        }}
      />
    </View>
  );
}

mount(() => <ImageViewerFixture />);
