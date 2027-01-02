// Soft transition where a scrolling column converges at the screen edge (mobile) or under
// floating chrome (desktop).
//
// Policy lives in `src/theme/surface-gate.ts` (`computeScrollEdgeFade`), gated by a single native
// backdrop-blur capability (`supportsBackdropFilter`):
// - Phone edges, and desktop edges that ask for it (`blur`, `bare`), on native-blur platforms: 5-layer masked `ProgressiveBlur`
//   (system compositor blur, never `ShaderEffect`) + optional color veil (omitted when `bare`).
// - Desktop panes and menus, `blur={false}` (the chat's top edge), platforms without native blur:
//   linear fade veil only (or `scrollEdgeMask` dissolve alone when `bare`).

import { computed, token, View } from "nsh";
import { ProgressiveBlur } from "shadcn-nsh";

import { isMobileLayout } from "@/theme/design-tokens";
import {
  DESKTOP_PANE_EDGE_FADE,
  edgeVeilGradient,
  overlayBackdropSurface,
  type ScrollEdge,
  scrollEdgeFade,
  SUPPORTS_MASK_IMAGE,
} from "@/theme/surface-gate";

import type { ScrollEdgeBounds } from "./scroll-bounds";

export interface ScrollEdgeFadeProps {
  readonly edge: ScrollEdge;
  /** Height of floating chrome overlapped by the scroll view at this edge (points). */
  readonly inset?: number;
  /**
   * Height of the scroll view (points). In a short one the fade past the chrome shrinks with it, so
   * it does not take the few lines there are.
   */
  readonly viewport?: number;
  /**
   * Surface token used for the translucent veil. Defaults to `"background"`. Use `"menu"` for
   * translucent menu/picker overlays (tinted via `overlayBackdropSurface()` on desktop, `popover`
   * on mobile sheets) and `"popover"` for solid popover/sheet surfaces.
   */
  readonly surfaceToken?: "background" | "card" | "popover" | "menu" | "ait-sidebar";
  /** Hide the fade when the scroll view is already at this edge. Defaults to `true`. */
  readonly active?: boolean;
  /**
   * The chrome at this edge floats over the scroll view, as on a phone: blur/fade into the
   * window's edge at any width.
   */
  readonly floating?: boolean;
  /**
   * System-native progressive blur where supported. Defaults to `true` on a phone and with `bare`;
   * otherwise a desktop pane or menu gets a short plain fade.
   */
  readonly blur?: boolean;
  /** No color veil: over a translucent material a veil would paint a block of its own color. */
  readonly bare?: boolean;
}

/**
 * How far a blur over the see-through window base reaches past the sides it is cut at (points). A
 * blur has no pixels beyond its own bounds and repeats the last ones, so it shifts the base's color
 * there: cut at its bounds, it leaves a visible line against the base beside it.
 */
const BLUR_BLEED = 64;

/** How far past floating chrome its content is back at full strength (points). */
const MASK_RUN = { top: 32, bottom: 40 } as const;
/** What is left of the content where the chrome begins. */
const MASK_AT_CHROME = "rgba(0, 0, 0, 0.12)";

/**
 * A mask for a scroll view under floating chrome on a translucent material: its content dissolves
 * into the material itself toward the window's edge. A veil of one color cannot do that there, as
 * what the material looks like depends on what is behind the window. `top` and `bottom` are the
 * chrome's heights, 0 on a side that is scrolled to its end.
 */
export function scrollEdgeMask(height: number, top: number, bottom: number): string | undefined {
  if (height <= 0 || (top <= 0 && bottom <= 0)) return undefined;
  const from =
    top > 0
      ? `transparent 0px, ${MASK_AT_CHROME} ${top}px, black ${top + MASK_RUN.top}px`
      : "black 0px";
  const to =
    bottom > 0
      ? `black ${height - bottom - MASK_RUN.bottom}px, ${MASK_AT_CHROME} ${height - bottom}px, transparent ${height}px`
      : `black ${height}px`;
  return `linear-gradient(to bottom, ${from}, ${to})`;
}

/**
 * For a list in a menu or card: the menu is translucent, so a veil of its color would show as a
 * block. The list's own text dissolves instead where masks are supported; elsewhere those surfaces
 * are opaque and `ScrollEdgeFade` draws its veil.
 */
export function menuEdgeMask(
  bounds: Pick<ScrollEdgeBounds, "atTop" | "atBottom" | "height">,
  supported: boolean = SUPPORTS_MASK_IMAGE,
): { maskImage?: string } {
  const height = bounds.height();
  if (!supported || height <= 0 || (bounds.atTop() && bounds.atBottom())) return {};
  const run = DESKTOP_PANE_EDGE_FADE;
  const from = bounds.atTop() ? "black 0px" : `transparent 0px, black ${run}px`;
  const to = bounds.atBottom() ? `black ${height}px` : `black ${height - run}px, transparent ${height}px`;
  return { maskImage: `linear-gradient(to bottom, ${from}, ${to})` };
}

/** How far a fade of `full` points runs past the chrome in a view `viewport` points tall. */
export function scrollEdgeRun(full: number, viewport: number | undefined): number {
  if (!viewport || viewport <= 0) return full;
  return Math.min(full, Math.max(12, Math.round(viewport * 0.05)));
}

/**
 * Where the fade begins above the bottom chrome: at the message box while only narrow capsules sit
 * over it, at the top of the whole tray when cards fill the row.
 */
export function scrollEdgeInset(tray: number, box: number, cards: boolean): number {
  return box > 0 && !cards ? Math.min(tray, box) : tray;
}

/** Resolves the veil color for a `ScrollEdgeFade` surface token. */
export function resolveScrollEdgeSurface(
  surfaceToken: ScrollEdgeFadeProps["surfaceToken"],
  mobile: boolean,
): string {
  if (surfaceToken === "menu") {
    return mobile
      ? String(token("popover"))
      : String(overlayBackdropSurface().style.backgroundColor);
  }
  return String(token(surfaceToken ?? "background"));
}

export function ScrollEdgeFade(props: ScrollEdgeFadeProps) {
  const mobile = computed(() => isMobileLayout());
  const overlaid = () => mobile() || props.floating === true;
  const inset = () => (overlaid() ? (props.inset ?? 0) : 0);
  const spec = computed(() =>
    scrollEdgeFade(props.edge, mobile() ? "mobile" : "desktop", {
      floating: props.floating === true,
      blur: props.blur ?? (props.bare || undefined),
    }),
  );
  // The list in it carries `menuEdgeMask`.
  const masked = () =>
    SUPPORTS_MASK_IMAGE &&
    (props.surfaceToken === "menu" ||
      props.surfaceToken === "popover" ||
      props.surfaceToken === "card");
  const active = () => props.active !== false && !masked();
  const band = () => inset() + scrollEdgeRun(spec().extension, props.viewport);
  const placement = () => (props.edge === "top" ? { top: 0 } : { bottom: 0 });
  const surface = () => resolveScrollEdgeSurface(props.surfaceToken, mobile());

  const veilOptions = () => {
    if (!overlaid()) return { peakAlpha: 0.72, midAlpha: 0.25, midStop: 45 };
    return props.edge === "bottom"
      ? { peakAlpha: 0.86, midAlpha: 0.44, midStop: 60 }
      : { peakAlpha: 0.85, midAlpha: 0.4, midStop: 50 };
  };

  return (
    <If when={active() && spec().kind !== "none"}>
      <If when={spec().kind === "progressive-blur"}>
        <View
          testID={props.bare ? `scroll-edge-blur-${props.edge}` : undefined}
          style={{
            position: "absolute",
            start: 0,
            end: 0,
            height: band(),
            zIndex: 12,
            overflow: "hidden",
            pointerEvents: "none",
            ...placement(),
          }}
        >
          <ProgressiveBlur
            edge={props.edge}
            blur={spec().blur}
            fadeStop={1}
            style={{ height: band(), ...(props.bare ? { start: -BLUR_BLEED, end: -BLUR_BLEED } : {}) }}
          />
        </View>
      </If>
      <If when={!props.bare}>
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            height: band(),
            ...placement(),
            zIndex: 12,
            pointerEvents: "none",
            backgroundImage: edgeVeilGradient(surface(), props.edge, veilOptions()),
          }}
        />
      </If>
    </If>
  );
}
