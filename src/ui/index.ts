// Unified UI export hub for Ait NSH client.
// - Primary components: verified exports from `shadcn-nsh`, harmonized via `./controls`
// - Multi-step Questionnaire: `nsh-shadcn` via `./questionnaire`
// - TerminalTabs & Mentions: selectively re-exported from `tyray-nsh-ui` (NEVER `applyTheme`)
// - Surface gating & spring motion: `./surface-frame`, `./lib/haptics`, `./lib/press-stretch`

export * from "shadcn-nsh";
export {
  Badge,
  ActionBar,
  type ActionBarProps,
  ActionCluster,
  type ActionClusterProps,
  anyMenuOpen,
  Attachment,
  Button,
  type ButtonProps,
  Checkbox,
  type CheckboxProps,
  ContextMenu,
  ContextMenuContent,
  type ContextMenuContentProps,
  type ContextMenuProps,
  DialogContent,
  HoverCard,
  HoverCardContent,
  type HoverCardContentProps,
  type HoverCardProps,
  IconButton,
  type IconButtonProps,
  Input,
  ListRow,
  type ListRowProps,
  Menu,
  type MenuProps,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuRadioItem,
  MenuSeparator,
  MenuSubTrigger,
  MenuToggleItem,
  MenuTrigger,
  type MenuTriggerProps,
  PasswordInput,
  PopoverContent,
  type PopoverContentProps,
  PopoverTrigger,
  type PopoverTriggerProps,
  RoundButton,
  SearchInput,
  SectionHeader,
  type SectionHeaderProps,
  SegmentedControl,
  Select,
  SelectContent,
  type SelectContentProps,
  type SelectProps,
  SelectTrigger,
  Separator,
  SheetContent,
  Switch,
  type SwitchProps,
} from "./controls";

// Selective exports from `tyray-nsh-ui` (strictly excluding its `applyTheme` / theme state).
export {
  Mentions,
  type MentionItem,
  type MentionsProps,
  TerminalTabs,
  type TerminalConnect,
  type TerminalHost,
  type TerminalLink,
  type TerminalScheme,
  terminalSchemes,
  type TerminalSession,
  type TerminalStatus,
  type TerminalTab,
  type TerminalTabsProps,
  type TerminalTabsRef,
} from "tyray-nsh-ui";

export * from "./icons";
export * from "./markdown-styles";
export {
  TextView,
  type TextViewClasses,
  type TextViewCustomNode,
  type TextViewDocument,
  type TextViewImage,
  type TextViewProps,
  type TextViewRef,
} from "./text-view";
export * from "./motion";
export * from "./questionnaire";
export * from "./surface-frame";
export * from "./lib/haptics";
export * from "./lib/measure";
export * from "./lib/press-stretch";
export * from "./file-type-icon";
export * from "./provider-icon";
export * from "./project-icon";
export * from "./capsule";
export * from "./status-ring";
export * from "./track-pill";
export * from "./icon-action";
export * from "./scroll-edge-fade";
export * from "./scroll-bounds";
export * from "./lib/move-item";
export * from "./overflow-text";
export {
  ImageViewer,
  type ImageViewerImage,
  type ImageViewerProps,
} from "./image-viewer";
export {
  computeFittedImageSize,
  computeStageInsets,
  formatImageCaption,
  isHashOnlyFileName,
  zoomAroundPoint,
  type Size2D,
  type StageInsets,
  type ZoomTransform,
} from "./image-viewer-model";
