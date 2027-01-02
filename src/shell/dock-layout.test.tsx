import { describe, expect, test } from "nsh/test";

import {
  applyViewportConstraintsToDockLayout,
  canDesktopAppSidebarShare,
  clampSplitSizes,
  MIN_DESKTOP_CENTER_WIDTH,
  MIN_EXPLORER_SIDEBAR_WIDTH,
  MIN_PANE_COLUMN_WIDTH,
  resolveDesktopAppContentMinimum,
  resolveDesktopSidebarWidth,
  resolveExplorerSidebarWidth,
  shouldYieldExplorerToNavigation,
} from "./desktop-layout";
import {
  closeDocks,
  closePaneInLayout,
  closeTabsInLayout,
  dedupeLayoutGroups,
  defaultSessionKey,
  defaultTabGroup,
  displayedPanels,
  DOCK_LAYOUT_VERSION,
  filterLayoutToPanels,
  isInDefaultTabGroup,
  keepDockOpenState,
  keepRequestedDockSize,
  movePanelToGroup,
  movePanelToZone,
  moveTab,
  neighborPanel,
  parsePersistedWorkspaceLayout,
  pickedPanel,
  reconcileLayout,
  regionOfPanel,
  serializeWorkspaceLayout,
  splitOff,
  tabGroups,
} from "./dock-layout";
import { computeNaturalTabWidths } from "./DesktopShell";
import { chromeTabChromeWidth, TAB_PADDING_LEFT, TAB_PADDING_RIGHT } from "./ChromeTab";
import { resolveStatusBarDensity } from "./StatusBar";
import {
  allocateHeaderPrefixBudget,
  computePaneTopCorners,
  computePrefixTitleBarPaddingLeft,
  computeTabEdgeFade,
  computeTabStripMask,
  isPaneNarrowForInlineMaximize,
} from "./tab-bar-layout";

const center = (panelId: string) => ({ panelId, zone: "center" as const });
const right = (panelId: string) => ({ panelId, zone: "right" as const });
const bottom = (panelId: string) => ({ panelId, zone: "bottom" as const });

describe("dock layout", () => {
  test("places panels by zone and displays the selected one", () => {
    const layout = reconcileLayout(undefined, [center("a"), center("b"), right("files")], {
      activeId: "b",
    });
    expect(tabGroups(layout).map((g) => g.panels.join(","))).toEqual(["a,b", "files"]);
    expect(displayedPanels(layout)).toEqual(["b", "files"]);
    expect(layout.right?.open).toBe(true);
    expect(layout.bottom).toBe(undefined);
  });

  test("returns the saved layout itself when nothing changed", () => {
    const panels = [center("a"), right("files")];
    const first = reconcileLayout(undefined, panels, { activeId: "a" });
    expect(reconcileLayout(first, panels, { activeId: "a" })).toBe(first);
  });

  test("drops closed panels and the docks they empty", () => {
    const first = reconcileLayout(undefined, [center("a"), center("b"), right("files")], {
      activeId: "b",
    });
    const next = reconcileLayout(first, [center("b")], { activeId: "b" });
    expect(displayedPanels(next)).toEqual(["b"]);
    expect(next.right).toBe(undefined);
    // The saved layout is not edited in place.
    expect(tabGroups(first).map((g) => g.panels.join(","))).toEqual(["a,b", "files"]);
  });

  test("a tab press picks that tab, a drag between groups picks nothing", () => {
    const group = (panels: string[], activeIndex: number) => ({
      type: "tabs" as const,
      panels,
      activeIndex,
    });
    const split = (...children: ReturnType<typeof group>[]) => ({
      center: { type: "split" as const, axis: "horizontal" as const, children },
    });
    const before = split(group(["x", "y"], 0), group(["z", "w"], 0));
    expect(pickedPanel(before, split(group(["x", "y"], 0), group(["z", "w"], 1)))).toBe("w");
    // x dragged into the other group: y is newly shown but was not chosen.
    expect(pickedPanel(before, split(group(["y"], 0), group(["z", "w", "x"], 2)))).toBe(undefined);
  });

  test("focus mode hides docks and keeps what was open", () => {
    const saved = reconcileLayout(undefined, [center("a"), right("files")], { activeId: "a" });
    const hidden = closeDocks(saved);
    expect(hidden.right?.open).toBe(false);
    expect(keepDockOpenState(hidden, saved).right?.open).toBe(true);
  });

  test("selecting a panel in a closed dock opens it only when asked", () => {
    const panels = [center("a"), right("files")];
    const hidden = closeDocks(reconcileLayout(undefined, panels, { activeId: "a" }));
    expect(reconcileLayout(hidden, panels, { activeId: "files" }).right?.open).toBe(false);
    expect(
      reconcileLayout(hidden, panels, { activeId: "files", reveal: true }).right?.open,
    ).toBe(true);
  });

  test("supports splitting, moving, and anchoring panels in center, right, and bottom regions", () => {
    const base = reconcileLayout(
      undefined,
      [center("a1"), center("a2"), right("files"), right("changes"), bottom("term1"), bottom("term2")],
      { activeId: "a1" },
    );

    // Split in center (right), right dock (down), and bottom dock (right).
    const s1 = splitOff(base, "a2", "right");
    expect(regionOfPanel(s1, "a2")).toBe("center");
    expect(tabGroups({ center: s1.center }).map((g) => g.panels.join(","))).toEqual(["a1", "a2"]);

    const s2 = splitOff(s1, "changes", "down");
    expect(s2.right?.layout.type).toBe("split");
    expect(tabGroups({ center: s2.right!.layout }).map((g) => g.panels.join(","))).toEqual([
      "files",
      "changes",
    ]);

    const s3 = splitOff(s2, "term2", "right");
    expect(tabGroups({ center: s3.bottom!.layout }).map((g) => g.panels.join(","))).toEqual([
      "term1",
      "term2",
    ]);

    // Cross-region neighbor lookup & tab movement.
    expect(neighborPanel(s3, "a2", "right")).toBe("files");
    expect(neighborPanel(s3, "files", "left")).toBe("a2");
    expect(neighborPanel(s3, "files", "down")).toBe("changes");

    // Move an agent directly into the right dock, and move Files into center pane 2.
    const movedRight = movePanelToZone(s3, "a1", "right");
    expect(regionOfPanel(movedRight, "a1")).toBe("right");
    expect(movedRight.right?.open).toBe(true);

    const movedToGroup = movePanelToGroup(movedRight, "files", "a2");
    expect(regionOfPanel(movedToGroup, "files")).toBe("center");
    expect(tabGroups({ center: movedToGroup.center }).map((g) => g.panels.join(","))).toEqual([
      "a2,files",
    ]);

    // Reconcile with anchorId inside the right dock places the new panel into that right group.
    const anchored = reconcileLayout(
      s2,
      [
        center("a1"),
        center("a2"),
        right("files"),
        right("changes"),
        right("agent-in-side"),
        bottom("term1"),
        bottom("term2"),
      ],
      { activeId: "agent-in-side", anchorId: "changes", reveal: true },
    );
    expect(tabGroups({ center: anchored.right!.layout }).map((g) => g.panels.join(","))).toEqual([
      "files",
      "changes,agent-in-side",
    ]);

    // moveTab across center -> right boundary.
    const singleCenter = reconcileLayout(undefined, [center("x"), right("y")], { activeId: "x" });
    const crossed = moveTab(singleCenter, "x", "right");
    expect(regionOfPanel(crossed, "x")).toBe("right");
    expect(tabGroups({ center: crossed.center })).toEqual([]);
  });

  test("filterLayoutToPanels strips any foreign workspace panel ids", () => {
    const mixed = reconcileLayout(undefined, [center("wsA-1"), center("wsB-leak"), right("wsB-files")], {
      activeId: "wsA-1",
    });
    const clean = filterLayoutToPanels(mixed, new Set(["wsA-1"]));
    expect(tabGroups(clean).flatMap((g) => g.panels)).toEqual(["wsA-1"]);
    expect(clean.right).toBeUndefined();
  });

  test("persists v2 layout, migrates legacy v1 bare DockAreaLayout and DockNode, and rejects corrupt JSON", () => {
    const base = splitOff(
      reconcileLayout(undefined, [center("a"), center("b"), right("files")], { activeId: "b" }),
      "b",
      "down",
    );
    const serialized = serializeWorkspaceLayout({
      version: DOCK_LAYOUT_VERSION,
      layout: base,
      rightInitialized: true,
      rightEmptyOpen: false,
      rightSize: 360,
    });
    const roundTripped = parsePersistedWorkspaceLayout(serialized);
    expect(roundTripped).not.toBeNull();
    expect(roundTripped!.version).toBe(DOCK_LAYOUT_VERSION);
    expect(roundTripped!.rightInitialized).toBe(true);
    expect(roundTripped!.rightSize).toBe(360);
    expect(tabGroups(roundTripped!.layout).map((g) => g.panels.join(","))).toEqual(["a", "b", "files"]);

    // Legacy v1 bare DockAreaLayout migrates without losing splits or dock sizes.
    const legacyV1 = JSON.stringify({
      center: {
        type: "split",
        axis: "horizontal",
        children: [
          { type: "tabs", panels: ["a"], activeIndex: 0 },
          { type: "tabs", panels: ["b", "c"], activeIndex: 99 },
        ],
        sizes: [500, 400],
      },
      right: {
        layout: { type: "tabs", panels: ["files"], activeIndex: 0 },
        size: 380,
        open: false,
      },
    });
    const migrated = parsePersistedWorkspaceLayout(legacyV1);
    expect(migrated).not.toBeNull();
    expect(migrated!.version).toBe(DOCK_LAYOUT_VERSION);
    expect(migrated!.rightInitialized).toBe(true);
    expect(migrated!.rightSize).toBe(380);
    expect(migrated!.layout.right?.open).toBe(false);
    // Out-of-range activeIndex is safely clamped.
    expect(tabGroups(migrated!.layout)[1]?.activeIndex).toBe(1);

    // Legacy bare DockNode migrates cleanly.
    const bareNode = parsePersistedWorkspaceLayout(
      JSON.stringify({ type: "tabs", panels: ["solo"], activeIndex: 0 }),
    );
    expect(bareNode?.layout.center.type).toBe("split");
    expect(tabGroups(bareNode!.layout).map((g) => g.panels)).toEqual([["solo"]]);

    // Corrupt payloads return null so callers fall back to default cleanly.
    for (const bad of [
      null,
      undefined,
      "",
      "{not json",
      "[]",
      "42",
      "{}",
      JSON.stringify({ version: 99, layout: base }),
      JSON.stringify({ center: { type: "bogus" } }),
      JSON.stringify({ center: { type: "tabs", panels: [123] } }),
      JSON.stringify({ center: { type: "split", axis: "diagonal", children: [] } }),
      JSON.stringify({ center: { type: "tabs", panels: ["a"] }, right: "broken" }),
    ]) {
      expect(parsePersistedWorkspaceLayout(bad)).toBeNull();
    }
  });

  test("enforces center >= 400, right >= 240, min column width ~240, and split min size >= 0.1 at narrow widths", () => {
    expect(MIN_DESKTOP_CENTER_WIDTH).toBe(400);
    expect(MIN_EXPLORER_SIDEBAR_WIDTH).toBe(240);
    expect(MIN_PANE_COLUMN_WIDTH).toBe(240);
    // At 900px with 300px sidebar and explorer open, 900 - 300 = 600 < 640: sidebar cannot share.
    expect(
      canDesktopAppSidebarShare({
        contentMinimumWidth: resolveDesktopAppContentMinimum({
          isSettingsRoute: false,
          explorerOpen: true,
        }),
        requestedSidebarWidth: 300,
        viewportWidth: 900,
      }),
    ).toBe(false);
    expect(
      shouldYieldExplorerToNavigation({
        isCompact: false,
        explorerOpen: true,
        requestedSidebarWidth: 300,
        viewportWidth: 900,
      }),
    ).toBe(true);
    // At 960px with 300px sidebar and explorer open, 960 - 300 = 660 >= 640: both fit.
    expect(
      canDesktopAppSidebarShare({
        contentMinimumWidth: 640,
        requestedSidebarWidth: 300,
        viewportWidth: 960,
      }),
    ).toBe(true);
    // Sidebar width clamps so center keeps >= 400.
    expect(resolveDesktopSidebarWidth({ requestedWidth: 600, viewportWidth: 720 })).toBe(320);
    // Explorer clamps to >= 240 and <= container - 400.
    expect(resolveExplorerSidebarWidth({ requestedWidth: 100, containerWidth: 1200 })).toBe(240);
    expect(resolveExplorerSidebarWidth({ requestedWidth: 500, containerWidth: 700 })).toBe(300);
    // Dock layout constraints clamp right dock size and hide it if container < 640.
    const layout = reconcileLayout(undefined, [center("a"), right("files")], { activeId: "a" });
    const tightFit = applyViewportConstraintsToDockLayout(layout, 680);
    expect(tightFit.right?.open).toBe(true);
    expect(tightFit.right?.size).toBe(280);
    const tooTight = applyViewportConstraintsToDockLayout(layout, 600);
    expect(tooTight.right?.open).toBe(false);
    // Split sizes never drop below MIN_SPLIT_SIZE (0.1), and horizontal columns respect ~240pt min width.
    const clamped = clampSplitSizes([0.02, 0.98], 2)!;
    expect(clamped[0]).toBeCloseTo(0.1, 4);
    expect(clamped[1]).toBeCloseTo(0.9, 4);

    const twoCols = {
      center: {
        type: "split" as const,
        axis: "horizontal" as const,
        children: [
          { type: "tabs" as const, panels: ["a"], activeIndex: 0 },
          { type: "tabs" as const, panels: ["b"], activeIndex: 0 },
        ],
        sizes: [100, 900],
      },
    };
    const constrained = applyViewportConstraintsToDockLayout(twoCols, 1000);
    expect(constrained.center.type).toBe("split");
    if (constrained.center.type === "split") {
      expect(constrained.center.sizes![0]!).toBeGreaterThanOrEqual(239.9);
    }
  });

  test("a width the window forced never replaces the saved one", () => {
    const base = reconcileLayout(undefined, [center("a"), right("files")], { activeId: "a" });
    const saved = { ...base, right: { ...base.right!, size: 600 } };
    const shown = applyViewportConstraintsToDockLayout(saved, 700);
    expect(shown.right?.size).toBe(300);
    expect(keepRequestedDockSize(shown, shown, saved).right?.size).toBe(600);
    // Dragged while narrow: that is a choice.
    const dragged = { ...shown, right: { ...shown.right!, size: 260 } };
    expect(keepRequestedDockSize(dragged, shown, saved).right?.size).toBe(260);
  });

  test("status bar density hides lower-priority items progressively as bar narrows", () => {
    const wide = resolveStatusBarDensity(1100, "auto");
    expect(wide.showDisk).toBe(true);
    expect(wide.showSync).toBe(true);
    expect(wide.showPr).toBe(true);
    expect(wide.showDiff).toBe(true);
    expect(wide.usageMode).toBe("both");

    const medium = resolveStatusBarDensity(600, "auto");
    expect(medium.showDisk).toBe(false);
    expect(medium.showSync).toBe(false);
    expect(medium.showPr).toBe(false);
    expect(medium.showDiff).toBe(true);
    expect(medium.showCpuMem).toBe(true);
    expect(medium.usageMode).toBe("percent");

    const tight = resolveStatusBarDensity(450, "auto");
    expect(tight.showDiff).toBe(false);
    expect(tight.showCpuMem).toBe(false);
    expect(tight.showBranch).toBe(true);
  });
});

describe("default tab bar, session close relocation, and same-bar deduplication", () => {
  test("relocates closed session tab from non-default pane to end of default tab bar without stealing active tab", () => {
    const layout = {
      center: {
        type: "split" as const,
        axis: "horizontal" as const,
        children: [
          { type: "tabs" as const, panels: ["panel-agent:a1", "panel-files"], activeIndex: 0 },
          {
            type: "tabs" as const,
            panels: ["panel-agent:a2", "panel-draft:d-nonempty", "panel-draft:d-empty", "panel-changes_tree"],
            activeIndex: 0,
          },
        ],
      },
    };
    const isEmptyDraft = (id: string) => id === "panel-draft:d-empty";

    // Closing agent in non-default pane moves it to end of default pane, keeping default activeIndex=0 (a1).
    const r1 = closeTabsInLayout(layout, ["panel-agent:a2"], { isEmptyDraft });
    expect(r1.relocatedPanelIds).toEqual(["panel-agent:a2"]);
    expect(r1.closedPanelIds).toEqual([]);
    expect(r1.focusDefaultPane).toBe(false);
    expect(defaultTabGroup(r1.layout)).toMatchObject({
      panels: ["panel-agent:a1", "panel-files", "panel-agent:a2"],
      activeIndex: 0,
    });

    // Closing non-empty draft in non-default pane relocates it too; closing empty draft closes directly.
    const r2 = closeTabsInLayout(r1.layout, ["panel-draft:d-nonempty", "panel-draft:d-empty"], {
      isEmptyDraft,
    });
    expect(r2.relocatedPanelIds).toEqual(["panel-draft:d-nonempty"]);
    expect(r2.closedPanelIds).toEqual(["panel-draft:d-empty"]);
    expect(defaultTabGroup(r2.layout)).toMatchObject({
      panels: ["panel-agent:a1", "panel-files", "panel-agent:a2", "panel-draft:d-nonempty"],
      activeIndex: 0,
    });
  });

  test("closing an entire non-default pane relocates sessions, closes non-sessions & empty drafts, collapses pane, and focuses default", () => {
    const layout = {
      center: {
        type: "split" as const,
        axis: "horizontal" as const,
        children: [
          { type: "tabs" as const, panels: ["panel-agent:a1", "panel-agent:a0"], activeIndex: 1 },
          {
            type: "tabs" as const,
            panels: [
              "panel-agent:a2",
              "panel-draft:d-text",
              "panel-draft:d-blank",
              "panel-files",
              "panel-terminal:t1",
              "panel-browser:b1",
            ],
            activeIndex: 0,
          },
        ],
      },
    };
    const res = closePaneInLayout(layout, 1, {
      isEmptyDraft: (id) => id === "panel-draft:d-blank",
    });
    expect(res.relocatedPanelIds).toEqual(["panel-agent:a2", "panel-draft:d-text"]);
    expect(res.closedPanelIds).toEqual([
      "panel-draft:d-blank",
      "panel-files",
      "panel-terminal:t1",
      "panel-browser:b1",
    ]);
    expect(res.focusDefaultPane).toBe(true);
    expect(res.defaultActivePanelId).toBe("panel-agent:a0");
    expect(tabGroups(res.layout)).toHaveLength(1);
    expect(defaultTabGroup(res.layout)).toMatchObject({
      panels: ["panel-agent:a1", "panel-agent:a0", "panel-agent:a2", "panel-draft:d-text"],
      activeIndex: 1,
    });
  });

  test("deduplicates when relocating a session already present in the default tab bar (keeps existing position & active tab)", () => {
    const layout = {
      center: {
        type: "split" as const,
        axis: "horizontal" as const,
        children: [
          { type: "tabs" as const, panels: ["panel-agent:a1", "panel-agent:a2"], activeIndex: 1 },
          { type: "tabs" as const, panels: ["panel-agent:a1#copy"], activeIndex: 0 },
        ],
      },
    };
    const res = closeTabsInLayout(layout, ["panel-agent:a1#copy"]);
    expect(res.relocatedPanelIds).toEqual([]);
    expect(res.dedupedPanelIds).toEqual(["panel-agent:a1#copy"]);
    expect(res.closedPanelIds).toEqual([]);
    expect(res.focusDefaultPane).toBe(true);
    expect(res.defaultActivePanelId).toBe("panel-agent:a2");
    expect(defaultTabGroup(res.layout)).toMatchObject({
      panels: ["panel-agent:a1", "panel-agent:a2"],
      activeIndex: 1,
    });
  });

  test("top-left default tab bar updates dynamically when the top-left pane is closed, and lone pane closes directly", () => {
    // Nested split: horizontal([vertical([topLeft, bottomLeft]), rightCol])
    const layout = {
      center: {
        type: "split" as const,
        axis: "horizontal" as const,
        children: [
          {
            type: "split" as const,
            axis: "vertical" as const,
            children: [
              { type: "tabs" as const, panels: ["panel-agent:tl"], activeIndex: 0 },
              { type: "tabs" as const, panels: ["panel-agent:bl"], activeIndex: 0 },
            ],
          },
          { type: "tabs" as const, panels: ["panel-agent:rc"], activeIndex: 0 },
        ],
      },
    };
    expect(defaultTabGroup(layout)?.panels).toEqual(["panel-agent:tl"]);
    expect(isInDefaultTabGroup(layout, "panel-agent:tl")).toBe(true);
    expect(isInDefaultTabGroup(layout, "panel-agent:bl")).toBe(false);

    // Close the top-left pane -> closes directly (rule 3), and bottomLeft becomes the new top-left default!
    const afterTopLeft = closeTabsInLayout(layout, ["panel-agent:tl"]);
    expect(afterTopLeft.closedPanelIds).toEqual(["panel-agent:tl"]);
    expect(afterTopLeft.relocatedPanelIds).toEqual([]);
    expect(defaultTabGroup(afterTopLeft.layout)?.panels).toEqual(["panel-agent:bl"]);

    // Now closing agent in rightCol relocates it to the NEW default tab bar (bottomLeft)!
    const afterRight = closeTabsInLayout(afterTopLeft.layout, ["panel-agent:rc"]);
    expect(afterRight.relocatedPanelIds).toEqual(["panel-agent:rc"]);
    expect(afterRight.focusDefaultPane).toBe(true);
    expect(defaultTabGroup(afterRight.layout)?.panels).toEqual(["panel-agent:bl", "panel-agent:rc"]);

    // Now only one pane remains (default pane) -> closing a session tab closes directly (rule 7).
    const afterLone = closeTabsInLayout(afterRight.layout, ["panel-agent:rc"]);
    expect(afterLone.closedPanelIds).toEqual(["panel-agent:rc"]);
    expect(afterLone.relocatedPanelIds).toEqual([]);
    expect(defaultTabGroup(afterLone.layout)?.panels).toEqual(["panel-agent:bl"]);
  });

  test("preserves cross-pane duplicates, deduplicates same-bar drag/move (keeping existing position & selecting it), and dedupes on disk load", () => {
    // Two panes holding copies of the same session are allowed and left untouched.
    const crossPane = {
      center: {
        type: "split" as const,
        axis: "horizontal" as const,
        children: [
          { type: "tabs" as const, panels: ["panel-agent:a1", "panel-files"], activeIndex: 1 },
          { type: "tabs" as const, panels: ["panel-agent:a1#copy", "panel-agent:a2"], activeIndex: 0 },
        ],
      },
    };
    expect(dedupeLayoutGroups(crossPane, defaultSessionKey)).toBe(crossPane);

    // Moving the copy into pane 0 keeps panel-agent:a1 at index 0 and selects it (activeIndex=0).
    const moved = movePanelToGroup(crossPane, "panel-agent:a1#copy", "panel-files");
    expect(tabGroups(moved)[0]).toMatchObject({
      panels: ["panel-agent:a1", "panel-files"],
      activeIndex: 0,
    });
    expect(tabGroups(moved)[1]).toMatchObject({
      panels: ["panel-agent:a2"],
      activeIndex: 0,
    });

    // Simulated drag drop: DockArea places panel-agent:a1#copy at the end of pane 0 as active -> dedupe keeps index 0 & selects it!
    const afterDrop = dedupeLayoutGroups({
      center: {
        type: "split",
        axis: "horizontal",
        children: [
          {
            type: "tabs",
            panels: ["panel-agent:a1", "panel-files", "panel-agent:a1#copy"],
            activeIndex: 2,
          },
          { type: "tabs", panels: ["panel-agent:a2"], activeIndex: 0 },
        ],
      },
    });
    expect(tabGroups(afterDrop)[0]).toMatchObject({
      panels: ["panel-agent:a1", "panel-files"],
      activeIndex: 0,
    });

    // Disk load (rule 6): same-bar duplicates are cleaned up, while cross-pane duplicates stay intact!
    const rawDisk = JSON.stringify({
      version: DOCK_LAYOUT_VERSION,
      layout: {
        center: {
          type: "split",
          axis: "horizontal",
          children: [
            {
              type: "tabs",
              panels: ["panel-agent:a1", "panel-files", "panel-agent:a1#dup", "panel-agent:a1"],
              activeIndex: 2,
            },
            {
              type: "tabs",
              panels: ["panel-agent:a1#pane2", "panel-agent:a2"],
              activeIndex: 0,
            },
          ],
        },
      },
      rightInitialized: true,
    });
    const parsed = parsePersistedWorkspaceLayout(rawDisk);
    expect(parsed).not.toBeNull();
    expect(tabGroups(parsed!.layout)[0]).toMatchObject({
      panels: ["panel-agent:a1", "panel-files"],
      activeIndex: 0,
    });
    expect(tabGroups(parsed!.layout)[1]).toMatchObject({
      panels: ["panel-agent:a1#pane2", "panel-agent:a2"],
      activeIndex: 0,
    });
  });

  test("computeNaturalTabWidths uses exact natural widths when space suffices and shrinks together only when constrained", () => {
    const three = [
      { id: "changes", naturalWidth: 110, active: true },
      { id: "files", naturalWidth: 72, active: false },
      { id: "pr", naturalWidth: 112, active: false },
    ];
    // Plenty of room (e.g. 410pt pane -> ~298pt strip room): every tab gets exact natural width.
    expect(computeNaturalTabWidths(three, 320)).toEqual([110, 72, 112]);
    // Exact fit: still no truncation.
    expect(computeNaturalTabWidths(three, 294)).toEqual([110, 72, 112]);
    // Tighter than natural sum (265 < 294): longer tabs shrink without shrinking active below 120 or growing short tabs.
    const longActive = [
      { id: "agent", naturalWidth: 180, active: true },
      { id: "files", naturalWidth: 72, active: false },
      { id: "pr", naturalWidth: 120, active: false },
    ];
    const shrunk = computeNaturalTabWidths(longActive, 310);
    expect(shrunk.reduce((a, b) => a + b, 0)).toBe(310);
    expect(shrunk[0]!).toBeGreaterThanOrEqual(120);
    expect(shrunk[0]!).toBeLessThan(180);
    expect(shrunk[1]!).toBe(72); // already at TAB_MIN_WIDTH / natural width
    expect(shrunk[2]!).toBeLessThan(120);
    // Extremely tight: clamps at floors (MIN_ACTIVE_TAB_VISIBLE_WIDTH=120, TAB_MIN_WIDTH=72).
    expect(computeNaturalTabWidths(longActive, 150)).toEqual([120, 72, 72]);
  });

  test("allocateHeaderPrefixBudget prioritizes tab bar (>=120pt), yields path progressively, and computeTabEdgeFade masks only clipped edges", () => {
    const fullPath = ["ait", "Ait NSH 重构总控指挥室"];

    // 900pt macOS: full path with full 208pt budget.
    const wide = allocateHeaderPrefixBudget({
      paneWidth: 884,
      fullPath,
      showPrefix: true,
      trafficLightsLeft: 78,
      trafficLightsRight: 0,
      sidebarToggleWidth: 44,
      toolbarWidth: 86,
      activeTabNaturalWidth: 180,
    });
    expect(wide.mode).toBe("full");
    expect(wide.path).toEqual(fullPath);
    expect(wide.pathMaxWidth).toBe(208);

    // Mid-narrow: workspace name only before hiding completely.
    const workspaceOnly = allocateHeaderPrefixBudget({
      paneWidth: 470,
      fullPath,
      showPrefix: true,
      trafficLightsLeft: 78,
      trafficLightsRight: 0,
      sidebarToggleWidth: 44,
      toolbarWidth: 86,
      activeTabNaturalWidth: 180,
    });
    expect(workspaceOnly.mode).toBe("workspace");
    expect(workspaceOnly.path).toEqual(["Ait NSH 重构总控指挥室"]);
    expect(workspaceOnly.pathMaxWidth).toBeGreaterThanOrEqual(72);

    // 440pt macOS (paneWidth 424, traffic lights 78): path hides completely so active tab keeps >= 120pt.
    const narrowMac = allocateHeaderPrefixBudget({
      paneWidth: 424,
      fullPath,
      showPrefix: true,
      trafficLightsLeft: 78,
      trafficLightsRight: 0,
      sidebarToggleWidth: 44,
      toolbarWidth: 86,
      activeTabNaturalWidth: 180,
    });
    expect(narrowMac.mode).toBe("hidden");
    expect(narrowMac.path).toEqual([]);
    expect(424 - narrowMac.reservedPrefixWidth - 86).toBeGreaterThanOrEqual(120);

    // Narrow pane (<360pt) folds inline Maximize into overflow menu.
    expect(isPaneNarrowForInlineMaximize(359)).toBe(true);
    expect(isPaneNarrowForInlineMaximize(360)).toBe(false);

    // Horizontal edge fade: unclipped tab has no mask; right-clipped fades only on right; left-clipped fades only on left.
    expect(computeTabEdgeFade(100, 140, 80, 400).maskImage).toBeNull();
    const rightClipped = computeTabEdgeFade(350, 100, 80, 400);
    expect(rightClipped.fadeLeft).toBe(false);
    expect(rightClipped.fadeRight).toBe(true);
    expect(rightClipped.maskImage).toContain("transparent 50%");
    expect(rightClipped.maskImage).not.toContain("calc(");

    const leftClipped = computeTabEdgeFade(40, 100, 80, 400);
    expect(leftClipped.fadeLeft).toBe(true);
    expect(leftClipped.fadeRight).toBe(false);
    expect(leftClipped.maskImage).toContain("transparent 40%");
    expect(leftClipped.maskImage).not.toContain("calc(");
  });

  test("computeTabStripMask fades both scrolled ends by opacity and never fades an end already at its bound", () => {
    // At left end with overflow on right only: first tab at stripLeft has NO left fade; right-end tab fades right.
    expect(
      computeTabStripMask({
        tabLeft: 100,
        tabWidth: 120,
        stripLeft: 100,
        stripRight: 300,
        hasMoreLeft: false,
        hasMoreRight: true,
      }),
    ).toEqual({ maskImage: null, fadeLeft: false, fadeRight: false });

    const rightEnd = computeTabStripMask({
      tabLeft: 260,
      tabWidth: 100,
      stripLeft: 100,
      stripRight: 300,
      hasMoreLeft: false,
      hasMoreRight: true,
    });
    expect(rightEnd.fadeLeft).toBe(false);
    expect(rightEnd.fadeRight).toBe(true);
    expect(rightEnd.maskImage).toContain("transparent");

    // Scrolled in the middle (more on BOTH sides): left tab fades left even when flush at stripLeft, right tab fades right, middle tab untouched.
    const leftEdgeFlush = computeTabStripMask({
      tabLeft: 100,
      tabWidth: 100,
      stripLeft: 100,
      stripRight: 400,
      hasMoreLeft: true,
      hasMoreRight: true,
    });
    expect(leftEdgeFlush.fadeLeft).toBe(true);
    expect(leftEdgeFlush.fadeRight).toBe(false);
    expect(leftEdgeFlush.maskImage).toMatch(/^linear-gradient\(to right, transparent 0%/);

    const middleClear = computeTabStripMask({
      tabLeft: 180,
      tabWidth: 100,
      stripLeft: 100,
      stripRight: 400,
      hasMoreLeft: true,
      hasMoreRight: true,
    });
    expect(middleClear.maskImage).toBeNull();

    // An unclipped active tab scrolled flush to stripLeft stays solid (no fade bleed over pane corner),
    // while a clipped active tab scrolled partially past stripLeft still fades smoothly.
    expect(
      computeTabStripMask({
        tabLeft: 100,
        tabWidth: 120,
        stripLeft: 100,
        stripRight: 400,
        hasMoreLeft: true,
        hasMoreRight: true,
        active: true,
      }),
    ).toEqual({ maskImage: null, fadeLeft: false, fadeRight: false });
    const clippedActive = computeTabStripMask({
      tabLeft: 80,
      tabWidth: 120,
      stripLeft: 100,
      stripRight: 400,
      hasMoreLeft: true,
      hasMoreRight: true,
      active: true,
    });
    expect(clippedActive.fadeLeft).toBe(true);
    expect(clippedActive.fadeRight).toBe(false);

    // At right end (scrolled all the way right): NO right fade, only left fade!
    const atRightEnd = computeTabStripMask({
      tabLeft: 280,
      tabWidth: 120,
      stripLeft: 100,
      stripRight: 400,
      hasMoreLeft: true,
      hasMoreRight: false,
    });
    expect(atRightEnd.fadeLeft).toBe(false);
    expect(atRightEnd.fadeRight).toBe(false);
    expect(atRightEnd.maskImage).toBeNull();
  });

  test("computePaneTopCorners squares corners strictly by geometry within cornerRadius, and prefix padding keeps toggle x fixed", () => {
    // First tab flush at paneLeft -> squareLeft=true, squareRight=false.
    expect(
      computePaneTopCorners({
        paneLeft: 100,
        paneRight: 500,
        activeTabLeft: 100,
        activeTabRight: 240,
        stripLeft: 100,
        stripRight: 420,
        cornerRadius: 12,
      }),
    ).toEqual({ squareLeft: true, squareRight: false });

    // First tab shifted right by collapsed-sidebar prefix -> rounded top-left corner!
    expect(
      computePaneTopCorners({
        paneLeft: 8,
        paneRight: 432,
        activeTabLeft: 160,
        activeTabRight: 300,
        stripLeft: 160,
        stripRight: 340,
        cornerRadius: 12,
      }),
    ).toEqual({ squareLeft: false, squareRight: false });

    // Second tab scrolled to within 12pt of paneLeft (even partially past stripLeft) -> squareLeft=true!
    expect(
      computePaneTopCorners({
        paneLeft: 100,
        paneRight: 500,
        activeTabLeft: 96,
        activeTabRight: 220,
        stripLeft: 100,
        stripRight: 420,
        cornerRadius: 12,
      }),
    ).toEqual({ squareLeft: true, squareRight: false });
    expect(
      computePaneTopCorners({
        paneLeft: 100,
        paneRight: 500,
        activeTabLeft: 108,
        activeTabRight: 228,
        stripLeft: 100,
        stripRight: 420,
        cornerRadius: 12,
      }),
    ).toEqual({ squareLeft: true, squareRight: false });

    // Selected tab right edge within 12pt of paneRight -> squareRight=true!
    expect(
      computePaneTopCorners({
        paneLeft: 100,
        paneRight: 300,
        activeTabLeft: 160,
        activeTabRight: 294,
        stripLeft: 100,
        stripRight: 300,
        cornerRadius: 12,
      }),
    ).toEqual({ squareLeft: false, squareRight: true });

    // Prefix padding keeps toggle at chromeLeft + 12 whether chromeLeft is 0 (Linux) or 78 (macOS).
    expect(8 + computePrefixTitleBarPaddingLeft(0, 8, 12)).toBe(12);
    expect(78 + computePrefixTitleBarPaddingLeft(78, 8, 12)).toBe(90);

    // ChromeTab chrome width stays in step with TAB_PADDING_LEFT + TAB_PADDING_RIGHT.
    expect(TAB_PADDING_LEFT).toBeGreaterThanOrEqual(10);
    expect(TAB_PADDING_LEFT + TAB_PADDING_RIGHT).toBe(20);
    expect(chromeTabChromeWidth(true, true, true)).toBe(6 + 20 + 18 + 20 + 2);
    expect(chromeTabChromeWidth(false, true, true)).toBe(12 + 20 + 18 + 20 + 2);
  });
});
