// Unified full-window image viewer for chat messages, assistant replies, composer attachments,
// bot turns, and file previews.
// - Full-window even dim backdrop (no inset box, no letterbox bars).
// - Floating rounded image with soft shadow on desktop, never enlarged past its intrinsic size.
// - Top-right borderless actions (Copy, Save where supported, Close) clear of traffic lights & image.
// - Multi-image stepping with quiet arrows and count; zoom/pan via click, wheel, pinch, and drag.
// - Phone layout: full-screen dark ground with swipe-down to close and horizontal swipe stepping.
// - Brief open/close motion respecting `reduceMotion()`. No keyboard shortcuts besides Esc to close.

import { writeFile } from "fs/promises";
import type { PinchEvent, PressEvent, ViewStyle, WheelEvent } from "nsh";
import {
  Animated,
  Clipboard,
  cleanup,
  colorScheme,
  computed,
  createAnimatedValue,
  Easing,
  effect,
  Image,
  linkedSignal,
  platform,
  reduceMotion,
  safeArea,
  signal,
  Text,
  untracked,
  View,
  windowSize,
} from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { FileDialog, isAvailable as desktopAvailable, titleBar } from "nsh/desktop";
import { Icon, type IconNode, toast } from "shadcn-nsh";

import { IS_APPLE_PLATFORM, isMobileLayout } from "@/theme";

import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
} from "./icons";

export interface ImageViewerImage {
  readonly src: string;
  /** Accessible name or optional filename/caption; hash-only filenames are hidden from the visible caption. */
  readonly alt?: string;
  /** Optional filename suggestion for the Save dialog. */
  readonly fileName?: string;
  /** Optional intrinsic dimensions (points/pixels) used before `onLoad` reports decoded size. */
  readonly width?: number;
  readonly height?: number;
}

export interface ImageViewerProps {
  /** Single-image convenience prop; the viewer is open while set. */
  readonly image?: ImageViewerImage | null;
  /** Multi-image list; the viewer is open while non-empty and `open` is not `false`. */
  readonly images?: readonly ImageViewerImage[] | null;
  /** Starting index within `images` (default `0`). */
  readonly initialIndex?: number;
  /** Controlled open flag for `images` mode (defaults to `true` when `images` is non-empty). */
  readonly open?: boolean;
  /** Called when the user closes via backdrop click, Escape, close button, or mobile swipe-down. */
  readonly onClose: () => void;
  /** Optional host override for Save action (defaults to `FileDialog.saveFile` + `writeFile` on desktop). */
  readonly onSave?: (image: ImageViewerImage) => void | Promise<void>;
  /** Optional host override for Copy action (defaults to `Clipboard.writeImage`). */
  readonly onCopy?: (image: ImageViewerImage) => void | Promise<void>;
  readonly testID?: string;
}

export interface StageInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface Size2D {
  readonly width: number;
  readonly height: number;
}

const MAX_ZOOM = 4;
const DEFAULT_TOGGLE_ZOOM = 2;
const WHEEL_LINE_ZOOM = 0.08;
const WHEEL_POINT_ZOOM = 0.01;
const SWIPE_CLOSE_DISTANCE = 100;
const SWIPE_CLOSE_VELOCITY = 1000;
const SWIPE_STEP_DISTANCE = 64;
const ENTER_DURATION_MS = 180;
const FEEDBACK_RESET_MS = 1500;

const IMAGE_EXT_PATTERN = /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?|svg|ico)$/i;
const PURE_HEX_HASH = /^[0-9a-f]{16,}$/i;
const PREFIXED_HEX_HASH = /^(?:img|image|file|att|attachment|blob|media|asset|upload|sha256|sha1|md5|hash)[_-][0-9a-f]{16,}$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const OPAQUE_DIGEST_PATTERN = /^[A-Za-z0-9_-]{32,}$/;
const GENERIC_LABELS = new Set(["image", "picture", "photo"]);

/** Returns true when a label or filename is just an opaque hash/UUID rather than a human name. */
export function isHashOnlyFileName(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const leaf = trimmed.split(/[\\/]/).pop()?.trim() ?? "";
  if (!leaf) return true;
  const stem = leaf.replace(IMAGE_EXT_PATTERN, "").trim();
  if (!stem) return true;
  if (PURE_HEX_HASH.test(stem)) return true;
  if (PREFIXED_HEX_HASH.test(stem)) return true;
  if (UUID_PATTERN.test(stem)) return true;
  if (ULID_PATTERN.test(stem)) return true;
  if (OPAQUE_DIGEST_PATTERN.test(stem) && !stem.includes(" ")) {
    const digits = (stem.match(/\d/g) ?? []).length;
    const hyphens = (stem.match(/-/g) ?? []).length;
    if (digits >= 6 && hyphens <= 1) return true;
  }
  return false;
}

/** Returns the quiet caption text shown under the picture, or `null` when it should stay hidden. */
export function formatImageCaption(raw?: string | null): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return null;
  if (GENERIC_LABELS.has(trimmed.toLowerCase())) return null;
  if (isHashOnlyFileName(trimmed)) return null;
  return trimmed;
}

/** Computes safe stage margins around the floating picture, keeping chrome and traffic lights clear. */
export function computeStageInsets(options: {
  readonly viewportWidth: number;
  readonly mobile: boolean;
  readonly hasMultiple: boolean;
  readonly hasCaption: boolean;
  readonly safeArea: StageInsets;
  readonly titleBarHeight: number;
}): StageInsets {
  if (options.mobile) {
    return {
      top: options.safeArea.top + 56,
      right: options.safeArea.right,
      bottom: options.safeArea.bottom + (options.hasMultiple || options.hasCaption ? 72 : 24),
      left: options.safeArea.left,
    };
  }
  const topChrome = Math.max(options.safeArea.top, options.titleBarHeight);
  const top = Math.max(60, topChrome + 20);
  const bottom = Math.max(
    options.hasMultiple || options.hasCaption ? 68 : 48,
    options.safeArea.bottom + 48,
  );
  const sideBase = options.viewportWidth >= 1000 ? 64 : 48;
  const side = options.hasMultiple ? Math.max(64, sideBase) : sideBase;
  return {
    top,
    right: side + options.safeArea.right,
    bottom,
    left: side + options.safeArea.left,
  };
}

/**
 * Fits an image into the available stage inside `insets`, preserving aspect ratio and never
 * enlarging past its intrinsic dimensions.
 */
export function computeFittedImageSize(
  natural: Size2D | null,
  viewport: Size2D,
  insets: StageInsets,
): Size2D {
  const availW = Math.max(1, viewport.width - insets.left - insets.right);
  const availH = Math.max(1, viewport.height - insets.top - insets.bottom);
  if (!natural || natural.width <= 0 || natural.height <= 0) {
    return {
      width: Math.max(1, Math.min(availW, 480)),
      height: Math.max(1, Math.min(availH, 360)),
    };
  }
  const scale = Math.min(1, availW / natural.width, availH / natural.height);
  return {
    width: Math.max(1, Math.round(natural.width * scale)),
    height: Math.max(1, Math.round(natural.height * scale)),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return clamp(Math.trunc(index), 0, length - 1);
}

function partTestID(base: string | undefined, part: string): string {
  return base ? `${base}-${part}` : `image-viewer-${part}`;
}

function extensionFromMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("gif")) return "gif";
  if (lower.includes("svg")) return "svg";
  if (lower.includes("bmp")) return "bmp";
  if (lower.includes("avif")) return "avif";
  return "png";
}

function decodeBase64Prefix(b64: string, maxBytes: number): Uint8Array {
  const maxChars = Math.min(b64.length, Math.ceil(maxBytes / 3) * 4);
  const aligned = maxChars - (maxChars % 4);
  if (aligned <= 0) return new Uint8Array(0);
  try {
    const binary = atob(b64.slice(0, aligned));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

/**
 * Synchronously reads intrinsic pixel dimensions from an inline `data:image/...;base64,...` header
 * (PNG, GIF, WebP, JPEG) so the floating viewer sizes accurately on frame 0 with no layout jump.
 */
export function probeDataUriImageSize(src: string): Size2D | null {
  const match = /^data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/i.exec(src);
  if (!match) return null;
  const kind = match[1]!.toLowerCase();
  const payload = match[2]!;
  const maxBytes = kind === "jpeg" || kind === "jpg" ? 65536 : 64;
  const bytes = decodeBase64Prefix(payload, maxBytes);
  if (bytes.length < 10) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at bytes 16..23.
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // GIF87a / GIF89a: width/height uint16 LE at bytes 6..9.
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const width = bytes[6]! | (bytes[7]! << 8);
    const height = bytes[8]! | (bytes[9]! << 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { width, height };
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
    if (chunk === "VP8 ") {
      const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
      const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // JPEG: FF D8 followed by SOF0/1/2/3 marker.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1]!;
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      if (len < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = (bytes[i + 5]! << 8) | bytes[i + 6]!;
        const width = (bytes[i + 7]! << 8) | bytes[i + 8]!;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      i += 2 + len;
    }
  }

  return null;
}

function parseDataUri(src: string): { readonly mime: string; readonly bytes: Uint8Array } | null {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(src);
  if (!match) return null;
  const mime = (match[1] ?? "image/png").trim();
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  if (isBase64) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { mime, bytes };
  }
  const decoded = decodeURIComponent(payload);
  return { mime, bytes: new TextEncoder().encode(decoded) };
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triplet = (a << 16) | (b << 8) | c;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triplet & 0x3f] : "=";
  }
  return out;
}

async function resolveImageBytes(src: string): Promise<{ readonly bytes: Uint8Array; readonly mime: string }> {
  const parsed = parseDataUri(src);
  if (parsed) return parsed;
  const response = await fetch(src);
  if (!response.ok) throw new Error(`Failed to fetch image (${response.status})`);
  const bytes = await response.bytes();
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
  return { bytes, mime };
}

function suggestedFileName(image: ImageViewerImage, mime: string): string {
  const ext = extensionFromMime(mime);
  const candidate = (image.fileName ?? image.alt ?? "").trim().split(/[\\/]/).pop()?.trim() ?? "";
  if (candidate && !GENERIC_LABELS.has(candidate.toLowerCase()) && !isHashOnlyFileName(candidate)) {
    return IMAGE_EXT_PATTERN.test(candidate) ? candidate : `${candidate}.${ext}`;
  }
  return `image.${ext}`;
}

interface ViewerActionButtonProps {
  readonly icon: IconNode;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly size?: number;
  readonly iconSize?: number;
  readonly testID?: string;
}

function ViewerActionButton(props: ViewerActionButtonProps) {
  const side = () => props.size ?? (isMobileLayout() ? 36 : 32);
  const hitSlop = () => (isMobileLayout() && side() < 44 ? Math.ceil((44 - side()) / 2) : undefined);
  return (
    <View
      testID={props.testID}
      role="button"
      disabled={props.disabled}
      hitSlop={hitSlop()}
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.disabled ? undefined : props.onPress}
      style={{
        width: side(),
        height: side(),
        borderRadius: 999,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "rgba(24, 24, 27, 0.58)",
        opacity: props.disabled ? 0.3 : 1,
        cursor: props.disabled ? "default" : "pointer",
      }}
      hoverStyle={props.disabled ? undefined : { backgroundColor: "rgba(39, 39, 42, 0.82)" }}
      activeStyle={props.disabled ? undefined : { backgroundColor: "rgba(63, 63, 70, 0.9)" }}
    >
      <Icon icon={props.icon} size={props.iconSize ?? 16} tint="#f4f4f5" />
    </View>
  );
}

/**
 * Unified full-window image viewer:
 * - Evenly dims the full window edge to edge, with the image floating centered and never upscaled.
 * - Closes on outside click, Escape, close button, or (on phone) swipe down.
 * - Supports stepping through multiple images, zoom/pan, quiet Copy/Save actions, and non-hash captions.
 */
export function ImageViewer(props: ImageViewerProps) {
  const items = computed<readonly ImageViewerImage[]>(() => {
    if (props.images && props.images.length > 0) return props.images;
    if (props.image) return [props.image];
    return [];
  });

  const isOpen = computed(() => {
    if (props.images !== undefined) {
      return (props.open ?? true) && items().length > 0;
    }
    return props.image != null;
  });

  const activeIndex = linkedSignal(() => {
    void isOpen();
    return clampIndex(props.initialIndex ?? 0, items().length);
  });

  const currentItem = computed<ImageViewerImage | null>(() => {
    const list = items();
    if (list.length === 0) return null;
    return list[clampIndex(activeIndex(), list.length)] ?? null;
  });

  const mobile = () => isMobileLayout();
  const hasMultiple = () => items().length > 1;
  const caption = computed(() => formatImageCaption(currentItem()?.alt));

  const measuredViewport = signal<Size2D | null>(null);
  const viewport = computed<Size2D>(() => {
    const measured = measuredViewport();
    if (measured && measured.width > 0 && measured.height > 0) return measured;
    const win = windowSize();
    return { width: Math.max(1, win.width), height: Math.max(1, win.height) };
  });

  const naturalBySrc = signal<Readonly<Record<string, Size2D>>>({});
  const currentNatural = computed<Size2D | null>(() => {
    const item = currentItem();
    if (!item) return null;
    const loaded = naturalBySrc()[item.src];
    if (loaded) return loaded;
    if (item.width && item.height && item.width > 0 && item.height > 0) {
      return { width: item.width, height: item.height };
    }
    return probeDataUriImageSize(item.src);
  });

  const stageInsets = computed<StageInsets>(() =>
    computeStageInsets({
      viewportWidth: viewport().width,
      mobile: mobile(),
      hasMultiple: hasMultiple(),
      hasCaption: caption() !== null,
      safeArea: safeArea(),
      titleBarHeight: titleBar().height,
    }),
  );

  const fittedSize = computed<Size2D>(() =>
    computeFittedImageSize(currentNatural(), viewport(), stageInsets()),
  );

  // Zoom and pan state resets cleanly whenever open state or the active image changes.
  const zoomState = linkedSignal(() => {
    void isOpen();
    void currentItem()?.src;
    return { scale: 1, x: 0, y: 0 };
  });

  const isZoomed = () => zoomState().scale > 1.01;

  // Native animated values for enter motion, pinch zoom, and pan.
  const enterAnim = createAnimatedValue(1);
  const scaleAnim = createAnimatedValue(1);
  const panXAnim = createAnimatedValue(0);
  const panYAnim = createAnimatedValue(0);

  let panMoved = false;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const copiedSrc = signal<string | null>(null);
  const savedSrc = signal<string | null>(null);

  cleanup(() => {
    clearTimeout(copyTimer);
    clearTimeout(saveTimer);
  });

  // Brief opening entrance animation, respecting `reduceMotion()`.
  effect(() => {
    if (!isOpen()) return;
    if (reduceMotion()) {
      enterAnim.set(1);
      return;
    }
    enterAnim.set(0);
    void Animated.timing(enterAnim, {
      toValue: 1,
      duration: ENTER_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    }).start();
  });

  // Keep native animated transform synced when switching images or opening.
  effect(() => {
    void isOpen();
    void currentItem()?.src;
    scaleAnim.set(1);
    panXAnim.set(0);
    panYAnim.set(0);
  });

  const applyZoom = (next: { scale: number; x: number; y: number }, animated: boolean) => {
    const s = clamp(next.scale, 1, MAX_ZOOM);
    const box = untracked(fittedSize);
    const vp = untracked(viewport);
    const maxX = Math.max(0, (box.width * s - vp.width) / 2);
    const maxY = Math.max(0, (box.height * s - vp.height) / 2);
    const nx = s <= 1.01 ? 0 : clamp(next.x, -maxX, maxX);
    const ny = s <= 1.01 ? 0 : clamp(next.y, -maxY, maxY);
    zoomState.set({ scale: s, x: nx, y: ny });
    if (!animated || reduceMotion()) {
      scaleAnim.set(s);
      panXAnim.set(nx);
      panYAnim.set(ny);
      return;
    }
    const opts = { duration: 160, easing: Easing.out(Easing.cubic) };
    void Animated.parallel([
      Animated.timing(scaleAnim, { toValue: s, ...opts }),
      Animated.timing(panXAnim, { toValue: nx, ...opts }),
      Animated.timing(panYAnim, { toValue: ny, ...opts }),
    ]).start();
  };

  const stepBy = (delta: -1 | 1) => {
    const list = items();
    if (list.length <= 1) return;
    const next = clampIndex(activeIndex() + delta, list.length);
    if (next !== activeIndex()) activeIndex.set(next);
  };

  const handleImagePress = (e: PressEvent) => {
    if (panMoved) {
      panMoved = false;
      return;
    }
    const cur = zoomState();
    if (cur.scale > 1.01) {
      applyZoom({ scale: 1, x: 0, y: 0 }, true);
      return;
    }
    const box = fittedSize();
    const nat = currentNatural();
    const intrinsicRatio = nat
      ? Math.max(nat.width / box.width, nat.height / box.height)
      : DEFAULT_TOGGLE_ZOOM;
    const targetScale = clamp(Math.max(DEFAULT_TOGGLE_ZOOM, intrinsicRatio), DEFAULT_TOGGLE_ZOOM, MAX_ZOOM);
    const dx = e.position.x - box.width / 2;
    const dy = e.position.y - box.height / 2;
    applyZoom(
      {
        scale: targetScale,
        x: (1 - targetScale) * dx,
        y: (1 - targetScale) * dy,
      },
      true,
    );
  };

  const handleWheel = (e: WheelEvent) => {
    const cur = zoomState();
    const zoomGesture =
      e.modifiers.control ||
      e.modifiers.platform ||
      (e.deltaMode === "lines" && !e.modifiers.shift);
    if (zoomGesture) {
      const factor = e.deltaMode === "lines" ? WHEEL_LINE_ZOOM : WHEEL_POINT_ZOOM;
      const nextScale = clamp(cur.scale * Math.exp(-e.delta.y * factor), 1, MAX_ZOOM);
      const vp = viewport();
      const dx = e.position.x - vp.width / 2;
      const dy = e.position.y - vp.height / 2;
      const k = nextScale / cur.scale;
      applyZoom({ scale: nextScale, x: dx - (dx - cur.x) * k, y: dy - (dy - cur.y) * k }, false);
      return;
    }
    if (cur.scale > 1.01) {
      applyZoom({ scale: cur.scale, x: cur.x - e.delta.x, y: cur.y - e.delta.y }, false);
    }
  };

  const handleDesktopPinch = (e: PinchEvent) => {
    const cur = zoomState();
    const nextScale = clamp(cur.scale * (1 + e.delta), 1, MAX_ZOOM);
    const vp = viewport();
    const dx = e.position.x - vp.width / 2;
    const dy = e.position.y - vp.height / 2;
    const k = nextScale / cur.scale;
    applyZoom({ scale: nextScale, x: dx - (dx - cur.x) * k, y: dy - (dy - cur.y) * k }, false);
  };

  const canCopy = () =>
    Boolean(props.onCopy) ||
    (platform.name !== "terminal" && typeof Clipboard?.writeImage === "function");

  const canSave = () => Boolean(props.onSave) || desktopAvailable;

  const handleCopy = async () => {
    const item = currentItem();
    if (!item) return;
    try {
      if (props.onCopy) {
        await props.onCopy(item);
      } else {
        let dataUri = item.src;
        if (!/^data:image\//i.test(dataUri)) {
          const { bytes, mime } = await resolveImageBytes(item.src);
          dataUri = `data:${mime};base64,${bytesToBase64(bytes)}`;
        }
        await Clipboard.writeImage(dataUri);
      }
      copiedSrc.set(item.src);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copiedSrc.set(null), FEEDBACK_RESET_MS);
      toast.success("Copied image");
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
        toast.error("Copying images is unavailable on this platform");
      } else {
        toast.error(error instanceof Error ? error.message : "Could not copy image");
      }
    }
  };

  const handleSave = async () => {
    const item = currentItem();
    if (!item) return;
    try {
      if (props.onSave) {
        await props.onSave(item);
      } else {
        const { bytes, mime } = await resolveImageBytes(item.src);
        const fileName = suggestedFileName(item, mime);
        const targetPath = await FileDialog.saveFile({
          fileName,
          filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg"] }],
        });
        if (!targetPath) return;
        await writeFile(targetPath, bytes);
      }
      savedSrc.set(item.src);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => savedSrc.set(null), FEEDBACK_RESET_MS);
      toast.success("Saved image");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save image");
    }
  };

  const scrimColor = () => {
    if (mobile()) return "rgba(9, 9, 11, 0.96)";
    return colorScheme() === "dark" ? "rgba(9, 9, 11, 0.78)" : "rgba(9, 9, 11, 0.68)";
  };

  const topBarTop = () => {
    const sa = safeArea();
    if (mobile()) return sa.top + 12;
    const barH = titleBar().height;
    if (barH > 0) return Math.max(12, sa.top + Math.round((barH - 32) / 2));
    return Math.max(16, sa.top + 16);
  };

  const imageRadius = () => (mobile() ? 0 : 12);
  const imageShadow = () =>
    mobile()
      ? undefined
      : "0 20px 56px rgba(0, 0, 0, 0.45), 0 4px 16px rgba(0, 0, 0, 0.24)";

  const frameScale = scaleAnim.mul(
    enterAnim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }),
  );

  const stageStyle: ViewStyle = {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    padding: 0,
    backgroundColor: "transparent",
  };

  return (
    <BaseDialog
      open={isOpen()}
      presentation={mobile() ? "fullScreen" : undefined}
      animation={reduceMotion() ? "none" : "fade"}
      closeOnEscape
      closeOnBackdropPress
      closeOnSwipe={mobile()}
      accessibilityLabel={caption() ?? "Image viewer"}
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      backdropTestID={partTestID(props.testID, "dialog-backdrop")}
      backdropStyle={{ backgroundColor: scrimColor() }}
      style={stageStyle}
    >
      <If when={currentItem()}>
        {(item) => {
          const index = () => clampIndex(activeIndex(), items().length);
          const count = () => items().length;
          const isFirst = () => index() <= 0;
          const isLast = () => index() >= count() - 1;
          const insets = () => stageInsets();
          const box = () => fittedSize();
          const panEnabled = () => isZoomed() || mobile();

          return (
            <View
              testID={partTestID(props.testID, "root")}
              onLayout={({ bounds }) =>
                measuredViewport.set({ width: bounds.size.width, height: bounds.size.height })
              }
              onWheel={handleWheel}
              onPinch={platform.desktop ? handleDesktopPinch : undefined}
              pinch={platform.desktop ? undefined : { scale: scaleAnim }}
              onPinchEnd={
                platform.desktop
                  ? undefined
                  : async () => {
                      const nextScale = await scaleAnim.getValue();
                      const cur = zoomState();
                      applyZoom({ scale: nextScale, x: cur.x, y: cur.y }, true);
                    }
              }
              pan={panEnabled() ? { x: panXAnim, y: panYAnim } : undefined}
              onPanStart={() => {
                panMoved = false;
              }}
              onPanEnd={(e) => {
                const cur = zoomState();
                const movedDist = Math.hypot(e.translation.x, e.translation.y);
                if (movedDist > 4) panMoved = true;

                if (cur.scale <= 1.01) {
                  if (
                    mobile() &&
                    (e.translation.y > SWIPE_CLOSE_DISTANCE || e.velocity.y > SWIPE_CLOSE_VELOCITY)
                  ) {
                    props.onClose();
                    return;
                  }
                  if (mobile() && hasMultiple() && Math.abs(e.translation.x) > SWIPE_STEP_DISTANCE) {
                    stepBy(e.translation.x < 0 ? 1 : -1);
                  }
                  applyZoom({ scale: 1, x: 0, y: 0 }, true);
                  return;
                }
                applyZoom(
                  {
                    scale: cur.scale,
                    x: e.value?.x ?? cur.x + e.translation.x,
                    y: e.value?.y ?? cur.y + e.translation.y,
                  },
                  true,
                );
              }}
              style={{
                flex: 1,
                width: "100%",
                height: "100%",
                position: "relative",
                backgroundColor: "transparent",
              }}
            >
              {/* Full-window backdrop press target behind the floating picture and controls. */}
              <View
                testID={partTestID(props.testID, "backdrop")}
                accessibilityLabel="Dismiss image viewer"
                focusable={false}
                onPress={props.onClose}
                style={{
                  position: "absolute",
                  top: 0,
                  right: 0,
                  bottom: 0,
                  left: 0,
                }}
              />

              {/* Centered floating picture inside comfortable safe margins. */}
              <View
                style={{
                  pointerEvents: "box-none",
                  position: "absolute",
                  top: insets().top,
                  right: insets().right,
                  bottom: insets().bottom,
                  left: insets().left,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <View
                  testID={partTestID(props.testID, "image-frame")}
                  role="image"
                  accessibilityLabel={caption() ?? "Image"}
                  onPress={handleImagePress}
                  style={{
                    width: box().width,
                    height: box().height,
                    borderRadius: imageRadius(),
                    ...(IS_APPLE_PLATFORM && !mobile() ? { borderCurve: "continuous" } : {}),
                    boxShadow: imageShadow(),
                    opacity: enterAnim,
                    translate: [panXAnim, panYAnim],
                    scale: frameScale,
                    cursor: isZoomed() ? "zoom-out" : "zoom-in",
                  }}
                >
                  <View
                    style={{
                      width: "100%",
                      height: "100%",
                      borderRadius: imageRadius(),
                      ...(IS_APPLE_PLATFORM && !mobile() ? { borderCurve: "continuous" } : {}),
                      overflow: "hidden",
                    }}
                  >
                    <Image
                      testID={partTestID(props.testID, "image")}
                      src={item().src}
                      onLoad={({ size }) => {
                        if (size.width <= 0 || size.height <= 0) return;
                        const src = item().src;
                        const existing = untracked(naturalBySrc)[src];
                        if (existing?.width === size.width && existing?.height === size.height) return;
                        naturalBySrc.update((prev) => ({
                          ...prev,
                          [src]: { width: size.width, height: size.height },
                        }));
                      }}
                      style={{ width: "100%", height: "100%", objectFit: "contain" }}
                    />
                  </View>
                </View>
              </View>

              {/* Desktop side stepping arrows in the left/right margins, clear of the image. */}
              <If when={hasMultiple() && !mobile()}>
                <View
                  style={{
                    pointerEvents: "box-none",
                    position: "absolute",
                    left: safeArea().left + 14,
                    top: insets().top,
                    bottom: insets().bottom,
                    justifyContent: "center",
                    zIndex: 10,
                  }}
                >
                  <ViewerActionButton
                    testID={partTestID(props.testID, "prev")}
                    icon={ChevronLeftIcon}
                    accessibilityLabel="Previous image"
                    size={36}
                    iconSize={18}
                    disabled={isFirst()}
                    onPress={() => stepBy(-1)}
                  />
                </View>
                <View
                  style={{
                    pointerEvents: "box-none",
                    position: "absolute",
                    right: safeArea().right + 14,
                    top: insets().top,
                    bottom: insets().bottom,
                    justifyContent: "center",
                    zIndex: 10,
                  }}
                >
                  <ViewerActionButton
                    testID={partTestID(props.testID, "next")}
                    icon={ChevronRightIcon}
                    accessibilityLabel="Next image"
                    size={36}
                    iconSize={18}
                    disabled={isLast()}
                    onPress={() => stepBy(1)}
                  />
                </View>
              </If>

              {/* Top-right quiet action cluster + Close button, clear of image and traffic lights. */}
              <View
                testID={partTestID(props.testID, "top-bar")}
                style={{
                  pointerEvents: "box-none",
                  position: "absolute",
                  top: topBarTop(),
                  right: safeArea().right + 16,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  zIndex: 20,
                }}
              >
                <If when={canCopy()}>
                  <ViewerActionButton
                    testID={partTestID(props.testID, "copy")}
                    icon={copiedSrc() === item().src ? CheckIcon : CopyIcon}
                    accessibilityLabel="Copy image"
                    onPress={() => void handleCopy()}
                  />
                </If>
                <If when={canSave()}>
                  <ViewerActionButton
                    testID={partTestID(props.testID, "save")}
                    icon={savedSrc() === item().src ? CheckIcon : DownloadIcon}
                    accessibilityLabel="Save image"
                    onPress={() => void handleSave()}
                  />
                </If>
                <ViewerActionButton
                  testID={partTestID(props.testID, "close")}
                  icon={CloseIcon}
                  accessibilityLabel="Close"
                  onPress={props.onClose}
                />
              </View>

              {/* Bottom bar: quiet counter (and phone arrows) + optional non-hash muted caption. */}
              <If when={hasMultiple() || caption() !== null}>
                <View
                  testID={partTestID(props.testID, "footer")}
                  style={{
                    pointerEvents: "box-none",
                    position: "absolute",
                    left: safeArea().left + 24,
                    right: safeArea().right + 24,
                    bottom: safeArea().bottom + (mobile() ? 16 : 18),
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 6,
                    zIndex: 15,
                  }}
                >
                  <If when={hasMultiple()}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: mobile() ? 10 : 0,
                      }}
                    >
                      <If when={mobile()}>
                        <ViewerActionButton
                          testID={partTestID(props.testID, "prev")}
                          icon={ChevronLeftIcon}
                          accessibilityLabel="Previous image"
                          size={32}
                          iconSize={16}
                          disabled={isFirst()}
                          onPress={() => stepBy(-1)}
                        />
                      </If>
                      <View
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 3,
                          borderRadius: 999,
                          backgroundColor: "rgba(24, 24, 27, 0.56)",
                        }}
                      >
                        <Text
                          testID={partTestID(props.testID, "count")}
                          style={{
                            fontSize: 12,
                            lineHeight: 16,
                            color: "rgba(244, 244, 245, 0.84)",
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {`${index() + 1} / ${count()}`}
                        </Text>
                      </View>
                      <If when={mobile()}>
                        <ViewerActionButton
                          testID={partTestID(props.testID, "next")}
                          icon={ChevronRightIcon}
                          accessibilityLabel="Next image"
                          size={32}
                          iconSize={16}
                          disabled={isLast()}
                          onPress={() => stepBy(1)}
                        />
                      </If>
                    </View>
                  </If>
                  <If when={caption()}>
                    {(text) => (
                      <Text
                        testID={partTestID(props.testID, "caption")}
                        class="truncate"
                        style={{
                          maxWidth: mobile() ? "100%" : 560,
                          fontSize: 12,
                          lineHeight: 16,
                          textAlign: "center",
                          color: "rgba(244, 244, 245, 0.82)",
                        }}
                      >
                        {text()}
                      </Text>
                    )}
                  </If>
                </View>
              </If>
            </View>
          );
        }}
      </If>
    </BaseDialog>
  );
}
