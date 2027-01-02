import { describe, expect, open, test } from "nsh/test";

describe("sidebar ProjectHeader repository logo and hover chevron swap", () => {
  test("renders repo image or monogram at rest, swaps to chevron on hover, and keeps Super Workspaces chevron-only", async () => {
    const app = await open("./project-icon.fixture.tsx", {
      width: 960,
      height: 500,
      platform: "linux",
    });
    try {
      // 1. Project with logo shows image tile (no fallback monogram).
      await app.waitFor("id:header-with-logo >> id:project-icon-image");
      expect(app.shows("id:header-with-logo >> id:project-icon-fallback")).toBe(false);

      // 2. Project without logo shows single-character colored monogram ("B" for billing-api at 16pt) + collapsed count.
      await app.waitFor("id:header-fallback >> id:project-icon-fallback");
      expect(app.texts("id:header-fallback >> id:project-icon-fallback")).toEqual(["B"]);
      expect(app.shows("id:header-fallback >> text:3")).toBe(true);

      // 3. Super Workspaces grouping has NO project icon (chevron only).
      expect(app.shows("id:header-super >> id:project-icon-image")).toBe(false);
      expect(app.shows("id:header-super >> id:project-icon-fallback")).toBe(false);

      // 4. Hovering a real project swaps the icon out for the chevron in the same slot (never two side-by-side).
      const titleBefore = app.layout("text:atlas-core")!;
      expect(titleBefore).not.toBeNull();
      await app.hover("text:atlas-core");
      await app.waitUntil(() => !app.shows("id:header-with-logo >> id:project-icon-image"));
      const titleDuringHover = app.layout("text:atlas-core")!;
      expect(titleDuringHover).not.toBeNull();
      expect(Math.abs(titleDuringHover.x - titleBefore.x)).toBeLessThanOrEqual(1);

      await app.hover("text:billing-api");
      await app.waitUntil(() => !app.shows("id:header-fallback >> id:project-icon-fallback"));

      await app.hover("text:Super Workspaces");
      await app.waitFor("id:header-with-logo >> id:project-icon-image");
      await app.waitFor("id:header-fallback >> id:project-icon-fallback");
    } finally {
      app.dispose();
    }
  });
});
