import { describe, expect, test } from "nsh/test";

import { buildUsageTrayOptions } from "./tray";

describe("desktop usage tray", () => {
  test("uses onSelect callbacks and alert colors for pinned usage", () => {
    const events: string[] = [];
    const options = buildUsageTrayOptions({
      pinned: [
        { serverId: "s1", providerName: "Claude", windowLabel: "5h", percent: 92 },
        { serverId: "s2", providerName: "Gemini", windowLabel: "Day", percent: 78 },
      ],
      foregroundColor: "fg",
      warningColor: "warn",
      destructiveColor: "err",
      onOpenUsage: (sid) => events.push(`open:${sid ?? "none"}`),
      onRefresh: () => events.push("refresh"),
    });

    expect(options.title).toEqual([{ text: "92%", color: "err" }]);
    expect(options.tooltip).toBe("Claude · 5h");
    const first = options.menu?.[0];
    expect(first && "onSelect" in first && typeof first.onSelect).toBe("function");
    if (first && "onSelect" in first) first.onSelect?.();
    const refresh = options.menu?.find((item) => item && "label" in item && item.label === "Refresh Usage");
    if (refresh && "onSelect" in refresh) refresh.onSelect?.();
    expect(events).toEqual(["open:s1", "refresh"]);
  });

  test("falls back cleanly when no windows are pinned", () => {
    const options = buildUsageTrayOptions({
      pinned: [],
      foregroundColor: "fg",
      warningColor: "warn",
      destructiveColor: "err",
      onOpenUsage: () => {},
      onRefresh: () => {},
    });
    expect(options.title).toEqual([]);
    expect(options.tooltip).toBe("Ait Usage Monitor");
  });
});
