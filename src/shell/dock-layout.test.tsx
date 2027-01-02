import { describe, expect, test } from "nsh/test";

import {
  applyViewportConstraintsToDockLayout,
  canDesktopAppSidebarShare,
  clampSplitSizes,
  MIN_DESKTOP_CENTER_WIDTH,
  MIN_EXPLORER_SIDEBAR_WIDTH,
  resolveDesktopAppContentMinimum,
  resolveDesktopSidebarWidth,
  resolveExplorerSidebarWidth,
  shouldYieldExplorerToNavigation,
} from "./desktop-layout";
import {
  closeDocks,
  displayedPanels,
  keepDockOpenState,
  keepRequestedDockSize,
  pickedPanel,
  reconcileLayout,
  tabGroups,
} from "./dock-layout";
import { resolveStatusBarDensity } from "./StatusBar";

const center = (panelId: string) => ({ panelId, zone: "center" as const });
const right = (panelId: string) => ({ panelId, zone: "right" as const });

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

  test("enforces center >= 400, right >= 240, and split min size >= 0.1 at narrow widths", () => {
    expect(MIN_DESKTOP_CENTER_WIDTH).toBe(400);
    expect(MIN_EXPLORER_SIDEBAR_WIDTH).toBe(240);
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
    // Split sizes never drop below MIN_SPLIT_SIZE (0.1).
    const clamped = clampSplitSizes([0.02, 0.98], 2)!;
    expect(clamped[0]).toBeCloseTo(0.1, 4);
    expect(clamped[1]).toBeCloseTo(0.9, 4);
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
