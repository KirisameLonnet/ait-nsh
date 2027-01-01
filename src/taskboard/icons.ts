// Lucide-shaped icon nodes used by the task board (`shadcn-nsh` does not export its set).

import type { IconNode } from "@/ui";

const path = (d: string): IconNode[number] => ["path", { d }];
const circle = (cx: string, cy: string, r: string): IconNode[number] => ["circle", { cx, cy, r }];

export const IconArchive: IconNode = [
  path("M3 4h18v4H3z"),
  path("M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"),
  path("M10 12h4"),
];
export const IconCheck: IconNode = [path("M20 6 9 17l-5-5")];
export const IconStop: IconNode = [path("M7 7h10v10H7z")];
export const IconOpen: IconNode = [path("M7 17 17 7"), path("M7 7h10v10")];
export const IconSubtasks: IconNode = [
  circle("12", "18", "2"),
  circle("6", "6", "2"),
  circle("18", "6", "2"),
  path("M6 8v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"),
  path("M12 12v4"),
];
export const IconPanel: IconNode = [path("M3 4h18v16H3z"), path("M15 4v16")];
export const IconPlus: IconNode = [path("M5 12h14"), path("M12 5v14")];
export const IconSliders: IconNode = [
  path("M4 6h10"),
  path("M18 6h2"),
  path("M4 18h4"),
  path("M12 18h8"),
  circle("16", "6", "2"),
  circle("10", "18", "2"),
];
export const IconClose: IconNode = [path("M18 6 6 18"), path("m6 6 12 12")];
export const IconCollapse: IconNode = [path("m11 17-5-5 5-5"), path("m18 17-5-5 5-5")];
export const IconExpand: IconNode = [path("m13 17 5-5-5-5"), path("m6 17 5-5-5-5")];
export const IconRefresh: IconNode = [
  path("M21 12a9 9 0 1 1-3-6.7L21 8"),
  path("M21 3v5h-5"),
];
