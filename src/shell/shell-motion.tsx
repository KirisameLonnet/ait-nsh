// Group 1 desktop shell transitions:
// 1. Left sidebar slide + synchronized detail resize, unified top-left nav, and status bar quota sync.
// 2. Right and bottom dock smooth slide open/close without per-frame content re-wrap.
// 3. Pane maximize/restore FLIP growth from source bounds with sibling pane crossfade.
// 4. System window fullscreen/restore chrome adaptation (traffic lights, top height, radius, inset).
//
// All production motion runs natively on NSH's UI thread (`ViewRef.animateLayout`, `Animated.spring`,
// `Animated.timing`, CSS `transition-*`), never stepping JS signals per frame.

import type {
  AnimatedValue,
  Bounds,
  CompositeAnimation,
  JSX,
  ViewRef,
  ViewStyle,
} from "nsh";
import {
  batch,
  cleanup,
  computed,
  createAnimatedValue,
  effect,
  reduceMotion,
  signal,
  untracked,
  View,
} from "nsh";
import { TitleBar, type DockAreaLayout, type DockAreaRef } from "nsh/base";
import { currentWindow, titleBar, type TitleBarArea, type WindowMode } from "nsh/desktop";

import { DESKTOP_TOKENS, IS_APPLE_PLATFORM } from "@/theme";
import {
  animateFade,
  animateSpring,
  animateViewLayout,
  layoutSettleDuration,
  MOTION,
  sampleLayoutProgress,
  transitionStyle,
} from "@/ui/motion";

// ============================================================================
// Deterministic scrub hook (only active when explicitly driven by shot harness)
// ============================================================================

export interface MotionScrubState {
  /** Progress in [0, 1] for sidebar open state (0 = closed, 1 = open). */
  readonly sidebar?: number;
  /** Progress in [0, 1] for right dock open state (0 = closed, 1 = open). */
  readonly rightDock?: number;
  /** Progress in [0, 1] for bottom dock open state (0 = closed, 1 = open). */
  readonly bottomDock?: number;
  /** Progress in [0, 1] for pane zoom state (0 = source rect, 1 = maximized). */
  readonly paneZoom?: number;
  /** Progress in [0, 1] for window fullscreen state (0 = windowed, 1 = fullscreen). */
  readonly windowFullscreen?: number;
}

const motionScrubSig = signal<MotionScrubState | null>(null);

/** Sets deterministic progress overrides for multi-frame visual verification. Pass `null` to clear. */
export function setMotionScrub(scrub: MotionScrubState | null): void {
  motionScrubSig.set(scrub);
}

export function getMotionScrub(): MotionScrubState | null {
  return motionScrubSig();
}

// ============================================================================
// Live motion telemetry (read-only handles for virtual-clock motion tests)
// ============================================================================

export interface ShellMotionProbe {
  sidebarProgress: AnimatedValue | null;
  quotaOpacity: AnimatedValue | null;
  rightDockProgress: AnimatedValue | null;
  bottomDockProgress: AnimatedValue | null;
  paneZoomProgress: AnimatedValue | null;
  paneOtherOpacity: AnimatedValue | null;
  windowFullscreenProgress: AnimatedValue | null;
}

const activeProbe: ShellMotionProbe = {
  sidebarProgress: null,
  quotaOpacity: null,
  rightDockProgress: null,
  bottomDockProgress: null,
  paneZoomProgress: null,
  paneOtherOpacity: null,
  windowFullscreenProgress: null,
};

/** Returns live native `AnimatedValue` handles for deterministic virtual-clock tests. */
export function getShellMotionProbe(): Readonly<ShellMotionProbe> {
  return activeProbe;
}

// ============================================================================
// Item 4: Window Fullscreen / Restore Chrome Metrics
// ============================================================================

export interface WindowChromeMetrics {
  readonly isFullScreen: boolean;
  /** Top bar height in points (smoothly adapts between windowed 44pt and fullscreen 40pt). */
  readonly topBarHeight: number;
  /** Outer pane gap from window edge (8pt windowed, 4pt fullscreen). */
  readonly outerPaneGap: number;
  /** Floating pane corner radius (12pt windowed, 8pt fullscreen). */
  readonly paneRadius: number;
  /** Left inset reserved for macOS traffic lights (0 in fullscreen or non-macOS). */
  readonly trafficLightsLeft: number;
  /** Right inset reserved for Windows/Linux caption controls (0 in fullscreen). */
  readonly captionRight: number;
}

export const FULLSCREEN_PANE_GAP = 4;
export const FULLSCREEN_PANE_RADIUS = 8;
export const WINDOWED_TITLE_BAR_HEIGHT = 44;
export const FULLSCREEN_TITLE_BAR_HEIGHT = 40;

/**
 * Pure mapping from window mode and native title bar area to smooth desktop chrome metrics.
 * Windowed mode preserves existing `DESKTOP_TOKENS` values pixel-for-pixel.
 */
export function resolveWindowChromeMetrics(
  mode: WindowMode | undefined,
  area: TitleBarArea,
): WindowChromeMetrics {
  const isFullScreen = mode === "fullScreen";
  const topBarHeight = isFullScreen
    ? Math.max(FULLSCREEN_TITLE_BAR_HEIGHT, area.height)
    : Math.max(WINDOWED_TITLE_BAR_HEIGHT, area.height);
  return {
    isFullScreen,
    topBarHeight,
    outerPaneGap: isFullScreen ? FULLSCREEN_PANE_GAP : DESKTOP_TOKENS.windowPaneGap,
    paneRadius: isFullScreen ? FULLSCREEN_PANE_RADIUS : DESKTOP_TOKENS.windowPaneRadius,
    trafficLightsLeft: area.left,
    captionRight: area.right,
  };
}

/** Optional test override for window mode / title bar area (null in production). */
const windowChromeOverrideSig = signal<{
  readonly mode?: WindowMode;
  readonly titleBar?: TitleBarArea;
} | null>(null);

export function setWindowChromeOverride(
  override: { readonly mode?: WindowMode; readonly titleBar?: TitleBarArea } | null,
): void {
  windowChromeOverrideSig.set(override);
}

/**
 * Reactive desktop window chrome controller. Triggers scoped native layout animations when
 * entering/leaving system fullscreen or when the traffic lights/title bar insets change (filling
 * the gap where `nsh/base`'s `TitleBar` skips animation whenever `titleBar().height` changes).
 */
export function useWindowChromeMotion(rootRef: () => ViewRef | undefined) {
  const win = currentWindow();
  const mode = computed<WindowMode | undefined>(() => {
    const override = windowChromeOverrideSig();
    if (override?.mode !== undefined) return override.mode;
    return win.state()?.mode;
  });
  const area = computed<TitleBarArea>(() => {
    const override = windowChromeOverrideSig();
    if (override?.titleBar !== undefined) return override.titleBar;
    return titleBar();
  });
  const metrics = computed<WindowChromeMetrics>(() => {
    const base = resolveWindowChromeMetrics(mode(), area());
    const scrub = motionScrubSig()?.windowFullscreen;
    if (scrub === undefined) return base;
    const f = Math.max(0, Math.min(1, scrub));
    const windowedTop = Math.max(WINDOWED_TITLE_BAR_HEIGHT, area().height);
    const fullTop = FULLSCREEN_TITLE_BAR_HEIGHT;
    return {
      isFullScreen: f >= 0.5,
      topBarHeight: Math.round(windowedTop + (fullTop - windowedTop) * f),
      outerPaneGap: Math.round(
        DESKTOP_TOKENS.windowPaneGap + (FULLSCREEN_PANE_GAP - DESKTOP_TOKENS.windowPaneGap) * f,
      ),
      paneRadius: Math.round(
        DESKTOP_TOKENS.windowPaneRadius +
          (FULLSCREEN_PANE_RADIUS - DESKTOP_TOKENS.windowPaneRadius) * f,
      ),
      trafficLightsLeft: Math.round(area().left * (1 - f)),
      captionRight: Math.round(area().right * (1 - f)),
    };
  });
  const progress = createAnimatedValue(untracked(() => (metrics().isFullScreen ? 1 : 0)));
  activeProbe.windowFullscreenProgress = progress;
  cleanup(() => {
    if (activeProbe.windowFullscreenProgress === progress) {
      activeProbe.windowFullscreenProgress = null;
    }
  });

  let initialized = false;
  let lastKey = "";
  let runningAnim: CompositeAnimation | null = null;

  effect(() => {
    const current = metrics();
    const key = `${current.isFullScreen}:${current.topBarHeight}:${current.trafficLightsLeft}:${current.captionRight}`;
    if (!initialized) {
      initialized = true;
      lastKey = key;
      return;
    }
    if (key === lastKey) return;
    lastKey = key;
    const direction = current.isFullScreen ? "enter" : "exit";
    untracked(() => {
      animateViewLayout(rootRef(), "layout", direction);
      runningAnim?.stop();
      runningAnim = animateSpring(progress, current.isFullScreen ? 1 : 0, direction);
    });
  });

  cleanup(() => runningAnim?.stop());

  const paneCornerStyle = computed<ViewStyle>(() => ({
    borderRadius: metrics().paneRadius,
    ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
    ...transitionStyle("border-radius", "layout", metrics().isFullScreen ? "enter" : "exit"),
  }));

  return {
    metrics,
    progress,
    paneCornerStyle,
  };
}

// ============================================================================
// Item 1: Left Sidebar Slide + Unified Top-Left Nav + Status Bar Quota Sync
// ============================================================================

export interface DesktopSidebarSplitProps {
  readonly open: boolean;
  readonly width: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly onWidthChange: (width: number) => void;
  readonly sidebar: JSX.Element;
  readonly detail: JSX.Element;
}

/**
 * Desktop two-column split with native critically-damped sidebar slide:
 * - Outer sidebar box clips width (`W <-> 0`) with `justifyContent: "flex-end"` while inner sidebar
 *   keeps fixed `width: W`, so the sidebar slides smoothly off the left edge without re-wrapping
 *   sidebar rows or rebuilding native blur bands.
 * - Sibling detail column expands/contracts in lockstep via scoped `sidebarBox.animateLayout`.
 * - Dragging the splitter updates width 1:1 with zero animation.
 * - Never animates on initial mount; respects `reduceMotion()`.
 */
export function DesktopSidebarSplit(props: DesktopSidebarSplitProps) {
  let sidebarBoxRef: ViewRef | undefined;
  const dragging = signal(false);
  const settledClosed = signal(untracked(() => !props.open));
  let dragStartPageX = 0;
  let dragStartWidth = 0;

  const progress = createAnimatedValue(untracked(() => (props.open ? 1 : 0)));
  activeProbe.sidebarProgress = progress;
  cleanup(() => {
    if (activeProbe.sidebarProgress === progress) activeProbe.sidebarProgress = null;
  });

  let initialized = false;
  let lastOpen = untracked(() => props.open);
  let gen = 0;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let runningAnim: CompositeAnimation | null = null;

  const clearCloseTimer = () => {
    if (closeTimer != null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  effect(() => {
    const isOpen = props.open;
    if (!initialized) {
      initialized = true;
      lastOpen = isOpen;
      return;
    }
    if (isOpen === lastOpen) return;
    lastOpen = isOpen;
    const currentGen = ++gen;
    const direction = isOpen ? "enter" : "exit";
    untracked(() => {
      clearCloseTimer();
      if (isOpen) {
        settledClosed.set(false);
      }
      if (!dragging()) {
        animateViewLayout(sidebarBoxRef, "layout", direction);
      }
      runningAnim?.stop();
      runningAnim = animateSpring(progress, isOpen ? 1 : 0, direction);
      if (!isOpen) {
        if (reduceMotion()) {
          settledClosed.set(true);
        } else {
          closeTimer = setTimeout(() => {
            if (gen === currentGen) settledClosed.set(true);
          }, layoutSettleDuration("exit", false));
        }
      }
    });
  });

  cleanup(() => {
    clearCloseTimer();
    runningAnim?.stop();
  });

  const effectiveWidth = computed(() => {
    const scrub = motionScrubSig()?.sidebar;
    if (scrub !== undefined) {
      return Math.round(props.width * Math.max(0, Math.min(1, scrub)));
    }
    return props.open ? props.width : 0;
  });

  const interactive = () => {
    const scrub = motionScrubSig()?.sidebar;
    return scrub !== undefined ? scrub > 0.05 : props.open;
  };

  const hiddenAfterClose = () => {
    const scrub = motionScrubSig()?.sidebar;
    if (scrub !== undefined) return scrub <= 0.001;
    return !props.open && settledClosed();
  };

  return (
    <View class="relative min-h-0 flex-1 flex-row" style={{ backgroundColor: "transparent" }}>
      <View
        ref={(node) => {
          sidebarBoxRef = node;
        }}
        testID="desktop-sidebar-slot"
        accessibilityElementsHidden={!interactive()}
        class="relative min-h-0 shrink-0 flex-row justify-end overflow-hidden"
        style={{
          width: effectiveWidth(),
          backgroundColor: "transparent",
          pointerEvents: interactive() ? "auto" : "none",
          ...(hiddenAfterClose() ? { visibility: "hidden" } : {}),
        }}
      >
        <View
          testID="desktop-sidebar-inner"
          class="min-h-0 shrink-0"
          style={{
            width: props.width,
            backgroundColor: "transparent",
          }}
        >
          {props.sidebar}
        </View>
      </View>

      {/* Drag handle on the sidebar's right edge: 1:1 pointer tracking, zero animation during drag. */}
      <If when={props.open && motionScrubSig()?.sidebar === undefined}>
        <View
          testID="desktop-sidebar-resize-handle"
          role="adjustable"
          accessibilityLabel="Resize sidebar"
          onStartShouldSetResponder={() => true}
          onResponderGrant={(event) => {
            dragging.set(true);
            dragStartPageX = event.pageX;
            dragStartWidth = props.width;
          }}
          onResponderMove={(event) => {
            const dx = event.pageX - dragStartPageX;
            const next = Math.max(
              props.minWidth,
              Math.min(props.maxWidth, Math.round(dragStartWidth + dx)),
            );
            props.onWidthChange(next);
          }}
          onResponderRelease={() => dragging.set(false)}
          onResponderTerminate={() => dragging.set(false)}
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
      </If>

      <View
        testID="desktop-detail-slot"
        class="min-h-0 min-w-0 flex-1"
        style={{ backgroundColor: "transparent" }}
      >
        {props.detail}
      </View>
    </View>
  );
}

export interface DesktopTopNavProps {
  readonly sidebarShown: boolean;
  readonly sidebarWidth: number;
  readonly tabbed: boolean;
  readonly settingsOpen: boolean;
  readonly topBarHeight: number;
  readonly paneGap: number;
  readonly trafficLightsLeft: number;
  readonly closedMaxWidth: number;
  readonly leading: JSX.Element;
  readonly onClosedWidthMeasure?: (width: number) => void;
}

/**
 * Single mounted instance of the window's top-left controls (sidebar toggle + breadcrumb).
 * Stays mounted across sidebar open/close so there is zero flash, zero duplication, and smooth
 * native frame interpolation between sidebar header geometry and collapsed tab bar prefix geometry.
 */
export function DesktopTopNav(props: DesktopTopNavProps) {
  let navRef: ViewRef | undefined;
  let initialized = false;
  let lastKey = "";

  const openFrac = computed(() => {
    const scrub = motionScrubSig()?.sidebar;
    if (scrub !== undefined) return Math.max(0, Math.min(1, scrub));
    return props.sidebarShown || props.settingsOpen ? 1 : 0;
  });

  const targetLeft = computed(() => {
    if (!props.tabbed) return 0;
    const f = openFrac();
    return Math.round(props.paneGap * (1 - f));
  });

  const targetHeight = computed(() => {
    const openH = props.topBarHeight;
    const closedH = props.tabbed ? 40 : props.topBarHeight;
    const f = openFrac();
    return Math.round(closedH + (openH - closedH) * f);
  });

  const targetPaddingLeft = computed(() => {
    const f = openFrac();
    const closedPl = props.tabbed ? 8 : 12;
    return Math.round(closedPl + (12 - closedPl) * f);
  });

  const targetPaddingRight = computed(() => {
    const f = openFrac();
    const closedPr = props.tabbed ? 16 : 12;
    return Math.round(closedPr + (12 - closedPr) * f);
  });

  const targetMaxWidth = computed(() => {
    const openW = props.sidebarWidth;
    const closedW = props.tabbed ? props.closedMaxWidth : props.sidebarWidth;
    const f = openFrac();
    return Math.round(closedW + (openW - closedW) * f);
  });

  effect(() => {
    const key = `${props.sidebarShown}:${props.settingsOpen}:${props.tabbed}:${props.topBarHeight}:${props.paneGap}:${props.trafficLightsLeft}`;
    if (!initialized) {
      initialized = true;
      lastKey = key;
      return;
    }
    if (key === lastKey) return;
    lastKey = key;
    const direction = props.sidebarShown || props.settingsOpen ? "enter" : "exit";
    untracked(() => animateViewLayout(navRef, "layout", direction));
  });

  return (
    <View
      ref={(node) => {
        navRef = node;
      }}
      testID="desktop-top-nav"
      style={{
        position: "absolute",
        top: 0,
        left: targetLeft(),
        zIndex: 30,
        maxWidth: targetMaxWidth(),
        ...(props.sidebarShown || props.settingsOpen ? { width: targetMaxWidth() } : {}),
        backgroundColor: "transparent",
      }}
      onLayout={(event) => {
        if (!props.sidebarShown && !props.settingsOpen && props.tabbed) {
          const w = Math.ceil(event.bounds.size.width);
          if (w > 0) props.onClosedWidthMeasure?.(w);
        }
      }}
    >
      <TitleBar
        class="flex-row items-center bg-transparent"
        style={{
          height: targetHeight(),
          paddingLeft: targetPaddingLeft(),
          paddingRight: targetPaddingRight(),
          backgroundColor: "transparent",
        }}
      >
        <View
          class="min-w-0 shrink flex-row items-center"
          onLayout={(event) => {
            // Measure natural leading width even while sidebar is open so frame 0 of the very
            // first sidebar close reserves the exact prefix width with zero mid-flight jump.
            if (props.sidebarShown && !props.settingsOpen && props.tabbed) {
              const contentW = Math.ceil(event.bounds.size.width);
              if (contentW > 0) {
                const inset = Math.max(0, props.trafficLightsLeft - props.paneGap);
                const estimatedClosed = Math.min(props.closedMaxWidth, inset + 8 + contentW + 16);
                props.onClosedWidthMeasure?.(estimatedClosed);
              }
            }
          }}
        >
          {props.leading}
        </View>
      </TitleBar>
    </View>
  );
}

/**
 * Reserves matching horizontal room in the leftmost tab bar while the sidebar is collapsed so tabs
 * glide smoothly past the unified `DesktopTopNav` without overlapping it.
 */
export function TabBarPrefixSpacer(props: {
  readonly active: boolean;
  readonly width: number;
  readonly edgeGap: number;
}) {
  let spacerRef: ViewRef | undefined;
  let initialized = false;
  let lastActive = untracked(() => props.active);

  effect(() => {
    const isActive = props.active;
    if (!initialized) {
      initialized = true;
      lastActive = isActive;
      return;
    }
    if (isActive === lastActive) return;
    lastActive = isActive;
    untracked(() => animateViewLayout(spacerRef, "layout", isActive ? "exit" : "enter"));
  });

  const reservedWidth = computed(() => {
    const scrub = motionScrubSig()?.sidebar;
    if (scrub !== undefined) {
      // Closed = 1 - sidebarFrac
      return Math.round(props.width * (1 - Math.max(0, Math.min(1, scrub))));
    }
    return props.active ? props.width : 0;
  });

  return (
    <View
      ref={(node) => {
        spacerRef = node;
      }}
      testID="desktop-tabbar-prefix-spacer"
      class="relative h-10 shrink-0 flex-row items-center"
      style={{
        paddingLeft: props.edgeGap,
        width: props.edgeGap + reservedWidth(),
      }}
    >
      <If when={reservedWidth() > 0}>
        <TitleBar class="h-10 flex-1 bg-transparent" />
      </If>
    </View>
  );
}

/**
 * Animates the status bar's quota meters in lockstep with sidebar collapse/expand:
 * expands & fades in on `layout` spring when the sidebar closes, collapses & fades out when open.
 */
export function StatusBarQuotaMotion(props: {
  readonly visible: boolean;
  readonly children?: JSX.Element;
}) {
  let wrapRef: ViewRef | undefined;
  const naturalWidth = signal(0);
  const opacity = createAnimatedValue(untracked(() => (props.visible ? 1 : 0)));
  activeProbe.quotaOpacity = opacity;
  cleanup(() => {
    if (activeProbe.quotaOpacity === opacity) activeProbe.quotaOpacity = null;
  });

  let initialized = false;
  let lastVisible = untracked(() => props.visible);
  let runningAnim: CompositeAnimation | null = null;

  effect(() => {
    const isVisible = props.visible;
    if (!initialized) {
      initialized = true;
      lastVisible = isVisible;
      return;
    }
    if (isVisible === lastVisible) return;
    lastVisible = isVisible;
    const direction = isVisible ? "enter" : "exit";
    untracked(() => {
      animateViewLayout(wrapRef, "layout", direction);
      runningAnim?.stop();
      runningAnim = animateFade(opacity, isVisible ? 1 : 0, "layout", direction);
    });
  });

  effect(() => {
    const scrub = motionScrubSig()?.sidebar;
    if (scrub === undefined) return;
    const quotaFrac = 1 - Math.max(0, Math.min(1, scrub));
    opacity.set(quotaFrac);
  });

  cleanup(() => runningAnim?.stop());

  const scrubFrac = computed(() => {
    const scrub = motionScrubSig()?.sidebar;
    if (scrub === undefined) return null;
    return 1 - Math.max(0, Math.min(1, scrub));
  });

  const shown = computed(() => {
    const frac = scrubFrac();
    return frac !== null ? frac > 0.01 : props.visible;
  });

  const widthStyle = computed<ViewStyle>(() => {
    const frac = scrubFrac();
    if (frac !== null) {
      const nat = naturalWidth();
      if (nat > 0) return { width: Math.round(nat * frac) };
      return frac > 0.01 ? {} : { width: 0 };
    }
    return props.visible ? {} : { width: 0 };
  });

  return (
    <View
      ref={(node) => {
        wrapRef = node;
      }}
      testID="statusbar-quota-motion"
      accessibilityElementsHidden={!shown()}
      class="shrink-0 flex-row items-center overflow-hidden"
      style={{
        opacity,
        ...widthStyle(),
        pointerEvents: shown() ? "auto" : "none",
      }}
    >
      <View
        class="shrink-0 flex-row items-center"
        onLayout={(event) => {
          const w = Math.ceil(event.bounds.size.width);
          if (w > 0 && untracked(naturalWidth) !== w) naturalWidth.set(w);
        }}
      >
        {props.children}
      </View>
    </View>
  );
}

// ============================================================================
// Item 2: Right & Bottom Dock Open/Close Motion
// ============================================================================

export interface DockMotionContext {
  /** Layout passed to `DockArea` (keeps a closing dock open until it slides off-screen). */
  readonly effectiveLayout: () => DockAreaLayout;
  /** Bottom margin to keep right-dock panels stationary while the bottom dock slides out. */
  readonly rightPanelBottomGuard: () => number;
  /** Native animated transform for newly opening right-dock panels (`translateX: +W -> 0`). */
  readonly rightEnterSlideX: AnimatedValue;
  /** Native animated transform for newly opening bottom-dock panels (`translateY: +H -> 0`). */
  readonly bottomEnterSlideY: AnimatedValue;
}

export interface DockMotionFrameProps {
  readonly layout: DockAreaLayout;
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly onContainerMeasure?: (size: { readonly width: number; readonly height: number }) => void;
  readonly children: (ctx: DockMotionContext) => JSX.Element;
}

/**
 * Wraps `DockArea` in an `overflow: hidden` frame to animate right and bottom dock open/close on
 * the native `layout` critically-damped spring without re-wrapping dock content per frame:
 * - Opening: `DockArea` shrinks center via scoped `animateLayout(enter)` while the opening dock
 *   slides in from the edge on the same spring (`translateX` / `translateY`).
 * - Closing: keeps the dock mounted/open inside `DockArea` while `DockArea` expands past the
 *   clipped edge (`D -> D + W` / `H -> H + BH`) on `animateLayout(exit)`. Live dock content slides
 *   off-screen at fixed width/height while center grows to fill; once settled, commits `open: false`
 *   and restores `DockArea` size to `D`/`H` in one batch (0px jump).
 * - Reversing mid-close cancels the settle timer and springs smoothly back from the current frame.
 */
export function DockMotionFrame(props: DockMotionFrameProps) {
  let innerRef: ViewRef | undefined;
  const measuredW = signal(0);
  const measuredH = signal(0);
  const closingRightWidth = signal(0);
  const closingBottomHeight = signal(0);
  const rightEnterSlideX = createAnimatedValue(0);
  const bottomEnterSlideY = createAnimatedValue(0);

  const wantRightOpen = computed(
    () => props.layout.right != null && (props.layout.right.open ?? true),
  );
  const wantBottomOpen = computed(
    () => props.layout.bottom != null && (props.layout.bottom.open ?? true),
  );
  const rightSize = computed(() => props.layout.right?.size ?? 320);
  const bottomSize = computed(() => props.layout.bottom?.size ?? 240);

  const rightProgress = createAnimatedValue(untracked(() => (wantRightOpen() ? 1 : 0)));
  const bottomProgress = createAnimatedValue(untracked(() => (wantBottomOpen() ? 1 : 0)));
  activeProbe.rightDockProgress = rightProgress;
  activeProbe.bottomDockProgress = bottomProgress;
  cleanup(() => {
    if (activeProbe.rightDockProgress === rightProgress) activeProbe.rightDockProgress = null;
    if (activeProbe.bottomDockProgress === bottomProgress) activeProbe.bottomDockProgress = null;
  });

  let rightInit = false;
  let lastRightOpen = untracked(wantRightOpen);
  let rightGen = 0;
  let rightTimer: ReturnType<typeof setTimeout> | null = null;
  let rightSlideAnim: CompositeAnimation | null = null;
  let rightProgAnim: CompositeAnimation | null = null;

  let bottomInit = false;
  let lastBottomOpen = untracked(wantBottomOpen);
  let bottomGen = 0;
  let bottomTimer: ReturnType<typeof setTimeout> | null = null;
  let bottomSlideAnim: CompositeAnimation | null = null;
  let bottomProgAnim: CompositeAnimation | null = null;

  const clearRightTimer = () => {
    if (rightTimer != null) {
      clearTimeout(rightTimer);
      rightTimer = null;
    }
  };
  const clearBottomTimer = () => {
    if (bottomTimer != null) {
      clearTimeout(bottomTimer);
      bottomTimer = null;
    }
  };

  cleanup(() => {
    clearRightTimer();
    clearBottomTimer();
    rightSlideAnim?.stop();
    rightProgAnim?.stop();
    bottomSlideAnim?.stop();
    bottomProgAnim?.stop();
  });

  const baseW = () => (measuredW() > 0 ? measuredW() : props.containerWidth);
  const baseH = () => (measuredH() > 0 ? measuredH() : props.containerHeight);
  const clampedRightCloseWidth = (rawW: number) => {
    const bw = baseW();
    return bw > 0 ? Math.max(0, Math.min(rawW, Math.max(0, bw - 200))) : rawW;
  };
  const clampedBottomCloseHeight = (rawH: number) => {
    const bh = baseH();
    return bh > 0 ? Math.max(0, Math.min(rawH, Math.max(0, bh - 120))) : rawH;
  };

  effect(() => {
    const open = wantRightOpen();
    if (!rightInit) {
      rightInit = true;
      lastRightOpen = open;
      return;
    }
    if (open === lastRightOpen) return;
    lastRightOpen = open;
    const gen = ++rightGen;
    const w = untracked(() => clampedRightCloseWidth(rightSize()));
    const hasRegion = untracked(() => props.layout.right != null);
    untracked(() => {
      clearRightTimer();
      rightSlideAnim?.stop();
      rightProgAnim?.stop();
      if (reduceMotion()) {
        closingRightWidth.set(0);
        rightEnterSlideX.set(0);
        rightProgress.set(open ? 1 : 0);
        return;
      }
      if (open) {
        const wasClosing = closingRightWidth() > 0;
        animateViewLayout(innerRef, "layout", "enter");
        closingRightWidth.set(0);
        if (!wasClosing) {
          rightEnterSlideX.set(w);
          rightSlideAnim = animateSpring(rightEnterSlideX, 0, "enter");
        } else {
          rightSlideAnim = animateSpring(rightEnterSlideX, 0, "enter");
        }
        rightProgAnim = animateSpring(rightProgress, 1, "enter");
      } else {
        // Animate any residual opening translateX -> 0 on the same exit spring as innerRef's
        // expansion (0 -> w), so total offset s + (w - s) * p(t) moves monotonically with zero snap.
        rightSlideAnim = animateSpring(rightEnterSlideX, 0, "exit");
        if (hasRegion && w > 0 && baseW() > 0) {
          animateViewLayout(innerRef, "layout", "exit");
          closingRightWidth.set(w);
          rightTimer = setTimeout(() => {
            if (rightGen === gen) {
              closingRightWidth.set(0);
            }
          }, layoutSettleDuration("exit", false));
        }
        rightProgAnim = animateSpring(rightProgress, 0, "exit");
      }
    });
  });

  effect(() => {
    const open = wantBottomOpen();
    if (!bottomInit) {
      bottomInit = true;
      lastBottomOpen = open;
      return;
    }
    if (open === lastBottomOpen) return;
    lastBottomOpen = open;
    const gen = ++bottomGen;
    const h = untracked(() => clampedBottomCloseHeight(bottomSize()));
    const hasRegion = untracked(() => props.layout.bottom != null);
    untracked(() => {
      clearBottomTimer();
      bottomSlideAnim?.stop();
      bottomProgAnim?.stop();
      if (reduceMotion()) {
        closingBottomHeight.set(0);
        bottomEnterSlideY.set(0);
        bottomProgress.set(open ? 1 : 0);
        return;
      }
      if (open) {
        const wasClosing = closingBottomHeight() > 0;
        animateViewLayout(innerRef, "layout", "enter");
        closingBottomHeight.set(0);
        if (!wasClosing) {
          bottomEnterSlideY.set(h);
          bottomSlideAnim = animateSpring(bottomEnterSlideY, 0, "enter");
        } else {
          bottomSlideAnim = animateSpring(bottomEnterSlideY, 0, "enter");
        }
        bottomProgAnim = animateSpring(bottomProgress, 1, "enter");
      } else {
        bottomSlideAnim = animateSpring(bottomEnterSlideY, 0, "exit");
        if (hasRegion && h > 0 && baseH() > 0) {
          animateViewLayout(innerRef, "layout", "exit");
          closingBottomHeight.set(h);
          bottomTimer = setTimeout(() => {
            if (bottomGen === gen) {
              closingBottomHeight.set(0);
            }
          }, layoutSettleDuration("exit", false));
        }
        bottomProgAnim = animateSpring(bottomProgress, 0, "exit");
      }
    });
  });

  const extraW = computed(() => {
    const scrub = motionScrubSig()?.rightDock;
    if (scrub !== undefined && props.layout.right != null) {
      return Math.round(clampedRightCloseWidth(rightSize()) * (1 - Math.max(0, Math.min(1, scrub))));
    }
    return closingRightWidth();
  });

  const extraH = computed(() => {
    const scrub = motionScrubSig()?.bottomDock;
    if (scrub !== undefined && props.layout.bottom != null) {
      return Math.round(clampedBottomCloseHeight(bottomSize()) * (1 - Math.max(0, Math.min(1, scrub))));
    }
    return closingBottomHeight();
  });

  const effectiveLayout = computed<DockAreaLayout>(() => {
    const base = props.layout;
    const scrubRight = motionScrubSig()?.rightDock;
    const scrubBottom = motionScrubSig()?.bottomDock;
    const keepRight =
      base.right != null &&
      (closingRightWidth() > 0 || (scrubRight !== undefined && scrubRight > 0));
    const keepBottom =
      base.bottom != null &&
      (closingBottomHeight() > 0 || (scrubBottom !== undefined && scrubBottom > 0));
    if (!keepRight && !keepBottom) return base;
    return {
      ...base,
      ...(keepRight && base.right ? { right: { ...base.right, open: true } } : {}),
      ...(keepBottom && base.bottom ? { bottom: { ...base.bottom, open: true } } : {}),
    };
  });

  const innerStyle = computed<ViewStyle>(() => {
    const ew = extraW();
    const eh = extraH();
    return {
      flexShrink: 0,
      width: ew > 0 && baseW() > 0 ? baseW() + ew : "100%",
      height: eh > 0 && baseH() > 0 ? baseH() + eh : "100%",
    };
  });

  return (
    <View
      testID="desktop-dock-motion-clip"
      class="min-h-0 min-w-0 flex-1 overflow-hidden"
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        const h = Math.round(event.bounds.size.height);
        if (w > 0 && w !== untracked(measuredW)) measuredW.set(w);
        if (h > 0 && h !== untracked(measuredH)) measuredH.set(h);
        if (w > 0 || h > 0) props.onContainerMeasure?.({ width: w, height: h });
      }}
    >
      <View
        ref={(node) => {
          innerRef = node;
        }}
        testID="desktop-dock-motion-inner"
        class="min-h-0 min-w-0 flex-row"
        style={innerStyle()}
      >
        {props.children({
          effectiveLayout,
          rightPanelBottomGuard: extraH,
          rightEnterSlideX,
          bottomEnterSlideY,
        })}
      </View>
    </View>
  );
}

/**
 * Animated slide container for the empty right dock launcher (`RightEmptyDock`) matching the same
 * critically-damped `layout` spring as the sidebar and regular docks.
 */
export function RightEmptyDockMotion(props: {
  readonly open: boolean;
  readonly width: number;
  readonly paneGap?: number;
  readonly children: JSX.Element;
}) {
  let boxRef: ViewRef | undefined;
  const mounted = signal(untracked(() => props.open));
  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let initialized = false;
  let lastOpen = untracked(() => props.open);

  cleanup(() => {
    if (timer != null) clearTimeout(timer);
  });

  effect(() => {
    const isOpen = props.open;
    if (!initialized) {
      initialized = true;
      lastOpen = isOpen;
      return;
    }
    if (isOpen === lastOpen) return;
    lastOpen = isOpen;
    const currentGen = ++gen;
    untracked(() => {
      if (timer != null) {
        clearTimeout(timer);
        timer = null;
      }
      if (reduceMotion()) {
        mounted.set(isOpen);
        return;
      }
      animateViewLayout(boxRef, "layout", isOpen ? "enter" : "exit");
      if (isOpen) {
        mounted.set(true);
      } else {
        timer = setTimeout(() => {
          if (gen === currentGen) mounted.set(false);
        }, layoutSettleDuration("exit", false));
      }
    });
  });

  return (
    <View
      ref={(node) => {
        boxRef = node;
      }}
      accessibilityElementsHidden={!props.open}
      class="min-h-0 shrink-0 flex-row overflow-hidden"
      style={{
        width: props.open ? props.width + (props.paneGap ?? DESKTOP_TOKENS.windowPaneGap) : 0,
        pointerEvents: props.open ? "auto" : "none",
      }}
    >
      <If when={mounted()}>{props.children}</If>
    </View>
  );
}

// ============================================================================
// Item 3: Pane Maximize / Restore FLIP Motion
// ============================================================================

export interface PaneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PaneZoomBackdropItem {
  readonly id: string;
  readonly rect: PaneRect;
}

export interface PaneZoomMotionController {
  /** Logical maximized group id (flips immediately on click, even while exit animation settles). */
  readonly zoomedGroup: () => number | null;
  /** Group currently held zoomed in `DockArea` (stays set during restore shrink-back). */
  readonly dockZoomedGroup: () => number | null;
  /** Register a panel view ref so its live rect can be sampled synchronously before zoom. */
  registerPanelRef(panelId: string, node: ViewRef | undefined): void;
  /** Record which numeric DockArea group currently owns `panelId`. */
  notePanelGroup(panelId: string, groupId: number): void;
  /** Record a panel's relative frame on layout (fallback when async measure hasn't run yet). */
  notePanelLayout(panelId: string, groupId: number | null, bounds: Bounds, edgeGap?: number): void;
  /** Record the `DockArea` host ref and size. */
  setAreaRef(node: DockAreaRef | undefined): void;
  setAreaSize(size: { readonly width: number; readonly height: number }): void;
  /** Toggle maximize/restore for `group` (with smooth native FLIP + sibling fade). */
  toggle(group: number, activePanelId?: string): void;
  /** Immediate synchronous restore (used before splitting a maximized pane). */
  restoreImmediate(): void;
  /** Syncs controller state when `DockArea` externally exits zoom (e.g. closing the zoomed pane). */
  syncExternalUnzoom(): void;
  /** Native animated `groupStyle` for `DockArea` (identity transform when not zooming). */
  readonly groupStyle: () => ViewStyle;
  /** Sibling pane backdrop rectangles fading out/in behind the growing/shrinking zoomed pane. */
  readonly backdropItems: () => readonly PaneZoomBackdropItem[];
  /** Opacity animated value for the sibling backdrop layer. */
  readonly otherOpacity: AnimatedValue;
  /** Native progress animated value (0 = source rect, 1 = full workspace). */
  readonly progress: AnimatedValue;
}

const TAB_BAR_HEIGHT = 40;

/**
 * Pure FLIP transform math mapping a full-workspace pane `(0, 0, areaW, areaH)` back to its
 * source rect `(sx, sy, sw, sh)` around `transformOrigin: "top left"`.
 */
export function computePaneZoomFlip(
  source: PaneRect,
  area: { readonly width: number; readonly height: number },
): {
  readonly fromX: number;
  readonly fromY: number;
  readonly fromScaleX: number;
  readonly fromScaleY: number;
} {
  if (area.width <= 0 || area.height <= 0 || source.width <= 0 || source.height <= 0) {
    return { fromX: 0, fromY: 0, fromScaleX: 1, fromScaleY: 1 };
  }
  return {
    fromX: source.x,
    fromY: source.y,
    fromScaleX: Math.max(0.05, Math.min(1, source.width / area.width)),
    fromScaleY: Math.max(0.05, Math.min(1, source.height / area.height)),
  };
}

/**
 * Creates a native UI-thread FLIP maximize/restore controller for a desktop `DockWorkspace`.
 * - Maximizing: grows the zoomed group (tab bar + panel together) from its own rect to full
 *   workspace on `layoutSpring("enter")`, while other panes fade out cleanly behind it.
 * - Restoring: shrinks the zoomed group back to its exact origin on `layoutSpring("exit")` while
 *   other panes fade in, then commits `area.toggleZoom` at 0px delta (never remounting panels).
 * - Mid-flight reversal continues seamlessly from the current position and velocity.
 * - Under `reduceMotion()`, skips scale/translate and fades opacity over `MOTION.reduced.duration`.
 */
export function createPaneZoomMotion(): PaneZoomMotionController {
  let areaRef: DockAreaRef | undefined;
  const panelRefs = new Map<string, ViewRef>();
  const cachedRects = new Map<string, PaneRect>();
  const panelEdgeGaps = new Map<string, number>();
  const panelToGroup = new Map<string, number>();
  let areaSize = { width: 0, height: 0 };

  const logicalZoomed = signal<number | null>(null);
  const dockZoomed = signal<number | null>(null);
  const activeSource = signal<PaneRect | null>(null);
  const backdropRects = signal<readonly PaneZoomBackdropItem[]>([]);

  const progress = createAnimatedValue(1);
  const otherOpacity = createAnimatedValue(0);
  const reducedOpacity = createAnimatedValue(1);

  activeProbe.paneZoomProgress = progress;
  activeProbe.paneOtherOpacity = otherOpacity;
  cleanup(() => {
    if (activeProbe.paneZoomProgress === progress) activeProbe.paneZoomProgress = null;
    if (activeProbe.paneOtherOpacity === otherOpacity) activeProbe.paneOtherOpacity = null;
  });

  let gen = 0;
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let zoomAnim: CompositeAnimation | null = null;
  let otherAnim: CompositeAnimation | null = null;
  let reducedAnim: CompositeAnimation | null = null;

  const clearTimer = () => {
    if (settleTimer != null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };
  const stopAnims = () => {
    zoomAnim?.stop();
    otherAnim?.stop();
    reducedAnim?.stop();
    zoomAnim = null;
    otherAnim = null;
    reducedAnim = null;
  };
  cleanup(() => {
    clearTimer();
    stopAnims();
  });

  const refreshMeasuredRects = () => {
    const hostNode = areaRef?.node;
    if (!hostNode) return;
    void hostNode.measure().then((areaMeasure) => {
      if (!areaMeasure) return;
      areaSize = {
        width: Math.round(areaMeasure.bounds.size.width),
        height: Math.round(areaMeasure.bounds.size.height),
      };
      for (const [panelId, ref] of panelRefs) {
        void ref.measure().then((m) => {
          if (!m) return;
          const gap = panelEdgeGaps.get(panelId) ?? 0;
          const relX = Math.max(0, m.pagePosition.x - areaMeasure.pagePosition.x - gap);
          const relY = Math.max(0, m.pagePosition.y - areaMeasure.pagePosition.y - TAB_BAR_HEIGHT);
          cachedRects.set(panelId, {
            x: relX,
            y: relY,
            width: m.bounds.size.width + gap,
            height: m.bounds.size.height + TAB_BAR_HEIGHT,
          });
        });
      }
    });
  };

  const resolveSourceRect = (group: number, activePanelId?: string): PaneRect | null => {
    if (activePanelId && cachedRects.has(activePanelId)) {
      return cachedRects.get(activePanelId)!;
    }
    for (const [panelId, g] of panelToGroup) {
      if (g === group && cachedRects.has(panelId)) {
        return cachedRects.get(panelId)!;
      }
    }
    return null;
  };

  const collectOtherRects = (group: number): PaneZoomBackdropItem[] => {
    const out: PaneZoomBackdropItem[] = [];
    const seenGroups = new Set<number>([group]);
    for (const [panelId, g] of panelToGroup) {
      if (seenGroups.has(g)) continue;
      const rect = cachedRects.get(panelId);
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      seenGroups.add(g);
      out.push({ id: panelId, rect });
    }
    return out;
  };

  const restoreImmediate = () => {
    const currentDock = untracked(dockZoomed);
    gen += 1;
    clearTimer();
    stopAnims();
    progress.set(1);
    otherOpacity.set(0);
    reducedOpacity.set(1);
    batch(() => {
      logicalZoomed.set(null);
      dockZoomed.set(null);
      activeSource.set(null);
      backdropRects.set([]);
    });
    if (currentDock != null) {
      areaRef?.toggleZoom(currentDock);
    }
  };

  const syncExternalUnzoom = () => {
    if (untracked(dockZoomed) == null && untracked(logicalZoomed) == null) return;
    gen += 1;
    clearTimer();
    stopAnims();
    progress.set(1);
    otherOpacity.set(0);
    reducedOpacity.set(1);
    batch(() => {
      logicalZoomed.set(null);
      dockZoomed.set(null);
      activeSource.set(null);
      backdropRects.set([]);
    });
  };

  const toggle = (group: number, activePanelId?: string) => {
    const currentLogical = untracked(logicalZoomed);
    const currentDock = untracked(dockZoomed);
    const entering = currentLogical !== group;
    const currentGen = ++gen;
    clearTimer();
    stopAnims();

    if (reduceMotion()) {
      batch(() => {
        logicalZoomed.set(entering ? group : null);
        dockZoomed.set(entering ? group : null);
        activeSource.set(null);
        backdropRects.set([]);
      });
      progress.set(1);
      otherOpacity.set(0);
      areaRef?.toggleZoom(group);
      reducedOpacity.set(0.2);
      reducedAnim = animateFade(reducedOpacity, 1, "quick", "enter");
      return;
    }

    if (entering) {
      const reversingMidRestore = currentDock === group;
      if (!reversingMidRestore) {
        const source = resolveSourceRect(group, activePanelId);
        const others = collectOtherRects(group);
        batch(() => {
          activeSource.set(source);
          backdropRects.set(others);
          logicalZoomed.set(group);
          dockZoomed.set(group);
        });
        progress.set(0);
        otherOpacity.set(others.length > 0 ? 1 : 0);
        areaRef?.toggleZoom(group);
      } else {
        // Reversing mid-restore: stay zoomed and spring back to full workspace from current value.
        logicalZoomed.set(group);
      }
      zoomAnim = animateSpring(progress, 1, "enter");
      otherAnim = animateFade(otherOpacity, 0, "quick", "exit");
      settleTimer = setTimeout(() => {
        if (gen === currentGen && untracked(motionScrubSig)?.paneZoom === undefined) {
          backdropRects.set([]);
        }
      }, layoutSettleDuration("enter", false));
      return;
    }

    // Restoring: shrink back to exact source rect while other panes fade in behind, then un-zoom.
    const source = untracked(activeSource) ?? resolveSourceRect(group, activePanelId);
    const others = collectOtherRects(group);
    batch(() => {
      logicalZoomed.set(null);
      if (source) activeSource.set(source);
      backdropRects.set(others);
    });
    zoomAnim = animateSpring(progress, 0, "exit");
    otherAnim = animateFade(otherOpacity, others.length > 0 ? 1 : 0, "standard", "exit");
    settleTimer = setTimeout(() => {
      if (gen !== currentGen) return;
      batch(() => {
        dockZoomed.set(null);
        activeSource.set(null);
        backdropRects.set([]);
      });
      progress.set(1);
      otherOpacity.set(0);
      areaRef?.toggleZoom(group);
    }, layoutSettleDuration("exit", false));
  };

  // Apply deterministic scrub if active (visual verification harness only).
  effect(() => {
    const scrub = motionScrubSig()?.paneZoom;
    if (scrub === undefined) return;
    const clamped = Math.max(0, Math.min(1, scrub));
    progress.set(clamped);
    otherOpacity.set(1 - clamped);
  });

  const groupStyle = computed<ViewStyle>(() => {
    if (dockZoomed() == null) {
      return { backgroundColor: "transparent" };
    }
    const source = activeSource();
    if (!source || reduceMotion()) {
      return {
        backgroundColor: "transparent",
        opacity: reducedOpacity,
      };
    }
    const flip = computePaneZoomFlip(source, areaSize);
    const translateX = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [flip.fromX, 0],
    });
    const translateY = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [flip.fromY, 0],
    });
    const scaleX = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [flip.fromScaleX, 1],
    });
    const scaleY = progress.interpolate({
      inputRange: [0, 1],
      outputRange: [flip.fromScaleY, 1],
    });
    return {
      backgroundColor: "transparent",
      transformOrigin: "top left",
      transform: [{ translateX }, { translateY }, { scaleX }, { scaleY }],
    };
  });

  return {
    zoomedGroup: logicalZoomed,
    dockZoomedGroup: dockZoomed,
    registerPanelRef(panelId, node) {
      if (node) {
        panelRefs.set(panelId, node);
      } else {
        panelRefs.delete(panelId);
      }
    },
    notePanelGroup(panelId, groupId) {
      panelToGroup.set(panelId, groupId);
    },
    notePanelLayout(panelId, groupId, bounds, edgeGap = 0) {
      if (groupId != null) panelToGroup.set(panelId, groupId);
      panelEdgeGaps.set(panelId, edgeGap);
      if (untracked(dockZoomed) == null) {
        if (!cachedRects.has(panelId) && bounds.size.width > 0 && bounds.size.height > 0) {
          cachedRects.set(panelId, {
            x: Math.max(0, bounds.origin.x - edgeGap),
            y: Math.max(0, bounds.origin.y - TAB_BAR_HEIGHT),
            width: bounds.size.width + edgeGap,
            height: bounds.size.height + TAB_BAR_HEIGHT,
          });
        }
        refreshMeasuredRects();
      }
    },
    setAreaRef(node) {
      areaRef = node;
      if (node && untracked(dockZoomed) == null) {
        refreshMeasuredRects();
      }
    },
    setAreaSize(size) {
      if (size.width > 0 && size.height > 0) {
        areaSize = size;
        if (untracked(dockZoomed) == null) refreshMeasuredRects();
      }
    },
    toggle,
    restoreImmediate,
    syncExternalUnzoom,
    groupStyle,
    backdropItems: backdropRects,
    otherOpacity,
    progress,
  };
}

/**
 * Renders fading sibling pane silhouettes behind the zooming/restoring pane so other panes fade
 * out/in smoothly instead of snapping out when `DockArea` hides the multi-pane tree.
 */
export function PaneZoomBackdrop(props: {
  readonly items: readonly PaneZoomBackdropItem[];
  readonly opacity: AnimatedValue;
  readonly paneRadius: number;
}) {
  return (
    <If when={props.items.length > 0}>
      <View
        testID="pane-zoom-backdrop"
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          bottom: 0,
          left: 0,
          opacity: props.opacity,
          pointerEvents: "none",
          zIndex: 0,
        }}
      >
        <Each of={props.items} key={(item) => item.id}>
          {(item) => (
            <View
              class="overflow-hidden bg-background"
              style={{
                position: "absolute",
                left: item().rect.x,
                top: item().rect.y + TAB_BAR_HEIGHT,
                width: item().rect.width,
                height: Math.max(0, item().rect.height - TAB_BAR_HEIGHT),
                borderRadius: props.paneRadius,
                ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
              }}
            />
          )}
        </Each>
      </View>
    </If>
  );
}

/**
 * Re-exported curve sampler for deterministic motion strip capture (`0/25/50/75/100%`).
 */
export { sampleLayoutProgress, MOTION };
