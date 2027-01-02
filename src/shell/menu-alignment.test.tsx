import { setColorScheme } from "nsh";
import { describe, expect, open, test } from "nsh/test";
import { control } from "shadcn-nsh/theme";

import { compositeOver, contrastRatio, parseThemeColor } from "@/theme/grayscale-hierarchy";
import { AIT_DEFAULT_PRESET, BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { applyThemeById, initThemeBus } from "@/theme/theme-bus";

function assertLabelsAligned(app: Awaited<ReturnType<typeof open>>, labels: readonly string[]) {
  const xs = labels.map((label) => {
    const box = app.layout(`text:${label}`);
    expect(box).not.toBeNull();
    return { label, x: box!.x };
  });
  const baseX = xs[0]!.x;
  for (const entry of xs) {
    expect(Math.abs(entry.x - baseX)).toBeLessThanOrEqual(1);
  }
}

describe("menu label alignment and global control contrast", () => {
  test("tab context menu, account menu, and hosts menu align every item's text start", async () => {
    const app = await open("./menu-alignment.fixture.tsx", {
      width: 900,
      height: 700,
      platform: "macos",
    });
    try {
      // 1. Tab context menu: all rows share one text start X.
      await app.press("Open Tab Menu");
      await app.waitFor("Copy agent id");
      assertLabelsAligned(app, [
        "Copy resume command",
        "Copy agent id",
        "Rename",
        "Close to the left",
        "Close to the right",
        "Close other tabs",
        "Reload agent",
        "Close",
      ]);
      await app.keyboard.press("escape");

      // The account row lights up under the mouse, from end to end of the room beside the buttons.
      const rowBefore = app.viewStyle("id:sidebar-account");
      await app.hover("id:sidebar-account");
      expect(app.viewStyle("id:sidebar-account")).not.toEqual(rowBefore);
      const row = app.layout("id:sidebar-account")!;
      const hosts = app.layout("label:Hosts")!;
      expect(hosts.x - (row.x + row.width)).toBeLessThanOrEqual(8);

      // 2. Account menu: Keyboard shortcuts aligns with Settings, Import session, Create GitHub issue, etc.
      await app.press("Demo User");
      await app.waitFor("Keyboard shortcuts");
      assertLabelsAligned(app, [
        "Settings",
        "Import session",
        "Keyboard shortcuts",
        "Create GitHub issue",
        "Sign out",
      ]);
      await app.keyboard.press("escape");

      // 3. Hosts menu: host entries align with Add host…
      await app.press("label:Hosts");
      await app.waitFor("Add host…");
      assertLabelsAligned(app, ["Local Workstation · 0.12.0", "Add host…"]);
      await app.keyboard.press("escape");
    } finally {
      app.dispose();
    }
  });

  test("unchecked checkbox border has >= 3:1 contrast in both light and dark modes", () => {
    initThemeBus(BUILTIN_THEME_PRESETS);
    expect(applyThemeById(AIT_DEFAULT_PRESET.id)).toBe(true);
    for (const mode of ["light", "dark"] as const) {
      setColorScheme(mode);
      const edge = control("choice").edge;
      expect(edge.width).toBeGreaterThanOrEqual(1);
      expect(edge.color).toBeTruthy();
      const borderRgb = parseThemeColor(edge.color!);
      expect(borderRgb).not.toBeNull();
      for (const surfaceKey of ["background", "card", "popover"] as const) {
        const surfaceHex = AIT_DEFAULT_PRESET.json.cssVars[mode][surfaceKey] as string;
        const surfaceRgb = parseThemeColor(surfaceHex);
        expect(surfaceRgb).not.toBeNull();
        const ratio = contrastRatio(compositeOver(borderRgb!, surfaceRgb!), surfaceRgb!);
        expect(ratio).toBeGreaterThanOrEqual(3);
      }
    }
    setColorScheme("light");
  });
});
