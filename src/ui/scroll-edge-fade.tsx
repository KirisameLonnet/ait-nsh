// Soft transition where a scrolling column meets floating chrome (mobile) or the composer (desktop).
//
// Phone: Apple gets a progressive blur band, other platforms a background-to-transparent linear
// fade. Desktop: no top fade and no blur; only a hair of linear fade above the floating composer.
// The policy lives in `scrollEdgeFade` of `surface-gate.ts`; this only draws it. Never intercepts
// touches.

import { computed, token, View } from "nsh";
import { ProgressiveBlur } from "shadcn-nsh";

import { isMobileLayout } from "@/theme/design-tokens";
import { linearFadeGradient, type ScrollEdge, scrollEdgeFade } from "@/theme/surface-gate";

export interface ScrollEdgeFadeProps {
  readonly edge: ScrollEdge;
  /** Height of the floating chrome at this edge (points), overlapped by the content. */
  readonly inset?: number;
}

export function ScrollEdgeFade(props: ScrollEdgeFadeProps) {
  const spec = computed(() => scrollEdgeFade(props.edge, isMobileLayout() ? "mobile" : "desktop"));
  const inset = () => props.inset ?? 0;
  const band = () => (spec().coversChrome ? inset() + spec().height : spec().height);
  const anchor = () => (spec().coversChrome ? 0 : inset());
  const placement = () => (props.edge === "top" ? { top: anchor() } : { bottom: anchor() });

  // The background-to-transparent fade is drawn everywhere; Apple phones add a progressive blur
  // over it. Under flat bubbles (non-Apple) the chrome's own height stays fully opaque.
  const solid = () => {
    if (!spec().coversChrome) return 0;
    return spec().kind === "progressive-blur" ? 0 : inset();
  };

  return (
    <If when={spec().kind !== "none"}>
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          height: band(),
          ...placement(),
          zIndex: 12,
          pointerEvents: "none",
          backgroundImage: linearFadeGradient(
            String(token("background")),
            props.edge,
            solid(),
            band() - solid(),
          ),
        }}
      />
      <If when={spec().kind === "progressive-blur"}>
        <ProgressiveBlur
          edge={props.edge}
          blur={12}
          style={{ height: band(), zIndex: 12, ...placement() }}
        />
      </If>
    </If>
  );
}
