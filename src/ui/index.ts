// Unified UI export hub for Ait NSH client.
// - Primary components: verified exports from `shadcn-nsh`
// - Multi-step Questionnaire: `nsh-shadcn` via `./questionnaire`
// - TerminalTabs & Mentions: selectively re-exported from `tyray-nsh-ui` (NEVER `applyTheme`)
// - Surface gating & spring motion: `./surface-frame`, `./lib/haptics`, `./lib/press-stretch`

export * from "shadcn-nsh";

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

export * from "./questionnaire";
export * from "./surface-frame";
export * from "./lib/haptics";
export * from "./lib/measure";
export * from "./lib/press-stretch";
