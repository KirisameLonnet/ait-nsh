import type { PanelRegistration } from "@/contracts";

import { getBrowserPanelTitle, renderBrowserPanel } from "./BrowserPanel";

export const browserPanelRegistration: PanelRegistration<"browser"> = {
  kind: "browser",
  allowedZones: ["center", "right", "bottom"],
  closable: true,
  compactSheet: { openAsTab: true },
  title(ctx) {
    if (ctx.target.kind === "browser") {
      return getBrowserPanelTitle(ctx.target.browserId);
    }
    return "Browser";
  },
  render: renderBrowserPanel,
};

export {
  clearAllBrowserSessions,
  updateBrowserTab,
} from "./tabs";

export {
  BROWSER_VIEWPORT_PRESETS,
  BrowserElementAnnotationCard,
  BrowserPanel,
  type BrowserPanelProps,
  DEFAULT_BROWSER_URL,
  getBrowserPanelTitle,
  isSupportedBrowserProtocol,
  normalizeBrowserUrl,
  type PendingBrowserAnnotation,
  resolveAddressInput,
  setPendingBrowserAnnotation,
} from "./BrowserPanel";

export {
  AgentCursor,
  type AgentCursorProps,
  type AgentCursorState,
  ARIA_SNAPSHOT_SCRIPT,
  ARIA_SNAPSHOT_SCRIPT_MARKER,
  type BrowserAriaRefFingerprint,
  type BrowserAriaRefMetadata,
  type BrowserAriaSnapshot,
  type BrowserAriaSnapshotStats,
  type BrowserAutomationController,
  type BrowserBridgeMessage,
  type BrowserClickTarget,
  type BrowserConsoleLogEntry,
  type BrowserConsoleLogLevel,
  type BrowserControllerHost,
  type BrowserControllerState,
  type BrowserElementPickRequest,
  type BrowserFillTarget,
  type BrowserPickedElement,
  type BrowserScrollOptions,
  type BrowserTrustedKey,
  type BrowserTunnelRewriteResult,
  type BrowserTypeTarget,
  type BrowserUrlRewriter,
  type BrowserUrlRewriterContext,
  type BrowserWaitOptions,
  browserUrlRewriterVersion,
  buildClearSessionStorageScript,
  buildElementPickerCancelScript,
  buildElementPickerScript,
  CONSOLE_CAPTURE_BEFORE_LOAD_SCRIPT,
  consumeBrowserElementPick,
  createBrowserAutomationController,
  getBrowserController,
  getBrowserUrlRewriter,
  isLoopbackBrowserUrl,
  listBrowserControllers,
  onBrowserControllersChange,
  parseBrowserBridgeMessage,
  pendingBrowserElementPick,
  registerBrowserController,
  renderAriaSnapshot,
  requestBrowserElementPick,
  rewriteBrowserUrl,
  setBrowserUrlRewriter,
  toBrowserElementAttachment,
} from "./BrowserBridge";
