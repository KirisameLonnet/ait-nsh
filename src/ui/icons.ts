// Shared Lucide icon paths for composer, subagents, voice, stream, and sidebar chrome.
// Lives in `@/ui` so feature modules share icons without circular imports.
import type { IconNode } from "shadcn-nsh";

const path = (d: string) => ["path", { d }] as const;

export const ArrowUpIcon: IconNode = [path("m5 12 7-7 7 7"), path("M12 19V5")];
export const StopIcon: IconNode = [["rect", { x: "6", y: "6", width: "12", height: "12", rx: "2" }]];
export const CloseIcon: IconNode = [path("M18 6 6 18"), path("m6 6 12 12")];
export const PaperclipIcon: IconNode = [
  path("m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"),
];
export const MicIcon: IconNode = [
  path("M12 19v3"),
  path("M19 10v2a7 7 0 0 1-14 0v-2"),
  ["rect", { x: "9", y: "2", width: "6", height: "13", rx: "3" }],
];
export const MicOffIcon: IconNode = [
  path("M12 19v3"),
  path("M15 9.34V5a3 3 0 0 0-5.68-1.33"),
  path("M16.95 16.95A7 7 0 0 1 5 12v-2"),
  path("M18.89 13.23A7 7 0 0 0 19 12v-2"),
  path("m2 2 20 20"),
  path("M9 9v3a3 3 0 0 0 5.12 2.12"),
];
export const WaveIcon: IconNode = [
  path("M2 10v3"),
  path("M6 6v11"),
  path("M10 3v18"),
  path("M14 8v7"),
  path("M18 5v13"),
  path("M22 10v3"),
];
export const ExpandIcon: IconNode = [
  path("M15 3h6v6"),
  path("m21 3-7 7"),
  path("m3 21 7-7"),
  path("M9 21H3v-6"),
];
export const PencilIcon: IconNode = [
  path("M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"),
];
export const SteerIcon: IconNode = [path("m15 10 5 5-5 5"), path("M4 4v7a4 4 0 0 0 4 4h12")];
export const UndoIcon: IconNode = [path("M9 14 4 9l5-5"), path("M4 9h10.5a5.5 5.5 0 0 1 0 11H11")];
export const MoreIcon: IconNode = [
  ["circle", { cx: "12", cy: "12", r: "1" }],
  ["circle", { cx: "19", cy: "12", r: "1" }],
  ["circle", { cx: "5", cy: "12", r: "1" }],
];
export const CheckIcon: IconNode = [path("M20 6 9 17l-5-5")];
export const ZapIcon: IconNode = [
  path("M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"),
];
export const SlidersIcon: IconNode = [
  path("M21 4h-7"),
  path("M10 4H3"),
  path("M21 12h-9"),
  path("M8 12H3"),
  path("M21 20h-5"),
  path("M12 20H3"),
  path("M14 2v4"),
  path("M8 10v4"),
  path("M16 18v4"),
];
export const SparklesIcon: IconNode = [
  path("M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"),
];
export const ListTodoIcon: IconNode = [
  ["rect", { x: "3", y: "5", width: "6", height: "6", rx: "1" }],
  path("m3 17 2 2 4-4"),
  path("M13 6h8"),
  path("M13 12h8"),
  path("M13 18h8"),
];
export const GitPullRequestIcon: IconNode = [
  ["circle", { cx: "18", cy: "18", r: "3" }],
  ["circle", { cx: "6", cy: "6", r: "3" }],
  path("M13 6h3a2 2 0 0 1 2 2v7"),
  path("M6 9v12"),
];
export const CircleDotIcon: IconNode = [
  ["circle", { cx: "12", cy: "12", r: "10" }],
  ["circle", { cx: "12", cy: "12", r: "1" }],
];
export const UploadIcon: IconNode = [
  path("M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"),
  path("m17 8-5-5-5 5"),
  path("M12 3v12"),
];
export const ShareIcon: IconNode = [
  ["circle", { cx: "18", cy: "5", r: "3" }],
  ["circle", { cx: "6", cy: "12", r: "3" }],
  ["circle", { cx: "18", cy: "19", r: "3" }],
  path("m8.59 13.51 6.83 3.98"),
  path("m15.41 6.51-6.82 3.98"),
];
export const ExternalLinkIcon: IconNode = [
  path("M15 3h6v6"),
  path("M10 14 21 3"),
  path("M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"),
];
export const FolderOpenIcon: IconNode = [
  path("m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"),
];
export const BookmarkIcon: IconNode = [
  path("m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"),
];

const SHIELD =
  "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z";
const MODE_ICONS: Record<string, IconNode> = {
  review: [path(SHIELD), path("m9 12 2 2 4-4")],
  "read-only": [
    path("M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"),
    ["circle", { cx: "12", cy: "12", r: "3" }],
  ],
  plan: [path("M13 5h8"), path("M13 12h8"), path("M13 19h8"), path("m3 17 2 2 4-4"), path("m3 7 2 2 4-4")],
  acceptEdits: PencilIcon,
  yolo: ZapIcon,
};

export function modeIcon(modeId: string): IconNode {
  return MODE_ICONS[modeId] ?? [path(SHIELD)];
}

export function profileIcon(iconKey?: string): IconNode {
  switch (iconKey) {
    case "zap":
      return ZapIcon;
    case "plan":
      return MODE_ICONS.plan!;
    case "eye":
      return MODE_ICONS["read-only"]!;
    case "pencil":
      return PencilIcon;
    case "bookmark":
      return BookmarkIcon;
    default:
      return SparklesIcon;
  }
}
export const LockIcon: IconNode = [
  ["rect", { x: "3", y: "11", width: "18", height: "11", rx: "2", ry: "2" }],
  path("M7 11V7a5 5 0 0 1 10 0v4"),
];
export const PlusIcon: IconNode = [path("M12 5v14"), path("M5 12h14")];
export const ChevronDownIcon: IconNode = [path("m6 9 6 6 6-6")];
export const ChevronLeftIcon: IconNode = [path("m15 18-6-6 6-6")];
export const ChevronRightIcon: IconNode = [path("m9 18 6-6-6-6")];
export const SearchIcon: IconNode = [
  ["circle", { cx: "11", cy: "11", r: "8" }],
  path("m21 21-4.3-4.3"),
];
export const SlidersHorizontalIcon: IconNode = [
  path("M21 4h-7"),
  path("M10 4H3"),
  path("M21 12h-9"),
  path("M8 12H3"),
  path("M21 20h-5"),
  path("M12 20H3"),
  path("M14 2v4"),
  path("M8 10v4"),
  path("M16 18v4"),
];
export const MessageQuestionIcon: IconNode = [
  path("M7.9 20A9 9 0 1 0 4 16.1L2 22Z"),
  path("M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"),
  path("M12 17h.01"),
];
export const OutlineIcon: IconNode = [
  path("M21 6H3"),
  path("M15 12H3"),
  path("M17 18H3"),
];
export const DownloadIcon: IconNode = [
  path("M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"),
  path("m7 10 5 5 5-5"),
  path("M12 15V3"),
];
export const GlobeIcon: IconNode = [
  ["circle", { cx: "12", cy: "12", r: "10" }],
  path("M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"),
  path("M2 12h20"),
];
export const ClockIcon: IconNode = [
  ["circle", { cx: "12", cy: "12", r: "10" }],
  path("M12 6v6l4 2"),
];
export const FileTextIcon: IconNode = [
  path("M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"),
  path("M14 2v4a2 2 0 0 0 2 2h4"),
  path("M10 9H8"),
  path("M16 13H8"),
  path("M16 17H8"),
];
export const CopyIcon: IconNode = [
  ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
  path("M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"),
];
export const BranchIcon: IconNode = [
  path("M6 3v12"),
  ["circle", { cx: "18", cy: "6", r: "3" }],
  ["circle", { cx: "6", cy: "18", r: "3" }],
  path("M18 9a9 9 0 0 1-9 9"),
];
export const SettingsIcon: IconNode = [
  path("M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"),
  ["circle", { cx: "12", cy: "12", r: "3" }],
];
export const PlayIcon: IconNode = [path("m6 3 14 9-14 9V3z")];
export const LinkIcon: IconNode = [
  path("M9 17H7A5 5 0 0 1 7 7h2"),
  path("M15 7h2a5 5 0 1 1 0 10h-2"),
  path("M8 12h8"),
];
export const TerminalIcon: IconNode = [path("M12 19h8"), path("m4 17 6-6-6-6")];
