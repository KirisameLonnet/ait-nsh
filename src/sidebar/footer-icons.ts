// Icons of the sidebar's footer and account menu.

import type { IconNode } from "@/ui";

const path = (d: string): IconNode[number] => ["path", { d }];
const circle = (cx: string, cy: string, r: string): IconNode[number] => ["circle", { cx, cy, r }];
const rect = (x: string, y: string, width: string, height: string, rx = "2"): IconNode[number] => [
  "rect",
  { x, y, width, height, rx },
];

export const IconServer: IconNode = [rect("2", "3", "20", "8"), rect("2", "13", "20", "8"), path("M6 7h.01"), path("M6 17h.01")];
export const IconFolderPlus: IconNode = [
  path("M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"),
  path("M12 10v6"),
  path("M9 13h6"),
];
export const IconImport: IconNode = [path("M12 3v12"), path("m8 11 4 4 4-4"), path("M8 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-4")];
export const IconUser: IconNode = [circle("12", "12", "10"), circle("12", "10", "3"), path("M7 20.7V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.7")];
export const IconLogOut: IconNode = [path("M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"), path("m16 17 5-5-5-5"), path("M21 12H9")];
