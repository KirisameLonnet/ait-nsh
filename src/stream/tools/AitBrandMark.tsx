// Official Ait brand mark rendered via native Canvas Path2D.
// Geometry & brand colors match vendor/ait/assets/brand/ait-mark.json (brand original color allowed).

import { Canvas, colorScheme, Path2D } from "nsh";

const SMALL_SILHOUETTE =
  "M0 0 332 108 470 236 430 172 548 108 660 126 582 166 500 300 312 464 296 404 218 432 330 310 186 224Z";
const FACE_PRIMARY = "M0 0 332 111 477 238 317 460 302 404 226 427 333 313 192 225Z";
const FACE_SECONDARY = "M433 178 549 114 659 127 582 159 497 296 317 460 477 238Z";

const COLORS_LIGHT = { primary: "#EF4B2C", secondary: "#FF704D" } as const;
const COLORS_DARK = { primary: "#FF704D", secondary: "#FFA184" } as const;

export interface AitBrandMarkProps {
  readonly size?: number;
  readonly testID?: string;
}

export function AitBrandMark(props: AitBrandMarkProps) {
  const size = () => props.size ?? 14;
  return (
    <Canvas
      testID={props.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size(), height: size(), pointerEvents: "none" }}
      draw={(cx, { width }) => {
        const palette = colorScheme() === "dark" ? COLORS_DARK : COLORS_LIGHT;
        const scale = width / 1024;
        cx.scale(scale, scale);
        if (width < 32) {
          cx.translate(32, 176);
          cx.scale(1.45, 1.45);
          cx.fillStyle = palette.primary;
          cx.fill(new Path2D(SMALL_SILHOUETTE));
        } else {
          cx.translate(142, 252);
          cx.scale(1.12, 1.12);
          cx.fillStyle = palette.primary;
          cx.fill(new Path2D(FACE_PRIMARY));
          cx.fillStyle = palette.secondary;
          cx.fill(new Path2D(FACE_SECONDARY));
        }
      }}
    />
  );
}
