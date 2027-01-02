import { describe, open, test } from "nsh/test";

import { SHOTS_DIR } from "../../scripts/shots/out.generated";

const WM_ENTRY = "wm-layout.fixture.tsx";
const GRADIENT_ENTRY = "zz-tab-polish.fixture.tsx";
const SCHEMES = ["dark", "light"] as const;

describe("narrow tabs + items 8-11 shots", () => {
  test("narrow-tabs refreshed shots", async () => {
    const narrow = await open(WM_ENTRY, { width: 440, height: 760, colorScheme: "dark" });
    try {
      await narrow.waitFor("id:chrome-tab-panel-agent-foundation");
      for (const scheme of SCHEMES) {
        await narrow.setColorScheme(scheme);
        await narrow.screenshot(`${SHOTS_DIR}/narrow-440-${scheme}.png`);
      }
    } finally {
      narrow.dispose();
    }

    const threeCol = await open(WM_ENTRY, { width: 1280, height: 800, colorScheme: "dark" });
    try {
      await threeCol.waitFor("text:UI Foundation Bootstrap");
      await threeCol.press("label:Toggle explorer");
      await threeCol.waitFor("text:Changes");
      await threeCol.press("label:More actions >> nth=0");
      await threeCol.waitFor("text:Split pane right");
      await threeCol.press("text:Split pane right");
      await threeCol.waitUntil(() => threeCol.count("label:New tab") === 3);
      for (const scheme of SCHEMES) {
        await threeCol.setColorScheme(scheme);
        await threeCol.screenshot(`${SHOTS_DIR}/three-columns-${scheme}.png`);
      }
    } finally {
      threeCol.dispose();
    }

    const seededTabs = [
      ...Array.from({ length: 11 }, (_, i) => ({
        serverId: "host-local",
        workspaceId: "wks-foundation",
        kind: "agent" as const,
        id: `agent-extra-${i + 1}`,
        title: `Session Tab ${i + 1}`,
        zone: "center" as const,
      })),
      {
        serverId: "host-local",
        workspaceId: "wks-foundation",
        kind: "files" as const,
        zone: "right" as const,
      },
    ];
    const twelve = await open(WM_ENTRY, {
      width: 1280,
      height: 800,
      colorScheme: "dark",
      storage: { "wm.seedPanels": JSON.stringify(seededTabs) },
    });
    try {
      await twelve.waitFor("label:All tabs");
      for (const scheme of SCHEMES) {
        await twelve.setColorScheme(scheme);
        await twelve.screenshot(`${SHOTS_DIR}/twelve-tabs-${scheme}.png`);
      }
      await twelve.press("label:All tabs");
      await twelve.waitFor("label:Search tabs");
      for (const scheme of SCHEMES) {
        await twelve.setColorScheme(scheme);
        await twelve.screenshot(`${SHOTS_DIR}/twelve-tabs-picker-${scheme}.png`);
      }
    } finally {
      twelve.dispose();
    }
  }, 120_000);

  test("gradient-base corners, scrolled strip ends, split panes, and tab margins", async () => {
    const scrollTabs = Array.from({ length: 12 }, (_, i) => ({
      kind: "agent" as const,
      id: `grad-tab-${i + 1}`,
      title: `Session Tab ${i + 1}`,
      providerId: "claude",
      zone: "center" as const,
    }));

    // 1. Scrolled strip over strong two-color gradient base:
    //    (a) last tab at right edge, (b) second tab scrolled to left edge, (c) first tab selected.
    const app = await open(GRADIENT_ENTRY, {
      width: 1000,
      height: 600,
      colorScheme: "dark",
      storage: { "zz.seedPanels": JSON.stringify(scrollTabs) },
    });
    try {
      await app.waitFor("label:All tabs");
      // (a) Last tab (grad-tab-12) at the far right edge -> left fades, right clear.
      for (const scheme of SCHEMES) {
        await app.setColorScheme(scheme);
        await app.screenshot(`${SHOTS_DIR}/grad-last-right-${scheme}.png`);
      }

      // (b) Second tab (grad-tab-1) selected from far right -> scrolled flush to left edge, both ends fade, square top-left corner!
      await app.press("label:All tabs");
      await app.waitFor("label:Search tabs");
      await app.press("text:Session Tab 1 >> nth=1");
      await app.waitUntil(() => !app.shows("label:Search tabs"));
      for (const scheme of SCHEMES) {
        await app.setColorScheme(scheme);
        await app.screenshot(`${SHOTS_DIR}/grad-second-left-${scheme}.png`);
      }

      // (c) First tab (UI Foundation Bootstrap) selected -> scrolled to left end, right fades, left clear, square top-left corner!
      await app.press("label:All tabs");
      await app.waitFor("label:Search tabs");
      await app.press("text:UI Foundation Bootstrap >> nth=1");
      await app.waitUntil(() => !app.shows("label:Search tabs"));
      for (const scheme of SCHEMES) {
        await app.setColorScheme(scheme);
        await app.screenshot(`${SHOTS_DIR}/grad-first-tab-${scheme}.png`);
      }
    } finally {
      app.dispose();
    }

    // 2. Split panes over strong gradient base (center split + right dock).
    const split = await open(GRADIENT_ENTRY, {
      width: 1200,
      height: 640,
      colorScheme: "dark",
      storage: {
        "zz.seedPanels": JSON.stringify([
          { kind: "agent", id: "grad-claude", title: "Claude Session", providerId: "claude", zone: "center" },
          { kind: "changes_tree", zone: "right" },
          { kind: "files", zone: "right" },
          { kind: "pull_request", zone: "right" },
        ]),
      },
    });
    try {
      await split.waitFor("id:chrome-tab-panel-agent:grad-claude");
      // First shoot 2-tab margin comparison (second tab selected with Claude starburst icon).
      for (const scheme of SCHEMES) {
        await split.setColorScheme(scheme);
        await split.screenshot(`${SHOTS_DIR}/margins-second-${scheme}.png`);
      }
      // Select first tab for margin comparison.
      await split.press("id:chrome-tab-panel-agent-foundation");
      await split.waitFor("id:chrome-tab-close-icon-panel-agent-foundation");
      for (const scheme of SCHEMES) {
        await split.setColorScheme(scheme);
        await split.screenshot(`${SHOTS_DIR}/margins-first-${scheme}.png`);
      }
      // Split center right to capture 3-column split panes over gradient base.
      await split.press("label:More actions >> nth=0");
      await split.waitFor("text:Split pane right");
      await split.press("text:Split pane right");
      await split.waitUntil(() => split.count("label:New tab") === 3);
      for (const scheme of SCHEMES) {
        await split.setColorScheme(scheme);
        await split.screenshot(`${SHOTS_DIR}/grad-split-panes-${scheme}.png`);
      }
    } finally {
      split.dispose();
    }
  }, 120_000);
});
