import { describe, expect, open, test } from "nsh/test";

describe("Material You PaletteSection UI", () => {
  test("selects seed color, switches variant & contrast, edits custom hex, extracts from local image, and persists on reopen", async () => {
    const app = await open("palette.fixture.tsx", {
      width: 900,
      height: 900,
      platform: "linux",
    });

    let savedThemeId = "";
    let savedMaterial = "";

    try {
      await app.waitFor("id:palette-live-preview");
      await app.waitFor("id:appearance-palette-grid");

      // 1. Select a curated seed color ("Green")
      await app.press("id:palette-swatch-material-seed-green");
      await app.waitUntil(() =>
        app.texts().join(" ").includes('"activeId":"material-seed-green"'),
      );

      // 2. Switch style variant ("Vibrant") and contrast ("High")
      await app.press("id:palette-variant-vibrant");
      await app.waitUntil(() => app.texts().join(" ").includes('"variant":"vibrant"'));

      await app.press("High");
      await app.waitUntil(() => app.texts().join(" ").includes('"contrast":"high"'));

      // 3. Expand Custom color panel and enter a custom hex seed
      await app.press("id:palette-custom-toggle");
      await app.waitFor("id:palette-custom-panel");
      await app.clear("id:palette-hex-input");
      await app.type("id:palette-hex-input", "#d97757");
      await app.waitUntil(
        () =>
          app.texts().join(" ").includes('"activeId":"material-custom"') &&
          app.texts().join(" ").includes('"seedHex":"#d97757"'),
      );

      // 4. Extract palette candidates from the built-in small PNG image
      await app.press("id:palette-from-image-btn");
      await app.waitFor("id:palette-extracted-row");
      await app.waitFor("id:palette-extracted-0");
      await app.waitFor("id:palette-extracted-1");
      await app.waitFor("id:palette-extracted-2");

      // Tap the second extracted candidate and verify active seed updates
      await app.press("id:palette-extracted-1");
      await app.waitUntil(() => !app.texts().join(" ").includes('"seedHex":"#d97757"'));

      const stateText = app.texts().find((t) => t.startsWith("palette:"))!;
      const state = JSON.parse(stateText.slice("palette:".length)) as {
        activeId: string;
        seedHex: string;
        variant: string;
        contrast: string;
      };
      expect(state.activeId).toBe("material-custom");
      expect(state.seedHex).toMatch(/^#[0-9a-f]{6}$/);
      expect(state.variant).toBe("vibrant");
      expect(state.contrast).toBe("high");

      savedThemeId = state.activeId;
      savedMaterial = JSON.stringify({
        seedHex: state.seedHex,
        variant: state.variant,
        contrast: state.contrast,
      });
    } finally {
      app.dispose();
    }

    // 5. Reopen with persisted Storage and verify full selection restores
    const reopened = await open("palette.fixture.tsx", {
      width: 900,
      height: 900,
      platform: "linux",
      storage: {
        "ait.theme.activeId.v1": savedThemeId,
        "ait.theme.material.v1": savedMaterial,
      },
    });
    try {
      await reopened.waitFor("id:palette-live-preview");
      const parsedSaved = JSON.parse(savedMaterial) as { seedHex: string };
      await reopened.waitUntil(
        () =>
          reopened.texts().join(" ").includes('"activeId":"material-custom"') &&
          reopened.texts().join(" ").includes(`"seedHex":"${parsedSaved.seedHex}"`) &&
          reopened.texts().join(" ").includes('"variant":"vibrant"') &&
          reopened.texts().join(" ").includes('"contrast":"high"'),
      );
    } finally {
      reopened.dispose();
    }
  });

  test("restores legacy ely-* selection and falls back cleanly on corrupted storage", async () => {
    const legacy = await open("palette.fixture.tsx", {
      width: 900,
      height: 900,
      platform: "linux",
      storage: {
        "ait.theme.activeId.v1": "ely-emerald",
      },
    });
    try {
      await legacy.waitFor("id:palette-live-preview");
      await legacy.waitUntil(() => legacy.texts().join(" ").includes('"activeId":"ely-emerald"'));
    } finally {
      legacy.dispose();
    }

    const corrupt = await open("palette.fixture.tsx", {
      width: 900,
      height: 900,
      platform: "linux",
      storage: {
        "ait.theme.activeId.v1": "does-not-exist",
        "ait.theme.material.v1": "{not valid json",
      },
    });
    try {
      await corrupt.waitFor("id:palette-live-preview");
      await corrupt.waitUntil(
        () =>
          corrupt.texts().join(" ").includes('"activeId":"ait-quiet-default"') &&
          corrupt.texts().join(" ").includes('"variant":"tonal-spot"') &&
          corrupt.texts().join(" ").includes('"contrast":"standard"'),
      );
    } finally {
      corrupt.dispose();
    }
  });

  test("renders mobile horizontal swatch rows without horizontal overflow", async () => {
    const mobile = await open("palette.fixture.tsx", {
      width: 420,
      height: 820,
      platform: "ios",
    });
    try {
      await mobile.waitFor("id:palette-live-preview");
      await mobile.waitFor("id:appearance-palette-grid");
      const preview = mobile.layout("id:palette-live-preview")!;
      const grid = mobile.layout("id:appearance-palette-grid")!;
      expect(preview).not.toBeNull();
      expect(grid).not.toBeNull();
      expect(preview.x + preview.width).toBeLessThanOrEqual(420);
      expect(grid.x + grid.width).toBeLessThanOrEqual(420);
    } finally {
      mobile.dispose();
    }
  });
});
