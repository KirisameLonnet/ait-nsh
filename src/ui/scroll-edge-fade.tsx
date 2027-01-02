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

import { computed, platform, shadersAvailable, ShaderEffect, token, View } from "nsh";
import { ProgressiveBlur } from "shadcn-nsh";

import { isMobileLayout } from "@/theme/design-tokens";
import { edgeVeilGradient, type ScrollEdge, scrollEdgeFade } from "@/theme/surface-gate";

export interface ScrollEdgeFadeProps {
  readonly edge: ScrollEdge;
  /** Height of floating chrome overlapped by the scroll view at this edge (points). */
  readonly inset?: number;
  /** Surface token used for the translucent veil. Defaults to `"background"`. */
  readonly surfaceToken?: "background" | "card" | "popover" | "ait-sidebar";
  /** Hide the fade when the scroll view is already at this edge. Defaults to `true`. */
  readonly active?: boolean;
  /**
   * The chrome at this edge floats over the scroll view, as on a phone: blur into the window's edge
   * at any width. The desktop sidebar's title bar and footer are such chrome.
   */
  readonly floating?: boolean;
  /** No color veil: over a translucent material a veil would paint a block of its own color. */
  readonly bare?: boolean;
}

/** How far past floating chrome its content is back at full strength (points). */
const MASK_RUN = { top: 32, bottom: 40 } as const;
/** What is left of the content where the chrome begins. */
const MASK_AT_CHROME = "rgba(0, 0, 0, 0.12)";

// Two separable 33-tap passes, bounded to the edge band. At the inner edge the radius is zero,
// so return the original backdrop sample exactly and avoid the convolution entirely.
const EDGE_BLUR_SHADER = `
struct Uniforms { vertical: f32, reverse: f32, backdrop: f32, radius: f32 }
fn shade(uv: vec2f) -> vec4f {
  let progress = select(1.0 - uv.y, uv.y, uniforms.reverse > 0.5);
  let k = clamp(progress, 0.0, 1.0);
  let eased = k * k * (3.0 - 2.0 * k);
  let radius = uniforms.radius * eased * 2.0;
  let center = select(sample_content(uv), sample_backdrop(uv), uniforms.backdrop > 0.5);
  if (radius <= 0.0001) { return center; }
  var color = vec3f(0.0);
  var alpha = 0.0;
  var total = 0.0;
  for (var i = -16; i <= 16; i += 1) {
    let x = f32(i) / 16.0;
    let weight = exp(-4.5 * x * x);
    let offset = select(vec2f(0.0, x * radius / nsh.size.y), vec2f(x * radius / nsh.size.x, 0.0), uniforms.vertical < 0.5);
    let sampleUv = uv + offset;
    let boundedUv = vec2f(
      clamp(sampleUv.x, 0.5 / nsh.size.x, 1.0 - 0.5 / nsh.size.x),
      clamp(sampleUv.y, 0.5 / nsh.size.y, 1.0 - 0.5 / nsh.size.y)
    );
    let sample = select(sample_content(boundedUv), sample_backdrop(boundedUv), uniforms.backdrop > 0.5);
    color += sample.rgb * sample.a * weight;
    alpha += sample.a * weight;
    total += weight;
  }
  return vec4f(color / max(alpha, 0.0001), alpha / total);
}`;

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

export function ScrollEdgeFade(props: ScrollEdgeFadeProps) {
  const mobile = computed(() => isMobileLayout());
  const overlaid = () => mobile() || props.floating === true;
  const spec = computed(() => scrollEdgeFade(props.edge, overlaid() ? "mobile" : "desktop"));
  const active = () => props.active !== false;
  const inset = () => (overlaid() ? (props.inset ?? 0) : 0);
  const band = () => inset() + spec().extension;
  const placement = () => (props.edge === "top" ? { top: 0 } : { bottom: 0 });
  const surface = () => String(token(props.surfaceToken ?? "background"));
  const shaderBlur = () => platform.os === "macos" && shadersAvailable();

  const veilOptions = () => {
    if (!overlaid()) return { peakAlpha: 0.72, midAlpha: 0.25, midStop: 45 };
    return props.edge === "bottom"
      ? { peakAlpha: 0.86, midAlpha: 0.44, midStop: 60 }
      : { peakAlpha: 0.85, midAlpha: 0.4, midStop: 50 };
  };

  return (
    <If when={active() && spec().kind !== "none"}>
      <If when={spec().kind === "progressive-blur"}>
        <If when={shaderBlur()}>
          <ShaderEffect
            source={EDGE_BLUR_SHADER}
            uniforms={{
              vertical: 1,
              reverse: props.edge === "bottom" ? 1 : 0,
              backdrop: 0,
              radius: spec().blur,
            }}
            maxSampleOffset={spec().blur * 2}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              height: band(),
              zIndex: 12,
              pointerEvents: "none",
              ...placement(),
            }}
          >
            <ShaderEffect
              source={EDGE_BLUR_SHADER}
              uniforms={{
                vertical: 0,
                reverse: props.edge === "bottom" ? 1 : 0,
                backdrop: 1,
                radius: spec().blur,
              }}
              maxSampleOffset={spec().blur * 2}
              style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, pointerEvents: "none" }}
            />
          </ShaderEffect>
        </If>
        <If when={!shaderBlur()}>
          <ProgressiveBlur
            edge={props.edge}
            blur={spec().blur}
            fadeStop={1}
            style={{ height: band(), zIndex: 12, ...placement() }}
          />
        </If>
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
