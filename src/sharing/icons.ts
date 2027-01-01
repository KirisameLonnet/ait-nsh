// Lucide icon nodes used by the sharing views.
import type { IconNode } from "@/ui";

const path = (d: string) => ["path", { d }] as const;

export const UsersIcon: IconNode = [
  path("M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"),
  ["circle", { cx: "9", cy: "7", r: "4" }],
  path("M22 21v-2a4 4 0 0 0-3-3.87"),
  path("M16 3.13a4 4 0 0 1 0 7.75"),
];

export const UserIcon: IconNode = [
  path("M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"),
  ["circle", { cx: "12", cy: "7", r: "4" }],
];

export const AlertTriangleIcon: IconNode = [
  path("m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"),
  path("M12 9v4"),
  path("M12 17h.01"),
];

export const CopyIcon: IconNode = [
  ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
  path("M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"),
];

export const RefreshCwIcon: IconNode = [
  path("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"),
  path("M21 3v5h-5"),
  path("M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"),
  path("M8 16H3v5"),
];

export const ShieldIcon: IconNode = [
  path("M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"),
];

export const ChevronRightIcon: IconNode = [path("m9 18 6-6-6-6")];

export const ServerIcon: IconNode = [
  ["rect", { width: "20", height: "8", x: "2", y: "2", rx: "2", ry: "2" }],
  ["rect", { width: "20", height: "8", x: "2", y: "14", rx: "2", ry: "2" }],
  path("M6 6h.01"),
  path("M6 18h.01"),
];
