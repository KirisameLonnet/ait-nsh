import type { ForwardView } from "ait-browser-bridge";
import type { WebViewNavigation, WebViewRef } from "nsh";
import {
  batch,
  cleanup,
  Clipboard,
  computed,
  effect,
  horizontalSizeClass,
  openUrl,
  platform,
  signal,
  untracked,
  Text,
  token,
  View,
  WebView,
} from "nsh";

import {
  AitStoreContext,
  type BrowserViewportPreset,
  type PanelRenderContext,
} from "@/contracts";
import {
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  ReadingCanvas,
  SpringReveal,
  toast,
  Tooltip,
  tooltipBubble,
  TooltipContent,
  TooltipTrigger,
  ArrowLeftIcon,
  ArrowRightIcon,
  RotateCwIcon,
  XIcon,
  LockIcon,
  GlobeIcon,
  MousePointer2Icon,
  MonitorSmartphoneIcon,
  EyeOffIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  CopyIcon,
  Trash2Icon,
  TerminalIcon,
  TriangleAlertIcon,
} from "@/ui";

import {
  AgentCursor,
  type AgentCursorState,
  type BrowserConsoleLogEntry,
  type BrowserPickedElement,
  buildClearSessionStorageScript,
  buildElementPickerCancelScript,
  buildElementPickerScript,
  browserUrlRewriterVersion,
  type BrowserTunnelRewriteResult,
  getBrowserUrlRewriter,
  isLoopbackBrowserUrl,
  CONSOLE_CAPTURE_BEFORE_LOAD_SCRIPT,
  consumeBrowserElementPick,
  createBrowserAutomationController,
  parseBrowserBridgeMessage,
  pendingBrowserElementPick,
  registerBrowserController,
  rewriteBrowserUrl,
  toBrowserElementAttachment,
} from "./BrowserBridge";
import { browserAutomation } from "./automation";
import { bridgePort } from "./bridge";
import {
  automationId,
  browserTab,
  countShown,
  finishLoad,
  registerBrowserView,
  updateBrowserTab,
} from "./tabs";

// ============================================================================
// 1. 14 Device & Responsive Viewport Presets
// ============================================================================

export const BROWSER_VIEWPORT_PRESETS: readonly BrowserViewportPreset[] = [
  { id: "responsive", label: "Responsive", category: "responsive" },
  { id: "iphone-se", label: "iPhone SE", category: "phone", width: 375, height: 667 },
  { id: "iphone-14", label: "iPhone 14", category: "phone", width: 390, height: 844 },
  { id: "iphone-14-pro-max", label: "iPhone 14 Pro Max", category: "phone", width: 430, height: 932 },
  { id: "pixel-7", label: "Pixel 7", category: "phone", width: 412, height: 915 },
  { id: "galaxy-s20", label: "Galaxy S20", category: "phone", width: 360, height: 800 },
  { id: "ipad-mini", label: "iPad Mini", category: "tablet", width: 768, height: 1024 },
  { id: "ipad-air", label: "iPad Air", category: "tablet", width: 820, height: 1180 },
  { id: "ipad-pro-11", label: 'iPad Pro 11"', category: "tablet", width: 834, height: 1194 },
  { id: "ipad-pro-12", label: 'iPad Pro 12.9"', category: "tablet", width: 1024, height: 1366 },
  { id: "surface-pro", label: "Surface Pro", category: "tablet", width: 912, height: 1368 },
  { id: "laptop", label: "Laptop", category: "desktop", width: 1366, height: 768 },
  { id: "desktop-1080", label: "Desktop 1080p", category: "desktop", width: 1920, height: 1080 },
  { id: "desktop-1440", label: "Desktop 1440p", category: "desktop", width: 2560, height: 1440 },
];

const PRESETS_BY_ID = new Map(BROWSER_VIEWPORT_PRESETS.map((p) => [p.id, p]));
const PHONE_PRESETS = BROWSER_VIEWPORT_PRESETS.filter((p) => p.category === "phone");
const TABLET_PRESETS = BROWSER_VIEWPORT_PRESETS.filter((p) => p.category === "tablet");
const DESKTOP_PRESETS = BROWSER_VIEWPORT_PRESETS.filter((p) => p.category === "desktop");

// ============================================================================
// 2. Smart URL / Search Resolution & Live Tab Title Map
// ============================================================================

export const DEFAULT_BROWSER_URL = "http://localhost:3000";
const DEFAULT_SEARCH_TEMPLATE = "https://www.google.com/search?q=%s";

const KNOWN_SCHEMES = new Set(
  "http https file javascript data about blob view-source chrome ftp ws wss mailto".split(" "),
);
const FILE_EXTENSIONS = new Set(
  "js ts jsx tsx mjs cjs json php java kt cpp hpp css scss html vue svelte yaml yml toml lock txt log go rb".split(
    " ",
  ),
);
const SCHEME_RE = /^([a-z][a-z\d+.-]*):/i;
const DOTTED_HOST_RE = /^((?:[^\s./?#:@]+\.)+([^\s./?#:@]+))(?::\d+)?(?:[/?#]|$)/;
const LOCAL_HOST_RE = /^(?:localhost|\[[\da-f:.]+\]|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]|$)/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const TLD_RE = /^(?:[a-z]{2,}|xn--[a-z\d-]+)$/i;

// A link to a loopback address in a page of a remote host would reach this device's own: it is
// opened through the host instead. Addresses the server redirects to are not seen here.
const REMOTE_LINK_SCRIPT = `document.addEventListener("click", (event) => {
  const link = event.target && event.target.closest && event.target.closest("a[href]");
  if (!link || link.host === location.host) return;
  if (!/^(localhost|.*\\.localhost|127\\..*|0\\.0\\.0\\.0|\\[::1\\])$/i.test(link.hostname)) return;
  event.preventDefault();
  window.nsh.postMessage(JSON.stringify({ aitRemoteLink: link.href }));
}, true);`;

// Not every platform's web view names the page in its navigation events: the page tells.
const PAGE_TITLE_SCRIPT = `(() => {
  if (window.top !== window) return;
  let last = null;
  const tell = () => {
    if (document.title === last) return;
    last = document.title;
    window.nsh.postMessage(JSON.stringify({ aitPageTitle: last }));
  };
  document.addEventListener("DOMContentLoaded", () => {
    tell();
    new MutationObserver(tell).observe(document.head, { subtree: true, childList: true, characterData: true });
  });
  window.addEventListener("load", tell);
})()`;

/** What one of the panel's own page scripts says. */
function pageNoteOf(data: string, name: "aitRemoteLink" | "aitPageTitle"): string | null {
  try {
    const note = (JSON.parse(data) as Record<string, unknown>)[name];
    return typeof note === "string" ? note : null;
  } catch {
    return null;
  }
}

function looksLikeHost(input: string): boolean {
  if (LOCAL_HOST_RE.test(input)) return true;
  const match = DOTTED_HOST_RE.exec(input);
  if (!match) return false;
  const tld = match[2]!.toLowerCase();
  return IPV4_RE.test(match[1]!) || (TLD_RE.test(tld) && !FILE_EXTENSIONS.has(tld));
}

export function normalizeBrowserUrl(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  if (/^(localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-fA-F:.]+])(?::\d+)?(?:[/?#]|$)/.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (/^[a-zA-Z\d-]+(?:\.[a-zA-Z\d-]+)*:\d{1,5}(?:[/?#]|$)/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith("//")) {
    return `https:${trimmed}`;
  }
  return `https://${trimmed}`;
}

export function resolveAddressInput(
  value: string,
  searchTemplate: string = DEFAULT_SEARCH_TEMPLATE,
): string | null {
  const input = value.trim();
  if (!input) return null;
  if (/^(?:\/(?!\/)|~\/|\.{1,2}\/|[a-z]:[\\/])/i.test(input)) {
    return `file://${input.startsWith("/") ? "" : "/"}${input}`;
  }
  const hasSpace = /\s/.test(input);
  const scheme = SCHEME_RE.exec(input)?.[1]?.toLowerCase();
  if (
    scheme
      ? !hasSpace || KNOWN_SCHEMES.has(scheme)
      : !hasSpace && (input.startsWith("//") || looksLikeHost(input))
  ) {
    return normalizeBrowserUrl(input);
  }
  const encoded = encodeURIComponent(input).replaceAll("%20", "+");
  return searchTemplate.replaceAll("%s", encoded);
}

export function isSupportedBrowserProtocol(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function hostLabelOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host || url;
  } catch {
    return url;
  }
}

/** Reactive per-browserId tab title store so PanelRegistration.title stays live. */
const browserTitlesSig = signal<Record<string, string>>({});

export function getBrowserPanelTitle(browserId: string): string {
  return browserTitlesSig()[browserId] || "Browser";
}

function setBrowserPanelTitle(browserId: string, title: string): void {
  const trimmed = title.trim();
  if (!trimmed) return;
  browserTitlesSig.update((prev) =>
    prev[browserId] === trimmed ? prev : { ...prev, [browserId]: trimmed },
  );
}

// ============================================================================
// 3. Web Sandbox Fallback & Linux WebKitGTK Availability Guide Subviews
// ============================================================================

function WebSandboxFallback(props: { logicalUrl: string; onCopyUrl: () => void }) {
  return (
    <ReadingCanvas class="flex-1 items-center justify-center p-8">
      <Empty class="max-w-[400px]">
        <EmptyHeader>
          <EmptyMedia variant="icon" icon={GlobeIcon} />
          <EmptyTitle>Browser Unavailable on Web</EmptyTitle>
          <EmptyDescription>
            Web sandboxes block cross-origin embedded browsers and Agent bridges.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent class="flex-col items-center gap-3">
          <View class="w-full rounded-md bg-muted px-3 py-2">
            <Text class="text-center text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {props.logicalUrl}
            </Text>
          </View>
          <View class="flex-row items-center gap-2">
            <Button
              variant="default"
              size="sm"
              icon={ExternalLinkIcon}
              onPress={() => {
                void openUrl(props.logicalUrl).catch(() => {
                  toast.error("Could not open link");
                });
              }}
            >
              Open Tab
            </Button>
            <Button variant="outline" size="sm" icon={CopyIcon} onPress={props.onCopyUrl}>
              Copy URL
            </Button>
          </View>
        </EmptyContent>
      </Empty>
    </ReadingCanvas>
  );
}

const LINUX_INSTALL_COMMANDS: readonly { readonly distro: string; readonly command: string }[] = [
  { distro: "Arch / Manjaro", command: "sudo pacman -S webkitgtk-6.0" },
  { distro: "Ubuntu / Debian", command: "sudo apt install libwebkitgtk-6.0-4" },
  { distro: "Fedora", command: "sudo dnf install webkitgtk6.0" },
];

function LinuxWebKitGuide(props: {
  errorMessage: string;
  logicalUrl: string;
  onRetry: () => void;
}) {
  return (
    <ReadingCanvas class="flex-1 items-center justify-center p-8">
      <SpringReveal class="w-full max-w-[460px] gap-5">
        <View class="flex-row items-center gap-3">
          <View class="h-9 w-9 items-center justify-center rounded-lg bg-muted">
            <Icon icon={TerminalIcon} size={18} tint={token("foreground")} />
          </View>
          <View class="flex-1 gap-1">
            <Text class="text-sm font-semibold text-foreground">WebKitGTK 6.0 Required</Text>
            <Text class="text-xs text-muted-foreground">
              Install WebKitGTK 6.0 and restart Ait to enable the embedded browser.
            </Text>
          </View>
        </View>

        <View class="gap-2">
          <Each of={LINUX_INSTALL_COMMANDS} key={(item) => item.distro}>
            {(item) => (
              <View class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
                <View class="flex-1 gap-0.5">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {item().distro}
                  </Text>
                  <Text class="font-mono text-xs text-foreground" style={{ userSelect: "text" }}>
                    {item().command}
                  </Text>
                </View>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={CopyIcon}
                  accessibilityLabel={`Copy ${item().distro} install command`}
                  onPress={() => {
                    void Clipboard.writeText(item().command).then(() => {
                      toast.success("Copied");
                    });
                  }}
                />
              </View>
            )}
          </Each>
        </View>

        <View class="flex-row items-center gap-2">
          <Button variant="default" size="sm" icon={RotateCwIcon} onPress={props.onRetry}>
            Retry
          </Button>
          <Button
            variant="outline"
            size="sm"
            icon={ExternalLinkIcon}
            onPress={() => {
              void openUrl(props.logicalUrl).catch(() => {
                toast.error("Could not open browser");
              });
            }}
          >
            Open Externally
          </Button>
        </View>
      </SpringReveal>
    </ReadingCanvas>
  );
}

function TunnelUnavailableNotice(props: {
  logicalUrl: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <ReadingCanvas class="flex-1 items-center justify-center p-6">
      <Empty class="max-w-[440px]">
        <EmptyHeader>
          <EmptyMedia variant="icon" icon={TriangleAlertIcon} />
          <EmptyTitle>Remote Localhost Tunnel Unavailable</EmptyTitle>
          <EmptyDescription>{props.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent class="flex-col items-center gap-3">
          <View class="w-full rounded-md bg-muted px-3 py-2">
            <Text class="text-center text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {props.logicalUrl}
            </Text>
          </View>
          <Button variant="default" size="sm" icon={RotateCwIcon} onPress={props.onRetry}>
            Retry Tunnel
          </Button>
        </EmptyContent>
      </Empty>
    </ReadingCanvas>
  );
}

function WebViewErrorNotice(props: {
  code: string | null;
  message: string;
  logicalUrl: string;
  onRetry: () => void;
}) {
  const isUnavailable = () => props.code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM";
  const isTerminated = () => props.code === "ERR_NSH_WEBVIEW_TERMINATED";

  return (
    <If
      when={isUnavailable() && platform.os === "linux"}
      else={
        <ReadingCanvas class="flex-1 items-center justify-center p-6">
          <Empty class="max-w-[440px]">
            <EmptyHeader>
              <EmptyMedia variant="icon" icon={TriangleAlertIcon} />
              <EmptyTitle>
                {isTerminated()
                  ? "Page Process Terminated"
                  : isUnavailable()
                    ? "Native WebView Unavailable"
                    : "Could Not Load Page"}
              </EmptyTitle>
              <EmptyDescription>
                {isUnavailable() && platform.os === "windows"
                  ? "Microsoft Edge WebView2 Runtime is required to render the embedded browser on Windows."
                  : props.message || "The page failed to load."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent class="flex-row items-center gap-2">
              <Button variant="default" size="sm" icon={RotateCwIcon} onPress={props.onRetry}>
                Reload
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={ExternalLinkIcon}
                onPress={() => {
                  void openUrl(props.logicalUrl).catch(() => {
                    toast.error("Failed to open external browser");
                  });
                }}
              >
                Open Externally
              </Button>
            </EmptyContent>
          </Empty>
        </ReadingCanvas>
      }
    >
      <LinuxWebKitGuide
        errorMessage={props.message}
        logicalUrl={props.logicalUrl}
        onRetry={props.onRetry}
      />
    </If>
  );
}

// ============================================================================
// 5. Main <BrowserPanel /> Component
// ============================================================================

export interface BrowserPanelProps {
  readonly ctx: PanelRenderContext;
  readonly browserId: string;
  readonly initialUrl?: string;
  /** Kept off screen for agents: it is no tab the user looks at. */
  readonly resident?: boolean;
}

export interface PendingBrowserAnnotation {
  readonly picked: BrowserPickedElement;
  readonly targetId: string;
  readonly serverId: string;
  readonly comment: string;
}

const pendingAnnotationsSig = signal<Readonly<Record<string, PendingBrowserAnnotation>>>({});

export function setPendingBrowserAnnotation(
  browserId: string,
  next: PendingBrowserAnnotation | null,
): void {
  pendingAnnotationsSig.update((prev) => {
    if (next == null) {
      if (!(browserId in prev)) return prev;
      const copy = { ...prev };
      delete copy[browserId];
      return copy;
    }
    return { ...prev, [browserId]: next };
  });
}

export function BrowserElementAnnotationCard(props: {
  readonly selection: BrowserPickedElement;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}) {
  const elementSummary = () => {
    const tag = `<${props.selection.tagName.toLowerCase()}>`;
    const excerpt = props.selection.textExcerpt?.trim().replace(/\s+/g, " ");
    if (excerpt) {
      const clipped = excerpt.length > 60 ? `${excerpt.slice(0, 60)}…` : excerpt;
      return `${tag} · ${clipped}`;
    }
    return props.selection.selector ? `${tag} · ${props.selection.selector}` : tag;
  };

  return (
    <SpringReveal
      from="up"
      distance={6}
      class="absolute right-4 bottom-4 left-4 z-20 items-center"
    >
      <View
        testID="browser-annotation-card"
        class="w-full max-w-[440px] gap-2.5 rounded-xl border border-border bg-popover p-3.5 shadow-lg"
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-sm font-medium text-foreground">Annotate element</Text>
          <IconButton
            size="sm"
            variant="ghost"
            icon={XIcon}
            accessibilityLabel="Cancel"
            onPress={props.onCancel}
          />
        </View>
        <Text class="line-clamp-1 font-mono text-xs text-muted-foreground">
          {elementSummary()}
        </Text>
        <Input
          multiline
          grow={6}
          autoFocus
          value={props.value}
          onValueChange={props.onValueChange}
          onSubmit={props.onSubmit}
          submitBehavior="submit"
          placeholder="Message to the agent about this element…"
          accessibilityLabel="Message to the agent about this element…"
        />
        <View class="flex-row justify-end gap-2">
          <Button size="sm" variant="ghost" onPress={props.onCancel}>
            Cancel
          </Button>
          <Button size="sm" onPress={props.onSubmit}>
            Attach
          </Button>
        </View>
      </View>
    </SpringReveal>
  );
}

export function BrowserPanel(props: BrowserPanelProps) {
  const store = AitStoreContext();

  // Core navigation & session state
  const stored = untracked(() => browserTab(props.browserId));
  const logicalUrlSig = signal(
    stored.url === "about:blank"
      ? stored.url
      : normalizeBrowserUrl(stored.url || (props.initialUrl ?? DEFAULT_BROWSER_URL)),
  );
  const addressDraftSig = signal(logicalUrlSig());
  const addressFocusedSig = signal(false);
  const titleSig = signal("");
  const loadingSig = signal(false);
  const canGoBackSig = signal(false);
  const canGoForwardSig = signal(false);
  const incognitoSig = signal(untracked(() => store.settings().browserIncognito === true));
  const viewportPresetIdSig = signal("responsive");
  const sessionEpochSig = signal(0);
  const inspectingSig = signal(false);
  const pickerTokenSig = signal<string | null>(null);
  const pickTargetIdSig = signal<string | null>(null);
  const pendingPickOnLoadSig = signal(false);
  const tunnelRetrySeqSig = signal(0);
  const webViewErrorSig = signal<{ code: string | null; message: string } | null>(null);
  const stageSizeSig = signal<{ width: number; height: number }>({ width: 0, height: 0 });
  const consoleLogsSig = signal<readonly BrowserConsoleLogEntry[]>([]);
  const isRemoteHost = computed(() => {
    const host = store.hosts().find((item) => item.id === props.ctx.serverId);
    return host != null ? !host.isLocal : false;
  });

  // What the forward last said about a connection it could not carry.
  const tunnelTroubleSig = signal<string | null>(null);
  const loadScript = computed(() => {
    const parts = [CONSOLE_CAPTURE_BEFORE_LOAD_SCRIPT, PAGE_TITLE_SCRIPT, browserAutomation(props.ctx.serverId)?.pageScript ?? ""];
    if (isRemoteHost()) parts.push(REMOTE_LINK_SCRIPT);
    return parts.join(";\n");
  });
  const cursorStateSig = signal<AgentCursorState>({
    x: 0,
    y: 0,
    pressed: false,
    sequence: 0,
    visible: false,
  });

  // Track physicalOrigin -> logicalOrigin so tunnel redirects stay clean in the address bar
  const tunnelOriginReverseMap = new Map<string, string>();
  let webViewRef: WebViewRef | undefined;
  let cursorHideTimer: ReturnType<typeof setTimeout> | undefined;

  // The forward a remote host's loopback address is opened through.
  const bridged = signal<{ url: string; route: BrowserTunnelRewriteResult } | null>(null);
  const needsBridge = computed(() => {
    void browserUrlRewriterVersion();
    return isRemoteHost() && getBrowserUrlRewriter() === null && isLoopbackBrowserUrl(logicalUrlSig());
  });
  effect(() => {
    void tunnelRetrySeqSig();
    if (!needsBridge()) return;
    const url = logicalUrlSig();
    let current = true;
    let stop: (() => void) | undefined;
    const settle = (route: Omit<BrowserTunnelRewriteResult, "logicalUrl">) => {
      if (current) bridged.set({ url, route: { logicalUrl: url, ...route } });
    };
    const blocked = (errorMessage: string) =>
      settle({ physicalUrl: "", tunneled: false, blocked: true, errorMessage });
    void bridgePort()
      .resolve(props.ctx.serverId, url)
      .then(async (address) => {
        if (!current) return;
        if (!address.forwarded) {
          blocked("Remote localhost tunnel is unavailable. Previewing remote localhost never falls back to this device.");
          return;
        }
        settle({ physicalUrl: address.src, tunneled: true, tunnelLabel: "Tunnel" });
        const target = /^[a-z]+:\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?/i.exec(url);
        if (!target) return;
        const forward = await bridgePort().forward(
          props.ctx.serverId,
          target[1]!,
          Number(target[2] ?? (url.startsWith("https:") ? 443 : 80)),
        );
        if (!current) return;
        const watch = (view: ForwardView) => {
          if (view.state === "failed" || view.state === "closed") {
            blocked(`Remote localhost tunnel failed: ${view.error ?? view.state}`);
          } else tunnelTroubleSig.set(view.error ?? null);
        };
        watch(forward.view());
        stop = forward.onChange(watch);
      })
      .catch((error: unknown) =>
        blocked(`Remote localhost tunnel failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    return () => {
      current = false;
      stop?.();
    };
  });

  // Derived tunnel mapping via runtime-injected rewriter (reacts if runtime attaches later or user retries)
  const resolvedRoute = computed<BrowserTunnelRewriteResult>(() => {
    void tunnelRetrySeqSig();
    const url = logicalUrlSig();
    let mapped: BrowserTunnelRewriteResult;
    if (needsBridge()) {
      const found = bridged();
      // Empty while the forward opens: nothing is loaded.
      mapped =
        found && found.url === url ? found.route : { physicalUrl: "", logicalUrl: url, tunneled: false };
    } else {
      mapped = rewriteBrowserUrl({
        serverId: props.ctx.serverId,
        workspaceId: props.ctx.workspaceId,
        browserId: props.browserId,
        url,
        isRemoteHost: isRemoteHost(),
      });
    }
    if (mapped.tunneled) {
      const physOrigin = originOf(mapped.physicalUrl);
      const logOrigin = originOf(mapped.logicalUrl);
      if (physOrigin && logOrigin) {
        tunnelOriginReverseMap.set(physOrigin, logOrigin);
      }
    }
    return mapped;
  });

  // A size an agent asked for, until the user chooses another.
  const activePreset = computed<BrowserViewportPreset>(() => {
    const size = browserTab(props.browserId).size;
    if (size) return { ...BROWSER_VIEWPORT_PRESETS[0]!, ...size, label: "Custom" };
    return PRESETS_BY_ID.get(viewportPresetIdSig()) ?? BROWSER_VIEWPORT_PRESETS[0]!;
  });

  const isHttps = computed(() => logicalUrlSig().startsWith("https://"));
  const isCompact = computed(() => horizontalSizeClass() === "compact");

  // Compute centered fixed-viewport frame geometry & scale factor
  const viewportFrame = computed(() => {
    const preset = activePreset();
    if (!preset.width || !preset.height) {
      return { fixed: false as const, width: 0, height: 0, scale: 1 };
    }
    const stage = stageSizeSig();
    const availW = Math.max(120, stage.width - 32);
    const availH = Math.max(120, stage.height - 44);
    const scale =
      stage.width > 0 && stage.height > 0
        ? Math.min(1, availW / preset.width, availH / preset.height)
        : 1;
    return {
      fixed: true as const,
      width: preset.width,
      height: preset.height,
      scale,
    };
  });

  function mapPhysicalToLogical(rawUrl: string): string {
    const physOrigin = originOf(rawUrl);
    if (physOrigin) {
      const mappedLogicalOrigin = tunnelOriginReverseMap.get(physOrigin);
      if (mappedLogicalOrigin) {
        return rawUrl.replace(physOrigin, mappedLogicalOrigin);
      }
    }
    return rawUrl;
  }

  function resolveComposerTargetId(): string {
    const workspaceId = props.ctx.workspaceId;
    const panels = store.openPanels(workspaceId);
    const activePanelId = store.activePanelId(workspaceId);
    const activePanel = panels.find((p) => p.panelId === activePanelId);
    if (activePanel?.target.kind === "agent") return activePanel.target.agentId;
    if (activePanel?.target.kind === "draft") return activePanel.target.draftId;

    const openAgentPanel = panels.find((p) => p.target.kind === "agent");
    if (openAgentPanel?.target.kind === "agent") return openAgentPanel.target.agentId;

    const openDraftPanel = panels.find((p) => p.target.kind === "draft");
    if (openDraftPanel?.target.kind === "draft") return openDraftPanel.target.draftId;

    const firstAgent = store.agentsForWorkspace(workspaceId)[0];
    if (firstAgent) return firstAgent.id;

    return `draft:${workspaceId}`;
  }

  function navigateTo(rawInput: string): void {
    const resolved = resolveAddressInput(rawInput);
    if (!resolved) return;
    if (!isSupportedBrowserProtocol(resolved)) {
      toast.warning("Only http:// and https:// URLs are supported");
      return;
    }
    batch(() => {
      webViewErrorSig.set(null);
      logicalUrlSig.set(resolved);
      addressDraftSig.set(resolved);
      if (inspectingSig()) {
        stopElementPicker();
      }
      setPendingBrowserAnnotation(props.browserId, null);
    });
  }

  function startElementPicker(): void {
    if (!webViewRef) {
      toast.error("Browser view is not ready yet");
      return;
    }
    const tokenId = `pick-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    batch(() => {
      pickerTokenSig.set(tokenId);
      inspectingSig.set(true);
    });
    webViewRef.injectJavaScript(buildElementPickerScript(tokenId));
  }

  function stopElementPicker(): void {
    const prevToken = pickerTokenSig();
    batch(() => {
      inspectingSig.set(false);
      pickerTokenSig.set(null);
      pickTargetIdSig.set(null);
      pendingPickOnLoadSig.set(false);
    });
    if (webViewRef) {
      webViewRef.injectJavaScript(buildElementPickerCancelScript(prevToken ?? undefined));
    }
  }

  function toggleElementPicker(): void {
    if (inspectingSig()) stopElementPicker();
    else startElementPicker();
  }

  function clearSessionData(): boolean {
    let cleared = true;
    if (webViewRef) {
      try {
        webViewRef.injectJavaScript(buildClearSessionStorageScript());
      } catch {
        cleared = false;
      }
    }
    batch(() => {
      consoleLogsSig.set([]);
      canGoBackSig.set(false);
      canGoForwardSig.set(false);
      webViewErrorSig.set(null);
      if (inspectingSig()) {
        inspectingSig.set(false);
        pickerTokenSig.set(null);
      }
      setPendingBrowserAnnotation(props.browserId, null);
      sessionEpochSig.update((n) => n + 1);
    });
    return cleared;
  }

  function handleClearSession(): void {
    const cleared = clearSessionData();
    if (cleared) toast.success("Browser session data cleared");
    else toast.error("Could not clear active browser page storage");
  }

  function handleToggleIncognito(next: boolean): void {
    batch(() => {
      incognitoSig.set(next);
      webViewErrorSig.set(null);
      canGoBackSig.set(false);
      canGoForwardSig.set(false);
      if (inspectingSig()) {
        inspectingSig.set(false);
        pickerTokenSig.set(null);
      }
      // NSH reads `incognito` at WebView creation; bumping epoch remounts cleanly.
      sessionEpochSig.update((n) => n + 1);
    });
    toast.info(next ? "Private session enabled" : "Standard session restored");
  }

  function moveAgentCursor(x: number, y: number, pressed: boolean): void {
    if (cursorHideTimer) clearTimeout(cursorHideTimer);
    cursorStateSig.update((prev) => ({
      x,
      y,
      pressed,
      sequence: prev.sequence + 1,
      visible: true,
    }));
    cursorHideTimer = setTimeout(() => {
      cursorStateSig.update((prev) => ({ ...prev, pressed: false, visible: false }));
    }, 1250);
  }

  function handleNavigationEvent(nav: WebViewNavigation): void {
    const logical = nav.url ? mapPhysicalToLogical(nav.url) : logicalUrlSig();
    updateBrowserTab(props.browserId, {
      url: logical,
      loading: nav.loading,
      canGoBack: nav.canGoBack,
      canGoForward: nav.canGoForward,
      ...(nav.title ? { title: nav.title } : {}),
    });
    browserAutomation(props.ctx.serverId)?.navigated(automationId(props.browserId), nav.url, nav.loading);
    batch(() => {
      loadingSig.set(nav.loading);
      canGoBackSig.set(nav.canGoBack);
      canGoForwardSig.set(nav.canGoForward);
      if (nav.title) {
        titleSig.set(nav.title);
        setBrowserPanelTitle(props.browserId, nav.title);
      } else if (logical) {
        setBrowserPanelTitle(props.browserId, hostLabelOf(logical));
      }
      if (logical && logical !== logicalUrlSig()) {
        logicalUrlSig.set(logical);
      }
      if (!addressFocusedSig() && logical) {
        addressDraftSig.set(logical);
      }
    });
  }

  function handleBridgeMessage(event: { data: string }): void {
    if (browserAutomation(props.ctx.serverId)?.pageMessage(automationId(props.browserId), event.data)) {
      return;
    }
    const title = pageNoteOf(event.data, "aitPageTitle");
    if (title !== null) {
      titleSig.set(title);
      updateBrowserTab(props.browserId, { title });
      return;
    }
    const link = pageNoteOf(event.data, "aitRemoteLink");
    if (link) {
      navigateTo(link);
      return;
    }
    const msg = parseBrowserBridgeMessage(event.data);
    if (!msg) return;

    if (msg.kind === "console") {
      consoleLogsSig.update((prev) => {
        const next = [...prev, msg.entry];
        return next.length > 300 ? next.slice(-300) : next;
      });
      return;
    }

    if (msg.kind === "element_cancelled") {
      if (msg.sessionToken === pickerTokenSig()) {
        batch(() => {
          inspectingSig.set(false);
          pickerTokenSig.set(null);
        });
      }
      return;
    }

    if (msg.kind === "element_selected") {
      if (msg.sessionToken !== pickerTokenSig()) return;
      const targetId = pickTargetIdSig() ?? resolveComposerTargetId();
      const targetServerId = props.ctx.serverId;
      batch(() => {
        inspectingSig.set(false);
        pickerTokenSig.set(null);
        pickTargetIdSig.set(null);
        pendingPickOnLoadSig.set(false);
        setPendingBrowserAnnotation(props.browserId, {
          picked: msg.payload,
          targetId,
          serverId: targetServerId,
          comment: "",
        });
      });
    }
  }

  const pendingAnnotation = computed(() => pendingAnnotationsSig()[props.browserId] ?? null);

  function updateAnnotationComment(comment: string): void {
    const current = pendingAnnotation();
    if (!current) return;
    setPendingBrowserAnnotation(props.browserId, { ...current, comment });
  }

  function submitAnnotation(): void {
    const current = pendingAnnotation();
    if (!current) return;
    setPendingBrowserAnnotation(props.browserId, null);
    const attachment = toBrowserElementAttachment(current.picked, current.comment);
    store.addComposerAttachment(current.targetId, attachment, current.serverId);
    const label = current.picked.role
      ? `<${current.picked.tagName} · ${current.picked.role}>`
      : `<${current.picked.tagName}>`;
    toast.success(`Attached ${label} to Composer`);
  }

  function cancelAnnotation(): void {
    setPendingBrowserAnnotation(props.browserId, null);
  }

  // React to cross-panel pick requests dispatched by ComposerBar.
  effect(() => {
    const req = pendingBrowserElementPick();
    if (
      !req ||
      req.serverId !== props.ctx.serverId ||
      req.workspaceId !== props.ctx.workspaceId
    ) {
      return;
    }
    consumeBrowserElementPick(req.seq);
    pickTargetIdSig.set(req.targetId);
    if (webViewRef && !resolvedRoute().blocked) {
      startElementPicker();
    } else {
      pendingPickOnLoadSig.set(true);
    }
  });

  // Probe native WebView availability once on mount (non-web platforms)
  effect(() => {
    if (platform.os === "web") return;
    let cancelled = false;
    void WebView.available()
      .then((available) => {
        if (!cancelled && !available) {
          webViewErrorSig.set({
            code: "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM",
            message: "Native WebView is not available on this system.",
          });
        }
      })
      .catch(() => {
        // Defer to WebView onError if probe fails.
      });
    return () => {
      cancelled = true;
    };
  });

  // Register ADR-335 BrowserAutomationController for this tab
  effect(() => {
    const controller = createBrowserAutomationController({
      browserId: props.browserId,
      serverId: props.ctx.serverId,
      workspaceId: props.ctx.workspaceId,
      getWebViewRef: () => webViewRef,
      getState: () => ({
        browserId: props.browserId,
        serverId: props.ctx.serverId,
        workspaceId: props.ctx.workspaceId,
        url: resolvedRoute().physicalUrl,
        logicalUrl: logicalUrlSig(),
        title: titleSig(),
        loading: loadingSig(),
        canGoBack: canGoBackSig(),
        canGoForward: canGoForwardSig(),
        incognito: incognitoSig(),
        viewportPresetId: viewportPresetIdSig(),
        tunneled: resolvedRoute().tunneled,
      }),
      navigateTo,
      setViewportPreset: (presetId) => {
        if (PRESETS_BY_ID.has(presetId)) {
          viewportPresetIdSig.set(presetId);
        }
      },
      getConsoleLogs: () => consoleLogsSig(),
      clearConsoleLogs: () => consoleLogsSig.set([]),
      moveAgentCursor,
    });

    const unregister = registerBrowserController(props.browserId, controller);
    return () => {
      unregister();
    };
  });

  // The tab remembers its page; an agent's navigation reaches the mounted panel through it.
  effect(() => {
    updateBrowserTab(props.browserId, { url: logicalUrlSig() });
  });

  // The shell keeps tabs mounted that it does not show, and a hidden web view loads nothing on
  // some platforms: a tab has its web view once it has been on screen, or while kept off screen.
  const seen = signal(false);
  const onScreen = () => {
    if (props.resident || untracked(seen)) return;
    seen.set(true);
    countShown(props.browserId, 1);
  };
  let unregisterView: (() => void) | undefined;
  const view = { web: () => webViewRef, navigate: navigateTo, clearSession: clearSessionData };

  cleanup(() => {
    unregisterView?.();
    if (untracked(seen)) countShown(props.browserId, -1);
    if (cursorHideTimer) clearTimeout(cursorHideTimer);
  });

  const handleCopyUrl = () => {
    void Clipboard.writeText(logicalUrlSig()).then(() => {
      toast.success("URL copied");
    });
  };

  const viewportTooltipText = computed(() => {
    const preset = activePreset();
    if (!preset.width || !preset.height) return "Viewport · Responsive";
    return `Viewport · ${preset.label} (${preset.width}×${preset.height})`;
  });

  const fixedCaptionText = computed(() => {
    const frame = viewportFrame();
    if (!frame.fixed) return "";
    const base = `${activePreset().label} · ${frame.width}×${frame.height}`;
    return frame.scale < 0.995 ? `${base} · ${Math.round(frame.scale * 100)}%` : base;
  });

  return (
    <View
      class="flex-1 bg-background"
      onLayout={(e) => {
        if (e.bounds.size.width > 0 && e.bounds.size.height > 0) onScreen();
      }}
    >
      {/* Safari / Arc Quiet Top Bar */}
      <View class="relative z-10 bg-background px-3 py-2">
        <View class="flex-row items-center gap-3">
          {/* Left: Pure Icon Navigation */}
          <View class="flex-row items-center gap-1">
            <Tooltip>
              <TooltipTrigger>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={ArrowLeftIcon}
                  disabled={!canGoBackSig() || platform.os === "web"}
                  accessibilityLabel="Back"
                  onPress={() => webViewRef?.goBack()}
                />
              </TooltipTrigger>
              <TooltipContent>Back</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={ArrowRightIcon}
                  disabled={!canGoForwardSig() || platform.os === "web"}
                  accessibilityLabel="Forward"
                  onPress={() => webViewRef?.goForward()}
                />
              </TooltipTrigger>
              <TooltipContent>Forward</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={loadingSig() ? XIcon : RotateCwIcon}
                  disabled={platform.os === "web"}
                  accessibilityLabel={loadingSig() ? "Stop" : "Reload"}
                  onPress={() => {
                    if (loadingSig()) {
                      webViewRef?.stopLoading();
                    } else {
                      webViewErrorSig.set(null);
                      webViewRef?.reload();
                    }
                  }}
                />
              </TooltipTrigger>
              <TooltipContent>{loadingSig() ? "Stop" : "Reload"}</TooltipContent>
            </Tooltip>
          </View>

          {/* Center: Airy Centered Address Pill */}
          <View class="flex-1 items-center justify-center px-1">
            <View
              class={
                isCompact()
                  ? "w-full flex-row items-center gap-2 rounded-lg border border-border bg-muted px-2.5"
                  : "w-full max-w-[560px] flex-row items-center gap-2 rounded-lg border border-border bg-muted px-3"
              }
            >
              <If
                when={resolvedRoute().tunneled}
                else={
                  <Tooltip>
                    <TooltipTrigger>
                      <View class="items-center justify-center py-1">
                        <Icon
                          icon={incognitoSig() ? EyeOffIcon : isHttps() ? LockIcon : GlobeIcon}
                          size={13}
                          tint={token("muted-foreground")}
                        />
                      </View>
                    </TooltipTrigger>
                    <TooltipContent>
                      {incognitoSig() ? "Private session" : isHttps() ? "Secure HTTPS" : "HTTP"}
                    </TooltipContent>
                  </Tooltip>
                }
              >
                <Tooltip>
                  <TooltipTrigger>
                    <Badge tone="info" size="sm">
                      {resolvedRoute().tunnelLabel ?? "Tunnel"}
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent>
                    {`Tunneled via ${resolvedRoute().physicalUrl}`}
                  </TooltipContent>
                </Tooltip>
              </If>

              <Input
                variant="ghost"
                size="sm"
                class="flex-1"
                value={addressDraftSig()}
                placeholder="Search or enter URL"
                keyboardType="url"
                returnKeyType="go"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                selectTextOnFocus
                accessibilityLabel="Address bar"
                onValueChange={(next) => addressDraftSig.set(next)}
                onFocus={() => addressFocusedSig.set(true)}
                onBlur={() => {
                  addressFocusedSig.set(false);
                  addressDraftSig.set(logicalUrlSig());
                }}
                onSubmit={(e) => {
                  navigateTo(e.text);
                }}
              />

              <If when={incognitoSig() && resolvedRoute().tunneled}>
                <Tooltip>
                  <TooltipTrigger>
                    <View class="items-center justify-center py-1">
                      <Icon icon={EyeOffIcon} size={13} tint={token("muted-foreground")} />
                    </View>
                  </TooltipTrigger>
                  <TooltipContent>Private session</TooltipContent>
                </Tooltip>
              </If>
            </View>
          </View>

          {/* Right: Pure Icon Actions (14 Viewports + Annotate element + Overflow).
              DevTools and element screenshot buttons are omitted because WebViewRef / ait-browser-bridge
              do not expose DevTools or screenshot capture capabilities yet. */}
          <View class="flex-row items-center gap-1">
            {/* 14 Device & Responsive Viewport Presets (Pure Icon Trigger + Tooltip) */}
            <If when={platform.os !== "web"}>
              <Menu>
                <MenuTrigger>
                  <IconButton
                    size="sm"
                    variant={viewportFrame().fixed ? "secondary" : "ghost"}
                    icon={MonitorSmartphoneIcon}
                    tooltip={tooltipBubble(viewportTooltipText(), { side: "bottom" })}
                    accessibilityLabel={viewportTooltipText()}
                  />
                </MenuTrigger>
                <MenuContent side="bottom" align="end">
                  <MenuRadioGroup
                    value={viewportPresetIdSig()}
                    onValueChange={(val) => {
                      updateBrowserTab(props.browserId, { size: null });
                      viewportPresetIdSig.set(val);
                    }}
                  >
                    <MenuRadioItem value="responsive">Responsive</MenuRadioItem>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>Phones</MenuGroupLabel>
                      <Each of={PHONE_PRESETS} key={(p) => p.id}>
                        {(preset) => (
                          <MenuRadioItem value={preset().id}>
                            {`${preset().label} · ${preset().width}×${preset().height}`}
                          </MenuRadioItem>
                        )}
                      </Each>
                    </MenuGroup>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>Tablets</MenuGroupLabel>
                      <Each of={TABLET_PRESETS} key={(p) => p.id}>
                        {(preset) => (
                          <MenuRadioItem value={preset().id}>
                            {`${preset().label} · ${preset().width}×${preset().height}`}
                          </MenuRadioItem>
                        )}
                      </Each>
                    </MenuGroup>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>Desktop</MenuGroupLabel>
                      <Each of={DESKTOP_PRESETS} key={(p) => p.id}>
                        {(preset) => (
                          <MenuRadioItem value={preset().id}>
                            {`${preset().label} · ${preset().width}×${preset().height}`}
                          </MenuRadioItem>
                        )}
                      </Each>
                    </MenuGroup>
                  </MenuRadioGroup>
                </MenuContent>
              </Menu>
            </If>

            <If when={platform.os !== "web"}>
              <Tooltip>
                <TooltipTrigger>
                  <IconButton
                    size="sm"
                    variant={inspectingSig() ? "secondary" : "ghost"}
                    icon={MousePointer2Icon}
                    class={inspectingSig() ? "text-primary" : undefined}
                    accessibilityLabel={
                      inspectingSig() ? "Cancel element selector" : "Annotate element"
                    }
                    onPress={toggleElementPicker}
                  />
                </TooltipTrigger>
                <TooltipContent>
                  {inspectingSig() ? "Cancel element selector" : "Annotate element"}
                </TooltipContent>
              </Tooltip>
            </If>

            {/* Overflow Actions (Copy, External Open, Clear Session) */}
            <Menu>
              <MenuTrigger>
                <IconButton
                  size="sm"
                  variant="ghost"
                  icon={EllipsisIcon}
                  tooltip={tooltipBubble("More", { side: "bottom" })}
                  accessibilityLabel="More options"
                />
              </MenuTrigger>
              <MenuContent side="bottom" align="end">
                <If when={platform.os !== "web"}>
                  <MenuCheckboxItem
                    icon={EyeOffIcon}
                    checked={incognitoSig()}
                    onCheckedChange={(checked) => handleToggleIncognito(checked)}
                  >
                    Private Session
                  </MenuCheckboxItem>
                </If>
                <MenuItem icon={CopyIcon} onSelect={handleCopyUrl}>
                  Copy URL
                </MenuItem>
                <MenuItem
                  icon={ExternalLinkIcon}
                  disabled={resolvedRoute().blocked === true}
                  onSelect={() => {
                    if (resolvedRoute().blocked) return;
                    void openUrl(logicalUrlSig()).catch(() => {
                      toast.error("Could not open browser");
                    });
                  }}
                >
                  Open Externally
                </MenuItem>
                <If when={platform.os !== "web"}>
                  <MenuSeparator />
                  <MenuItem icon={Trash2Icon} destructive onSelect={handleClearSession}>
                    Clear Session
                  </MenuItem>
                </If>
              </MenuContent>
            </Menu>
          </View>
        </View>

        {/* Quiet loading indicator hairline */}
        <If when={loadingSig()}>
          <View class="absolute right-0 bottom-0 left-0 h-0.5 bg-primary" />
        </If>
      </View>

      {/* Main Browser Viewport Surface */}
      <If
        when={platform.os === "web"}
        else={
          <If
            when={resolvedRoute().blocked}
            else={
              <If
                when={webViewErrorSig()}
                else={
                  <View
                    class={
                      viewportFrame().fixed
                        ? "flex-1 items-center justify-center bg-muted p-6"
                        : "relative flex-1 bg-background"
                    }
                    onLayout={(e) => {
                      const { width, height } = e.bounds.size;
                      stageSizeSig.update((prev) =>
                        prev.width === width && prev.height === height ? prev : { width, height },
                      );
                    }}
                  >
                    {/* Quiet single-line device dimension caption */}
                    <If when={viewportFrame().fixed}>
                      <View class="mb-2.5">
                        <Text class="text-xs text-muted-foreground">{fixedCaptionText()}</Text>
                      </View>
                    </If>

                    {/* Scaled or full-bleed WebView host container + AgentCursor overlay */}
                    <View
                      class={
                        viewportFrame().fixed
                          ? "relative items-center justify-center overflow-hidden rounded-lg border border-border bg-background"
                          : "relative flex-1 bg-background"
                      }
                      style={
                        viewportFrame().fixed
                          ? {
                              width: Math.round(viewportFrame().width * viewportFrame().scale),
                              height: Math.round(viewportFrame().height * viewportFrame().scale),
                            }
                          : undefined
                      }
                    >
                      {/* A new web view when its before-load script changes: it is read at creation. */}
                      <Each
                        of={(props.resident || seen()) && resolvedRoute().physicalUrl ? [`${sessionEpochSig()}:${loadScript()}`] : []}
                        key={(mounted) => mounted}
                      >
                        {() => (
                          <WebView
                            ref={(node) => {
                              webViewRef = node;
                              unregisterView = registerBrowserView(props.browserId, view);
                            }}
                            src={resolvedRoute().physicalUrl}
                            allowOrigin={originOf(resolvedRoute().physicalUrl) ?? undefined}
                            incognito={incognitoSig()}
                            injectedJavaScriptBeforeContentLoaded={untracked(loadScript)}
                            ios={{ allowsBackForwardNavigationGestures: true }}
                            desktop={{ allowsBackForwardNavigationGestures: true }}
                            class="flex-1 bg-background"
                            style={
                              viewportFrame().fixed && viewportFrame().scale < 0.995
                                ? {
                                    width: viewportFrame().width,
                                    height: viewportFrame().height,
                                    transform: [{ scale: viewportFrame().scale }],
                                  }
                                : undefined
                            }
                            onLoadStart={handleNavigationEvent}
                            onLoad={(nav) => {
                              webViewErrorSig.set(null);
                              handleNavigationEvent(nav);
                              finishLoad(props.browserId);
                              if (pendingPickOnLoadSig()) {
                                pendingPickOnLoadSig.set(false);
                                startElementPicker();
                              }
                            }}
                            onNavigationStateChange={handleNavigationEvent}
                            onMessage={handleBridgeMessage}
                            onError={(err) => {
                              loadingSig.set(false);
                              updateBrowserTab(props.browserId, { loading: false });
                              finishLoad(props.browserId);
                              webViewErrorSig.set({
                                code: err.code ?? null,
                                message: tunnelTroubleSig() ?? err.message,
                              });
                            }}
                          />
                        )}
                      </Each>

                      {/* Spring-animated virtual Agent cursor overlay */}
                      <AgentCursor cursor={cursorStateSig()} scale={viewportFrame().scale} />

                      {/* Element annotation card shown after picking a DOM element */}
                      <If when={pendingAnnotation()}>
                        {(sel) => (
                          <BrowserElementAnnotationCard
                            selection={sel().picked}
                            value={sel().comment}
                            onValueChange={updateAnnotationComment}
                            onSubmit={submitAnnotation}
                            onCancel={cancelAnnotation}
                          />
                        )}
                      </If>
                    </View>
                  </View>
                }
              >
                {(err) => (
                  <WebViewErrorNotice
                    code={err().code}
                    message={err().message}
                    logicalUrl={logicalUrlSig()}
                    onRetry={() => {
                      webViewErrorSig.set(null);
                      sessionEpochSig.update((n) => n + 1);
                    }}
                  />
                )}
              </If>
            }
          >
            <TunnelUnavailableNotice
              logicalUrl={resolvedRoute().logicalUrl}
              message={
                resolvedRoute().errorMessage ??
                "Remote localhost tunnel is unavailable. Previewing remote localhost never falls back to this device."
              }
              onRetry={() => {
                tunnelRetrySeqSig.update((n) => n + 1);
              }}
            />
          </If>
        }
      >
        <WebSandboxFallback logicalUrl={logicalUrlSig()} onCopyUrl={handleCopyUrl} />
      </If>
    </View>
  );
}

export function renderBrowserPanel(ctx: PanelRenderContext) {
  const browserId = ctx.target.kind === "browser" ? ctx.target.browserId : ctx.panelId;
  return <BrowserPanel ctx={ctx} browserId={browserId} />;
}
