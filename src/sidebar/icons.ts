// Lucide-shaped icon nodes used by the sidebar and shell (`shadcn-nsh` does not export its set).

import type { IconNode } from "@/ui";

const path = (d: string): IconNode[number] => ["path", { d }];
const circle = (cx: string, cy: string, r: string): IconNode[number] => ["circle", { cx, cy, r }];
const rect = (x: string, y: string, width: string, height: string, rx = "2"): IconNode[number] => [
  "rect",
  { x, y, width, height, rx },
];

export const IconPlus: IconNode = [path("M5 12h14"), path("M12 5v14")];
export const IconX: IconNode = [path("M18 6 6 18"), path("m6 6 12 12")];
export const IconSearch: IconNode = [circle("11", "11", "7"), path("m21 21-4.3-4.3")];
export const IconMenu: IconNode = [path("M4 6h16"), path("M4 12h16"), path("M4 18h16")];
export const IconEllipsis: IconNode = [
  circle("5", "12", "1"),
  circle("12", "12", "1"),
  circle("19", "12", "1"),
];
export const IconChevronDown: IconNode = [path("m6 9 6 6 6-6")];
export const IconChevronRight: IconNode = [path("m9 18 6-6-6-6")];
export const IconChevronLeft: IconNode = [path("m15 18-6-6 6-6")];
export const IconSliders: IconNode = [
  path("M4 6h10"),
  path("M18 6h2"),
  path("M4 18h4"),
  path("M12 18h8"),
  circle("16", "6", "2"),
  circle("10", "18", "2"),
];
export const IconPin: IconNode = [
  path("M12 17v5"),
  path("M5 17h14l-1.7-2.6V5h.7V3H6v2h.7v9.4z"),
];
export const IconAlert: IconNode = [
  path("m21.7 18-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"),
  path("M12 9v4"),
  path("M12 17h.01"),
];
export const IconFailed: IconNode = [
  circle("12", "12", "9"),
  path("m15 9-6 6"),
  path("m9 9 6 6"),
];
export const IconMonitor: IconNode = [rect("2", "3", "20", "14"), path("M8 21h8"), path("M12 17v4")];
export const IconBranch: IconNode = [
  path("M6 3v12"),
  circle("18", "6", "3"),
  circle("6", "18", "3"),
  path("M18 9a9 9 0 0 1-9 9"),
];
export const IconEye: IconNode = [
  path("M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"),
  circle("12", "12", "3"),
];
export const IconLayers: IconNode = [
  path("m12 2 10 5-10 5L2 7Z"),
  path("m2 17 10 5 10-5"),
  path("m2 12 10 5 10-5"),
];
export const IconArchive: IconNode = [
  rect("2", "3", "20", "5", "1"),
  path("M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"),
  path("M10 12h4"),
];
export const IconPanelLeft: IconNode = [rect("3", "3", "18", "18"), path("M9 3v18")];
export const IconPanelRight: IconNode = [rect("3", "3", "18", "18"), path("M15 3v18")];
export const IconFocus: IconNode = [
  path("M3 7V5a2 2 0 0 1 2-2h2"),
  path("M17 3h2a2 2 0 0 1 2 2v2"),
  path("M21 17v2a2 2 0 0 1-2 2h-2"),
  path("M7 21H5a2 2 0 0 1-2-2v-2"),
  circle("12", "12", "3"),
];
export const IconSettings: IconNode = [
  circle("12", "12", "3"),
  path("M12 2v3"),
  path("M12 19v3"),
  path("m4.9 4.9 2.1 2.1"),
  path("m17 17 2.1 2.1"),
  path("M2 12h3"),
  path("M19 12h3"),
  path("m4.9 19.1 2.1-2.1"),
  path("m17 7 2.1-2.1"),
];
export const IconClock: IconNode = [circle("12", "12", "9"), path("M12 7v5l3 2")];
export const IconHelp: IconNode = [
  circle("12", "12", "9"),
  path("M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"),
  path("M12 17h.01"),
];
export const IconUsers: IconNode = [
  circle("9", "7", "4"),
  path("M2 21v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"),
  path("M19 8v6"),
  path("M22 11h-6"),
];
export const IconList: IconNode = [rect("3", "3", "7", "9", "1"), rect("14", "3", "7", "5", "1"), rect("14", "12", "7", "9", "1"), rect("3", "16", "7", "5", "1")];
export const IconBot: IconNode = [rect("4", "8", "16", "12"), path("M12 4v4"), path("M9 13v1"), path("M15 13v1")];
export const IconHistory: IconNode = [
  path("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"),
  path("M3 3v5h5"),
  path("M12 7v5l4 2"),
];
export const IconGift: IconNode = [
  rect("3", "8", "18", "4", "1"),
  path("M12 8v13"),
  path("M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"),
  path("M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"),
];
