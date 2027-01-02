// Pure geometry, zoom, caption, and byte helpers for `ImageViewer`.

export interface Size2D {
  readonly width: number;
  readonly height: number;
}

export interface StageInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface ZoomTransform {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export const MAX_ZOOM = 4;
export const DEFAULT_TOGGLE_ZOOM = 2;

const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?|svg|ico)$/i;
const HASH_PATTERNS = [
  /^[0-9a-f]{16,}$/i,
  /^(?:img|image|file|att|attachment|blob|media|asset|upload|sha256|sha1|md5|hash)[_-][0-9a-f]{16,}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9A-HJKMNP-TV-Z]{26}$/,
];
const OPAQUE_DIGEST = /^[A-Za-z0-9_-]{32,}$/;
const GENERIC_LABELS = new Set(["image", "picture", "photo"]);

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clampIndex(index: number, length: number): number {
  return length <= 0 ? 0 : clamp(Math.trunc(index), 0, length - 1);
}

/** True when a label or filename is just an opaque hash/UUID rather than a human name. */
export function isHashOnlyFileName(raw: string): boolean {
  const leaf = raw.trim().split(/[\\/]/).pop()?.trim() ?? "";
  const stem = leaf.replace(IMAGE_EXT, "").trim();
  if (!stem) return true;
  if (HASH_PATTERNS.some((rx) => rx.test(stem))) return true;
  if (OPAQUE_DIGEST.test(stem) && !stem.includes(" ")) {
    const digits = (stem.match(/\d/g) ?? []).length;
    const hyphens = (stem.match(/-/g) ?? []).length;
    if (digits >= 6 && hyphens <= 1) return true;
  }
  return false;
}

/** Quiet caption text shown under the picture, or `null` when it should stay hidden. */
export function formatImageCaption(raw?: string | null): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || GENERIC_LABELS.has(trimmed.toLowerCase()) || isHashOnlyFileName(trimmed)) {
    return null;
  }
  return trimmed;
}

/** Safe stage margins around the floating picture, keeping chrome and traffic lights clear. */
export function computeStageInsets(options: {
  readonly viewportWidth: number;
  readonly mobile: boolean;
  readonly hasMultiple: boolean;
  readonly hasCaption: boolean;
  readonly safeArea: StageInsets;
  readonly titleBarHeight: number;
}): StageInsets {
  if (options.mobile) {
    const bottomExtra =
      options.hasMultiple && options.hasCaption
        ? 84
        : options.hasMultiple || options.hasCaption
          ? 72
          : 24;
    return {
      top: options.safeArea.top + 56,
      right: options.safeArea.right,
      bottom: options.safeArea.bottom + bottomExtra,
      left: options.safeArea.left,
    };
  }
  const top = Math.max(60, Math.max(options.safeArea.top, options.titleBarHeight) + 20);
  const bottomBase =
    options.hasMultiple && options.hasCaption ? 80 : options.hasMultiple || options.hasCaption ? 68 : 48;
  const bottom = Math.max(bottomBase, options.safeArea.bottom + 48);
  const sideBase = options.viewportWidth >= 1000 ? 64 : 48;
  const side = options.hasMultiple ? Math.max(64, sideBase) : sideBase;
  return { top, right: side + options.safeArea.right, bottom, left: side + options.safeArea.left };
}

/**
 * Fits an image inside `insets`, preserving aspect ratio and never enlarging past its intrinsic
 * size. Unscaled URIs map 1 source pixel = 1 logical point, matching NSH's `<Image>` (`none` /
 * `scale-down`) and CSS `<img>` (only `@2x`/`@3x` imported variants divide by variant scale).
 */
export function computeFittedImageSize(natural: Size2D, viewport: Size2D, insets: StageInsets): Size2D {
  const availW = Math.max(1, viewport.width - insets.left - insets.right);
  const availH = Math.max(1, viewport.height - insets.top - insets.bottom);
  if (natural.width <= 0 || natural.height <= 0) return { width: 1, height: 1 };
  const scale = Math.min(1, availW / natural.width, availH / natural.height);
  return {
    width: Math.max(1, Math.round(natural.width * scale)),
    height: Math.max(1, Math.round(natural.height * scale)),
  };
}

/** Clamps a zoom/pan transform within `[1, MAX_ZOOM]` and the zoomed image's pan bounds. */
export function clampZoomTransform(next: ZoomTransform, box: Size2D, viewport: Size2D): ZoomTransform {
  const scale = clamp(next.scale, 1, MAX_ZOOM);
  if (scale <= 1.01) return { scale: 1, x: 0, y: 0 };
  const maxX = Math.max(0, (box.width * scale - viewport.width) / 2);
  const maxY = Math.max(0, (box.height * scale - viewport.height) / 2);
  return { scale, x: clamp(next.x, -maxX, maxX), y: clamp(next.y, -maxY, maxY) };
}

/** Shared helper for wheel, pinch, and press: zooms to `nextScale` around `focalFromCenter`. */
export function zoomAroundPoint(
  current: ZoomTransform,
  nextScale: number,
  focalFromCenter: { readonly x: number; readonly y: number },
  box: Size2D,
  viewport: Size2D,
): ZoomTransform {
  const scale = clamp(nextScale, 1, MAX_ZOOM);
  if (scale <= 1.01) return { scale: 1, x: 0, y: 0 };
  const ratio = scale / current.scale;
  return clampZoomTransform(
    {
      scale,
      x: focalFromCenter.x - (focalFromCenter.x - current.x) * ratio,
      y: focalFromCenter.y - (focalFromCenter.y - current.y) * ratio,
    },
    box,
    viewport,
  );
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function parseDataUri(src: string): { readonly mime: string; readonly bytes: Uint8Array } | null {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(src);
  if (!match) return null;
  const mime = (match[1] ?? "image/png").trim();
  const payload = match[3] ?? "";
  if (match[2]) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { mime, bytes };
  }
  return { mime, bytes: new TextEncoder().encode(decodeURIComponent(payload)) };
}

export async function resolveImageBytes(src: string): Promise<{ readonly bytes: Uint8Array; readonly mime: string }> {
  const parsed = parseDataUri(src);
  if (parsed) return parsed;
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Failed to fetch image (${response.status})`);
  const bytes = await response.bytes();
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
  return { bytes, mime };
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  jpeg: "jpg",
  jpg: "jpg",
  webp: "webp",
  gif: "gif",
  svg: "svg",
  bmp: "bmp",
  avif: "avif",
};

export function suggestedSaveFileName(
  info: { readonly fileName?: string; readonly alt?: string },
  mime: string,
): string {
  const subtype = mime.toLowerCase().split("/")[1]?.split("+")[0] ?? "";
  const ext = MIME_EXTENSIONS[subtype] ?? "png";
  const candidate = (info.fileName ?? info.alt ?? "").trim().split(/[\\/]/).pop()?.trim() ?? "";
  if (candidate && !GENERIC_LABELS.has(candidate.toLowerCase()) && !isHashOnlyFileName(candidate)) {
    return IMAGE_EXT.test(candidate) ? candidate : `${candidate}.${ext}`;
  }
  return `image.${ext}`;
}
