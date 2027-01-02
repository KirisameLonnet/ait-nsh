// Pane maximize / restore motion: zoomed pane scales 0.98 <-> 1 with opacity fade while others crossfade.

import type { AnimatedValue, CompositeAnimation, ViewStyle } from "nsh";
import { batch, cleanup, computed, createAnimatedValue, reduceMotion, signal, untracked, View } from "nsh";
import type { DockAreaRef } from "nsh/base";

import { animateFade, animateSpring, layoutSettleDuration } from "@/ui/motion";

export interface PaneZoomMotionController {
  readonly zoomedGroup: () => number | null;
  readonly groupStyle: () => ViewStyle;
  readonly backdropVisible: () => boolean;
  readonly backdropOpacity: AnimatedValue;
  setAreaRef(node: DockAreaRef | undefined): void;
  toggle(group: number): void;
  restoreImmediate(): void;
  syncExternalUnzoom(): void;
}

export function createPaneZoomMotion(): PaneZoomMotionController {
  let areaRef: DockAreaRef | undefined;
  const logicalZoomed = signal<number | null>(null);
  const dockZoomed = signal<number | null>(null);
  const backdropVisible = signal(false);
  const progress = createAnimatedValue(1);
  const opacity = createAnimatedValue(1);
  const backdropOpacity = createAnimatedValue(0);

  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let anims: (CompositeAnimation | null)[] = [];
  const stopAll = () => {
    if (timer != null) clearTimeout(timer);
    timer = null;
    for (const a of anims) a?.stop();
    anims = [];
  };
  cleanup(stopAll);

  const reset = () => {
    gen += 1;
    stopAll();
    progress.set(1);
    opacity.set(1);
    backdropOpacity.set(0);
    batch(() => {
      logicalZoomed.set(null);
      dockZoomed.set(null);
      backdropVisible.set(false);
    });
  };

  const toggle = (group: number) => {
    const entering = untracked(logicalZoomed) !== group;
    const currentDock = untracked(dockZoomed);
    const id = ++gen;
    stopAll();

    if (reduceMotion()) {
      batch(() => {
        logicalZoomed.set(entering ? group : null);
        dockZoomed.set(entering ? group : null);
        backdropVisible.set(false);
      });
      progress.set(1);
      backdropOpacity.set(0);
      areaRef?.toggleZoom(group);
      opacity.set(0.35);
      anims = [animateFade(opacity, 1, "quick", "enter")];
      return;
    }

    if (entering) {
      if (currentDock !== group) {
        batch(() => {
          logicalZoomed.set(group);
          dockZoomed.set(group);
          backdropVisible.set(true);
        });
        progress.set(0);
        opacity.set(0.85);
        backdropOpacity.set(0.55);
        areaRef?.toggleZoom(group);
      } else {
        logicalZoomed.set(group);
      }
      anims = [
        animateSpring(progress, 1, "enter"),
        animateFade(opacity, 1, "quick", "enter"),
        animateFade(backdropOpacity, 0, "quick", "exit"),
      ];
      timer = setTimeout(() => { if (gen === id) backdropVisible.set(false); }, layoutSettleDuration("enter", false));
      return;
    }

    batch(() => { logicalZoomed.set(null); backdropVisible.set(true); });
    anims = [
      animateSpring(progress, 0, "exit"),
      animateFade(opacity, 0.85, "standard", "exit"),
      animateFade(backdropOpacity, 0.55, "standard", "exit"),
    ];
    timer = setTimeout(() => {
      if (gen !== id) return;
      reset();
      areaRef?.toggleZoom(group);
    }, layoutSettleDuration("exit", false));
  };

  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] });
  const groupStyle = computed<ViewStyle>(() => {
    if (dockZoomed() == null) return { backgroundColor: "transparent" };
    if (reduceMotion()) return { backgroundColor: "transparent", opacity };
    return { backgroundColor: "transparent", opacity, transform: [{ scale }] };
  });

  return {
    zoomedGroup: logicalZoomed,
    groupStyle,
    backdropVisible,
    backdropOpacity,
    setAreaRef: (node) => { areaRef = node; },
    toggle,
    restoreImmediate: () => {
      const currentDock = untracked(dockZoomed);
      reset();
      if (currentDock != null) areaRef?.toggleZoom(currentDock);
    },
    syncExternalUnzoom: () => {
      if (untracked(dockZoomed) != null || untracked(logicalZoomed) != null) reset();
    },
  };
}

export function PaneZoomBackdrop(props: { readonly visible: boolean; readonly opacity: AnimatedValue }) {
  return (
    <If when={props.visible}>
      <View
        testID="pane-zoom-backdrop"
        class="bg-background"
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, opacity: props.opacity, pointerEvents: "none", zIndex: 0 }}
      />
    </If>
  );
}
