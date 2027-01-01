import { describe, expect, test } from "nsh/test";

import {
  closeDocks,
  displayedPanels,
  keepDockOpenState,
  pickedPanel,
  reconcileLayout,
  tabGroups,
} from "./dock-layout";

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
});
