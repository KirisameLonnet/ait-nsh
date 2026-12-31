import type { JSX, SpringConfig, ViewProps, ViewStyle } from "nsh";
import { Animated, computed, createAnimatedValue, effect, reduceMotion, split, View } from "nsh";

import {
  type FloatingChromeRole,
  floatingChromeSurface,
  solidReadingSurface,
} from "@/theme/surface-gate";

import { impactHaptic, selectionHaptic } from "./lib/haptics";
import { pressStretch, PressStretchContent } from "./lib/press-stretch";

export interface FloatingChromeProps extends ViewProps {
  /** Surface role controlling native Apple glass/backdrop vs flat-crisp border. */
  readonly chromeRole: FloatingChromeRole;
  /** Enables interactive liquid glass on iOS 26+ / macOS 27+. */
  readonly interactive?: boolean;
  /** Uses clear liquid glass variant where supported. */
  readonly clear?: boolean;
  readonly children?: JSX.Element;
}

/**
 * Controlled floating chrome wrapper (headers, composers, sidebars, dock pills, popovers, sheets).
 * Enforces `surface-gate.ts` so non-Apple platforms always render flat 1px borders with zero blur.
 */
export function FloatingChrome(props: FloatingChromeProps) {
  const [own, rest] = split(props, [
    "chromeRole",
    "interactive",
    "clear",
    "class",
    "style",
    "children",
  ]);

  const surface = computed(() =>
    floatingChromeSurface(own.chromeRole, {
      interactive: own.interactive,
      clear: own.clear,
    }),
  );

  return (
    <View
      {...rest}
      macos={surface().platformProps.macos}
      ios={surface().platformProps.ios}
      class={`${surface().class} ${own.class ?? ""}`.trim()}
      style={[surface().style, own.style ?? null]}
    >
      {own.children}
    </View>
  );
}

export interface ReadingCanvasProps extends ViewProps {
  /** `"canvas"` = bg-background; `"elevated"` = bg-card + 1px border. */
  readonly variant?: "canvas" | "elevated";
  readonly children?: JSX.Element;
}

/**
 * 100% opaque reading/coding canvas (chat timeline, TextView, CodeBlock, Editor, DiffView, Terminal).
 */
export function ReadingCanvas(props: ReadingCanvasProps) {
  const [own, rest] = split(props, ["variant", "class", "style", "children"]);
  const surface = computed(() => solidReadingSurface(own.variant ?? "canvas"));

  return (
    <View
      {...rest}
      class={`${surface().class} ${own.class ?? ""}`.trim()}
      style={[surface().style, own.style ?? null]}
    >
      {own.children}
    </View>
  );
}

export const AIT_SPRING_SNAPPY: Omit<SpringConfig, "toValue"> = {
  stiffness: 380,
  damping: 30,
  mass: 0.9,
};

export const AIT_SPRING_GENTLE: Omit<SpringConfig, "toValue"> = {
  stiffness: 260,
  damping: 26,
  mass: 1.0,
};

export interface SpringRevealProps extends ViewProps {
  /** Controls animated enter/exit state (defaults to `true`, animating in on mount). */
  readonly active?: boolean;
  /** Direction of subtle slide offset (`"up" | "down" | "left" | "right" | "none"`). */
  readonly from?: "up" | "down" | "left" | "right" | "none";
  /** Initial translation distance in points (default `8`). */
  readonly distance?: number;
  /** Optional spring physics override. */
  readonly spring?: Omit<SpringConfig, "toValue">;
  readonly children?: JSX.Element;
}

/**
 * Native spring-driven enter/reveal container built on NSH `Animated` + `createAnimatedValue`.
 * Respects `reduceMotion()` automatically.
 */
export function SpringReveal(props: SpringRevealProps) {
  const [own, rest] = split(props, ["active", "from", "distance", "spring", "style", "children"]);
  const progress = createAnimatedValue(reduceMotion() ? 1 : 0);

  effect(() => {
    const target = own.active === false ? 0 : 1;
    if (reduceMotion()) {
      progress.set(target);
      return;
    }
    const anim = Animated.spring(progress, {
      ...(own.spring ?? AIT_SPRING_SNAPPY),
      toValue: target,
    });
    anim.start();
    return () => {
      anim.stop();
    };
  });

  const animatedStyle = computed<ViewStyle>(() => {
    const dist = own.distance ?? 8;
    const dir = own.from ?? "up";
    const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.98, 1] });
    if (dir === "none" || dist === 0) {
      return {
        opacity: progress,
        transform: [{ scale }],
      };
    }
    if (dir === "left" || dir === "right") {
      const startX = dir === "left" ? -dist : dist;
      const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [startX, 0] });
      return {
        opacity: progress,
        transform: [{ translateX }, { scale }],
      };
    }
    const startY = dir === "up" ? dist : -dist;
    const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [startY, 0] });
    return {
      opacity: progress,
      transform: [{ translateY }, { scale }],
    };
  });

  return (
    <View {...rest} style={[animatedStyle(), own.style ?? null]}>
      {own.children}
    </View>
  );
}

export interface SpringPressProps extends ViewProps {
  /** Compact press depth for toolbar pills and chips. */
  readonly compact?: boolean;
  /** Haptic trigger on press (`"selection" | "impact" | "none"`). */
  readonly haptic?: "selection" | "impact" | "none";
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly children?: JSX.Element;
}

/**
 * Tactile spring-stretch pressable surface for custom Ait controls (pills, workspace rows, dock chips).
 */
export function SpringPress(props: SpringPressProps) {
  const [own, rest] = split(props, [
    "compact",
    "haptic",
    "disabled",
    "onPress",
    "class",
    "style",
    "children",
  ]);
  const stretch = pressStretch({ compact: own.compact });

  return (
    <View
      {...rest}
      role={rest.role ?? "button"}
      ref={(node) => {
        stretch.attach(node);
        if (typeof rest.ref === "function") rest.ref(node);
      }}
      onMouseMove={(e) => {
        stretch.pointerProps.onMouseMove?.(e);
        rest.onMouseMove?.(e);
      }}
      onMouseUp={(e) => {
        stretch.pointerProps.onMouseUp?.(e);
        rest.onMouseUp?.(e);
      }}
      onPressDown={(e) => {
        if (!own.disabled) stretch.down();
        rest.onPressDown?.(e);
      }}
      onPressUp={(e) => {
        stretch.up();
        rest.onPressUp?.(e);
      }}
      onPress={() => {
        if (own.disabled) return;
        stretch.up();
        if (own.haptic === "impact") impactHaptic("light");
        else if (own.haptic !== "none") selectionHaptic();
        own.onPress?.();
      }}
      class={own.class}
      style={[own.style ?? null, stretch.surfaceStyle]}
    >
      <PressStretchContent stretch={stretch} host={own.style} hostClass={own.class}>
        {own.children}
      </PressStretchContent>
    </View>
  );
}
