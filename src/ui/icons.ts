// Icons shared by the composer, subagents, voice, stream and chrome. Lives in `@/ui` so feature
// modules share them without circular imports. The drawings are all lucide's (./lucide.ts).
import type { IconNode } from "shadcn-nsh";

import * as lucide from "./lucide";

export * from "./lucide";

export const StopIcon = lucide.SquareIcon;
export const CloseIcon = lucide.XIcon;
export const WaveIcon = lucide.AudioLinesIcon;
export const ExpandIcon = lucide.Maximize2Icon;
export const SteerIcon = lucide.ArrowUpIcon;
export const UndoIcon = lucide.Undo2Icon;
export const MoreIcon = lucide.EllipsisIcon;
export const SlidersIcon = lucide.SlidersHorizontalIcon;
export const ShareIcon = lucide.Share2Icon;
export const BranchIcon = lucide.GitBranchIcon;
export const MessageQuestionIcon = lucide.MessageCircleQuestionMarkIcon;
export const OutlineIcon = lucide.TextAlignStartIcon;

// The shields the original's provider manifest gives each mode; a mode it does not name shows a bot.
const MODE_ICONS: Record<string, IconNode> = {
  default: lucide.ShieldIcon,
  plan: lucide.ShieldEllipsisIcon,
  "read-only": lucide.ShieldEllipsisIcon,
  acceptEdits: lucide.ShieldPlusIcon,
  auto: lucide.ShieldCheckIcon,
  review: lucide.ShieldCheckIcon,
  "auto-review": lucide.ShieldCheckIcon,
  ask: lucide.ShieldCheckIcon,
  "ask-cached": lucide.ShieldCheckIcon,
  "approval-test": lucide.ShieldCheckIcon,
  write: lucide.ShieldAlertIcon,
  build: lucide.HammerIcon,
  bypassPermissions: lucide.ShieldOffIcon,
  "full-access": lucide.ShieldOffIcon,
  "allow-all": lucide.ShieldOffIcon,
  full: lucide.ShieldOffIcon,
  yolo: lucide.ShieldOffIcon,
  "load-test": lucide.ShieldOffIcon,
};
const ACP_MODES = "https://agentclientprotocol.com/protocol/session-modes#";

export function modeIcon(modeId: string, providerId?: string): IconNode {
  // Codex's "auto" is its ordinary mode; Claude's is the checked one.
  if (modeId === "auto" && providerId === "codex") return lucide.ShieldIcon;
  if (modeId === `${ACP_MODES}agent`) return lucide.ShieldIcon;
  if (modeId === `${ACP_MODES}plan`) return lucide.ShieldEllipsisIcon;
  return MODE_ICONS[modeId] ?? lucide.BotIcon;
}

// The original's agent profile glyphs; a profile that names none shows a star.
const PROFILE_ICONS: Record<string, IconNode> = {
  code: lucide.CodeIcon,
  terminal: lucide.TerminalIcon,
  bug: lucide.BugIcon,
  wrench: lucide.WrenchIcon,
  hammer: lucide.HammerIcon,
  flask: lucide.FlaskConicalIcon,
  testTube: lucide.TestTubeIcon,
  microscope: lucide.MicroscopeIcon,
  search: lucide.SearchIcon,
  eye: lucide.EyeIcon,
  palette: lucide.PaletteIcon,
  feather: lucide.FeatherIcon,
  pencil: lucide.PencilIcon,
  fileText: lucide.FileTextIcon,
  book: lucide.BookOpenIcon,
  rocket: lucide.RocketIcon,
  package: lucide.PackageIcon,
  boxes: lucide.BoxesIcon,
  server: lucide.ServerIcon,
  database: lucide.DatabaseIcon,
  cpu: lucide.CpuIcon,
  cloud: lucide.CloudIcon,
  globe: lucide.GlobeIcon,
  gitBranch: lucide.GitBranchIcon,
  layers: lucide.LayersIcon,
  compass: lucide.CompassIcon,
  brain: lucide.BrainIcon,
  sparkles: lucide.SparklesIcon,
  shield: lucide.ShieldIcon,
};

export function profileIcon(iconKey?: string): IconNode {
  return (iconKey && PROFILE_ICONS[iconKey]) || lucide.StarIcon;
}
