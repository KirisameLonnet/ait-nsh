// Desktop sidebar slide, unified top-left nav, status bar quota sync, and title-bar inset motion.

import type { CompositeAnimation, JSX, ViewRef } from "nsh";
import { cleanup, createAnimatedValue, effect, linkedSignal, reduceMotion, untracked, View } from "nsh";
import { TitleBar } from "nsh/base";
import { titleBar } from "nsh/desktop";

import { animateFade, animateViewLayout, layoutSettleDuration } from "@/ui/motion";

/** Animates layout when `titleBar().height` changes (system fullscreen), where `TitleBar` skips its own animation. */
export function useTitleBarInsetMotion(rootRef: () => ViewRef | undefined): void {
  let prev = untracked(titleBar);
  effect(() => {
    const now = titleBar();
    const heightChanged = now.height !== prev.height;
    const direction = now.height < prev.height || now.left < prev.left ? "enter" : "exit";
    prev = now;
    if (heightChanged) untracked(() => animateViewLayout(rootRef(), "layout", direction));
  });
}

export interface DesktopSidebarSplitProps {
  readonly open: boolean;
  readonly width: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly onWidthChange: (width: number) => void;
  readonly sidebar: JSX.Element;
  readonly detail: JSX.Element;
}

function SidebarResizeHandle(props: {
  readonly width: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly onDragChange: (dragging: boolean) => void;
  readonly onWidthChange: (width: number) => void;
}) {
  let startX = 0;
  let startW = 0;
  cleanup(() => props.onDragChange(false));

  return (
    <View
      testID="desktop-sidebar-resize-handle"
      role="adjustable"
      accessibilityLabel="Resize sidebar"
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        props.onDragChange(true);
        startX = e.pageX;
        startW = props.width;
      }}
      onResponderMove={(e) => {
        props.onWidthChange(
          Math.max(props.minWidth, Math.min(props.maxWidth, Math.round(startW + e.pageX - startX))),
        );
      }}
      onResponderRelease={() => props.onDragChange(false)}
      onResponderTerminate={() => props.onDragChange(false)}
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: props.width - 4,
        width: 8,
        zIndex: 25,
        cursor: "col-resize",
        backgroundColor: "transparent",
      }}
    />
  );
}

/** Clipped sidebar slide (`W <-> 0`) with fixed inner width (no per-frame re-wrap) and 1:1 drag resize. */
export function DesktopSidebarSplit(props: DesktopSidebarSplitProps) {
  let boxRef: ViewRef | undefined;
  let isDragging = false;
  let settledInit = false;
  const settledClosed = linkedSignal(() => {
    const isOpen = props.open;
    if (!settledInit) {
      settledInit = true;
      return !isOpen;
    }
    return !isOpen && reduceMotion();
  });
  let lastOpen = untracked(() => props.open);
  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (timer != null) clearTimeout(timer);
    timer = null;
  };
  cleanup(clearTimer);

  effect(() => {
    const isOpen = props.open;
    if (isOpen === lastOpen) return;
    lastOpen = isOpen;
    const id = ++gen;
    if (!isOpen) isDragging = false;
    untracked(() => {
      clearTimer();
      if (!isDragging) animateViewLayout(boxRef, "layout", isOpen ? "enter" : "exit");
      if (!isOpen && !reduceMotion()) {
        timer = setTimeout(() => { if (gen === id) settledClosed.set(true); }, layoutSettleDuration("exit", false));
      }
    });
  });

  return (
    <View class="relative min-h-0 flex-1 flex-row" style={{ backgroundColor: "transparent" }}>
      <View
        ref={(node) => { boxRef = node; }}
        testID="desktop-sidebar-slot"
        accessibilityElementsHidden={!props.open}
        class="relative min-h-0 shrink-0 flex-row justify-end overflow-hidden"
        style={{
          width: props.open ? props.width : 0,
          backgroundColor: "transparent",
          pointerEvents: props.open ? "auto" : "none",
          ...(!props.open && settledClosed() ? { visibility: "hidden" } : {}),
        }}
      >
        <View testID="desktop-sidebar-inner" class="min-h-0 shrink-0" style={{ width: props.width, backgroundColor: "transparent" }}>
          {props.sidebar}
        </View>
      </View>

      <If when={props.open}>
        <SidebarResizeHandle
          width={props.width}
          minWidth={props.minWidth}
          maxWidth={props.maxWidth}
          onDragChange={(active) => { isDragging = active; }}
          onWidthChange={props.onWidthChange}
        />
      </If>

      <View testID="desktop-detail-slot" class="min-h-0 min-w-0 flex-1" style={{ backgroundColor: "transparent" }}>
        {props.detail}
      </View>
    </View>
  );
}

/** Single mounted top-left toggle + breadcrumb at exact resting `(chromeLeft + 12, h-11)` across open/closed. */
export function DesktopTopNav(props: {
  readonly sidebarShown: boolean;
  readonly sidebarWidth: number;
  readonly settingsOpen: boolean;
  readonly paddingRight: number;
  readonly maxWidth?: number;
  readonly leading: JSX.Element;
  readonly onClosedWidthMeasure?: (width: number) => void;
}) {
  let navRef: ViewRef | undefined;
  let lastKey = untracked(() => `${props.sidebarShown}:${props.settingsOpen}`);
  const expanded = () => props.sidebarShown || props.settingsOpen;

  effect(() => {
    const key = `${props.sidebarShown}:${props.settingsOpen}`;
    if (key === lastKey) return;
    lastKey = key;
    untracked(() => animateViewLayout(navRef, "layout", expanded() ? "enter" : "exit"));
  });

  return (
    <View
      ref={(node) => { navRef = node; }}
      testID="desktop-top-nav"
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        zIndex: 30,
        ...(expanded() ? { width: props.sidebarWidth, maxWidth: props.sidebarWidth } : props.maxWidth != null ? { maxWidth: props.maxWidth } : {}),
        backgroundColor: "transparent",
      }}
      onLayout={(e) => {
        if (!expanded()) {
          const w = Math.ceil(e.bounds.size.width);
          if (w > 0) props.onClosedWidthMeasure?.(w);
        }
      }}
    >
      <TitleBar class="h-11 flex-row items-center bg-transparent" style={{ height: 44, paddingLeft: 12, paddingRight: props.paddingRight, backgroundColor: "transparent" }}>
        <View
          class="min-w-0 shrink flex-row items-center"
          onLayout={(e) => {
            if (expanded()) {
              const contentW = Math.ceil(e.bounds.size.width);
              if (contentW > 0) props.onClosedWidthMeasure?.(titleBar().left + 12 + contentW + 8);
            }
          }}
        >
          {props.leading}
        </View>
      </TitleBar>
    </View>
  );
}

/** Reserves animated prefix room in the leftmost top-row tab bar while the sidebar is collapsed. */
export function TabBarPrefixSpacer(props: {
  readonly active: boolean;
  readonly width: number;
  readonly edgeGap: number;
  readonly isTop: boolean;
  readonly prefixRef?: (node: ViewRef) => void;
  readonly onLayoutWidth?: (width: number) => void;
}) {
  let spacerRef: ViewRef | undefined;
  let lastActive = untracked(() => props.active);
  effect(() => {
    const isActive = props.active;
    if (isActive === lastActive) return;
    lastActive = isActive;
    untracked(() => animateViewLayout(spacerRef, "layout", isActive ? "exit" : "enter"));
  });
  const reserved = () => (props.active ? props.width : 0);

  return (
    <View
      ref={(node) => { spacerRef = node; props.prefixRef?.(node); }}
      testID="desktop-tabbar-prefix-spacer"
      class={`relative ${props.isTop ? "h-11" : "h-10"} shrink-0 flex-row items-center`}
      style={{ paddingLeft: props.edgeGap, width: props.edgeGap + reserved() }}
      onLayout={(e) => props.onLayoutWidth?.(Math.ceil(e.bounds.size.width))}
    >
      <If when={reserved() > 0}>
        <TitleBar class="h-11 flex-1 bg-transparent" style={{ height: 44 }} />
      </If>
    </View>
  );
}

/** Syncs status bar quota meters with sidebar open/close without squishing text during collapse. */
export function StatusBarQuotaMotion(props: { readonly visible: boolean; readonly children?: JSX.Element }) {
  let wrapRef: ViewRef | undefined;
  const opacity = createAnimatedValue(untracked(() => (props.visible ? 1 : 0)));
  let lastVisible = untracked(() => props.visible);
  let running: CompositeAnimation | null = null;
  cleanup(() => running?.stop());

  effect(() => {
    const isVisible = props.visible;
    if (isVisible === lastVisible) return;
    lastVisible = isVisible;
    const dir = isVisible ? "enter" : "exit";
    untracked(() => {
      animateViewLayout(wrapRef, "layout", dir);
      running?.stop();
      running = animateFade(opacity, isVisible ? 1 : 0, "layout", dir);
    });
  });

  return (
    <View
      ref={(node) => { wrapRef = node; }}
      testID="statusbar-quota-motion"
      accessibilityElementsHidden={!props.visible}
      class="shrink-0 flex-row items-center overflow-hidden"
      style={{ opacity, ...(props.visible ? {} : { width: 0 }), pointerEvents: props.visible ? "auto" : "none" }}
    >
      <View class="shrink-0 flex-row items-center">{props.children}</View>
    </View>
  );
}
