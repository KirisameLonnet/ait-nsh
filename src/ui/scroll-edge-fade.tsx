// Soft transition where a scrolling column converges at the screen edge (mobile) or above the
// composer (desktop).
//
// Convergence boundary = screen edge (y=0 or bottom=0), never the floating chrome's edge:
// - Mobile on backdropFilter-capable renderers (iOS, macOS narrow, Android, Web): 5-layer masked
//   `ProgressiveBlur` ramping smoothly from 0 to 12pt + a light background-color veil (0% -> ~40%
//   at bubble midline -> ~85% at the screen edge). Scrolling text remains faintly visible behind
//   and between floating chrome with zero opaque cutoff band.
// - Linux GPUI (no backdropFilter): veil-only fallback with the exact same continuous ramp to the
//   screen edge (no opaque solid segment).
// - Desktop: no top fade, no blur; only a narrow veil directly above the composer.

import { computed, token, View } from "nsh";
import { ProgressiveBlur } from "shadcn-nsh";

import { isMobileLayout } from "@/theme/design-tokens";
import { edgeVeilGradient, type ScrollEdge, scrollEdgeFade } from "@/theme/surface-gate";

export interface ScrollEdgeFadeProps {
  readonly edge: ScrollEdge;
  /** Height of floating chrome overlapped by the scroll view at this edge (points). */
  readonly inset?: number;
  /** Surface token used for the translucent veil. Defaults to `"background"`. */
  readonly surfaceToken?: "background" | "card" | "popover" | "ait-sidebar";
  /**
   * The chrome at this edge floats over the scroll view, as on a phone: blur into the window's edge
   * at any width. The desktop sidebar's title bar and footer are such chrome.
   */
  readonly floating?: boolean;
  /** No color veil: over a translucent material a veil would paint a block of its own color. */
  readonly bare?: boolean;
}

export function ScrollEdgeFade(props: ScrollEdgeFadeProps) {
  const mobile = computed(() => isMobileLayout());
  const overlaid = () => mobile() || props.floating === true;
  const spec = computed(() => scrollEdgeFade(props.edge, overlaid() ? "mobile" : "desktop"));
  const inset = () => (overlaid() ? (props.inset ?? 0) : 0);
  const band = () => inset() + spec().extension;
  const placement = () => (props.edge === "top" ? { top: 0 } : { bottom: 0 });
  const surface = () => String(token(props.surfaceToken ?? "background"));

  return (
    <If when={spec().kind !== "none"}>
      <If when={spec().kind === "progressive-blur"}>
        <ProgressiveBlur
          edge={props.edge}
          blur={spec().blur}
          fadeStop={0.95}
          style={{ height: band(), zIndex: 12, ...placement() }}
        />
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
            backgroundImage: edgeVeilGradient(
              surface(),
              props.edge,
              mobile() ? undefined : { peakAlpha: 0.72, midAlpha: 0.25, midStop: 45 },
            ),
          }}
        />
      </If>
    </If>
  );
}
