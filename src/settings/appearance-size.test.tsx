import { describe, expect, open, test } from "nsh/test";

import {
  compensateUiFontScale,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_CODE_FONT_SIZE,
  DEFAULT_READING_MAX_WIDTH,
  DEFAULT_UI_DENSITY,
  DEFAULT_UI_FONT_SIZE,
  isFontFamilyInstalled,
  MAX_BODY_FONT_SIZE,
  MAX_CODE_FONT_SIZE,
  MAX_UI_FONT_SIZE,
  MIN_BODY_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_UI_FONT_SIZE,
  normalizeAppearanceFields,
  resolveUiFontScale,
  sanitizeFontFamily,
} from "@/contracts";
import {
  AIT_DEFAULT_PRESET,
  applyAppearancePreferences,
  buildThemeMetrics,
  compileThemeJson,
  DESKTOP_TOKENS,
  hitSlopFor,
  MOBILE_TOKENS,
  resetAppearancePreferences,
  tokensForDensity,
} from "@/theme";

describe("appearance sizing & font normalization", () => {
  test("clamps out-of-range values, rejects malformed fonts, and migrates legacy keys safely", () => {
    const bad = normalizeAppearanceFields({
      uiFontFamily: "Inter; body{display:none}",
      monoFontFamily: "Mono\u0007Bad",
      uiFontSize: Number.NaN,
      bodyFontSize: 999,
      codeFontSize: -4,
      uiDensity: "super-huge",
      readingMaxWidth: Infinity,
    });
    expect(bad).toEqual({
      uiFontFamily: "",
      monoFontFamily: "",
      uiFontSize: DEFAULT_UI_FONT_SIZE,
      bodyFontSize: MAX_BODY_FONT_SIZE,
      codeFontSize: MIN_CODE_FONT_SIZE,
      uiDensity: DEFAULT_UI_DENSITY,
      readingMaxWidth: DEFAULT_READING_MAX_WIDTH,
    });

    const low = normalizeAppearanceFields({
      uiFontSize: 2,
      bodyFontSize: 1,
      codeFontSize: 50,
      readingMaxWidth: 100,
    });
    expect(low.uiFontSize).toBe(MIN_UI_FONT_SIZE);
    expect(low.bodyFontSize).toBe(MIN_BODY_FONT_SIZE);
    expect(low.codeFontSize).toBe(MAX_CODE_FONT_SIZE);
    expect(low.readingMaxWidth).toBe(600);

    // Legacy upstream keys migrate cleanly when new keys are absent.
    const legacy = normalizeAppearanceFields({
      uiBaseFontSize: 17,
      contentFontSize: 18,
      contentMaxWidth: 960,
    });
    expect(legacy.uiFontSize).toBe(17);
    expect(legacy.bodyFontSize).toBe(18);
    expect(legacy.readingMaxWidth).toBe(960);

    expect(sanitizeFontFamily("  JetBrains Mono  ")).toBe("JetBrains Mono");
    expect(sanitizeFontFamily("")).toBe("");
    expect(sanitizeFontFamily("a".repeat(250))).toBeNull();
    expect(sanitizeFontFamily("Bad<Font>")).toBeNull();
  });

  test("maps default 13pt to system font scale and prevents ui/body compounding", () => {
    expect(resolveUiFontScale(DEFAULT_UI_FONT_SIZE)).toBe("system");
    expect(resolveUiFontScale(Number.NaN)).toBe("system");
    expect(resolveUiFontScale(10)).toBeCloseTo(10 / 13, 5);
    expect(resolveUiFontScale(21)).toBeCloseTo(21 / 13, 5);

    // Compensated size * UI scale equals the target body size without double-multiplication.
    const scale21 = 21 / 13;
    expect(compensateUiFontScale(14, 21) * scale21).toBeCloseTo(14, 1);
    const scale10 = 10 / 13;
    expect(compensateUiFontScale(18, 10) * scale10).toBeCloseTo(18, 1);
    expect(compensateUiFontScale(14, 13)).toBe(14);
  });

  test("validates installed font families and preserves default tokens identically at default density", () => {
    const installed = [
      { family: "Inter" },
      { family: "JetBrains Mono" },
    ];
    expect(isFontFamilyInstalled("", installed)).toBe(true);
    expect(isFontFamilyInstalled("inter", installed)).toBe(true);
    expect(isFontFamilyInstalled("'JetBrains Mono', monospace", installed)).toBe(true);
    expect(isFontFamilyInstalled("sans-serif", installed)).toBe(true);
    expect(isFontFamilyInstalled("NonExistentFont", installed)).toBe(false);
    expect(isFontFamilyInstalled("AnythingWhenListUnavailable", [])).toBe(true);

    // Default density returns the exact baseline token tables (zero pixel drift).
    expect(tokensForDensity("desktop", "default")).toBe(DESKTOP_TOKENS);
    expect(tokensForDensity("mobile", "default")).toBe(MOBILE_TOKENS);

    // Monotonic scaling across compact < default < comfortable < large.
    const dCompact = tokensForDensity("desktop", "compact");
    const dDefault = tokensForDensity("desktop", "default");
    const dComf = tokensForDensity("desktop", "comfortable");
    const dLarge = tokensForDensity("desktop", "large");
    expect(dCompact.buttonHeight.md).toBeLessThan(dDefault.buttonHeight.md);
    expect(dDefault.buttonHeight.md).toBeLessThan(dComf.buttonHeight.md);
    expect(dComf.buttonHeight.md).toBeLessThan(dLarge.buttonHeight.md);
    expect(dCompact.iconSize.md).toBeLessThan(dDefault.iconSize.md);
    expect(dDefault.iconSize.md).toBeLessThan(dLarge.iconSize.md);
    expect(dCompact.listRowMinHeight).toBeLessThan(dDefault.listRowMinHeight);
    expect(dDefault.listRowMinHeight).toBeLessThan(dLarge.listRowMinHeight);

    // Platform hit-target floors never shrink even in compact density.
    expect(dCompact.minHitTarget).toBe(24);
    expect(tokensForDensity("mobile", "compact").minHitTarget).toBe(44);
    expect(dCompact.buttonHeight.sm + 2 * (hitSlopFor(dCompact.buttonHeight.sm, 24) ?? 0)).toBeGreaterThanOrEqual(24);

    // Metrics & font compilation reflect overrides and restore cleanly.
    const compiled = compileThemeJson(
      AIT_DEFAULT_PRESET.id,
      AIT_DEFAULT_PRESET.label,
      AIT_DEFAULT_PRESET.json,
      null,
      { uiFontFamily: "Georgia", monoFontFamily: "Fira Code", uiDensity: "large" },
    );
    const themeVars = compiled.theme.cssVars.theme as Record<string, string>;
    expect(themeVars["font-sans"]).toBe("Georgia");
    expect(themeVars["font-mono"]).toBe("Fira Code");
    expect(buildThemeMetrics("large")?.height?.pointer?.md).toBe(dLarge.buttonHeight.md);

    resetAppearancePreferences();
  });
});

describe("Appearance font & component size real widget behavior", () => {
  test("real controls change height and fontSize on updates, handle bad/missing fonts, and restore exact baseline", async () => {
    const app = await open("appearance-size.fixture.tsx", {
      width: 1024,
      height: 900,
      platform: "linux",
    });
    try {
      await app.waitFor("id:typography-size-card");
      await app.waitFor("Interface font");
      await app.waitFor("Code font");
      await app.waitFor("Interface size");
      await app.waitFor("Text size");
      await app.waitFor("Message text size");
      await app.waitFor("Code size");

      // Record exact default measurements.
      const baseBtn = app.layout("id:probe-button-md")!;
      const baseIconBtn = app.layout("id:probe-icon-btn")!;
      const baseInput = app.layout("id:probe-input-md")!;
      const baseUiTextStyle = app.spanStyle("text:Interface sample label");
      const baseUserMsgStyle = app.spanStyle(
        "text:Check that message text size stays independent of UI text size.",
      );
      const baseAsstMsgStyle = app.spanStyle("text:Assistant body paragraph");
      expect(baseBtn).not.toBeNull();
      expect(baseIconBtn).not.toBeNull();
      expect(baseInput).not.toBeNull();
      expect(baseUiTextStyle.fontSize).toBeGreaterThan(0);
      expect(baseUserMsgStyle.fontSize).toBeGreaterThan(0);
      expect(baseAsstMsgStyle.fontSize).toBeGreaterThan(0);

      // Switch Interface size -> Large: real button, icon button, and input heights increase.
      await app.press("id:typography-size-card >> Large");
      await app.waitUntil(() => (app.layout("id:probe-button-md")?.height ?? 0) > baseBtn.height);
      const largeBtn = app.layout("id:probe-button-md")!;
      const largeIconBtn = app.layout("id:probe-icon-btn")!;
      const largeInput = app.layout("id:probe-input-md")!;
      expect(largeBtn.height).toBeGreaterThan(baseBtn.height);
      expect(largeIconBtn.height).toBeGreaterThan(baseIconBtn.height);
      expect(largeInput.height).toBeGreaterThan(baseInput.height);

      // Switch Interface size -> Compact: heights shrink below baseline.
      await app.press("id:typography-size-card >> Compact");
      await app.waitUntil(() => (app.layout("id:probe-button-md")?.height ?? 999) < baseBtn.height);
      const compactBtn = app.layout("id:probe-button-md")!;
      const compactIconBtn = app.layout("id:probe-icon-btn")!;
      expect(compactBtn.height).toBeLessThan(baseBtn.height);
      expect(compactIconBtn.height).toBeLessThan(baseIconBtn.height);

      // Restore Default density: heights return to exact baseline.
      await app.press("id:typography-size-card >> Default");
      await app.waitUntil(() => app.layout("id:probe-button-md")?.height === baseBtn.height);
      expect(app.layout("id:probe-icon-btn")?.height).toBe(baseIconBtn.height);
      expect(app.layout("id:probe-input-md")?.height).toBe(baseInput.height);

      const stateText = () => app.texts("id:probe-state").join(" ");

      // Change UI text size to 19pt while Message text size stays 14pt:
      // UI text grows via fontScale, while user & assistant messages stay at baseline (no compounding!).
      await app.press("Preset Ui19 Body14");
      await app.waitUntil(() => stateText().includes('"uiFontSize":19'));
      const ui19TextStyle = app.spanStyle("text:Interface sample label");
      const userMsgAtUi19 = app.spanStyle(
        "text:Check that message text size stays independent of UI text size.",
      );
      const asstMsgAtUi19 = app.spanStyle("text:Assistant body paragraph");
      expect(ui19TextStyle.fontSize).toBeGreaterThan(baseUiTextStyle.fontSize);
      expect(Math.abs(userMsgAtUi19.fontSize - baseUserMsgStyle.fontSize)).toBeLessThanOrEqual(1);
      expect(Math.abs(asstMsgAtUi19.fontSize - baseAsstMsgStyle.fontSize)).toBeLessThanOrEqual(1.5);

      // Reset Text size via the card's Reset button returns UI text to exact baseline.
      await app.waitFor("label:Reset text size to default");
      await app.press("label:Reset text size to default");
      await app.waitUntil(() => stateText().includes('"uiFontSize":13'));
      expect(app.spanStyle("text:Interface sample label").fontSize).toBe(baseUiTextStyle.fontSize);

      // Change Message text size to 20pt while UI text size stays 13pt:
      // User & assistant message text grow independently without altering UI text size.
      await app.press("Preset Ui13 Body20");
      await app.waitUntil(() => stateText().includes('"bodyFontSize":20'));
      const userMsgAtBody20 = app.spanStyle(
        "text:Check that message text size stays independent of UI text size.",
      );
      const asstMsgAtBody20 = app.spanStyle("text:Assistant body paragraph");
      expect(userMsgAtBody20.fontSize).toBeGreaterThan(baseUserMsgStyle.fontSize);
      expect(asstMsgAtBody20.fontSize).toBeGreaterThan(baseAsstMsgStyle.fontSize);
      expect(app.spanStyle("text:Interface sample label").fontSize).toBe(baseUiTextStyle.fontSize);

      // Reset Message text size restores exact baseline.
      await app.waitFor("label:Reset message text size to default");
      await app.press("label:Reset message text size to default");
      await app.waitUntil(() => stateText().includes('"bodyFontSize":14'));
      expect(
        app.spanStyle("text:Check that message text size stays independent of UI text size.").fontSize,
      ).toBe(baseUserMsgStyle.fontSize);
      expect(app.spanStyle("text:Assistant body paragraph").fontSize).toBe(
        baseAsstMsgStyle.fontSize,
      );

      // Select installed fonts via dropdowns and confirm theme font tokens & real Text fontFamily update immediately.
      await app.press("label:Interface font");
      await app.waitFor("Georgia");
      await app.press("Georgia");
      await app.waitUntil(() => stateText().includes('"tokenSans":"Georgia"'));
      expect(app.spanStyle("text:Interface sample label").fontFamily).toBe("Georgia");

      await app.press("label:Code font");
      await app.waitFor("Fira Code");
      await app.press("Fira Code");
      await app.waitUntil(() => stateText().includes('"tokenMono":"Fira Code"'));

      // Missing font warns and falls back to default font token.
      await app.press("Preset Missing Font");
      await app.waitFor('Font "NonExistentFontXYZ" is not installed — using system default');
      await app.waitFor('Font "MissingMonoXYZ" is not installed — using system default');
      expect(stateText()).not.toContain('"tokenSans":"NonExistentFontXYZ"');
      expect(stateText()).not.toContain('"tokenMono":"MissingMonoXYZ"');

      // Bad / out-of-range values clamp safely without breaking controls.
      await app.press("Preset Bad Values");
      await app.waitUntil(() => {
        const raw = stateText();
        return (
          raw.includes('"uiFontSize":13') &&
          raw.includes('"bodyFontSize":21') &&
          raw.includes('"codeFontSize":9') &&
          raw.includes('"uiDensity":"default"')
        );
      });

      // Full restore back to defaults matches exact baseline geometry and typography.
      await app.press("Preset Default");
      await app.waitUntil(() => stateText().includes('"bodyFontSize":14'));
      expect(app.layout("id:probe-button-md")?.height).toBe(baseBtn.height);
      expect(app.spanStyle("text:Interface sample label").fontSize).toBe(baseUiTextStyle.fontSize);
    } finally {
      resetAppearancePreferences();
      app.dispose();
    }
  });
});

describe("Extreme size layout overflow checks (1280x800 and 900x600)", () => {
  const VIEWPORTS = [
    { width: 1280, height: 800 },
    { width: 900, height: 600 },
  ] as const;

  const EXTREMES = [
    { name: "max-font + large-components", button: "Preset Max" },
    { name: "min-font + compact-components", button: "Preset Min" },
  ] as const;

  function assertInsideViewport(
    box: { x: number; y: number; width: number; height: number } | null | undefined,
    vp: { width: number; height: number },
  ) {
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(0);
    expect(box!.height).toBeGreaterThan(0);
    expect(box!.x).toBeGreaterThanOrEqual(-1);
    expect(box!.y).toBeGreaterThanOrEqual(-1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 2);
    expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 2);
  }

  for (const vp of VIEWPORTS) {
    for (const extreme of EXTREMES) {
      test(`${extreme.name} fits cleanly at ${vp.width}x${vp.height}`, async () => {
        const app = await open("appearance-size.fixture.tsx", {
          width: vp.width,
          height: vp.height,
          platform: "linux",
        });
        try {
          await app.press("Mode Shell");
          await app.waitFor("id:shell-stage");
          await app.press(extreme.button);
          await app.waitFor("label:New tab");

          // 1. Sidebar footer Settings button is visible & unclipped.
          assertInsideViewport(app.layout("label:Settings"), vp);

          // 2. Tab bar New tab button is visible & unclipped.
          assertInsideViewport(app.layout("label:New tab"), vp);

          // 3. Composer message field is visible & unclipped.
          assertInsideViewport(app.layout("label:Message"), vp);

          // 4. Open New tab menu: stays inside viewport bounds.
          await app.press("label:New tab");
          await app.waitFor("Terminal");
          assertInsideViewport(app.layout("Terminal"), vp);
          await app.keyboard.press("escape");

          // 5. Open Settings -> Appearance: typography card fits viewport width cleanly.
          await app.press("label:Settings");
          await app.waitFor("Appearance");
          await app.press("Appearance");
          await app.waitFor("id:typography-size-card");
          const card = app.layout("id:typography-size-card");
          expect(card).not.toBeNull();
          expect(card!.x).toBeGreaterThanOrEqual(0);
          expect(card!.x + card!.width).toBeLessThanOrEqual(vp.width + 2);
        } finally {
          resetAppearancePreferences();
          app.dispose();
        }
      }, 45_000);
    }
  }
});
