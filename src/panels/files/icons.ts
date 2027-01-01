// Lucide (ISC) icon nodes the workbench panels need beyond `shadcn-nsh`'s built-in set.
import type { IconNode } from "@/ui";

const path = (d: string): IconNode[number] => ["path", { d }];
const circle = (cx: string, cy: string, r: string): IconNode[number] => ["circle", { cx, cy, r }];

export const PlayIcon: IconNode = [path("m6 3 14 9-14 9V3z")];
export const StopIcon: IconNode = [path("M6 6h12v12H6z")];
export const RestartIcon: IconNode = [path("M21 12a9 9 0 1 1-3-6.7L21 8"), path("M21 3v5h-5")];
export const RefreshIcon: IconNode = [
  path("M3 12a9 9 0 0 1 15-6.7L21 8"),
  path("M21 3v5h-5"),
  path("M21 12a9 9 0 0 1-15 6.7L3 16"),
  path("M3 21v-5h5"),
];
export const TerminalIcon: IconNode = [path("m4 17 6-6-6-6"), path("M12 19h8")];
export const SaveIcon: IconNode = [
  path("M15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9z"),
  path("M17 21v-8H7v8"),
  path("M7 3v5h8"),
];
export const BranchIcon: IconNode = [
  path("M6 3v12"),
  circle("18", "6", "3"),
  circle("6", "18", "3"),
  path("M18 9a9 9 0 0 1-9 9"),
];
export const FilePlusIcon: IconNode = [
  path("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"),
  path("M9 15h6"),
  path("M12 12v6"),
];
export const FolderPlusIcon: IconNode = [
  path("M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z"),
  path("M12 10v6"),
  path("M9 13h6"),
];
export const SortIcon: IconNode = [path("m21 16-4 4-4-4"), path("M17 20V4"), path("m3 8 4-4 4 4"), path("M7 4v16")];
export const CollapseIcon: IconNode = [path("m7 20 5-5 5 5"), path("m7 4 5 5 5-5")];
export const ExpandIcon: IconNode = [path("m7 15 5 5 5-5"), path("m7 9 5-5 5 5")];
export const WrapIcon: IconNode = [path("M3 6h18"), path("M3 12h15a3 3 0 1 1 0 6h-4"), path("m16 16-2 2 2 2"), path("M3 18h7")];
export const WhitespaceIcon: IconNode = [path("M13 4v16"), path("M17 4v16"), path("M19 4H9.5a4.5 4.5 0 0 0 0 9H13")];
export const PullRequestIcon: IconNode = [
  circle("18", "18", "3"),
  circle("6", "6", "3"),
  path("M13 6h3a2 2 0 0 1 2 2v7"),
  path("M6 9v12"),
];
export const SendIcon: IconNode = [path("m22 2-7 20-4-9-9-4z"), path("M22 2 11 13")];
export const CopyIcon: IconNode = [
  ["rect", { x: "8", y: "8", width: "14", height: "14", rx: "2" }],
  path("M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"),
];
export const ExternalLinkIcon: IconNode = [
  path("M15 3h6v6"),
  path("M10 14 21 3"),
  path("M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"),
];
export const PlusIcon: IconNode = [path("M5 12h14"), path("M12 5v14")];
export const ChevronDownIcon: IconNode = [path("m6 9 6 6 6-6")];
export const EllipsisIcon: IconNode = [circle("12", "12", "1"), circle("19", "12", "1"), circle("5", "12", "1")];
export const EyeIcon: IconNode = [
  path("M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"),
  circle("12", "12", "3"),
];
export const EyeOffIcon: IconNode = [
  path("M9.9 4.2A11 11 0 0 1 12 4c7 0 10 8 10 8a13 13 0 0 1-1.7 2.7"),
  path("M6.6 6.6A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.4-1.6"),
  path("m2 2 20 20"),
];
export const SearchIcon: IconNode = [circle("11", "11", "8"), path("m21 21-4.3-4.3")];
export const CloseIcon: IconNode = [path("M18 6 6 18"), path("m6 6 12 12")];
export const PanelLeftIcon: IconNode = [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], path("M9 3v18")];
export const CodeIcon: IconNode = [path("m16 18 6-6-6-6"), path("m8 6-6 6 6 6")];
export const ChevronRightIcon: IconNode = [path("m9 18 6-6-6-6")];
export const FolderIcon: IconNode = [
  path("M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z"),
];
export const FileIcon: IconNode = [
  path("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"),
  path("M14 2v4a2 2 0 0 0 2 2h4"),
];
