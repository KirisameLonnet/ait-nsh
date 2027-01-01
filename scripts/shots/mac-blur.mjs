// Measures the production edge blur in a macOS window: `node scripts/shots/mac-blur.mjs [dir]`.
// `app.screenshot` captures the native host's rendered window.
//
// sharpness: horizontal contrast of each pixel row of the striped half, 1 = untouched. A smooth
// blur falls without steps toward the window's edge. shift error: each frame scrolls the content
// one device pixel further, so a blur that moves with its content looks like the first frame moved
// that many pixels (0-255 levels in the text half).

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(here, "../../.tmp/blur"));
const FRAMES = 17;
const STEP = 0.5;
const BANDS = { top: 76, bottom: 100 };

mkdirSync(out, { recursive: true });
const generated = path.join(here, "mac-blur.generated.ts");
writeFileSync(
  generated,
  `export const BLUR_DIR = ${JSON.stringify(out)};\nexport const BLUR_FRAMES = ${FRAMES};\nexport const BLUR_STEP = ${STEP};\n`,
);
try {
  execFileSync("nsh", ["test", "--target", "macos", "scripts/shots/mac-blur.test.ts"], {
    cwd: path.join(here, "../.."),
    stdio: ["ignore", "inherit", "inherit"],
  });
} finally {
  rmSync(generated, { force: true });
}

/** The luminance of an 8-bit RGB or RGBA PNG. */
function decode(file) {
  const data = readFileSync(file);
  let width = 0;
  let height = 0;
  let channels = 4;
  const idat = [];
  for (let at = 8; at < data.length; ) {
    const length = data.readUInt32BE(at);
    const type = data.toString("latin1", at + 4, at + 8);
    const chunk = data.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      if (chunk[8] !== 8 || (chunk[9] !== 2 && chunk[9] !== 6)) throw new Error("unexpected PNG format");
      channels = chunk[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(chunk);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const corner = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predicted) & 255;
    }
  }
  const luma = new Float32Array(width * height);
  for (let i = 0; i < width * height; i += 1) {
    const at = i * channels;
    luma[i] = 0.2126 * pixels[at] + 0.7152 * pixels[at + 1] + 0.0722 * pixels[at + 2];
  }
  return { width, height, luma };
}

const frames = Array.from({ length: FRAMES }, (_, index) => decode(path.join(out, `frame-${index}.png`)));
const { width, height } = frames[0];
const scale = width / 400;
// The striped half, away from its sides, where a blur reaches past the stripes.
const [x0, x1] = [Math.round(30 * scale), Math.round(170 * scale)];
const sharpness = (frame, y) => {
  let sum = 0;
  let squares = 0;
  for (let x = x0; x < x1; x += 1) {
    const value = frame.luma[y * width + x];
    sum += value;
    squares += value * value;
  }
  const count = x1 - x0;
  return Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2));
};
const untouched = sharpness(frames[0], Math.round(height / 2));

for (const [edge, points] of Object.entries(BANDS)) {
  const band = Math.round(points * scale);
  // From the inner end of the band toward the window's edge; the outermost rows are the window's rim.
  const rows = Array.from({ length: band - 2 }, (_, i) => (edge === "top" ? band - 1 - i : height - band + i));
  const curve = rows.map((y) => sharpness(frames[0], y) / untouched);
  let step = 0;
  let rises = 0;
  let bend = 0;
  for (let i = 1; i < curve.length; i += 1) {
    step = Math.max(step, Math.abs(curve[i] - curve[i - 1]));
    rises += Math.max(0, curve[i] - curve[i - 1]);
    if (i > 1) bend = Math.max(bend, Math.abs(curve[i] - 2 * curve[i - 1] + curve[i - 2]));
  }
  const sampled = curve.filter((_, i) => i % Math.round(8 * scale) === 0).map((value) => value.toFixed(2));
  console.log(
    `production ${edge}: sharpness ${sampled.join(" ")} | largest row step ${step.toFixed(3)}, ` +
      `rises ${rises.toFixed(3)}, largest bend ${bend.toFixed(3)}`,
  );
  writeFileSync(path.join(out, `${edge}.csv`), curve.map((value) => value.toFixed(4)).join("\n"));
}

// Text columns; rows inside the top band, clear of the window's rim, and rows nothing covers.
const [textX0, textX1] = [Math.round(210 * scale), Math.round(385 * scale)];
for (const [region, from, to] of [
  ["top band", 8, 60],
  ["untouched", 200, 260],
]) {
  const errors = frames.slice(1).map((frame, index) => {
    const pixels = index + 1;
    let sum = 0;
    let count = 0;
    for (let y = Math.round(from * scale); y < Math.round(to * scale); y += 1) {
      for (let x = textX0; x < textX1; x += 1) {
        sum += Math.abs(frame.luma[y * width + x] - frames[0].luma[(y + pixels) * width + x]);
        count += 1;
      }
    }
    return sum / count;
  });
  const mean = errors.reduce((a, b) => a + b, 0) / errors.length;
  console.log(
    `production shift error, ${region}: mean ${mean.toFixed(3)} | by pixels 1..${errors.length}: ${errors.map((e) => e.toFixed(2)).join(" ")}`,
  );
}
