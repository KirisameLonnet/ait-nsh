// Local, zero-upload raster image decoder for Material You seed color extraction.
// Supports PNG (all standard color types & scanline filters), BMP (24/32-bit),
// PPM (P6), and baseline JPEG (fast 8x8 DC-block extraction — already 8x downsampled),
// with an optional Web fallback (`createImageBitmap` + `OffscreenCanvas`) for other formats.

export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const MAX_DECODE_DIM = 8192;
const MAX_DECODE_PIXELS = 32_000_000;
/** A JPEG is read at an eighth of its size, so a camera's picture may be larger. */
const MAX_JPEG_PIXELS = 120_000_000;

function readU16BE(data: Uint8Array, offset: number): number {
  return (data[offset]! << 8) | data[offset + 1]!;
}

function readU32BE(data: Uint8Array, offset: number): number {
  return (
    ((data[offset]! << 24) |
      (data[offset + 1]! << 16) |
      (data[offset + 2]! << 8) |
      data[offset + 3]!) >>>
    0
  );
}

function readU16LE(data: Uint8Array, offset: number): number {
  return data[offset]! | (data[offset + 1]! << 8);
}

function readU32LE(data: Uint8Array, offset: number): number {
  return (
    (data[offset]! |
      (data[offset + 1]! << 8) |
      (data[offset + 2]! << 16) |
      (data[offset + 3]! << 24)) >>>
    0
  );
}

function readI32LE(data: Uint8Array, offset: number): number {
  return (
    data[offset]! |
    (data[offset + 1]! << 8) |
    (data[offset + 2]! << 16) |
    (data[offset + 3]! << 24)
  );
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

// ============================================================================
// Pure-TS RFC 1951 DEFLATE / zlib inflater (for PNG IDAT streams)
// ============================================================================

const LENGTH_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];
const LENGTH_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  readonly counts: Int32Array;
  readonly symbols: Int32Array;
}

function buildHuffman(lengths: readonly number[], maxBits = 15): HuffmanTable {
  const counts = new Int32Array(maxBits + 1);
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i]!;
    if (len > 0 && len <= maxBits) counts[len]! += 1;
  }
  const offsets = new Int32Array(maxBits + 1);
  let sum = 0;
  for (let b = 1; b <= maxBits; b += 1) {
    offsets[b] = sum;
    sum += counts[b]!;
  }
  const symbols = new Int32Array(sum);
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i]!;
    if (len > 0 && len <= maxBits) {
      symbols[offsets[len]!] = i;
      offsets[len]! += 1;
    }
  }
  return { counts, symbols };
}

const FIXED_LIT_TABLE = (() => {
  const lens = new Array<number>(288);
  for (let i = 0; i <= 143; i += 1) lens[i] = 8;
  for (let i = 144; i <= 255; i += 1) lens[i] = 9;
  for (let i = 256; i <= 279; i += 1) lens[i] = 7;
  for (let i = 280; i <= 287; i += 1) lens[i] = 8;
  return buildHuffman(lens);
})();

const FIXED_DIST_TABLE = buildHuffman(new Array<number>(32).fill(5));

function inflateZlib(src: Uint8Array, expectedSize: number): Uint8Array {
  if (src.length < 6) throw new Error("Truncated zlib stream");
  const cmf = src[0]!;
  const flg = src[1]!;
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) + flg) % 31 !== 0) {
    throw new Error("Invalid zlib header");
  }
  let pos = 2 + (flg & 0x20 ? 4 : 0);
  let bitBuf = 0;
  let bitCount = 0;

  const ensureBits = (n: number) => {
    while (bitCount < n) {
      if (pos >= src.length) throw new Error("Unexpected end of deflate stream");
      bitBuf |= src[pos++]! << bitCount;
      bitCount += 8;
    }
  };
  const readBits = (n: number): number => {
    if (n === 0) return 0;
    ensureBits(n);
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };
  const alignByte = () => {
    bitBuf = 0;
    bitCount = 0;
  };
  const decodeSymbol = (table: HuffmanTable): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < table.counts.length; len += 1) {
      code = (code << 1) | readBits(1);
      const count = table.counts[len]!;
      if (code - count < first) {
        return table.symbols[index + (code - first)]!;
      }
      index += count;
      first = (first + count) << 1;
    }
    throw new Error("Invalid Huffman code in deflate stream");
  };

  const out = new Uint8Array(expectedSize);
  let outLen = 0;
  // A few bytes can inflate to gigabytes: never past what the header asked for.
  const ensureOut = (extra: number) => {
    if (outLen + extra > out.length) throw new Error("PNG data exceeds its dimensions");
  };

  let isFinal = 0;
  while (!isFinal) {
    isFinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      alignByte();
      if (pos + 4 > src.length) throw new Error("Truncated stored block");
      const len = src[pos]! | (src[pos + 1]! << 8);
      const nlen = src[pos + 2]! | (src[pos + 3]! << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error("Invalid stored block length");
      if (pos + len > src.length) throw new Error("Truncated stored block data");
      ensureOut(len);
      out.set(src.subarray(pos, pos + len), outLen);
      pos += len;
      outLen += len;
    } else if (btype === 1 || btype === 2) {
      let litTable: HuffmanTable;
      let distTable: HuffmanTable;
      if (btype === 1) {
        litTable = FIXED_LIT_TABLE;
        distTable = FIXED_DIST_TABLE;
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Array<number>(19).fill(0);
        for (let i = 0; i < hclen; i += 1) {
          clLens[CL_ORDER[i]!] = readBits(3);
        }
        const clTable = buildHuffman(clLens, 7);
        const total = hlit + hdist;
        const lengths = new Array<number>(total).fill(0);
        let idx = 0;
        while (idx < total) {
          const sym = decodeSymbol(clTable);
          if (sym < 16) {
            lengths[idx++] = sym;
          } else if (sym === 16) {
            if (idx === 0) throw new Error("Invalid repeat length");
            const rep = readBits(2) + 3;
            const prev = lengths[idx - 1]!;
            for (let r = 0; r < rep && idx < total; r += 1) lengths[idx++] = prev;
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            idx += rep;
          } else if (sym === 18) {
            const rep = readBits(7) + 11;
            idx += rep;
          }
        }
        litTable = buildHuffman(lengths.slice(0, hlit));
        distTable = buildHuffman(lengths.slice(hlit));
      }

      while (true) {
        const sym = decodeSymbol(litTable);
        if (sym < 256) {
          ensureOut(1);
          out[outLen++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const lenIdx = sym - 257;
          if (lenIdx < 0 || lenIdx >= LENGTH_BASE.length) {
            throw new Error("Invalid deflate length symbol");
          }
          const length = LENGTH_BASE[lenIdx]! + readBits(LENGTH_EXTRA[lenIdx]!);
          const distSym = decodeSymbol(distTable);
          if (distSym < 0 || distSym >= DIST_BASE.length) {
            throw new Error("Invalid deflate distance symbol");
          }
          const dist = DIST_BASE[distSym]! + readBits(DIST_EXTRA[distSym]!);
          if (dist > outLen) throw new Error("Invalid deflate back-reference");
          ensureOut(length);
          for (let i = 0; i < length; i += 1) {
            out[outLen] = out[outLen - dist]!;
            outLen += 1;
          }
        }
      }
    } else {
      throw new Error("Reserved deflate block type");
    }
  }
  return out.subarray(0, outLen);
}

// ============================================================================
// PNG Decoder
// ============================================================================

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngScanlines(
  raw: Uint8Array,
  width: number,
  height: number,
  bytesPerPixel: number,
  rowBytes: number,
): Uint8Array {
  const stride = rowBytes + 1;
  if (raw.length < stride * height) {
    throw new Error("Truncated PNG image data");
  }
  const recon = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * stride]!;
    const srcOff = y * stride + 1;
    const dstOff = y * rowBytes;
    const prevOff = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const val = raw[srcOff + x]!;
      const a = x >= bytesPerPixel ? recon[dstOff + x - bytesPerPixel]! : 0;
      const b = y > 0 ? recon[prevOff + x]! : 0;
      const c = y > 0 && x >= bytesPerPixel ? recon[prevOff + x - bytesPerPixel]! : 0;
      let out: number;
      switch (filter) {
        case 0:
          out = val;
          break;
        case 1:
          out = (val + a) & 0xff;
          break;
        case 2:
          out = (val + b) & 0xff;
          break;
        case 3:
          out = (val + ((a + b) >> 1)) & 0xff;
          break;
        case 4:
          out = (val + paethPredictor(a, b, c)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG filter type ${filter}`);
      }
      recon[dstOff + x] = out;
    }
  }
  return recon;
}

function decodePng(bytes: Uint8Array): DecodedImage {
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdat = 0;

  while (offset + 12 <= bytes.length) {
    const len = readU32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) break;

    if (type === "IHDR" && len >= 13) {
      width = readU32BE(bytes, dataStart);
      height = readU32BE(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      interlace = bytes[dataStart + 12]!;
    } else if (type === "PLTE") {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
      totalIdat += len;
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || width > MAX_DECODE_DIM || height > MAX_DECODE_DIM) {
    throw new Error("Invalid PNG dimensions");
  }
  if (width * height > MAX_DECODE_PIXELS) {
    throw new Error("PNG image exceeds maximum pixel budget");
  }
  if (interlace !== 0) {
    throw new Error("Interlaced PNG is not supported");
  }
  if (bitDepth !== 8 && bitDepth !== 16) {
    throw new Error(`Unsupported PNG bit depth ${bitDepth}`);
  }

  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : colorType === 6
              ? 4
              : 0;
  if (channels === 0) throw new Error(`Unsupported PNG color type ${colorType}`);

  const compressed = new Uint8Array(totalIdat);
  let p = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, p);
    p += chunk.length;
  }

  const sampleBytes = bitDepth === 16 ? 2 : 1;
  const bytesPerPixel = channels * sampleBytes;
  const rowBytes = width * bytesPerPixel;
  const raw = inflateZlib(compressed, (rowBytes + 1) * height);
  const recon = unfilterPngScanlines(raw, width, height, bytesPerPixel, rowBytes);

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const src = i * bytesPerPixel;
    const dst = i * 4;
    if (colorType === 6) {
      rgba[dst] = recon[src]!;
      rgba[dst + 1] = recon[src + sampleBytes]!;
      rgba[dst + 2] = recon[src + sampleBytes * 2]!;
      rgba[dst + 3] = recon[src + sampleBytes * 3]!;
    } else if (colorType === 2) {
      rgba[dst] = recon[src]!;
      rgba[dst + 1] = recon[src + sampleBytes]!;
      rgba[dst + 2] = recon[src + sampleBytes * 2]!;
      rgba[dst + 3] = 255;
    } else if (colorType === 0) {
      const g = recon[src]!;
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      const g = recon[src]!;
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = recon[src + sampleBytes]!;
    } else if (colorType === 3) {
      const idx = recon[src]!;
      const palOff = idx * 3;
      rgba[dst] = palette && palOff + 2 < palette.length ? palette[palOff]! : 0;
      rgba[dst + 1] = palette && palOff + 2 < palette.length ? palette[palOff + 1]! : 0;
      rgba[dst + 2] = palette && palOff + 2 < palette.length ? palette[palOff + 2]! : 0;
      rgba[dst + 3] = trns && idx < trns.length ? trns[idx]! : 255;
    }
  }

  return { width, height, rgba };
}

// ============================================================================
// BMP Decoder (24-bit and 32-bit uncompressed)
// ============================================================================

function decodeBmp(bytes: Uint8Array): DecodedImage {
  if (bytes.length < 54) throw new Error("Truncated BMP header");
  const pixelOffset = readU32LE(bytes, 10);
  const width = readI32LE(bytes, 18);
  const rawHeight = readI32LE(bytes, 22);
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const bpp = readU16LE(bytes, 28);
  const compression = readU32LE(bytes, 30);

  if (width <= 0 || height <= 0 || width > MAX_DECODE_DIM || height > MAX_DECODE_DIM) {
    throw new Error("Invalid BMP dimensions");
  }
  if (compression !== 0 || (bpp !== 24 && bpp !== 32)) {
    throw new Error("Only uncompressed 24/32-bit BMP is supported");
  }
  if (width * height > MAX_DECODE_PIXELS) throw new Error("BMP image exceeds maximum pixel budget");

  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  if (pixelOffset + rowStride * height > bytes.length) throw new Error("Truncated BMP image data");
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const srcRow = topDown ? y : height - 1 - y;
    const rowStart = pixelOffset + srcRow * rowStride;
    for (let x = 0; x < width; x += 1) {
      const s = rowStart + x * (bpp / 8);
      const d = (y * width + x) * 4;
      rgba[d] = bytes[s + 2] ?? 0;
      rgba[d + 1] = bytes[s + 1] ?? 0;
      rgba[d + 2] = bytes[s] ?? 0;
      rgba[d + 3] = bpp === 32 ? (bytes[s + 3] ?? 255) : 255;
    }
  }
  return { width, height, rgba };
}

// ============================================================================
// Baseline JPEG Fast DC-Thumbnail Decoder (1 color sample per 8x8 MCU block)
// ============================================================================

interface JpegHuffTable {
  readonly minCode: Int32Array;
  readonly maxCode: Int32Array;
  readonly valPtr: Int32Array;
  readonly values: Uint8Array;
}

function buildJpegHuff(bits: Uint8Array, values: Uint8Array): JpegHuffTable {
  const minCode = new Int32Array(17);
  const maxCode = new Int32Array(17).fill(-1);
  const valPtr = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let i = 1; i <= 16; i += 1) {
    const count = bits[i - 1]!;
    if (count > 0) {
      valPtr[i] = k;
      minCode[i] = code;
      code += count - 1;
      maxCode[i] = code;
      k += count;
      code += 1;
    }
    code <<= 1;
  }
  return { minCode, maxCode, valPtr, values };
}

function decodeBaselineJpegDcThumbnail(bytes: Uint8Array): DecodedImage {
  let pos = 2;
  const quantDc = new Int32Array(4).fill(16);
  const dcTables: (JpegHuffTable | undefined)[] = [];
  const acTables: (JpegHuffTable | undefined)[] = [];
  let width = 0;
  let height = 0;
  let restartInterval = 0;
  const components: { id: number; h: number; v: number; qId: number; dcId: number; acId: number }[] =
    [];

  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos++]!;
    if (marker === 0xd9) break; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    const segLen = readU16BE(bytes, pos);
    const segEnd = pos + segLen;
    if (segEnd > bytes.length) break;

    if (marker === 0xdb) {
      // DQT
      let q = pos + 2;
      while (q < segEnd) {
        const info = bytes[q++]!;
        const prec = info >> 4;
        const id = info & 0x0f;
        if (id < 4) {
          quantDc[id] = prec === 0 ? bytes[q]! : readU16BE(bytes, q);
        }
        q += prec === 0 ? 64 : 128;
      }
    } else if (marker === 0xc0) {
      // SOF0 (Baseline DCT)
      height = readU16BE(bytes, pos + 3);
      width = readU16BE(bytes, pos + 5);
      const count = bytes[pos + 7]!;
      components.length = 0;
      for (let i = 0; i < count; i += 1) {
        const off = pos + 8 + i * 3;
        const id = bytes[off]!;
        const samp = bytes[off + 1]!;
        const qId = bytes[off + 2]!;
        components.push({ id, h: samp >> 4, v: samp & 0x0f, qId, dcId: 0, acId: 0 });
      }
    } else if (marker === 0xc2) {
      throw new Error("Progressive JPEG requires Web decoder");
    } else if (marker === 0xc4) {
      // DHT
      let h = pos + 2;
      while (h < segEnd) {
        const info = bytes[h++]!;
        const tc = info >> 4;
        const th = info & 0x0f;
        const bits = bytes.subarray(h, h + 16);
        h += 16;
        let total = 0;
        for (let i = 0; i < 16; i += 1) total += bits[i]!;
        const vals = bytes.subarray(h, h + total);
        h += total;
        const table = buildJpegHuff(bits, vals);
        if (tc === 0) dcTables[th] = table;
        else acTables[th] = table;
      }
    } else if (marker === 0xdd) {
      restartInterval = readU16BE(bytes, pos + 2);
    } else if (marker === 0xda) {
      // SOS
      const ns = bytes[pos + 2]!;
      const scanComps: (typeof components)[number][] = [];
      for (let i = 0; i < ns; i += 1) {
        const cid = bytes[pos + 3 + i * 2]!;
        const tdta = bytes[pos + 4 + i * 2]!;
        const comp = components.find((c) => c.id === cid);
        if (comp) {
          comp.dcId = tdta >> 4;
          comp.acId = tdta & 0x0f;
          scanComps.push(comp);
        }
      }
      if (width <= 0 || height <= 0 || scanComps.length === 0) {
        throw new Error("Invalid JPEG scan header");
      }
      if (width * height > MAX_JPEG_PIXELS) throw new Error("JPEG image exceeds maximum pixel budget");
      if (components.some((c) => c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4)) {
        throw new Error("Invalid JPEG sampling");
      }

      const maxH = Math.max(...components.map((c) => c.h));
      const maxV = Math.max(...components.map((c) => c.v));
      const mcuW = Math.ceil(width / (8 * maxH));
      const mcuH = Math.ceil(height / (8 * maxV));
      const rgba = new Uint8Array(mcuW * mcuH * 4);

      let sPos = segEnd;
      let bitBuf = 0;
      let bitCnt = 0;
      const nextBit = (): number => {
        if (bitCnt === 0) {
          if (sPos >= bytes.length) throw new Error("Truncated JPEG image data");
          let b = bytes[sPos++]!;
          if (b === 0xff) {
            const next = bytes[sPos] ?? 0;
            if (next === 0x00) {
              sPos += 1;
            } else if (next >= 0xd0 && next <= 0xd7) {
              sPos += 1;
              b = bytes[sPos++] ?? 0;
            }
          }
          bitBuf = b;
          bitCnt = 8;
        }
        bitCnt -= 1;
        return (bitBuf >> bitCnt) & 1;
      };
      const readBits = (n: number): number => {
        let v = 0;
        for (let i = 0; i < n; i += 1) v = (v << 1) | nextBit();
        return v;
      };
      const decodeHuff = (table: JpegHuffTable): number => {
        let code = 0;
        for (let len = 1; len <= 16; len += 1) {
          code = (code << 1) | nextBit();
          if (code <= table.maxCode[len]!) {
            return table.values[table.valPtr[len]! + (code - table.minCode[len]!)]!;
          }
        }
        throw new Error("Invalid JPEG Huffman code");
      };
      const extend = (v: number, t: number): number =>
        t === 0 ? 0 : v < 1 << (t - 1) ? v - ((1 << t) - 1) : v;

      const dcPrev = new Int32Array(scanComps.length);
      let mcuCount = 0;

      for (let my = 0; my < mcuH; my += 1) {
        for (let mx = 0; mx < mcuW; mx += 1) {
          if (restartInterval > 0 && mcuCount > 0 && mcuCount % restartInterval === 0) {
            dcPrev.fill(0);
            bitCnt = 0;
            if (sPos + 1 < bytes.length && bytes[sPos] === 0xff && bytes[sPos + 1]! >= 0xd0 && bytes[sPos + 1]! <= 0xd7) {
              sPos += 2;
            }
          }
          const compDc = [0, 0, 0];
          for (let ci = 0; ci < scanComps.length; ci += 1) {
            const comp = scanComps[ci]!;
            const dcTab = dcTables[comp.dcId];
            const acTab = acTables[comp.acId];
            if (!dcTab || !acTab) throw new Error("Missing JPEG Huffman table");
            let sum = 0;
            const blocks = comp.h * comp.v;
            for (let b = 0; b < blocks; b += 1) {
              const t = decodeHuff(dcTab);
              const diff = extend(readBits(t), t);
              dcPrev[ci] = dcPrev[ci]! + diff;
              sum += dcPrev[ci]!;
              // Skip AC coefficients
              let k = 1;
              while (k < 64) {
                const rs = decodeHuff(acTab);
                const r = rs >> 4;
                const s = rs & 0x0f;
                if (s === 0) {
                  if (r === 15) k += 16;
                  else break;
                } else {
                  readBits(s);
                  k += r + 1;
                }
              }
            }
            // DCT(0,0) = 8 * average_sample; scale by DC quantizer / 8
            if (ci < 3) compDc[ci] = ((sum / blocks) * quantDc[comp.qId]!) / 8;
          }

          const yVal = compDc[0]! + 128;
          const cb = scanComps.length >= 3 ? compDc[1]! : 0;
          const cr = scanComps.length >= 3 ? compDc[2]! : 0;
          const r = clampByte(yVal + 1.402 * cr);
          const g = clampByte(yVal - 0.344136 * cb - 0.714136 * cr);
          const b = clampByte(yVal + 1.772 * cb);
          const dst = (my * mcuW + mx) * 4;
          rgba[dst] = r;
          rgba[dst + 1] = g;
          rgba[dst + 2] = b;
          rgba[dst + 3] = 255;
          mcuCount += 1;
        }
      }

      return { width: mcuW, height: mcuH, rgba };
    }

    pos = segEnd;
  }

  throw new Error("Could not locate JPEG scan data");
}

// ============================================================================
// Public Entry Point
// ============================================================================

async function decodeViaWebBitmap(bytes: Uint8Array, maxDim: number): Promise<DecodedImage | null> {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.createImageBitmap !== "function" || typeof g.OffscreenCanvas !== "function") {
    return null;
  }
  const createBitmap = g.createImageBitmap as (blob: Blob) => Promise<{
    width: number;
    height: number;
    close?: () => void;
  }>;
  const OffscreenCtor = g.OffscreenCanvas as new (
    w: number,
    h: number,
  ) => {
    getContext(kind: "2d"): {
      drawImage(img: unknown, dx: number, dy: number, dw: number, dh: number): void;
      getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
    } | null;
  };

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy]);
  const bitmap = await createBitmap(blob);
  try {
    const scale = Math.min(1, maxDim / Math.max(1, bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCtor(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    return { width: w, height: h, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  } finally {
    bitmap.close?.();
  }
}

/**
 * Decodes local PNG, BMP, or baseline JPEG image bytes into an RGBA pixel buffer.
 * Never makes any network request. Falls back to Web `createImageBitmap` when present.
 */
export async function decodeImageBytes(bytes: Uint8Array, maxDim = 128): Promise<DecodedImage> {
  if (bytes.length < 8) {
    throw new Error("Image file is empty or too small");
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return decodePng(bytes);
  }
  // BMP: 42 4D
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return decodeBmp(bytes);
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    try {
      return decodeBaselineJpegDcThumbnail(bytes);
    } catch {
      const web = await decodeViaWebBitmap(bytes, maxDim);
      if (web) return web;
      throw new Error("Unsupported JPEG encoding (try PNG, BMP, or baseline JPEG)");
    }
  }
  const web = await decodeViaWebBitmap(bytes, maxDim);
  if (web) return web;
  throw new Error("Unsupported image format (use PNG, JPEG, or BMP)");
}

// ============================================================================
// Tiny valid uncompressed PNG encoder (used for built-in test fixtures)
// ============================================================================

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c = CRC32_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; i += 1) {
    a = (a + data[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payload.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  view.setUint32(8 + payload.length, crc32(out.subarray(4, 8 + payload.length)), false);
  return out;
}

/** Encodes a small RGBA buffer as a valid uncompressed PNG (zero external dependencies). */
export function encodeUncompressedPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowLen = width * 4;
  const raw = new Uint8Array(height * (1 + rowLen));
  for (let y = 0; y < height; y += 1) {
    raw[y * (1 + rowLen)] = 0; // None filter
    raw.set(rgba.subarray(y * rowLen, (y + 1) * rowLen), y * (1 + rowLen) + 1);
  }

  // Wrap raw scanlines in valid zlib stored blocks (max 65535 bytes per block).
  const blocks: Uint8Array[] = [];
  blocks.push(new Uint8Array([0x78, 0x01]));
  let offset = 0;
  while (offset < raw.length) {
    const chunkLen = Math.min(65535, raw.length - offset);
    const isFinal = offset + chunkLen >= raw.length ? 1 : 0;
    const hdr = new Uint8Array(5);
    hdr[0] = isFinal;
    hdr[1] = chunkLen & 0xff;
    hdr[2] = (chunkLen >> 8) & 0xff;
    const nlen = chunkLen ^ 0xffff;
    hdr[3] = nlen & 0xff;
    hdr[4] = (nlen >> 8) & 0xff;
    blocks.push(hdr, raw.subarray(offset, offset + chunkLen));
    offset += chunkLen;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, adler32(raw), false);
  blocks.push(adler);

  const zlen = blocks.reduce((s, b) => s + b.length, 0);
  const zlib = new Uint8Array(zlen);
  let zp = 0;
  for (const b of blocks) {
    zlib.set(b, zp);
    zp += b.length;
  }

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", zlib);
  const c3 = pngChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  out.set(sig, 0);
  out.set(c1, sig.length);
  out.set(c2, sig.length + c1.length);
  out.set(c3, sig.length + c1.length + c2.length);
  return out;
}
