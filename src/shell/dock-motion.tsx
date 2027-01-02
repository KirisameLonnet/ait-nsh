// Right and bottom dock open/close motion without per-frame content re-wrap.

import type { AnimatedValue, CompositeAnimation, JSX, ViewRef, ViewStyle } from "nsh";
import { cleanup, computed, createAnimatedValue, effect, linkedSignal, reduceMotion, signal, untracked, View } from "nsh";
import type { DockAreaLayout } from "nsh/base";

import { DESKTOP_TOKENS } from "@/theme";
import { animateSpring, animateViewLayout, layoutSettleDuration } from "@/ui/motion";

export interface DockMotionController {
  readonly effectiveLayout: () => DockAreaLayout;
  readonly innerStyle: () => ViewStyle;
  readonly rightBottomGuard: () => number;
  readonly setInnerRef: (node: ViewRef | undefined) => void;
  readonly onClipLayout: (size: { readonly width: number; readonly height: number }) => void;
  readonly slideStyleFor: (region: "center" | "right" | "bottom") => ViewStyle | undefined;
}

function useEdgeDockTrack(opts: {
  readonly wantOpen: () => boolean;
  readonly rawSize: () => number;
  readonly hasRegion: () => boolean;
  readonly clipExtent: () => number;
  readonly minCenter: number;
  readonly getInnerRef: () => ViewRef | undefined;
}): { readonly closingExtent: () => number; readonly slide: AnimatedValue } {
  let init = false;
  let prevLinkedOpen = false;
  const closingExtent = linkedSignal(() => {
    const open = opts.wantOpen();
    if (!init) {
      init = true;
      prevLinkedOpen = open;
      return 0;
    }
    const wasOpen = prevLinkedOpen;
    prevLinkedOpen = open;
    if (open || !wasOpen || reduceMotion()) return 0;
    const raw = untracked(opts.rawSize);
    const has = untracked(opts.hasRegion);
    const clip = untracked(opts.clipExtent);
    const extent = clip > 0 ? Math.max(0, Math.min(raw, Math.max(0, clip - opts.minCenter))) : raw;
    return has && extent > 0 && clip > 0 ? extent : 0;
  });
  const slide = createAnimatedValue(0);
  let lastOpen = untracked(opts.wantOpen);
  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let anim: CompositeAnimation | null = null;
  const stop = () => {
    if (timer != null) clearTimeout(timer);
    timer = null;
    anim?.stop();
    anim = null;
  };
  cleanup(stop);

  effect(() => {
    const open = opts.wantOpen();
    if (open === lastOpen) return;
    lastOpen = open;
    const id = ++gen;
    const raw = untracked(opts.rawSize);
    const has = untracked(opts.hasRegion);
    untracked(() => {
      const wasClosing = timer != null;
      stop();
      if (reduceMotion()) {
        slide.set(0);
        return;
      }
      const clip = opts.clipExtent();
      const extent = clip > 0 ? Math.max(0, Math.min(raw, Math.max(0, clip - opts.minCenter))) : raw;
      if (open) {
        animateViewLayout(opts.getInnerRef(), "layout", "enter");
        if (!wasClosing) slide.set(extent);
        anim = animateSpring(slide, 0, "enter");
      } else {
        anim = animateSpring(slide, 0, "exit");
        if (has && extent > 0 && clip > 0) {
          animateViewLayout(opts.getInnerRef(), "layout", "exit");
          timer = setTimeout(() => { if (gen === id) closingExtent.set(0); }, layoutSettleDuration("exit", false));
        }
      }
    });
  });

  return { closingExtent, slide };
}

export function useDockMotion(layout: () => DockAreaLayout): DockMotionController {
  let innerRef: ViewRef | undefined;
  const clipW = signal(0);
  const clipH = signal(0);

  const right = useEdgeDockTrack({
    wantOpen: computed(() => layout().right != null && (layout().right!.open ?? true)),
    rawSize: () => layout().right?.size ?? 320,
    hasRegion: () => layout().right != null,
    clipExtent: clipW,
    minCenter: 200,
    getInnerRef: () => innerRef,
  });
  const bottom = useEdgeDockTrack({
    wantOpen: computed(() => layout().bottom != null && (layout().bottom!.open ?? true)),
    rawSize: () => layout().bottom?.size ?? 240,
    hasRegion: () => layout().bottom != null,
    clipExtent: clipH,
    minCenter: 120,
    getInnerRef: () => innerRef,
  });

  const effectiveLayout = computed<DockAreaLayout>(() => {
    const base = layout();
    const keepR = base.right != null && right.closingExtent() > 0;
    const keepB = base.bottom != null && bottom.closingExtent() > 0;
    if (!keepR && !keepB) return base;
    return {
      ...base,
      ...(keepR && base.right ? { right: { ...base.right, open: true } } : {}),
      ...(keepB && base.bottom ? { bottom: { ...base.bottom, open: true } } : {}),
    };
  });

  const innerStyle = computed<ViewStyle>(() => ({
    flexShrink: 0,
    width: right.closingExtent() > 0 && clipW() > 0 ? clipW() + right.closingExtent() : "100%",
    height: bottom.closingExtent() > 0 && clipH() > 0 ? clipH() + bottom.closingExtent() : "100%",
  }));

  const rightSlide: ViewStyle = { transform: [{ translateX: right.slide }] };
  const bottomSlide: ViewStyle = { transform: [{ translateY: bottom.slide }] };

  return {
    effectiveLayout,
    innerStyle,
    rightBottomGuard: bottom.closingExtent,
    setInnerRef: (node) => { innerRef = node; },
    onClipLayout: ({ width, height }) => {
      if (width > 0 && untracked(clipW) !== width) clipW.set(width);
      if (height > 0 && untracked(clipH) !== height) clipH.set(height);
    },
    slideStyleFor: (region) => (region === "right" ? rightSlide : region === "bottom" ? bottomSlide : undefined),
  };
}

export function RightEmptyDockMotion(props: { readonly open: boolean; readonly width: number; readonly children: JSX.Element }) {
  let boxRef: ViewRef | undefined;
  let init = false;
  const mounted = linkedSignal(() => {
    const isOpen = props.open;
    if (!init) {
      init = true;
      return isOpen;
    }
    return isOpen || !reduceMotion();
  });
  let lastOpen = untracked(() => props.open);
  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => { if (timer != null) clearTimeout(timer); });

  effect(() => {
    const isOpen = props.open;
    if (isOpen === lastOpen) return;
    lastOpen = isOpen;
    const id = ++gen;
    untracked(() => {
      if (timer != null) clearTimeout(timer);
      timer = null;
      if (reduceMotion()) return;
      animateViewLayout(boxRef, "layout", isOpen ? "enter" : "exit");
      if (!isOpen) timer = setTimeout(() => { if (gen === id) mounted.set(false); }, layoutSettleDuration("exit", false));
    });
  });

  return (
    <View
      ref={(node) => { boxRef = node; }}
      accessibilityElementsHidden={!props.open}
      class="min-h-0 shrink-0 flex-row overflow-hidden"
      style={{ width: props.open ? props.width + DESKTOP_TOKENS.windowPaneGap : 0, pointerEvents: props.open ? "auto" : "none" }}
    >
      <If when={mounted()}>{props.children}</If>
    </View>
  );
}
