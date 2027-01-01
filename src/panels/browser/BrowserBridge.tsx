import type { ViewStyle, WebViewRef } from "nsh";
import {
  Animated,
  Canvas,
  cleanup,
  createAnimatedValue,
  effect,
  Path2D,
  reduceMotion,
  signal,
  token,
  View,
  WebView,
} from "nsh";

import type { BrowserElementAnnotation, ComposerAttachment } from "@/contracts";

// ============================================================================
// 1. Bridge Types & Constants
// ============================================================================

export type BrowserConsoleLogLevel = "log" | "info" | "warn" | "error" | "debug";

export interface BrowserConsoleLogEntry {
  readonly id: string;
  readonly level: BrowserConsoleLogLevel;
  readonly message: string;
  readonly timestamp: number;
  readonly source?: string;
}

export interface BrowserPickedElement {
  readonly selector: string;
  readonly tagName: string;
  readonly role?: string;
  readonly ariaLabel?: string;
  readonly textExcerpt?: string;
  readonly url?: string;
  readonly boundingBox?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface BrowserAriaSnapshotStats {
  readonly nodeCount: number;
  readonly refCount: number;
  readonly textLength: number;
  readonly iframeCount?: number;
  readonly maxDepth?: number;
}

export interface BrowserAriaRefFingerprint {
  readonly role: string;
  readonly name: string;
  readonly tagName: string;
  readonly type: string;
  readonly ariaLabel: string;
}

export interface BrowserAriaRefMetadata {
  readonly ref: string;
  readonly fingerprint: BrowserAriaRefFingerprint;
}

export interface BrowserAriaSnapshot {
  readonly format: "aria-yaml";
  readonly snapshot: string;
  readonly truncated: boolean;
  readonly refs: readonly BrowserAriaRefMetadata[];
  readonly stats: BrowserAriaSnapshotStats;
}

export interface BrowserWaitOptions {
  /** Fixed sleep duration in milliseconds when no condition is given. */
  readonly ms?: number;
  /** Wait until a CSS selector matches a visible element. */
  readonly selector?: string;
  /** Wait until an ARIA ref (`@e1`) resolves to a connected element. */
  readonly ref?: string;
  /** Wait until `document.body.innerText` includes this substring. */
  readonly text?: string;
  /** Maximum time to wait for a condition (default 10000ms). */
  readonly timeoutMs?: number;
}

export interface BrowserScrollOptions {
  readonly x?: number;
  readonly y?: number;
  readonly deltaX?: number;
  readonly deltaY?: number;
  readonly direction?: "up" | "down" | "left" | "right";
  readonly amount?: number;
  readonly ref?: string;
  readonly selector?: string;
}

export type BrowserClickTarget =
  | { readonly ref: string }
  | { readonly selector: string }
  | { readonly x: number; readonly y: number };

export interface BrowserTypeTarget {
  readonly text: string;
  readonly ref?: string;
  readonly selector?: string;
  readonly x?: number;
  readonly y?: number;
  readonly clear?: boolean;
  readonly submit?: boolean;
}

export interface BrowserFillTarget {
  readonly ref?: string;
  readonly selector?: string;
  readonly value: string;
}

export type BrowserTrustedKey = "Enter" | "Tab" | "Escape" | "Backspace";

export interface BrowserControllerState {
  readonly browserId: string;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly url: string;
  readonly logicalUrl: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly incognito: boolean;
  readonly viewportPresetId: string;
  readonly tunneled: boolean;
}

export interface BrowserAutomationController {
  readonly browserId: string;
  readonly serverId: string;
  readonly workspaceId: string;
  getState(): BrowserControllerState;
  navigate(url: string): Promise<{ url: string; title: string }>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  snapshot(): Promise<BrowserAriaSnapshot>;
  evaluate(script: string, options?: { timeout?: number }): Promise<{ value: unknown }>;
  logs(options?: {
    level?: BrowserConsoleLogLevel;
    limit?: number;
    clear?: boolean;
  }): Promise<readonly BrowserConsoleLogEntry[]>;
  wait(options: BrowserWaitOptions): Promise<{ matched: boolean; elapsedMs: number }>;
  scroll(options: BrowserScrollOptions): Promise<{ scrollX: number; scrollY: number }>;
  click(target: BrowserClickTarget): Promise<{ ok: boolean; trusted: boolean; x: number; y: number }>;
  type(target: BrowserTypeTarget): Promise<{ ok: boolean; trusted: boolean }>;
  fill(target: BrowserFillTarget): Promise<{ ok: boolean; trusted: boolean }>;
  pressKey(key: BrowserTrustedKey | (string & {})): Promise<{ ok: boolean; trusted: boolean }>;
  setViewport(presetId: string): void;
}

export interface AgentCursorState {
  readonly x: number;
  readonly y: number;
  readonly pressed: boolean;
  readonly sequence: number;
  readonly visible: boolean;
}

// ============================================================================
// 2. Remote Workspace Tunnel URL Rewriter Hook (Runtime Injection Point)
// ============================================================================

export interface BrowserUrlRewriterContext {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly browserId: string;
  readonly url: string;
  /** True when the workspace belongs to a remote (non-local) Host (ADR-005). */
  readonly isRemoteHost?: boolean;
}

export interface BrowserTunnelRewriteResult {
  /** Physical URL loaded by `<WebView>` (e.g. `http://127.0.0.1:54321/path`). */
  readonly physicalUrl: string;
  /** Logical URL displayed in the address bar (e.g. `http://localhost:3000/path`). */
  readonly logicalUrl: string;
  /** Indicates the page is served via a remote workspace localhost tunnel. */
  readonly tunneled: boolean;
  /** Optional concise badge/tooltip subtitle, e.g. `remote :3000`. */
  readonly tunnelLabel?: string;
  /** True when ADR-005 forbids opening a remote workspace's loopback URL directly on this device. */
  readonly blocked?: boolean;
  /** Human-readable tunnel error shown instead of falling back locally. */
  readonly errorMessage?: string;
}

export type BrowserUrlRewriter = (
  ctx: BrowserUrlRewriterContext,
) => BrowserTunnelRewriteResult | null | undefined;

export function isLoopbackBrowserUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost")) return true;
    if (host === "::1" || host === "[::1]" || host === "0.0.0.0") return true;
    if (/^127(?:\.\d{1,3}){3}$/.test(host)) return true;
    return false;
  } catch {
    return false;
  }
}

let activeUrlRewriter: BrowserUrlRewriter | null = null;
const urlRewriterVersionSig = signal(0);

/** Reactive version counter incremented whenever the runtime swaps the tunnel URL rewriter. */
export const browserUrlRewriterVersion = () => urlRewriterVersionSig();

/**
 * Registers a runtime-supplied URL rewriter that maps remote workspace
 * `localhost:<port>` addresses to local in-process `127.0.0.1:<tunnelPort>` URLs.
 * Returns a cleanup callback that restores the previous state if still current.
 */
export function setBrowserUrlRewriter(rewriter: BrowserUrlRewriter | null): () => void {
  activeUrlRewriter = rewriter;
  urlRewriterVersionSig.update((n) => n + 1);
  return () => {
    if (activeUrlRewriter === rewriter) {
      activeUrlRewriter = null;
      urlRewriterVersionSig.update((n) => n + 1);
    }
  };
}

export function getBrowserUrlRewriter(): BrowserUrlRewriter | null {
  return activeUrlRewriter;
}

const REMOTE_LOOPBACK_UNAVAILABLE =
  "Remote localhost tunnel is unavailable. Previewing remote localhost never falls back to this device.";

export function rewriteBrowserUrl(ctx: BrowserUrlRewriterContext): BrowserTunnelRewriteResult {
  // Read version signal so reactive callers re-evaluate when a tunnel rewriter attaches.
  void urlRewriterVersionSig();
  const requiresTunnel = ctx.isRemoteHost === true && isLoopbackBrowserUrl(ctx.url);

  if (activeUrlRewriter) {
    try {
      const mapped = activeUrlRewriter(ctx);
      if (mapped && mapped.blocked) {
        return {
          physicalUrl: "",
          logicalUrl: mapped.logicalUrl || ctx.url,
          tunneled: false,
          blocked: true,
          errorMessage: mapped.errorMessage || REMOTE_LOOPBACK_UNAVAILABLE,
        };
      }
      if (mapped && mapped.physicalUrl) {
        if (requiresTunnel && !mapped.tunneled) {
          return {
            physicalUrl: "",
            logicalUrl: ctx.url,
            tunneled: false,
            blocked: true,
            errorMessage: mapped.errorMessage || REMOTE_LOOPBACK_UNAVAILABLE,
          };
        }
        return mapped;
      }
    } catch (error) {
      if (requiresTunnel) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
          physicalUrl: "",
          logicalUrl: ctx.url,
          tunneled: false,
          blocked: true,
          errorMessage: detail
            ? `Remote localhost tunnel failed: ${detail}`
            : REMOTE_LOOPBACK_UNAVAILABLE,
        };
      }
      // Local or public URLs may continue directly if a custom rewriter throws.
    }
  }

  if (requiresTunnel) {
    return {
      physicalUrl: "",
      logicalUrl: ctx.url,
      tunneled: false,
      blocked: true,
      errorMessage: REMOTE_LOOPBACK_UNAVAILABLE,
    };
  }

  return {
    physicalUrl: ctx.url,
    logicalUrl: ctx.url,
    tunneled: false,
  };
}

// ============================================================================
// 2b. Cross-Panel Element Pick Request Hook (Composer -> Browser)
// ============================================================================

export interface BrowserElementPickRequest {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly targetId: string;
  readonly seq: number;
}

let pickRequestSeq = 0;
const pendingPickSig = signal<BrowserElementPickRequest | null>(null);

export const pendingBrowserElementPick = () => pendingPickSig();

/**
 * Asks the workspace's embedded browser panel to enter element-pick mode and attach
 * the chosen element to `targetId` (an agent id or draft id).
 */
export function requestBrowserElementPick(
  serverId: string,
  workspaceId: string,
  targetId: string,
): number {
  pickRequestSeq += 1;
  pendingPickSig.set({ serverId, workspaceId, targetId, seq: pickRequestSeq });
  return pickRequestSeq;
}

export function consumeBrowserElementPick(seq: number): void {
  if (pendingPickSig()?.seq === seq) {
    pendingPickSig.set(null);
  }
}

// ============================================================================
// 3. Automation Controller Registry (ADR-335 Bridge Hook)
// ============================================================================

const controllerRegistry = new Map<string, BrowserAutomationController>();
const registryListeners = new Set<() => void>();

function notifyRegistryListeners(): void {
  for (const listener of registryListeners) {
    try {
      listener();
    } catch {
      // Isolate listener errors.
    }
  }
}

export function registerBrowserController(
  browserId: string,
  controller: BrowserAutomationController,
): () => void {
  controllerRegistry.set(browserId, controller);
  notifyRegistryListeners();
  return () => {
    if (controllerRegistry.get(browserId) === controller) {
      controllerRegistry.delete(browserId);
      notifyRegistryListeners();
    }
  };
}

export function getBrowserController(browserId: string): BrowserAutomationController | undefined {
  return controllerRegistry.get(browserId);
}

export function listBrowserControllers(workspaceId?: string): readonly BrowserAutomationController[] {
  const all = Array.from(controllerRegistry.values());
  return workspaceId ? all.filter((c) => c.workspaceId === workspaceId) : all;
}

export function onBrowserControllersChange(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

// ============================================================================
// 4. Bridge Message Parsing & Attachment Packaging
// ============================================================================

export type BrowserBridgeMessage =
  | {
      readonly kind: "element_selected";
      readonly sessionToken: string;
      readonly payload: BrowserPickedElement;
    }
  | {
      readonly kind: "element_cancelled";
      readonly sessionToken: string;
    }
  | {
      readonly kind: "console";
      readonly entry: BrowserConsoleLogEntry;
    };

export function parseBrowserBridgeMessage(raw: string): BrowserBridgeMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  if (record.__aitBrowserBridge !== true) return null;

  if (record.kind === "element_cancelled" && typeof record.sessionToken === "string") {
    return { kind: "element_cancelled", sessionToken: record.sessionToken };
  }

  if (
    record.kind === "element_selected" &&
    typeof record.sessionToken === "string" &&
    record.payload &&
    typeof record.payload === "object"
  ) {
    const p = record.payload as Record<string, unknown>;
    if (typeof p.selector !== "string" || typeof p.tagName !== "string") return null;
    const rawBox =
      p.boundingBox && typeof p.boundingBox === "object"
        ? (p.boundingBox as Record<string, unknown>)
        : null;
    const boundingBox =
      rawBox &&
      typeof rawBox.x === "number" &&
      typeof rawBox.y === "number" &&
      typeof rawBox.width === "number" &&
      typeof rawBox.height === "number"
        ? {
            x: Math.round(rawBox.x),
            y: Math.round(rawBox.y),
            width: Math.round(rawBox.width),
            height: Math.round(rawBox.height),
          }
        : undefined;
    return {
      kind: "element_selected",
      sessionToken: record.sessionToken,
      payload: {
        selector: p.selector,
        tagName: p.tagName,
        role: typeof p.role === "string" && p.role ? p.role : undefined,
        ariaLabel: typeof p.ariaLabel === "string" && p.ariaLabel ? p.ariaLabel : undefined,
        textExcerpt: typeof p.textExcerpt === "string" && p.textExcerpt ? p.textExcerpt : undefined,
        url: typeof p.url === "string" && p.url ? p.url : undefined,
        boundingBox,
      },
    };
  }

  if (record.kind === "console" && record.entry && typeof record.entry === "object") {
    const e = record.entry as Record<string, unknown>;
    const level = e.level;
    if (
      level !== "log" &&
      level !== "info" &&
      level !== "warn" &&
      level !== "error" &&
      level !== "debug"
    ) {
      return null;
    }
    return {
      kind: "console",
      entry: {
        id: typeof e.id === "string" ? e.id : `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        level,
        message: typeof e.message === "string" ? e.message : String(e.message ?? ""),
        timestamp: typeof e.timestamp === "number" ? e.timestamp : Date.now(),
        source: typeof e.source === "string" ? e.source : undefined,
      },
    };
  }

  return null;
}

export function toBrowserElementAttachment(
  picked: BrowserPickedElement,
  customNote?: string,
): ComposerAttachment {
  const noteParts: string[] = [];
  if (picked.role) noteParts.push(`role=${picked.role}`);
  if (picked.ariaLabel) noteParts.push(`label="${picked.ariaLabel}"`);
  if (picked.url) noteParts.push(picked.url);
  if (customNote?.trim()) noteParts.push(customNote.trim());

  const annotation: BrowserElementAnnotation = {
    selector: picked.selector,
    tagName: picked.tagName,
    textExcerpt: picked.textExcerpt,
    note: noteParts.length > 0 ? noteParts.join(" · ") : undefined,
    boundingBox: picked.boundingBox,
  };

  return {
    id: `browser-el-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind: "browser_element",
    annotation,
  };
}

// ============================================================================
// 5. Injected Page Scripts (Console Capture, ARIA Snapshot, Element Picker)
// ============================================================================

/**
 * Injected via `injectedJavaScriptBeforeContentLoaded` so console output and uncaught
 * exceptions are captured from the first script turn for `browser_logs`.
 */
export const CONSOLE_CAPTURE_BEFORE_LOAD_SCRIPT = String.raw`(() => {
  if (window.__AIT_CONSOLE_HOOKED__) return;
  window.__AIT_CONSOLE_HOOKED__ = true;
  const MAX_LOGS = 300;
  const queue = [];
  let seq = 0;

  function formatArg(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.stack || value.message || String(value);
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    try {
      const seen = new WeakSet();
      const json = JSON.stringify(value, (_k, v) => {
        if (typeof v === 'object' && v !== null) {
          if (seen.has(v)) return '[Circular]';
          seen.add(v);
        }
        return v;
      });
      return json && json.length > 1000 ? json.slice(0, 1000) + '…' : (json || String(value));
    } catch {
      return String(value);
    }
  }

  function pushEntry(level, args, source) {
    const message = Array.prototype.map.call(args, formatArg).join(' ').slice(0, 2000);
    const entry = {
      id: 'c-' + (++seq) + '-' + Date.now(),
      level,
      message,
      timestamp: Date.now(),
      source: source || location.href
    };
    queue.push(entry);
    if (queue.length > MAX_LOGS) queue.splice(0, queue.length - MAX_LOGS);
    try {
      if (window.nsh && typeof window.nsh.postMessage === 'function') {
        window.nsh.postMessage(JSON.stringify({
          __aitBrowserBridge: true,
          kind: 'console',
          entry
        }));
      }
    } catch {}
  }

  const levels = ['log', 'info', 'warn', 'error', 'debug'];
  for (const level of levels) {
    const original = console[level];
    console[level] = function(...args) {
      pushEntry(level, args);
      if (typeof original === 'function') {
        return original.apply(this, args);
      }
    };
  }

  window.addEventListener('error', (event) => {
    const loc = event.filename ? (event.filename + ':' + event.lineno + ':' + event.colno) : location.href;
    pushEntry('error', [event.message || 'Uncaught error'], loc);
  });

  window.addEventListener('unhandledrejection', (event) => {
    pushEntry('error', ['Unhandled promise rejection:', event.reason], location.href);
  });

  Object.defineProperty(window, '__AIT_CONSOLE_LOGS__', {
    configurable: true,
    enumerable: false,
    value: {
      read(clear) {
        const copy = queue.slice();
        if (clear) queue.length = 0;
        return copy;
      },
      clear() {
        queue.length = 0;
      }
    }
  });
})();`;

export const ARIA_SNAPSHOT_SCRIPT_MARKER = "__AIT_ARIA_SNAPSHOT__";

/**
 * Generates an accessible ARIA tree with stable `@e1`, `@e2`, ... element references
 * for `browser_snapshot` and subsequent ref-based `browser_click` / `browser_fill` calls.
 */
export const ARIA_SNAPSHOT_SCRIPT = String.raw`(() => {
  const MARKER = ${JSON.stringify(ARIA_SNAPSHOT_SCRIPT_MARKER)};
  const MAX_NODES = 1500;
  const MAX_REFS = 500;
  const MAX_TEXT_LENGTH = 80000;
  const ACTIONABLE_ROLES = new Set([
    'button', 'checkbox', 'combobox', 'link', 'menuitem', 'option',
    'radio', 'searchbox', 'slider', 'spinbutton', 'switch', 'tab', 'textbox', 'treeitem'
  ]);

  function normalizeText(value) {
    return String(value || '').replace(/[\u200b\u00ad]/g, '').replace(/[\r\n\s\t]+/g, ' ').trim();
  }

  function visibilityFor(element) {
    if (!(element instanceof Element)) return false;
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? 'box' : 'boxless';
  }

  function explicitRole(element) {
    const role = element.getAttribute('role');
    if (!role || role === 'presentation' || role === 'none') return null;
    return role.split(/\s+/)[0].toLowerCase();
  }

  function implicitRole(element) {
    const tag = element.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'a' && element.hasAttribute('href')) return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (element instanceof HTMLElement && element.isContentEditable) return 'textbox';
    if (tag === 'main') return 'main';
    if (tag === 'nav') return 'navigation';
    if (tag === 'header') return 'banner';
    if (tag === 'footer') return 'contentinfo';
    if (tag === 'section') return element.getAttribute('aria-label') ? 'region' : null;
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'li') return 'listitem';
    if (tag === 'table') return 'table';
    if (tag === 'tr') return 'row';
    if (tag === 'th') return 'columnheader';
    if (tag === 'td') return 'cell';
    if (tag === 'iframe') return 'iframe';
    if (tag === 'input') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return 'searchbox';
      if (type === 'hidden') return null;
      return 'textbox';
    }
    return null;
  }

  function roleFor(element) {
    return explicitRole(element) || implicitRole(element);
  }

  function labelText(element) {
    if (!(element instanceof HTMLElement)) return '';
    if (element.id) {
      const escapedId = window.CSS && typeof window.CSS.escape === 'function'
        ? window.CSS.escape(element.id)
        : String(element.id).replace(/"/g, '\\"');
      const label = document.querySelector('label[for="' + escapedId + '"]');
      if (label) return normalizeText(label.textContent);
    }
    const closestLabel = element.closest('label');
    return closestLabel ? normalizeText(closestLabel.textContent) : '';
  }

  function nameFor(element, role) {
    const tag = element.tagName.toLowerCase();
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ');
      const normalized = normalizeText(text);
      if (normalized) return normalized;
    }
    const pieces = [
      element.getAttribute('aria-label'),
      labelText(element),
      element.getAttribute('alt'),
      element.getAttribute('title'),
      tag === 'input' || tag === 'textarea' ? element.getAttribute('placeholder') : null,
      tag === 'input' || tag === 'textarea' ? element.value : null,
      role === 'button' || role === 'link' || role === 'heading' || ACTIONABLE_ROLES.has(role)
        ? element.textContent
        : null
    ];
    return normalizeText(pieces.find((piece) => normalizeText(piece).length > 0) || '');
  }

  function fingerprintNameFor(element, role, name) {
    const tag = element.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return name;
    const mutableValue = normalizeText(element.value);
    if (!mutableValue || name !== mutableValue) return name;
    return '';
  }

  function inheritedDisabled(element) {
    if (!(element instanceof Element)) return false;
    if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') return true;
    if (element.closest('fieldset[disabled]')) return true;
    return element.closest('[aria-disabled="true"]') !== null;
  }

  function isActionable(element, role) {
    if (!role || !ACTIONABLE_ROLES.has(role)) return false;
    if (visibilityFor(element) !== 'box') return false;
    if (inheritedDisabled(element)) return false;
    return true;
  }

  function fingerprintFor(element, role, name) {
    return {
      role,
      name: fingerprintNameFor(element, role, name),
      tagName: element.tagName.toLowerCase(),
      type: element.getAttribute('type') || '',
      ariaLabel: element.getAttribute('aria-label') || ''
    };
  }

  function fingerprintMatches(element, fingerprint) {
    const role = roleFor(element) || 'generic';
    const name = nameFor(element, role);
    const current = fingerprintFor(element, role, name);
    return current.role === fingerprint.role &&
      current.name === fingerprint.name &&
      current.tagName === fingerprint.tagName &&
      current.type === fingerprint.type &&
      current.ariaLabel === fingerprint.ariaLabel;
  }

  function ensureRuntime() {
    const runtime = {
      refs: new Map(),
      resolve(ref, fingerprint) {
        const element = this.refs.get(ref);
        if (!element || !element.isConnected) {
          return { ok: false, reason: 'stale_ref' };
        }
        if (fingerprint && !fingerprintMatches(element, fingerprint)) {
          return { ok: false, reason: 'stale_ref' };
        }
        return { ok: true, element };
      }
    };
    Object.defineProperty(window, '__AIT_BROWSER_AUTOMATION__', {
      configurable: true,
      enumerable: false,
      value: runtime
    });
    Object.defineProperty(window, '__PASEO_BROWSER_AUTOMATION__', {
      configurable: true,
      enumerable: false,
      value: runtime
    });
    return runtime;
  }

  function stateAttributes(element, role) {
    const attrs = [];
    if (role === 'heading') {
      const tag = element.tagName.toLowerCase();
      const level = /^h[1-6]$/.test(tag) ? Number(tag.slice(1)) : Number(element.getAttribute('aria-level') || 0);
      if (level) attrs.push('level=' + level);
    }
    if (element.matches && element.matches('input[type="checkbox"], input[type="radio"]')) {
      attrs.push('checked=' + (element.checked ? 'true' : 'false'));
    }
    if (element.getAttribute('aria-checked')) attrs.push('checked=' + element.getAttribute('aria-checked'));
    if (element.getAttribute('aria-expanded')) attrs.push('expanded=' + element.getAttribute('aria-expanded'));
    if (element.getAttribute('aria-pressed')) attrs.push('pressed=' + element.getAttribute('aria-pressed'));
    if (element.getAttribute('aria-selected')) attrs.push('selected=' + element.getAttribute('aria-selected'));
    return attrs;
  }

  let nodeCount = 0;
  let refCount = 0;
  let iframeCount = 0;
  let maxDepth = 0;
  let truncated = false;
  let textBudget = MAX_TEXT_LENGTH;
  const runtime = ensureRuntime();

  function countNode(depth) {
    if (nodeCount >= MAX_NODES) {
      truncated = true;
      return false;
    }
    nodeCount += 1;
    maxDepth = Math.max(maxDepth, depth);
    return true;
  }

  function cappedText(text) {
    if (text.length <= textBudget) {
      textBudget -= text.length;
      return text;
    }
    truncated = true;
    const capped = text.slice(0, Math.max(0, textBudget));
    textBudget = 0;
    return capped;
  }

  function visitNode(domNode, depth) {
    if (!countNode(depth)) return null;
    if (domNode.nodeType === Node.TEXT_NODE) {
      const text = cappedText(normalizeText(domNode.textContent));
      if (!text) return null;
      return { kind: 'text', text };
    }
    if (!(domNode instanceof Element)) return null;
    const visibility = visibilityFor(domNode);
    if (!visibility) return null;
    if (domNode.getAttribute('aria-hidden') === 'true') return null;

    const role = roleFor(domNode);
    const name = role ? nameFor(domNode, role) : '';
    const children = [];
    for (const child of Array.from(domNode.childNodes)) {
      const childSnapshot = visitNode(child, depth + 1);
      if (childSnapshot) children.push(childSnapshot);
      if (truncated) break;
    }

    if (domNode.tagName.toLowerCase() === 'iframe') {
      iframeCount += 1;
    }

    if (visibility === 'boxless') {
      return children.length > 0 ? { kind: 'group', children } : null;
    }
    if (!role && children.length === 0) return null;
    const snapshotNode = role
      ? { kind: 'role', role, name, tagName: domNode.tagName.toLowerCase(), attributes: stateAttributes(domNode, role), children }
      : { kind: 'group', children };
    if (role && isActionable(domNode, role) && refCount < MAX_REFS) {
      const ref = '@e' + (refCount + 1);
      const fingerprint = fingerprintFor(domNode, role, name);
      refCount += 1;
      runtime.refs.set(ref, domNode);
      snapshotNode.ref = ref;
      snapshotNode.fingerprint = fingerprint;
    } else if (role && isActionable(domNode, role)) {
      truncated = true;
    }
    return snapshotNode;
  }

  const root = {
    kind: 'role',
    role: 'document',
    name: normalizeText(document.title),
    tagName: 'document',
    attributes: [],
    children: []
  };
  const container = document.body || document.documentElement;
  if (container) {
    for (const child of Array.from(container.childNodes)) {
      const childSnapshot = visitNode(child, 1);
      if (childSnapshot) root.children.push(childSnapshot);
      if (truncated) break;
    }
  }

  return JSON.stringify({
    marker: MARKER,
    root,
    refs: Array.from(runtime.refs.entries()).map(([ref, element]) => {
      const role = roleFor(element) || 'generic';
      const name = nameFor(element, role);
      return { ref, fingerprint: fingerprintFor(element, role, name) };
    }),
    truncated,
    stats: { nodeCount, refCount, textLength: 0, iframeCount, maxDepth }
  });
})()`;

interface SnapshotTreeNode {
  kind: "role" | "text" | "group";
  role?: string;
  name?: string;
  text?: string;
  attributes?: string[];
  ref?: string;
  children?: SnapshotTreeNode[];
}

const MAX_RENDERED_SNAPSHOT_LENGTH = 80_000;
const TRUNCATION_LINE = '- text: "Snapshot truncated."';

function renderSnapshotLines(node: SnapshotTreeNode, depth: number): string[] {
  if (node.kind === "group") {
    return (node.children ?? []).flatMap((child) => renderSnapshotLines(child, depth));
  }
  const indent = "  ".repeat(depth);
  if (node.kind === "text") {
    return [`${indent}- text: ${JSON.stringify(node.text ?? "")}`];
  }
  const attrs = [...(node.attributes ?? [])];
  if (node.ref) attrs.push(`ref=${node.ref}`);
  const suffix = attrs.length > 0 ? ` [${attrs.join(" ")}]` : "";
  const own = `${indent}- ${node.role ?? "generic"}${node.name ? ` ${JSON.stringify(node.name)}` : ""}${suffix}`;
  const kids = (node.children ?? []).flatMap((child) => renderSnapshotLines(child, depth + 1));
  return [own, ...kids];
}

export function renderAriaSnapshot(raw: unknown): BrowserAriaSnapshot {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  if (!parsed || typeof parsed !== "object") {
    return {
      format: "aria-yaml",
      snapshot: "- document",
      truncated: false,
      refs: [],
      stats: { nodeCount: 0, refCount: 0, textLength: 10 },
    };
  }
  const rec = parsed as Record<string, unknown>;
  const root = (rec.root ?? { kind: "role", role: "document", children: [] }) as SnapshotTreeNode;
  const lines = renderSnapshotLines(root, 0);
  let snapshot = lines.length > 0 ? lines.join("\n") : "- document";
  let truncated = rec.truncated === true;

  if (snapshot.length > MAX_RENDERED_SNAPSHOT_LENGTH) {
    const budget = MAX_RENDERED_SNAPSHOT_LENGTH - TRUNCATION_LINE.length - 1;
    snapshot = `${snapshot.slice(0, Math.max(0, budget)).replace(/\n[^\n]*$/, "")}\n${TRUNCATION_LINE}`;
    truncated = true;
  } else if (truncated && snapshot.length + TRUNCATION_LINE.length + 1 <= MAX_RENDERED_SNAPSHOT_LENGTH) {
    snapshot = `${snapshot}\n${TRUNCATION_LINE}`;
  }

  const refs = Array.isArray(rec.refs) ? (rec.refs as BrowserAriaRefMetadata[]) : [];
  const rawStats = (rec.stats ?? {}) as Record<string, unknown>;
  return {
    format: "aria-yaml",
    snapshot,
    truncated,
    refs,
    stats: {
      nodeCount: typeof rawStats.nodeCount === "number" ? rawStats.nodeCount : 0,
      refCount: refs.length,
      textLength: snapshot.length,
      iframeCount: typeof rawStats.iframeCount === "number" ? rawStats.iframeCount : undefined,
      maxDepth: typeof rawStats.maxDepth === "number" ? rawStats.maxDepth : undefined,
    },
  };
}

/**
 * Builds the injected DOM Element Picker script.
 * Uses active NSH theme tokens for highlight and badge styling so it harmonizes with the app theme.
 */
export function buildElementPickerScript(sessionToken: string): string {
  const accentColor = token("primary");
  const badgeBg = token("popover");
  const badgeFg = token("popover-foreground");
  const badgeBorder = token("border");
  return String.raw`(() => {
    const sessionToken = ${JSON.stringify(sessionToken)};
    const accentColor = ${JSON.stringify(accentColor)};
    const badgeBg = ${JSON.stringify(badgeBg)};
    const badgeFg = ${JSON.stringify(badgeFg)};
    const badgeBorder = ${JSON.stringify(badgeBorder)};

    if (window.__AIT_ELEMENT_PICKER__) {
      window.__AIT_ELEMENT_PICKER__.destroy();
    }
    if (!document.documentElement || !document.head) return;

    const style = document.createElement('style');
    style.textContent = [
      '.__ait-pick-hover { outline: 2px solid ' + accentColor + ' !important; outline-offset: 2px !important; cursor: crosshair !important; }',
      '.__ait-pick-active, .__ait-pick-active * { cursor: crosshair !important; user-select: none !important; }',
      '.__ait-pick-badge { position: fixed; z-index: 2147483647; pointer-events: none; max-width: 360px; padding: 4px 8px; border-radius: 6px; background: ' + badgeBg + '; color: ' + badgeFg + '; border: 1px solid ' + badgeBorder + '; font: 500 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; box-shadow: 0 4px 14px rgba(0,0,0,0.18); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }'
    ].join('\n');
    document.head.appendChild(style);
    document.documentElement.classList.add('__ait-pick-active');

    const badge = document.createElement('div');
    badge.className = '__ait-pick-badge';
    badge.style.display = 'none';
    document.documentElement.appendChild(badge);

    let hovered = null;

    function roleOf(el) {
      const explicit = el.getAttribute && el.getAttribute('role');
      if (explicit && explicit !== 'none' && explicit !== 'presentation') {
        return explicit.split(/\s+/)[0].toLowerCase();
      }
      const tag = (el.tagName || '').toLowerCase();
      if (/^h[1-6]$/.test(tag)) return 'heading';
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'button' || tag === 'summary') return 'button';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (tag === 'input') {
        const t = (el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
        if (t === 'search') return 'searchbox';
        return 'textbox';
      }
      if (tag === 'nav') return 'navigation';
      if (tag === 'main') return 'main';
      if (tag === 'img') return 'img';
      return '';
    }

    function buildSelector(el) {
      if (el.id) return '#' + el.id;
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 6) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift('#' + cur.id);
          break;
        }
        let sib = cur;
        let nth = 1;
        while ((sib = sib.previousElementSibling)) {
          if (sib.tagName === cur.tagName) nth += 1;
        }
        if (nth > 1) seg += ':nth-of-type(' + nth + ')';
        parts.unshift(seg);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    }

    function postBridge(message) {
      try {
        if (window.nsh && typeof window.nsh.postMessage === 'function') {
          window.nsh.postMessage(JSON.stringify({ __aitBrowserBridge: true, ...message }));
        }
      } catch {}
    }

    function onMove(e) {
      const target = e.target;
      if (!(target instanceof Element) || target === badge) return;
      if (hovered && hovered !== target) hovered.classList.remove('__ait-pick-hover');
      hovered = target;
      hovered.classList.add('__ait-pick-hover');
      const rect = target.getBoundingClientRect();
      const role = roleOf(target);
      const tag = target.tagName.toLowerCase();
      const id = target.id ? '#' + target.id : '';
      const roleTag = role ? ' [' + role + ']' : '';
      badge.textContent = tag + id + roleTag + '  ' + Math.round(rect.width) + '×' + Math.round(rect.height);
      badge.style.display = 'block';
      const bw = badge.offsetWidth || 160;
      const bh = badge.offsetHeight || 24;
      let top = rect.top - bh - 6;
      if (top < 6) top = rect.bottom + 6;
      if (top + bh > window.innerHeight - 6) top = Math.max(6, e.clientY - bh - 8);
      let left = Math.min(Math.max(6, rect.left), Math.max(6, window.innerWidth - bw - 6));
      badge.style.top = Math.round(top) + 'px';
      badge.style.left = Math.round(left) + 'px';
    }

    function onClick(e) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const el = e.target;
      if (!(el instanceof Element)) return;
      if (hovered) hovered.classList.remove('__ait-pick-hover');
      const rect = el.getBoundingClientRect();
      const text = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 280);
      const payload = {
        selector: buildSelector(el),
        tagName: el.tagName.toLowerCase(),
        role: roleOf(el) || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        textExcerpt: text || undefined,
        url: location.href,
        boundingBox: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      };
      destroy();
      postBridge({ kind: 'element_selected', sessionToken, payload });
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        destroy();
        postBridge({ kind: 'element_cancelled', sessionToken });
      }
    }

    function blockEvent(e) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }

    function destroy() {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', blockEvent, true);
      document.removeEventListener('mouseup', blockEvent, true);
      document.removeEventListener('pointerdown', blockEvent, true);
      document.removeEventListener('pointerup', blockEvent, true);
      document.removeEventListener('submit', blockEvent, true);
      document.documentElement.classList.remove('__ait-pick-active');
      if (hovered) hovered.classList.remove('__ait-pick-hover');
      if (badge.parentNode) badge.parentNode.removeChild(badge);
      if (style.parentNode) style.parentNode.removeChild(style);
      window.__AIT_ELEMENT_PICKER__ = null;
    }

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', blockEvent, true);
    document.addEventListener('mouseup', blockEvent, true);
    document.addEventListener('pointerdown', blockEvent, true);
    document.addEventListener('pointerup', blockEvent, true);
    document.addEventListener('submit', blockEvent, true);
    window.__AIT_ELEMENT_PICKER__ = { sessionToken, destroy };
  })();`;
}

export function buildElementPickerCancelScript(sessionToken?: string): string {
  if (sessionToken) {
    return `if (window.__AIT_ELEMENT_PICKER__ && window.__AIT_ELEMENT_PICKER__.sessionToken === ${JSON.stringify(sessionToken)}) { window.__AIT_ELEMENT_PICKER__.destroy(); }`;
  }
  return `if (window.__AIT_ELEMENT_PICKER__) { window.__AIT_ELEMENT_PICKER__.destroy(); }`;
}

export function buildClearSessionStorageScript(): string {
  return String.raw`(() => {
    try { window.localStorage && window.localStorage.clear(); } catch {}
    try { window.sessionStorage && window.sessionStorage.clear(); } catch {}
    try {
      const parts = (document.cookie || '').split(';');
      for (const part of parts) {
        const eq = part.indexOf('=');
        const name = (eq > -1 ? part.slice(0, eq) : part).trim();
        if (name) {
          document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
        }
      }
    } catch {}
    if (window.__AIT_CONSOLE_LOGS__) {
      try { window.__AIT_CONSOLE_LOGS__.clear(); } catch {}
    }
  })();`;
}

// ============================================================================
// 6. BrowserAutomationController Factory
// ============================================================================

export interface BrowserControllerHost {
  readonly browserId: string;
  readonly serverId: string;
  readonly workspaceId: string;
  getWebViewRef(): WebViewRef | undefined;
  getState(): BrowserControllerState;
  navigateTo(url: string): void;
  setViewportPreset(presetId: string): void;
  getConsoleLogs(): readonly BrowserConsoleLogEntry[];
  clearConsoleLogs(): void;
  moveAgentCursor(x: number, y: number, pressed: boolean): void;
}

const TRUSTED_KEYS = new Set<string>(["Enter", "Tab", "Escape", "Backspace"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function buildLocateElementScript(target: { ref?: string; selector?: string }): string {
  return String.raw`(() => {
    let el = null;
    const ref = ${JSON.stringify(target.ref ?? null)};
    const selector = ${JSON.stringify(target.selector ?? null)};
    if (ref && window.__AIT_BROWSER_AUTOMATION__) {
      const resolved = window.__AIT_BROWSER_AUTOMATION__.resolve(ref);
      if (resolved && resolved.ok) el = resolved.element;
    }
    if (!el && selector) {
      el = document.querySelector(selector);
    }
    if (!(el instanceof Element)) return { ok: false, reason: 'not_found' };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    return {
      ok: true,
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
  })()`;
}

function buildSyntheticClickScript(input: { ref?: string; selector?: string; x: number; y: number }): string {
  return String.raw`(() => {
    const ref = ${JSON.stringify(input.ref ?? null)};
    const selector = ${JSON.stringify(input.selector ?? null)};
    const x = ${JSON.stringify(input.x)};
    const y = ${JSON.stringify(input.y)};
    let el = null;
    if (ref && window.__AIT_BROWSER_AUTOMATION__) {
      const resolved = window.__AIT_BROWSER_AUTOMATION__.resolve(ref);
      if (resolved && resolved.ok) el = resolved.element;
    }
    if (!el && selector) el = document.querySelector(selector);
    if (!el) el = document.elementFromPoint(x, y);
    if (!(el instanceof Element)) return { ok: false };
    if (el instanceof HTMLElement) el.focus();
    const init = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', init));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    el.dispatchEvent(new PointerEvent('pointerup', init));
    el.dispatchEvent(new MouseEvent('mouseup', init));
    el.dispatchEvent(new MouseEvent('click', init));
    return { ok: true };
  })()`;
}

function buildSyntheticTypeScript(input: {
  ref?: string;
  selector?: string;
  text: string;
  clear?: boolean;
  submit?: boolean;
}): string {
  return String.raw`(() => {
    const ref = ${JSON.stringify(input.ref ?? null)};
    const selector = ${JSON.stringify(input.selector ?? null)};
    const text = ${JSON.stringify(input.text)};
    const clear = ${JSON.stringify(Boolean(input.clear))};
    const submit = ${JSON.stringify(Boolean(input.submit))};
    let el = null;
    if (ref && window.__AIT_BROWSER_AUTOMATION__) {
      const resolved = window.__AIT_BROWSER_AUTOMATION__.resolve(ref);
      if (resolved && resolved.ok) el = resolved.element;
    }
    if (!el && selector) el = document.querySelector(selector);
    if (!el) el = document.activeElement;
    if (!(el instanceof Element)) return { ok: false };
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.focus();
    }
    if ('value' in el) {
      const next = clear ? text : String(el.value || '') + text;
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement?.prototype : window.HTMLInputElement?.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (el instanceof HTMLElement && el.isContentEditable) {
      el.textContent = clear ? text : String(el.textContent || '') + text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } else {
      return { ok: false };
    }
    if (submit) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
      const form = el.closest && el.closest('form');
      if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
    }
    return { ok: true };
  })()`;
}

function buildSyntheticKeyScript(key: string): string {
  return String.raw`(() => {
    const key = ${JSON.stringify(key)};
    const el = document.activeElement || document.body;
    if (!el) return { ok: false };
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keypress', { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
    if (key === 'Enter' && el instanceof Element) {
      const form = el.closest('form');
      if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
    }
    return { ok: true };
  })()`;
}

export function createBrowserAutomationController(
  host: BrowserControllerHost,
): BrowserAutomationController {
  let cachedInputAvailable: boolean | null = null;

  async function canSendTrustedInput(): Promise<boolean> {
    if (cachedInputAvailable !== null) return cachedInputAvailable;
    try {
      cachedInputAvailable = await WebView.inputAvailable();
    } catch {
      cachedInputAvailable = false;
    }
    return cachedInputAvailable;
  }

  function requireRef(): WebViewRef {
    const ref = host.getWebViewRef();
    if (!ref) {
      throw new Error(`Browser WebView "${host.browserId}" is not mounted.`);
    }
    return ref;
  }

  async function evaluateScript(script: string, options?: { timeout?: number }): Promise<{ value: unknown }> {
    const ref = requireRef();
    const canEval = await WebView.evaluateAvailable().catch(() => false);
    if (!canEval) {
      throw new Error("WebView.evaluate is unavailable on this platform.");
    }
    return ref.evaluate(script, options);
  }

  async function resolveClickCoordinates(
    target: BrowserClickTarget,
  ): Promise<{ x: number; y: number; ref?: string; selector?: string }> {
    if ("x" in target && "y" in target) {
      return { x: target.x, y: target.y };
    }
    const loc = await evaluateScript(
      buildLocateElementScript({
        ref: "ref" in target ? target.ref : undefined,
        selector: "selector" in target ? target.selector : undefined,
      }),
    );
    const val = loc.value as Record<string, unknown> | null;
    if (!val || val.ok !== true || typeof val.x !== "number" || typeof val.y !== "number") {
      throw new Error(
        `Element not found for ${"ref" in target ? target.ref : target.selector}.`,
      );
    }
    return {
      x: val.x,
      y: val.y,
      ref: "ref" in target ? target.ref : undefined,
      selector: "selector" in target ? target.selector : undefined,
    };
  }

  return {
    browserId: host.browserId,
    serverId: host.serverId,
    workspaceId: host.workspaceId,

    getState: () => host.getState(),

    async navigate(url: string) {
      host.navigateTo(url);
      // Allow navigation state to settle briefly.
      const deadline = Date.now() + 8000;
      await sleep(120);
      while (host.getState().loading && Date.now() < deadline) {
        await sleep(100);
      }
      const state = host.getState();
      return { url: state.logicalUrl, title: state.title };
    },

    async back() {
      requireRef().goBack();
    },

    async forward() {
      requireRef().goForward();
    },

    async reload() {
      requireRef().reload();
    },

    async snapshot() {
      const result = await evaluateScript(ARIA_SNAPSHOT_SCRIPT);
      return renderAriaSnapshot(result.value);
    },

    async evaluate(script: string, options?: { timeout?: number }) {
      return evaluateScript(script, options);
    },

    async logs(options) {
      let entries = host.getConsoleLogs();
      // Merge from in-page buffer if available and host queue is empty.
      if (entries.length === 0) {
        try {
          const res = await evaluateScript(
            `window.__AIT_CONSOLE_LOGS__ ? window.__AIT_CONSOLE_LOGS__.read(${JSON.stringify(Boolean(options?.clear))}) : []`,
          );
          if (Array.isArray(res.value)) {
            entries = res.value as BrowserConsoleLogEntry[];
          }
        } catch {
          // Ignore if page is not scriptable.
        }
      }
      if (options?.level) {
        entries = entries.filter((e) => e.level === options.level);
      }
      if (options?.limit && options.limit > 0) {
        entries = entries.slice(-options.limit);
      }
      if (options?.clear) {
        host.clearConsoleLogs();
        try {
          host.getWebViewRef()?.injectJavaScript(
            `if (window.__AIT_CONSOLE_LOGS__) window.__AIT_CONSOLE_LOGS__.clear();`,
          );
        } catch {
          // Ignore.
        }
      }
      return entries;
    },

    async wait(options: BrowserWaitOptions) {
      const started = Date.now();
      if (options.ms && !options.selector && !options.ref && !options.text) {
        await sleep(options.ms);
        return { matched: true, elapsedMs: Date.now() - started };
      }
      const timeoutMs = options.timeoutMs ?? 10_000;
      const deadline = started + timeoutMs;
      const checkScript = String.raw`(() => {
        const selector = ${JSON.stringify(options.selector ?? null)};
        const ref = ${JSON.stringify(options.ref ?? null)};
        const text = ${JSON.stringify(options.text ?? null)};
        if (ref && window.__AIT_BROWSER_AUTOMATION__) {
          const res = window.__AIT_BROWSER_AUTOMATION__.resolve(ref);
          if (!res || !res.ok) return false;
        }
        if (selector && !document.querySelector(selector)) return false;
        if (text && !(document.body && (document.body.innerText || '').includes(text))) return false;
        return true;
      })()`;

      while (Date.now() < deadline) {
        try {
          const res = await evaluateScript(checkScript, { timeout: 2000 });
          if (res.value === true) {
            return { matched: true, elapsedMs: Date.now() - started };
          }
        } catch {
          // Page might still be navigating.
        }
        await sleep(150);
      }
      return { matched: false, elapsedMs: Date.now() - started };
    },

    async scroll(options: BrowserScrollOptions) {
      const script = String.raw`(() => {
        const opts = ${JSON.stringify(options)};
        if (opts.ref && window.__AIT_BROWSER_AUTOMATION__) {
          const resolved = window.__AIT_BROWSER_AUTOMATION__.resolve(opts.ref);
          if (resolved && resolved.ok) {
            resolved.element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
          }
        } else if (opts.selector) {
          const el = document.querySelector(opts.selector);
          if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        } else if (typeof opts.x === 'number' || typeof opts.y === 'number') {
          window.scrollTo({
            left: typeof opts.x === 'number' ? opts.x : window.scrollX,
            top: typeof opts.y === 'number' ? opts.y : window.scrollY,
            behavior: 'smooth'
          });
        } else {
          const amount = typeof opts.amount === 'number' ? opts.amount : 420;
          let dx = typeof opts.deltaX === 'number' ? opts.deltaX : 0;
          let dy = typeof opts.deltaY === 'number' ? opts.deltaY : 0;
          if (opts.direction === 'down') dy = amount;
          else if (opts.direction === 'up') dy = -amount;
          else if (opts.direction === 'right') dx = amount;
          else if (opts.direction === 'left') dx = -amount;
          window.scrollBy({ left: dx, top: dy, behavior: 'smooth' });
        }
        return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) };
      })()`;
      const res = await evaluateScript(script);
      const val = (res.value ?? {}) as Record<string, unknown>;
      return {
        scrollX: typeof val.scrollX === "number" ? val.scrollX : 0,
        scrollY: typeof val.scrollY === "number" ? val.scrollY : 0,
      };
    },

    async click(target: BrowserClickTarget) {
      const ref = requireRef();
      const coords = await resolveClickCoordinates(target);
      host.moveAgentCursor(coords.x, coords.y, true);

      if (await canSendTrustedInput()) {
        ref.sendInput({ type: "click", x: coords.x, y: coords.y });
        return { ok: true, trusted: true, x: coords.x, y: coords.y };
      }

      const res = await evaluateScript(buildSyntheticClickScript(coords));
      const val = (res.value ?? {}) as Record<string, unknown>;
      return { ok: val.ok === true, trusted: false, x: coords.x, y: coords.y };
    },

    async type(target: BrowserTypeTarget) {
      const ref = requireRef();
      const trusted = await canSendTrustedInput();

      // Locate & focus target first if specified.
      if (target.ref || target.selector || (target.x != null && target.y != null)) {
        const clickTarget: BrowserClickTarget =
          target.ref != null
            ? { ref: target.ref }
            : target.selector != null
              ? { selector: target.selector }
              : { x: target.x!, y: target.y! };
        const coords = await resolveClickCoordinates(clickTarget);
        host.moveAgentCursor(coords.x, coords.y, true);

        if (trusted) {
          ref.sendInput({ type: "click", x: coords.x, y: coords.y });
          // Let native click events settle before typing (per NSH WebViewRef.sendInput contract).
          await sleep(48);
        } else {
          await evaluateScript(buildSyntheticClickScript(coords));
        }
      }

      if (trusted) {
        if (target.clear) {
          await evaluateScript(
            `(() => { const el = document.activeElement; if (el && 'value' in el) { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); } })()`,
          ).catch(() => {});
        }
        ref.sendInput({ type: "text", text: target.text });
        if (target.submit) {
          await sleep(24);
          ref.sendInput({ type: "key", key: "Enter" });
        }
        return { ok: true, trusted: true };
      }

      const res = await evaluateScript(
        buildSyntheticTypeScript({
          ref: target.ref,
          selector: target.selector,
          text: target.text,
          clear: target.clear,
          submit: target.submit,
        }),
      );
      const val = (res.value ?? {}) as Record<string, unknown>;
      return { ok: val.ok === true, trusted: false };
    },

    async fill(target: BrowserFillTarget) {
      return this.type({
        ref: target.ref,
        selector: target.selector,
        text: target.value,
        clear: true,
      });
    },

    async pressKey(key: BrowserTrustedKey | (string & {})) {
      const ref = requireRef();
      if ((await canSendTrustedInput()) && TRUSTED_KEYS.has(key)) {
        ref.sendInput({ type: "key", key: key as BrowserTrustedKey });
        return { ok: true, trusted: true };
      }
      const res = await evaluateScript(buildSyntheticKeyScript(key));
      const val = (res.value ?? {}) as Record<string, unknown>;
      return { ok: val.ok === true, trusted: false };
    },

    setViewport(presetId: string) {
      host.setViewportPreset(presetId);
    },
  };
}

// ============================================================================
// 7. <AgentCursor /> — Spring-Animated Automation Cursor Overlay
// ============================================================================

const CURSOR_BOX = 38;
const CURSOR_TIP_OFFSET = 14;
const CURSOR_ARROW_PATH = new Path2D(
  "M0 0 L4.3 18.3 L8.2 12.6 L13 19.6 L16.5 17.3 L11.7 10.4 L18.3 9.5 Z",
);

export interface AgentCursorProps {
  /** Reactive state accessor for cursor coordinates, press pulse, and visibility. */
  readonly cursor: AgentCursorState;
  /** Uniform scale applied when rendering inside a scaled fixed-device frame (default `1`). */
  readonly scale?: number;
}

/**
 * Floating non-interactive Agent cursor overlay rendered above `<WebView>`.
 * Smoothly springs to `(x, y)` and plays a subtle click ripple when the Agent interacts,
 * while strictly respecting `reduceMotion()`.
 */
export function AgentCursor(props: AgentCursorProps) {
  const posX = createAnimatedValue(0);
  const posY = createAnimatedValue(0);
  const opacity = createAnimatedValue(0);
  const rippleProgress = createAnimatedValue(0);

  let hasPositioned = false;

  effect(() => {
    const state = props.cursor;
    const scale = props.scale ?? 1;
    const targetX = state.x * scale - CURSOR_TIP_OFFSET;
    const targetY = state.y * scale - CURSOR_TIP_OFFSET;

    if (!state.visible) {
      if (reduceMotion()) {
        opacity.set(0);
        return;
      }
      const fadeOut = Animated.timing(opacity, { toValue: 0, duration: 220 });
      fadeOut.start();
      return () => fadeOut.stop();
    }

    if (reduceMotion() || !hasPositioned) {
      posX.set(targetX);
      posY.set(targetY);
      opacity.set(1);
      hasPositioned = true;
      rippleProgress.set(state.pressed ? 1 : 0);
      return;
    }

    const moveAnim = Animated.parallel([
      Animated.spring(posX, { toValue: targetX, stiffness: 340, damping: 28, mass: 0.85 }),
      Animated.spring(posY, { toValue: targetY, stiffness: 340, damping: 28, mass: 0.85 }),
      Animated.timing(opacity, { toValue: 1, duration: 120 }),
    ]);
    moveAnim.start();

    let rippleAnim: ReturnType<typeof Animated.timing> | undefined;
    if (state.pressed) {
      rippleProgress.set(0);
      rippleAnim = Animated.timing(rippleProgress, { toValue: 1, duration: 360 });
      rippleAnim.start();
    }

    return () => {
      moveAnim.stop();
      rippleAnim?.stop();
    };
  });

  cleanup(() => {
    hasPositioned = false;
  });

  const rippleScale = rippleProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 1.35],
  });
  const rippleOpacity = rippleProgress.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [0, 0.45, 0],
  });

  const cursorContainerStyle: ViewStyle = {
    position: "absolute",
    top: 0,
    left: 0,
    width: CURSOR_BOX,
    height: CURSOR_BOX,
    opacity,
    pointerEvents: "none",
    transform: [{ translateX: posX }, { translateY: posY }],
  };

  return (
    <View
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        pointerEvents: "none",
        overflow: "hidden",
      }}
    >
      <View style={cursorContainerStyle}>
        {/* Click ripple ring centered on the arrow tip */}
        <If when={props.cursor.pressed && !reduceMotion()}>
          <View
            class="rounded-full border border-primary bg-primary"
            style={{
              position: "absolute",
              top: CURSOR_TIP_OFFSET - 12,
              left: CURSOR_TIP_OFFSET - 12,
              width: 24,
              height: 24,
              opacity: rippleOpacity,
              pointerEvents: "none",
              transform: [{ scale: rippleScale }],
            }}
          />
        </If>

        {/* Crisp vector cursor arrow themed with primary & background tokens */}
        <Canvas
          style={{
            position: "absolute",
            top: CURSOR_TIP_OFFSET,
            left: CURSOR_TIP_OFFSET,
            width: 22,
            height: 24,
            pointerEvents: "none",
          }}
          draw={(cx) => {
            cx.fillStyle = token("primary");
            cx.strokeStyle = token("background");
            cx.lineWidth = 1.5;
            cx.lineJoin = "round";
            cx.fill(CURSOR_ARROW_PATH);
            cx.stroke(CURSOR_ARROW_PATH);
          }}
        />
      </View>
    </View>
  );
}
