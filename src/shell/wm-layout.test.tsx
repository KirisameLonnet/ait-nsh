import { describe, expect, open, test } from "nsh/test";

import { DOCK_LAYOUT_VERSION } from "./dock-layout";

const ENTRY = "wm-layout.fixture.tsx";
const DESKTOP = { width: 1440, height: 900, platform: "linux" as const };

function summary(app: Awaited<ReturnType<typeof open>>): string {
  return app.texts().find((t) => t.startsWith("scope=")) ?? "";
}

function stripSummary(app: Awaited<ReturnType<typeof open>>): string {
  return app.texts().find((t) => t.startsWith("strip=")) ?? "";
}

describe("WM multi-pane layout", () => {
  test("opens default right tabs (Changes/Files/PR for Git, Files only for non-Git), allows agent in right, three columns, vertical split, and per-group + menu", async () => {
    const app = await open(ENTRY, DESKTOP);
    try {
      await app.waitFor("text:UI Foundation Bootstrap");

      // 1. First Toggle explorer on Git workspace opens Changes, Files, Pull request in right dock.
      await app.press("label:Toggle explorer");
      await app.waitUntil(() => summary(app).includes("right=panel-changes_tree,panel-files,panel-pull_request"));

      // Both center and right tab groups have their own "+" menu button!
      expect(app.count("label:New tab")).toBe(2);

      // 2. Clicking "+" in the RIGHT group and picking Agent opens the new agent IN THE RIGHT GROUP.
      await app.press("label:New tab >> nth=1");
      await app.waitFor("text:Pull request");
      await app.press("text:Agent");
      await app.waitUntil(() => {
        const s = summary(app);
        return s.includes("right=") && s.includes("panel-draft:");
      });
      const afterRightAgent = summary(app);
      expect(afterRightAgent.split("|right=")[1]).toContain("panel-draft:");

      // 3. Split center right to make 3 visible columns (center col 1, center col 2, right dock).
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane right");
      await app.press("text:Split pane right");
      await app.waitUntil(() => app.count("label:New tab") === 3);
      expect(summary(app)).toContain("axis=horizontal");

      // 4. Vertical split (down) on center pane 1.
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane down");
      await app.press("text:Split pane down");
      await app.waitUntil(() => app.count("label:New tab") === 4);

      // 5. Non-Git workspace opens ONLY Files on first Toggle explorer, and its "+" menu hides Changes / PR.
      await app.press("label:switch-host-a-plain");
      await app.waitUntil(() => summary(app).includes("scope=host-local/wks-plain"));
      await app.press("label:Toggle explorer");
      await app.waitUntil(() => summary(app).includes("right=panel-files"));
      expect(summary(app)).not.toContain("panel-changes_tree");
      expect(summary(app)).not.toContain("panel-pull_request");

      await app.press("label:New tab >> nth=0");
      await app.waitFor("text:Files");
      expect(app.texts()).not.toContain("Changes");
      expect(app.texts()).not.toContain("Pull request");
      await app.keyboard.press("escape");
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("tab right-click Move to side / Split down, cross-group drag, and empty center/right states never crash", async () => {
    const app = await open(ENTRY, DESKTOP);
    try {
      await app.waitFor("text:UI Foundation Bootstrap");

      // Open right dock (Changes, Files, Pull request).
      await app.press("label:Toggle explorer");
      await app.waitUntil(() => summary(app).includes("right=panel-changes_tree,panel-files,panel-pull_request"));

      // Close all 3 right-dock tabs -> right dock stays open with empty launcher ("No side tabs open").
      for (const label of ["label:Close Changes", "label:Close Files", "label:Close Pull request"]) {
        if (app.shows(label)) {
          await app.press(label);
        }
      }
      await app.waitFor("id:right-dock-empty");
      expect(app.texts()).toContain("Changes");
      expect(app.texts()).toContain("Files");
      expect(app.texts()).toContain("Pull request");

      // One click on Files in the empty right dock opens Files right back in the right pane!
      await app.press("text:Files");
      await app.waitUntil(() => summary(app).includes("right=panel-files"));

      // Right-click the agent tab -> Move to side puts the agent into the right dock, leaving center empty without crashing!
      await app.rightClick("text:UI Foundation Bootstrap");
      await app.waitFor("text:Move to side");
      await app.press("text:Move to side");
      await app.waitUntil(() => summary(app).includes("right=panel-files,panel-agent-foundation"));
      await app.waitFor("id:center-dock-empty");
      expect(app.texts()).toContain("No open tabs.");

      // Click "New agent" in the empty center state to reopen a center tab.
      await app.press("text:New agent");
      await app.waitUntil(() => summary(app).includes("center=panel-draft:"));

      // Drag the agent tab from the right dock back onto the center tab bar!
      const agentTab = app.layout("text:UI Foundation Bootstrap");
      const centerTab = app.layout("text:New Agent");
      expect(agentTab).not.toBeNull();
      expect(centerTab).not.toBeNull();
      await app.drag("text:UI Foundation Bootstrap", {
        x: Math.round(centerTab!.x + centerTab!.width / 2 - (agentTab!.x + agentTab!.width / 2)),
        y: Math.round(centerTab!.y + centerTab!.height / 2 - (agentTab!.y + agentTab!.height / 2)),
      });
      await app.waitUntil(() => {
        const s = summary(app);
        return s.split("|right=")[0]!.includes("panel-agent-foundation");
      });
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("strictly isolates layouts, tabs, and right-dock state across workspaces and across hosts sharing the same workspaceId", async () => {
    const app = await open(ENTRY, DESKTOP);
    try {
      await app.waitFor("text:UI Foundation Bootstrap");

      // Host A / wks-foundation: split right + open right dock.
      await app.press("label:Toggle explorer");
      await app.waitUntil(() => summary(app).includes("right=panel-changes_tree,panel-files,panel-pull_request"));
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane right");
      await app.press("text:Split pane right");
      await app.waitUntil(() => app.count("label:New tab") === 3);
      const hostAGitSummary = summary(app);

      // Switch to Host B with the EXACT SAME workspaceId ("wks-foundation"): completely untouched!
      await app.press("label:switch-host-b-same-id");
      await app.waitUntil(() => summary(app).includes("scope=host-remote/wks-foundation"));
      expect(summary(app)).toContain("center=panel-draft:remote-draft");
      expect(summary(app)).toContain("right=");
      expect(summary(app).endsWith("right=")).toBe(true);
      expect(app.count("label:New tab")).toBe(1);

      // Switch to Host A / wks-plain: also completely untouched!
      await app.press("label:switch-host-a-plain");
      await app.waitUntil(() => summary(app).includes("scope=host-local/wks-plain"));
      expect(summary(app)).toContain("center=panel-draft:plain-draft");
      expect(summary(app).endsWith("right=")).toBe(true);

      // Switch back to Host A / wks-foundation: exact 3-pane layout is restored intact!
      await app.press("label:switch-host-a-git");
      await app.waitUntil(() => summary(app) === hostAGitSummary);
      expect(app.count("label:New tab")).toBe(3);
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("restores persisted v2 layout on restart, migrates legacy v1 layout without losing splits, and recovers cleanly from corrupt storage", async () => {
    const v2Key = "ait.shell.dockLayout.v2:host-local:wks-foundation";
    const v1Key = "ait.shell.dockLayout.v1:host-local:wks-foundation";

    // 1. Restart recovery from v2 persisted storage.
    const savedV2 = JSON.stringify({
      version: DOCK_LAYOUT_VERSION,
      layout: {
        center: {
          type: "split",
          axis: "horizontal",
          children: [
            { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
            { type: "tabs", panels: ["panel-draft:d2"], activeIndex: 0 },
          ],
        },
        right: {
          layout: { type: "tabs", panels: ["panel-files"], activeIndex: 0 },
          size: 340,
          open: true,
        },
      },
      rightInitialized: true,
      rightEmptyOpen: false,
      rightSize: 340,
    });
    const seed = JSON.stringify([
      { serverId: "host-local", workspaceId: "wks-foundation", kind: "draft", id: "d2", zone: "center" },
      { serverId: "host-local", workspaceId: "wks-foundation", kind: "files", zone: "right" },
    ]);
    const restored = await open(ENTRY, {
      ...DESKTOP,
      storage: { [v2Key]: savedV2, "wm.seedPanels": seed },
    });
    try {
      await restored.waitUntil(() =>
        summary(restored).includes("center=panel-agent-foundation;panel-draft:d2|right=panel-files"),
      );
      expect(restored.count("label:New tab")).toBe(3);
    } finally {
      restored.dispose();
    }

    // 2. Legacy v1 bare DockAreaLayout migrates cleanly without losing splits.
    const legacyV1 = JSON.stringify({
      center: {
        type: "split",
        axis: "vertical",
        children: [
          { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
          { type: "tabs", panels: ["panel-draft:d2"], activeIndex: 0 },
        ],
      },
      right: {
        layout: { type: "tabs", panels: ["panel-files"], activeIndex: 0 },
        size: 320,
        open: true,
      },
    });
    const migrated = await open(ENTRY, {
      ...DESKTOP,
      storage: { [v1Key]: legacyV1, "wm.seedPanels": seed },
    });
    try {
      await migrated.waitUntil(() =>
        summary(migrated).includes("axis=vertical|center=panel-agent-foundation;panel-draft:d2|right=panel-files"),
      );
    } finally {
      migrated.dispose();
    }

      // 3. Corrupt storage falls back cleanly to default without crashing.
    const corrupt = await open(ENTRY, {
      ...DESKTOP,
      storage: { [v2Key]: "{corrupt!!json", [v1Key]: '{"center":"invalid"}' },
    });
    try {
      await corrupt.waitFor("text:UI Foundation Bootstrap");
      expect(summary(corrupt)).toContain("center=panel-agent-foundation");
    } finally {
      corrupt.dispose();
    }
  }, 60_000);

  test("closes Files, Changes, and Pull request via tab × and right-click Close, stays closed after restart, and reopens via + menu or right launcher", async () => {
    const v2Key = "ait.shell.dockLayout.v2:host-local:wks-foundation";
    const app = await open(ENTRY, DESKTOP);
    try {
      await app.waitFor("text:UI Foundation Bootstrap");

      // Open default right tabs: Changes, Files, Pull request.
      await app.press("label:Toggle explorer");
      await app.waitUntil(() =>
        summary(app).includes("right=panel-changes_tree,panel-files,panel-pull_request"),
      );

      // 1a. Close Changes via its tab × button.
      await app.press("label:Close Changes");
      await app.waitUntil(() => summary(app).includes("right=panel-files,panel-pull_request"));

      // 1b. Close Files via tab right-click -> Close.
      await app.rightClick("text:Files");
      await app.waitFor("text:Close");
      await app.press("text:Close");
      await app.waitUntil(() => summary(app).includes("right=panel-pull_request"));

      // 1c. Close Pull request via tab right-click -> Close -> empty right launcher appears.
      await app.rightClick("text:Pull request");
      await app.waitFor("text:Close");
      await app.press("text:Close");
      await app.waitFor("id:right-dock-empty");
      expect(summary(app).endsWith("right=")).toBe(true);
    } finally {
      app.dispose();
    }

    // 1d. Simulate app restart with persisted empty-initialized right dock: none of the 3 auto-reopen!
    const afterClosePersisted = JSON.stringify({
      version: DOCK_LAYOUT_VERSION,
      layout: {
        center: { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
      },
      rightInitialized: true,
      rightEmptyOpen: true,
      rightSize: 320,
    });
    const restarted = await open(ENTRY, {
      ...DESKTOP,
      storage: { [v2Key]: afterClosePersisted },
    });
    try {
      await restarted.waitFor("id:right-dock-empty");
      expect(summary(restarted).endsWith("right=")).toBe(true);

      // Toggling explorer off and back on after restart still does NOT resurrect closed default tabs.
      await restarted.press("label:Toggle explorer");
      await restarted.waitUntil(() => !restarted.shows("id:right-dock-empty"));
      await restarted.press("label:Toggle explorer");
      await restarted.waitFor("id:right-dock-empty");
      expect(summary(restarted).endsWith("right=")).toBe(true);

      // 2a. Reopen Files via the right empty launcher button.
      await restarted.press("text:Files");
      await restarted.waitUntil(() => summary(restarted).includes("right=panel-files"));

      // 2b. Reopen Changes via the right group's "+" menu.
      await restarted.press("label:New tab >> nth=1");
      await restarted.waitFor("text:Changes");
      await restarted.press("text:Changes");
      await restarted.waitUntil(() =>
        summary(restarted).includes("right=panel-files,panel-changes_tree"),
      );

      // 2c. Reopen Pull request via the right group's "+" menu.
      await restarted.press("label:New tab >> nth=1");
      await restarted.waitFor("text:Pull request");
      await restarted.press("text:Pull request");
      await restarted.waitUntil(() =>
        summary(restarted).includes("right=panel-files,panel-changes_tree,panel-pull_request"),
      );
    } finally {
      restarted.dispose();
    }
  }, 60_000);

  test("wide right pane fits Changes / Files / Pull request at natural text width without fade; narrow pane shrinks and fades", async () => {
    const v2Key = "ait.shell.dockLayout.v2:host-local:wks-foundation";
    const seed = JSON.stringify([
      { serverId: "host-local", workspaceId: "wks-foundation", kind: "changes_tree", zone: "right" },
      { serverId: "host-local", workspaceId: "wks-foundation", kind: "files", zone: "right" },
      { serverId: "host-local", workspaceId: "wks-foundation", kind: "pull_request", zone: "right" },
    ]);
    const layoutFor = (rightSize: number) =>
      JSON.stringify({
        version: DOCK_LAYOUT_VERSION,
        layout: {
          center: { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
          right: {
            layout: {
              type: "tabs",
              panels: ["panel-changes_tree", "panel-files", "panel-pull_request"],
              activeIndex: 0,
            },
            size: rightSize,
            open: true,
          },
        },
        rightInitialized: true,
        rightEmptyOpen: false,
        rightSize,
      });

    // 1. 450pt right pane (accommodating >=10pt equal optical tab insets on all 3 tabs): full natural width, zero fade.
    const wide = await open(ENTRY, {
      ...DESKTOP,
      storage: { [v2Key]: layoutFor(450), "wm.seedPanels": seed },
    });
    try {
      await wide.waitUntil(() =>
        summary(wide).includes("right=panel-changes_tree,panel-files,panel-pull_request"),
      );
      await wide.waitUntil(() => {
        const pairs = [
          ["panel-changes_tree", "Changes"],
          ["panel-files", "Files"],
          ["panel-pull_request", "Pull request"],
        ] as const;
        return pairs.every(([id, label]) => {
          const c = wide.layout(`id:tab-title-${id}`);
          const t = wide.layout(`text:${label}`);
          return c != null && t != null && c.width >= t.width;
        });
      });
      for (const [id, label] of [
        ["panel-changes_tree", "Changes"],
        ["panel-files", "Files"],
        ["panel-pull_request", "Pull request"],
      ] as const) {
        const container = wide.layout(`id:tab-title-${id}`)!;
        const text = wide.layout(`text:${label}`)!;
        expect(container.width).toBeGreaterThanOrEqual(text.width);
        expect(wide.shows(`id:tab-title-${id}-fade-end`)).toBe(false);
      }
    } finally {
      wide.dispose();
    }

    // 2. Narrow right pane (240pt): tabs cannot all fit naturally, so they shrink and fade appears.
    const narrow = await open(ENTRY, {
      ...DESKTOP,
      storage: { [v2Key]: layoutFor(240), "wm.seedPanels": seed },
    });
    try {
      await narrow.waitUntil(() =>
        summary(narrow).includes("right=panel-changes_tree,panel-files,panel-pull_request"),
      );
      await narrow.waitFor("id:tab-title-panel-pull_request-fade-end");
      expect(narrow.shows("id:tab-title-panel-pull_request-fade-end")).toBe(true);
    } finally {
      narrow.dispose();
    }
  }, 60_000);

  test("440 / 600 / 900 wide with sidebar collapsed prioritizes active tab (>=120pt), keeps + right of tab, and prevents path/tab overlap", async () => {
    for (const width of [440, 600, 900] as const) {
      const app = await open(ENTRY, { width, height: 800, platform: "macos" });
      try {
        await app.waitFor("id:chrome-tab-panel-agent-foundation");
        // Collapse sidebar when wide enough for it to be open (900pt).
        if (app.shows("text:New workspace")) {
          await app.press("label:Toggle sidebar");
          await app.waitUntil(() => !app.shows("text:New workspace"));
        }
        await app.waitFor("label:New tab");
        await app.waitUntil(() => {
          const tab = app.layout("id:chrome-tab-panel-agent-foundation");
          const plus = app.layout("label:New tab");
          return tab != null && plus != null && tab.width >= 120;
        });

        const tab = app.layout("id:chrome-tab-panel-agent-foundation")!;
        const plus = app.layout("label:New tab")!;
        const more = app.layout("label:More actions")!;
        expect(tab.width).toBeGreaterThanOrEqual(120);
        expect(tab.x + tab.width).toBeLessThanOrEqual(plus.x + 2);
        expect(plus.width).toBeGreaterThanOrEqual(20);
        expect(more.width).toBeGreaterThanOrEqual(20);

        // If the breadcrumb is visible (600 / 900pt), it must never overlap the active tab.
        const fullBreadcrumb = app.layout("label:ait-nsh, NSH UI Foundation");
        const wsOnlyBreadcrumb = app.layout("label:NSH UI Foundation");
        const breadcrumb = fullBreadcrumb ?? wsOnlyBreadcrumb;
        if (breadcrumb) {
          expect(breadcrumb.x + breadcrumb.width).toBeLessThanOrEqual(tab.x + 2);
        }
      } finally {
        app.dispose();
      }
    }
  }, 90_000);

  test("All tabs overflow picker appears only on overflow, lists pane tabs with search (>8), switches & closes per rules, and <360pt pane folds Maximize into More", async () => {
    // 1. Single tab (no overflow): no All tabs button.
    const fitting = await open(ENTRY, DESKTOP);
    try {
      await fitting.waitFor("text:UI Foundation Bootstrap");
      expect(fitting.shows("label:All tabs")).toBe(false);
    } finally {
      fitting.dispose();
    }

    // 2. 12 tabs in center + Files in right (right pane does NOT overflow; center DOES overflow).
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
    const overflow = await open(ENTRY, {
      ...DESKTOP,
      storage: { "wm.seedPanels": JSON.stringify(seededTabs) },
    });
    try {
      await overflow.waitFor("label:All tabs");
      // Only center overflows (right has just Files), so exactly 1 All tabs button appears, to the left of center's +.
      expect(overflow.count("label:All tabs")).toBe(1);
      const pickerBtn = overflow.layout("label:All tabs")!;
      const centerPlus = overflow.layout("label:New tab >> nth=0")!;
      expect(pickerBtn.x + pickerBtn.width).toBeLessThanOrEqual(centerPlus.x + 2);

      // Open All tabs -> shows search box (>8 tabs) and lists center's tabs (NOT right pane's Files).
      await overflow.press("label:All tabs");
      await overflow.waitFor("text:Session Tab 1");
      expect(overflow.texts()).toContain("UI Foundation Bootstrap");
      expect(overflow.texts()).toContain("Session Tab 11");
      expect(overflow.shows("label:Search tabs")).toBe(true);

      // Select UI Foundation Bootstrap from the picker -> switches active tab cleanly.
      await overflow.press("text:UI Foundation Bootstrap >> nth=1");
      await overflow.waitUntil(() => !overflow.shows("label:Search tabs"));

      // Open All tabs again and close Session Tab 1 via its row close button (in default pane -> closes directly).
      await overflow.press("label:All tabs");
      await overflow.waitFor("text:Session Tab 1");
      await overflow.hover("text:Session Tab 1 >> nth=1");
      await overflow.press("label:Close tab Session Tab 1");
      await overflow.waitUntil(() => !summary(overflow).includes("panel-agent:agent-extra-1,"));
      await overflow.keyboard.press("escape");
    } finally {
      overflow.dispose();
    }

    // 3. Narrow pane (<360pt) in 3-column layout: folds inline Maximize into More actions menu.
    const threeCol = await open(ENTRY, { width: 1120, height: 800, platform: "linux" });
    try {
      await threeCol.waitFor("text:UI Foundation Bootstrap");
      await threeCol.press("label:Toggle explorer");
      await threeCol.waitUntil(() => summary(threeCol).includes("right=panel-changes_tree"));
      // Right dock default size is 320pt (<360pt): inline Maximize is folded into its More actions menu.
      await threeCol.press("label:More actions >> nth=1");
      await threeCol.waitFor("text:Maximize pane");
      expect(threeCol.texts()).toContain("Maximize pane");
      await threeCol.keyboard.press("escape");
    } finally {
      threeCol.dispose();
    }
  }, 90_000);

  test("tab optical left and right insets are >=10pt, balanced, and identical across first/second and selected/unselected tabs", async () => {
    const seed = JSON.stringify([
      {
        serverId: "host-local",
        workspaceId: "wks-foundation",
        kind: "agent",
        id: "agent-second",
        title: "Second Session Tab",
        zone: "center",
      },
    ]);
    const app = await open(ENTRY, {
      ...DESKTOP,
      storage: { "wm.seedPanels": seed },
    });
    try {
      await app.waitFor("id:chrome-tab-body-panel-agent:agent-second");
      // Second tab starts active; check its left/right optical insets.
      const measureActive = (id: string) => {
        const body = app.layout(`id:chrome-tab-body-${id}`)!;
        const icon = app.layout(`id:chrome-tab-icon-${id}`)!;
        const closeIcon = app.layout(`id:chrome-tab-close-icon-${id}`)!;
        expect(body).not.toBeNull();
        expect(icon).not.toBeNull();
        expect(closeIcon).not.toBeNull();
        const leftBoxInset = icon.x - body.x;
        const rightCloseIconBoxInset = body.x + body.width - (closeIcon.x + closeIcon.width);
        // Provider/kind 14pt icon has ~0.5pt internal margin; Lucide 12pt X has ~2.5pt stroke inset.
        const leftOptical = leftBoxInset + 0.5;
        const rightOptical = rightCloseIconBoxInset + 2.5;
        return { leftBoxInset, rightCloseIconBoxInset, leftOptical, rightOptical };
      };

      const secondActive = measureActive("panel-agent:agent-second");
      expect(secondActive.leftBoxInset).toBeGreaterThanOrEqual(10);
      expect(secondActive.rightCloseIconBoxInset).toBeGreaterThanOrEqual(10);
      expect(Math.abs(secondActive.leftOptical - secondActive.rightOptical)).toBeLessThanOrEqual(1);

      // Measure first tab's left inset while unselected, then select it and confirm zero shift + identical insets.
      const firstBodyBefore = app.layout("id:chrome-tab-body-panel-agent-foundation")!;
      const firstIconBefore = app.layout("id:chrome-tab-icon-panel-agent-foundation")!;
      const firstUnselectedLeft = firstIconBefore.x - firstBodyBefore.x;

      await app.press("id:chrome-tab-panel-agent-foundation");
      await app.waitFor("id:chrome-tab-close-icon-panel-agent-foundation");

      const firstActive = measureActive("panel-agent-foundation");
      expect(firstActive.leftBoxInset).toBe(firstUnselectedLeft);
      expect(firstActive.leftBoxInset).toBe(secondActive.leftBoxInset);
      expect(firstActive.rightCloseIconBoxInset).toBe(secondActive.rightCloseIconBoxInset);
      expect(Math.abs(firstActive.leftOptical - firstActive.rightOptical)).toBeLessThanOrEqual(1);
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("sidebar toggle/breadcrumb stay fixed across sidebar open/closed, maximized pane keeps the same left gap, and strip controls share one center line", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "macos" });
    try {
      await app.waitFor("id:dock-pane-panel-agent-foundation");
      await app.waitFor("label:Toggle sidebar");

      // (a) Record sidebar toggle + breadcrumb positions with sidebar OPEN.
      const toggleOpen = app.layout("label:Toggle sidebar")!;
      const crumbOpen = app.layout("label:ait-nsh, NSH UI Foundation")!;
      expect(toggleOpen).not.toBeNull();
      expect(crumbOpen).not.toBeNull();

      // Close sidebar -> toggle and breadcrumb stay at the exact same (x, y).
      await app.press("label:Toggle sidebar");
      await app.waitUntil(() => !app.shows("text:New workspace"));
      const toggleClosed = app.layout("label:Toggle sidebar")!;
      const crumbClosed = app.layout("label:ait-nsh, NSH UI Foundation")!;
      expect(toggleClosed).not.toBeNull();
      expect(crumbClosed).not.toBeNull();
      expect(Math.abs(toggleClosed.x - toggleOpen.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(toggleClosed.y - toggleOpen.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(crumbClosed.x - crumbOpen.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(crumbClosed.y - crumbOpen.y)).toBeLessThanOrEqual(1);

      // Re-open sidebar for (b) and (c).
      await app.press("label:Toggle sidebar");
      await app.waitFor("text:New workspace");

      // Split right so we have two >=360pt panes (center left & center right) with inline Maximize buttons.
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane right");
      await app.press("text:Split pane right");
      await app.waitUntil(() => app.count("label:Maximize pane") === 2);

      const leftPane = app.layout("id:dock-pane-panel-agent-foundation")!;
      const normalMax = app.layout("label:Maximize pane >> nth=0")!;
      const normalMore = app.layout("label:More actions >> nth=0")!;
      const normalTitle = app.layout("id:tab-title-panel-agent-foundation")!;
      const centerY = (box: { y: number; height: number }) => box.y + box.height / 2;

      // (c) Tab title, Maximize, and More share one vertical center line in normal layout.
      expect(Math.abs(centerY(normalMax) - centerY(normalTitle))).toBeLessThanOrEqual(1.5);
      expect(Math.abs(centerY(normalMore) - centerY(normalTitle))).toBeLessThanOrEqual(1.5);

      // Maximize the RIGHT (inset) pane -> (b) its left edge matches the leftmost pane (no 8pt extra gap),
      // and (c) Restore / More keep the exact same vertical center line as normal top row and tab title!
      await app.press("label:Maximize pane >> nth=1");
      await app.waitFor("label:Restore pane");
      const rightDraftPanelId = summary(app).split("center=")[1]?.split("|")[0]?.split(";")[1]?.split(",")[0];
      expect(rightDraftPanelId).toBeTruthy();
      const zoomedPane = app.layout(`id:dock-pane-${rightDraftPanelId}`)!;
      const zoomedRestore = app.layout("label:Restore pane")!;
      const zoomedMore = app.layout("label:More actions")!;
      const zoomedTitle = app.layout(`id:tab-title-${rightDraftPanelId}`)!;

      expect(Math.abs(zoomedPane.x - leftPane.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(centerY(zoomedRestore) - centerY(zoomedTitle))).toBeLessThanOrEqual(1.5);
      expect(Math.abs(centerY(zoomedMore) - centerY(zoomedTitle))).toBeLessThanOrEqual(1.5);
      expect(Math.abs(centerY(zoomedRestore) - centerY(normalMax))).toBeLessThanOrEqual(1);
      expect(Math.abs(centerY(zoomedMore) - centerY(normalMore))).toBeLessThanOrEqual(1);
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("scrolled tab strip fades each overflowing end and stops fading once scrolled to that end; top-left corner follows geometry", async () => {
    const seededTabs = Array.from({ length: 15 }, (_, i) => ({
      serverId: "host-local",
      workspaceId: "wks-foundation",
      kind: "agent" as const,
      id: `scroll-tab-${i + 1}`,
      title: `Scroll Tab ${i + 1}`,
      zone: "center" as const,
    }));
    const app = await open(ENTRY, {
      width: 1000,
      height: 800,
      platform: "linux" as const,
      storage: { "wm.seedPanels": JSON.stringify(seededTabs) },
    });
    try {
      // Initially scrolled to the far right (scroll-tab-15 active): left fades, right does NOT fade.
      await app.waitUntil(() => stripSummary(app).includes("panel-agent:scroll-tab-15:L1R0:"));
      const atRight = stripSummary(app);
      expect(atRight).toContain("L1R0:");
      expect(atRight).not.toContain(":FL0");
      expect(atRight).toContain("FR0:");

      // Select the SECOND tab (Scroll Tab 1) from the far right -> reveals flush to the left edge:
      // more tabs on BOTH sides (L1R1, both ends fade), AND top-left corner becomes square (CSR) by geometry!
      await app.waitFor("label:All tabs");
      await app.press("label:All tabs");
      await app.waitFor("label:Search tabs");
      await app.press("text:Scroll Tab 1 >> nth=1");
      await app.waitUntil(() => stripSummary(app).includes("panel-agent:scroll-tab-1:L1R1:"));
      const atMiddle = stripSummary(app);
      expect(atMiddle).not.toContain(":FL0");
      expect(atMiddle).not.toContain("FR0:");
      expect(atMiddle).toContain(":CSR");

      // Select the very first tab via All tabs -> scrolled to far left: left does NOT fade, right DOES fade, and top-left corner is square (CSR).
      await app.press("label:All tabs");
      await app.waitFor("label:Search tabs");
      await app.press("text:UI Foundation Bootstrap >> nth=1");
      await app.waitUntil(() => stripSummary(app).includes("panel-agent-foundation:L0R1:"));
      const atLeft = stripSummary(app);
      expect(atLeft).toContain("L0R1:");
      expect(atLeft).toContain(":FL0");
      expect(atLeft).not.toContain("FR0:");
      expect(atLeft).toContain(":CSR");

      // Collapse sidebar while first tab is active -> prefix pushes first tab right of cornerRadius -> top-left corner becomes rounded (CRR)!
      await app.press("label:Toggle sidebar");
      await app.waitUntil(() => stripSummary(app).includes("panel-agent-foundation:") && stripSummary(app).includes(":CRR"));
      expect(stripSummary(app)).toContain(":CRR");
    } finally {
      app.dispose();
    }
  }, 60_000);

  test("Close pane appears in non-default pane menus (never top-left default), relocates sessions to default strip, and closes non-sessions", async () => {
    const seed = JSON.stringify([
      {
        serverId: "host-local",
        workspaceId: "wks-foundation",
        kind: "agent",
        id: "side-session",
        title: "Side Session",
        zone: "right",
      },
      {
        serverId: "host-local",
        workspaceId: "wks-foundation",
        kind: "files",
        zone: "right",
      },
    ]);
    const app = await open(ENTRY, {
      ...DESKTOP,
      storage: { "wm.seedPanels": seed },
    });
    try {
      await app.waitFor("text:Side Session");
      await app.rightClick("text:Side Session");
      await app.waitFor("text:Move to side");
      await app.press("text:Move to side");
      await app.waitUntil(() =>
        summary(app).includes("right=panel-files,panel-agent:side-session"),
      );

      // Default top-left pane menu does NOT show "Close pane".
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane right");
      expect(app.texts()).not.toContain("Close pane");
      await app.keyboard.press("escape");

      // Non-default right pane menu DOES show "Close pane".
      await app.press("label:More actions >> nth=1");
      await app.waitFor("text:Close pane");
      await app.press("text:Close pane");

      // Right pane collapses completely; Side Session relocates to default strip; Files closes cleanly.
      await app.waitUntil(() => summary(app).endsWith("right="));
      expect(summary(app)).toContain("center=panel-agent-foundation,panel-agent:side-session");
      expect(summary(app)).not.toContain("panel-files");
      expect(app.shows("id:right-dock-empty")).toBe(false);
    } finally {
      app.dispose();
    }
  }, 60_000);
});
