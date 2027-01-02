// Unified full-window image viewer over `nsh/base`'s Dialog.
// Waits until `Image.getSize` / `onLoad` reports intrinsic dimensions before fading in so the
// picture never jumps, never upscales past 1:1 source pixels, and adds no shortcuts beyond Esc.

import { writeFile } from "fs/promises";
import type { PinchEvent, PressEvent, ViewStyle, WheelEvent } from "nsh";
import {
  Animated, Clipboard, cleanup, colorScheme, computed, createAnimatedValue, Easing, effect, Image,
  linkedSignal, platform, reduceMotion, safeArea, signal, Text, untracked, View, windowSize,
} from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { FileDialog, isAvailable as desktopAvailable, titleBar } from "nsh/desktop";
import { Icon, type IconNode, toast } from "shadcn-nsh";

import { IS_APPLE_PLATFORM, isMobileLayout } from "@/theme";

import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, CopyIcon, DownloadIcon } from "./icons";
import {
  bytesToBase64, clamp, clampIndex, clampZoomTransform, computeFittedImageSize, computeStageInsets,
  DEFAULT_TOGGLE_ZOOM, formatImageCaption, MAX_ZOOM, resolveImageBytes, type Size2D,
  suggestedSaveFileName, zoomAroundPoint, type ZoomTransform,
} from "./image-viewer-model";

export interface ImageViewerImage {
  readonly src: string;
  readonly alt?: string;
  readonly fileName?: string;
}

export interface ImageViewerProps {
  readonly image?: ImageViewerImage | null;
  readonly images?: readonly ImageViewerImage[] | null;
  readonly initialIndex?: number;
  readonly open?: boolean;
  readonly onClose: () => void;
}

const WHEEL_LINE_ZOOM = 0.08;
const WHEEL_POINT_ZOOM = 0.01;
const SWIPE_CLOSE_DISTANCE = 100;
const SWIPE_CLOSE_VELOCITY = 1000;
const SWIPE_STEP_DISTANCE = 64;
const ENTER_DURATION_MS = 180;
const FEEDBACK_RESET_MS = 1500;
const FILL: ViewStyle = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 };
const STAGE_STYLE: ViewStyle = { ...FILL, width: "100%", height: "100%", margin: 0, padding: 0, backgroundColor: "transparent" };
const SHADOW = "0 20px 56px rgba(0, 0, 0, 0.45), 0 4px 16px rgba(0, 0, 0, 0.24)";

function ViewerButton(props: {
  readonly testID: string;
  readonly icon: IconNode;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly arrow?: boolean;
}) {
  const side = () => (props.arrow ? (isMobileLayout() ? 32 : 36) : isMobileLayout() ? 36 : 32);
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
      <Icon icon={props.icon} size={props.arrow && !isMobileLayout() ? 18 : 16} tint="#f4f4f5" />
    </View>
  );
}

export function ImageViewer(props: ImageViewerProps) {
  const items = computed<readonly ImageViewerImage[]>(() =>
    props.images && props.images.length > 0 ? props.images : props.image ? [props.image] : [],
  );
  const isOpen = computed(() =>
    props.images !== undefined ? (props.open ?? true) && items().length > 0 : props.image != null,
  );
  const activeIndex = linkedSignal(() => {
    void isOpen();
    return clampIndex(props.initialIndex ?? 0, items().length);
  });
  const currentItem = computed<ImageViewerImage | null>(() => {
    const list = items();
    return list.length > 0 ? (list[clampIndex(activeIndex(), list.length)] ?? null) : null;
  });

  const mobile = () => isMobileLayout();
  const hasMultiple = () => items().length > 1;
  const caption = computed(() => formatImageCaption(currentItem()?.alt));

  const measuredViewport = signal<Size2D | null>(null);
  const viewport = computed<Size2D>(() => {
    const m = measuredViewport();
    if (m && m.width > 0 && m.height > 0) return m;
    const win = windowSize();
    return { width: Math.max(1, win.width), height: Math.max(1, win.height) };
  });

  const naturalBySrc = signal<Readonly<Record<string, Size2D>>>({});
  const recordNatural = (src: string, size: Size2D) => {
    if (size.width <= 0 || size.height <= 0) return;
    const cur = untracked(naturalBySrc)[src];
    if (cur?.width === size.width && cur?.height === size.height) return;
    naturalBySrc.update((prev) => ({ ...prev, [src]: { width: size.width, height: size.height } }));
  };

  effect(() => {
    if (!isOpen()) return;
    const src = currentItem()?.src;
    if (!src || untracked(naturalBySrc)[src]) return;
    let cancelled = false;
    void Image.getSize(src)
      .then((size) => { if (!cancelled) recordNatural(src, size); })
      .catch(() => {});
    return () => { cancelled = true; };
  });

  const currentNatural = computed<Size2D | null>(() => {
    const src = currentItem()?.src;
    return src ? (naturalBySrc()[src] ?? null) : null;
  });
  const stageInsets = computed(() =>
    computeStageInsets({
      viewportWidth: viewport().width,
      mobile: mobile(),
      hasMultiple: hasMultiple(),
      hasCaption: caption() !== null,
      safeArea: safeArea(),
      titleBarHeight: titleBar().height,
    }),
  );
  const fittedSize = computed<Size2D | null>(() => {
    const nat = currentNatural();
    return nat ? computeFittedImageSize(nat, viewport(), stageInsets()) : null;
  });

  const zoomState = linkedSignal<ZoomTransform>(() => {
    void isOpen();
    void activeIndex();
    void currentItem()?.src;
    return { scale: 1, x: 0, y: 0 };
  });
  const isZoomed = () => zoomState().scale > 1.01;

  const enterAnim = createAnimatedValue(0);
  const scaleAnim = createAnimatedValue(1);
  const panXAnim = createAnimatedValue(0);
  const panYAnim = createAnimatedValue(0);

  let panMoved = false;
  let zoomAnim: ReturnType<typeof Animated.parallel> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const copiedSrc = signal<string | null>(null);
  const savedSrc = signal<string | null>(null);

  cleanup(() => {
    zoomAnim?.stop();
    clearTimeout(copyTimer);
    clearTimeout(saveTimer);
  });

  // Stay hidden until intrinsic size is known, then fade/scale in once with no layout jump.
  effect(() => {
    if (!isOpen() || currentNatural() === null) {
      enterAnim.set(0);
      return;
    }
    if (reduceMotion()) {
      enterAnim.set(1);
      return;
    }
    enterAnim.set(0);
    const anim = Animated.timing(enterAnim, {
      toValue: 1,
      duration: ENTER_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });
    void anim.start();
    return () => anim.stop();
  });

  effect(() => {
    void isOpen();
    void activeIndex();
    void currentItem()?.src;
    zoomAnim?.stop();
    zoomAnim = undefined;
    scaleAnim.set(1);
    panXAnim.set(0);
    panYAnim.set(0);
  });

  const commitZoom = (next: ZoomTransform, animated: boolean) => {
    const box = untracked(fittedSize);
    if (!box) return;
    const clamped = clampZoomTransform(next, box, untracked(viewport));
    zoomState.set(clamped);
    zoomAnim?.stop();
    zoomAnim = undefined;
    if (!animated || reduceMotion()) {
      scaleAnim.set(clamped.scale);
      panXAnim.set(clamped.x);
      panYAnim.set(clamped.y);
      return;
    }
    const opts = { duration: 160, easing: Easing.out(Easing.cubic) };
    zoomAnim = Animated.parallel([
      Animated.timing(scaleAnim, { toValue: clamped.scale, ...opts }),
      Animated.timing(panXAnim, { toValue: clamped.x, ...opts }),
      Animated.timing(panYAnim, { toValue: clamped.y, ...opts }),
    ]);
    void zoomAnim.start();
  };

  const zoomAt = (nextScale: number, focal: { readonly x: number; readonly y: number }, animated: boolean) => {
    const box = untracked(fittedSize);
    if (!box) return;
    commitZoom(zoomAroundPoint(untracked(zoomState), nextScale, focal, box, untracked(viewport)), animated);
  };

  const stepBy = (delta: -1 | 1) => {
    const next = clampIndex(activeIndex() + delta, items().length);
    if (next !== activeIndex()) activeIndex.set(next);
  };

  const handleImagePress = (e: PressEvent) => {
    if (panMoved) { panMoved = false; return; }
    const box = fittedSize();
    const nat = currentNatural();
    if (!box || !nat) return;
    const focal = { x: e.position.x - box.width / 2, y: e.position.y - box.height / 2 };
    if (isZoomed()) { zoomAt(1, focal, true); return; }
    const ratio = Math.max(nat.width / box.width, nat.height / box.height);
    zoomAt(clamp(Math.max(DEFAULT_TOGGLE_ZOOM, ratio), DEFAULT_TOGGLE_ZOOM, MAX_ZOOM), focal, true);
  };

  const handleWheel = (e: WheelEvent) => {
    const cur = zoomState();
    if (e.modifiers.control || e.modifiers.platform || (e.deltaMode === "lines" && !e.modifiers.shift)) {
      const vp = viewport();
      const factor = e.deltaMode === "lines" ? WHEEL_LINE_ZOOM : WHEEL_POINT_ZOOM;
      zoomAt(cur.scale * Math.exp(-e.delta.y * factor), { x: e.position.x - vp.width / 2, y: e.position.y - vp.height / 2 }, false);
    } else if (cur.scale > 1.01) {
      commitZoom({ scale: cur.scale, x: cur.x - e.delta.x, y: cur.y - e.delta.y }, false);
    }
  };

  const handleDesktopPinch = (e: PinchEvent) => {
    const vp = viewport();
    zoomAt(zoomState().scale * (1 + e.delta), { x: e.position.x - vp.width / 2, y: e.position.y - vp.height / 2 }, false);
  };

  const canCopy = () => platform.name !== "terminal" && typeof Clipboard?.writeImage === "function";
  const canSave = () => desktopAvailable;

  const handleCopy = async () => {
    const item = currentItem();
    if (!item) return;
    try {
      let dataUri = item.src;
      if (!/^data:image\//i.test(dataUri)) {
        const { bytes, mime } = await resolveImageBytes(item.src);
        dataUri = `data:${mime};base64,${bytesToBase64(bytes)}`;
      }
      await Clipboard.writeImage(dataUri);
      copiedSrc.set(item.src);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => copiedSrc.set(null), FEEDBACK_RESET_MS);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      toast.error(code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM" ? "Copying images is unavailable on this platform" : error instanceof Error ? error.message : "Could not copy image");
    }
  };

  const handleSave = async () => {
    const item = currentItem();
    if (!item) return;
    try {
      const { bytes, mime } = await resolveImageBytes(item.src);
      const targetPath = await FileDialog.saveFile({
        fileName: suggestedSaveFileName(item, mime),
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg"] }],
      });
      if (!targetPath) return;
      await writeFile(targetPath, bytes);
      savedSrc.set(item.src);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => savedSrc.set(null), FEEDBACK_RESET_MS);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save image");
    }
  };

  const scrimColor = () =>
    mobile() ? "rgba(9, 9, 11, 0.96)" : colorScheme() === "dark" ? "rgba(9, 9, 11, 0.78)" : "rgba(9, 9, 11, 0.68)";

  const topBarTop = () => {
    const sa = safeArea();
    if (mobile()) return sa.top + 12;
    const barH = titleBar().height;
    return barH > 0 ? Math.max(12, sa.top + Math.round((barH - 32) / 2)) : Math.max(16, sa.top + 16);
  };

  const cornerStyle = (): ViewStyle => ({
    borderRadius: mobile() ? 0 : 12,
    ...(IS_APPLE_PLATFORM && !mobile() ? { borderCurve: "continuous" } : {}),
  });
  const frameScale = scaleAnim.mul(enterAnim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }));

  return (
    <BaseDialog
      open={isOpen()}
      presentation={mobile() ? "fullScreen" : undefined}
      animation={reduceMotion() ? "none" : "fade"}
      closeOnEscape
      closeOnBackdropPress
      closeOnSwipe={mobile()}
      accessibilityLabel={caption() ?? "Image viewer"}
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}
      backdropTestID="image-viewer-dialog-backdrop"
      backdropStyle={{ backgroundColor: scrimColor() }}
      style={STAGE_STYLE}
    >
      <If when={currentItem()}>
        {(item) => {
          const index = () => clampIndex(activeIndex(), items().length);
          const count = () => items().length;
          const isFirst = () => index() <= 0;
          const isLast = () => index() >= count() - 1;
          const insets = () => stageInsets();
          const box = () => fittedSize();
          const ready = () => box() !== null;

          return (
            <View
              testID="image-viewer-root"
              onLayout={({ bounds }) => measuredViewport.set({ width: bounds.size.width, height: bounds.size.height })}
              onWheel={handleWheel}
              onPinch={platform.desktop ? handleDesktopPinch : undefined}
              pinch={platform.desktop ? undefined : { scale: scaleAnim }}
              onPinchEnd={platform.desktop ? undefined : async () => zoomAt(await scaleAnim.getValue(), { x: 0, y: 0 }, true)}
              pan={isZoomed() || mobile() ? { x: panXAnim, y: panYAnim } : undefined}
              onPanStart={() => { panMoved = false; }}
              onPanEnd={(e) => {
                const cur = zoomState();
                if (Math.hypot(e.translation.x, e.translation.y) > 4) panMoved = true;
                if (cur.scale <= 1.01) {
                  if (mobile() && (e.translation.y > SWIPE_CLOSE_DISTANCE || e.velocity.y > SWIPE_CLOSE_VELOCITY)) { props.onClose(); return; }
                  if (mobile() && hasMultiple() && Math.abs(e.translation.x) > SWIPE_STEP_DISTANCE) stepBy(e.translation.x < 0 ? 1 : -1);
                  commitZoom({ scale: 1, x: 0, y: 0 }, true);
                  return;
                }
                commitZoom({ scale: cur.scale, x: e.value?.x ?? cur.x + e.translation.x, y: e.value?.y ?? cur.y + e.translation.y }, true);
              }}
              style={{ flex: 1, width: "100%", height: "100%", position: "relative", backgroundColor: "transparent" }}
            >
              <View testID="image-viewer-backdrop" accessibilityLabel="Dismiss image viewer" focusable={false} onPress={props.onClose} style={FILL} />

              <View
                style={{
                  pointerEvents: "box-none", position: "absolute",
                  top: insets().top, right: insets().right, bottom: insets().bottom, left: insets().left,
                  alignItems: "center", justifyContent: "center",
                }}
              >
                <View
                  testID="image-viewer-image-frame"
                  role="image"
                  accessibilityLabel={caption() ?? "Image"}
                  onPress={ready() ? handleImagePress : undefined}
                  style={{
                    ...cornerStyle(),
                    width: box()?.width ?? 1,
                    height: box()?.height ?? 1,
                    boxShadow: mobile() || !ready() ? undefined : SHADOW,
                    visibility: ready() ? "visible" : "hidden",
                    opacity: enterAnim,
                    translate: [panXAnim, panYAnim],
                    scale: frameScale,
                    cursor: isZoomed() ? "zoom-out" : "zoom-in",
                  }}
                >
                  <View style={{ ...cornerStyle(), width: "100%", height: "100%", overflow: "hidden" }}>
                    <Image
                      testID="image-viewer-image"
                      src={item().src}
                      onLoad={({ size }) => recordNatural(item().src, size)}
                      style={{ width: "100%", height: "100%", objectFit: "contain" }}
                    />
                  </View>
                </View>
              </View>

              <If when={hasMultiple() && !mobile()}>
                <View style={{ pointerEvents: "box-none", position: "absolute", left: safeArea().left + 14, top: insets().top, bottom: insets().bottom, justifyContent: "center", zIndex: 10 }}>
                  <ViewerButton testID="image-viewer-prev" icon={ChevronLeftIcon} accessibilityLabel="Previous image" arrow disabled={isFirst()} onPress={() => stepBy(-1)} />
                </View>
                <View style={{ pointerEvents: "box-none", position: "absolute", right: safeArea().right + 14, top: insets().top, bottom: insets().bottom, justifyContent: "center", zIndex: 10 }}>
                  <ViewerButton testID="image-viewer-next" icon={ChevronRightIcon} accessibilityLabel="Next image" arrow disabled={isLast()} onPress={() => stepBy(1)} />
                </View>
              </If>

              <View
                testID="image-viewer-top-bar"
                style={{ pointerEvents: "box-none", position: "absolute", top: topBarTop(), right: safeArea().right + 16, flexDirection: "row", alignItems: "center", gap: 8, zIndex: 20 }}
              >
                <If when={canCopy()}>
                  <ViewerButton testID="image-viewer-copy" icon={copiedSrc() === item().src ? CheckIcon : CopyIcon} accessibilityLabel={copiedSrc() === item().src ? "Copied image" : "Copy image"} onPress={() => void handleCopy()} />
                </If>
                <If when={canSave()}>
                  <ViewerButton testID="image-viewer-save" icon={savedSrc() === item().src ? CheckIcon : DownloadIcon} accessibilityLabel={savedSrc() === item().src ? "Saved image" : "Save image"} onPress={() => void handleSave()} />
                </If>
                <ViewerButton testID="image-viewer-close" icon={CloseIcon} accessibilityLabel="Close" onPress={props.onClose} />
              </View>

              <If when={hasMultiple() || caption() !== null}>
                <View
                  testID="image-viewer-footer"
                  style={{ pointerEvents: "box-none", position: "absolute", left: safeArea().left + 24, right: safeArea().right + 24, bottom: safeArea().bottom + (mobile() ? 16 : 18), flexDirection: "column", alignItems: "center", gap: 6, zIndex: 15 }}
                >
                  <If when={hasMultiple()}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: mobile() ? 10 : 0 }}>
                      <If when={mobile()}>
                        <ViewerButton testID="image-viewer-prev" icon={ChevronLeftIcon} accessibilityLabel="Previous image" arrow disabled={isFirst()} onPress={() => stepBy(-1)} />
                      </If>
                      <View style={{ paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: "rgba(24, 24, 27, 0.56)" }}>
                        <Text testID="image-viewer-count" style={{ fontSize: 12, lineHeight: 16, color: "rgba(244, 244, 245, 0.84)", fontVariant: ["tabular-nums"] }}>
                          {`${index() + 1} / ${count()}`}
                        </Text>
                      </View>
                      <If when={mobile()}>
                        <ViewerButton testID="image-viewer-next" icon={ChevronRightIcon} accessibilityLabel="Next image" arrow disabled={isLast()} onPress={() => stepBy(1)} />
                      </If>
                    </View>
                  </If>
                  <If when={caption()}>
                    {(text) => (
                      <Text testID="image-viewer-caption" class="truncate" style={{ maxWidth: mobile() ? "100%" : 560, fontSize: 12, lineHeight: 16, textAlign: "center", color: "rgba(244, 244, 245, 0.82)" }}>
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
