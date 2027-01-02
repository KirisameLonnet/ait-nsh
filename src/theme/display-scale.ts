// Reactive OS text-scale and per-monitor Auto display scale tracker.
// - Seeds `systemFontScale` synchronously from `fontScale()` before any `setFontScale(number)`
//   override runs, avoiding startup flash on every platform.
// - When in `"system"` font-scale mode, tracks live `fontScale()` updates directly.
// - On Linux, reads EDID / compositor physical monitor dimensions and OS `gtk-xft-dpi` from
//   `ait-desktop-host`, matches the active window's display, and recomputes Auto scale whenever
//   the window moves between displays or regains focus.

import { DesktopHost, type MonitorPhysicalInfo, type SystemDisplayInfo } from "ait-desktop-host";
import { effect, fontScale, pixelRatio, platform, signal } from "nsh";
import { type Display, displays, Window } from "nsh/desktop";

import {
  type AutoDisplayScaleEvaluation,
  evaluateAutoDisplayScale,
} from "@/contracts";

import { autoDisplayScale, setAutoDisplayScale } from "./design-tokens";

function readInitialFontScale(): number {
  try {
    const raw = fontScale();
    return Number.isFinite(raw) && raw > 0 ? raw : 1;
  } catch {
    return 1;
  }
}

const systemFontScaleSig = signal<number>(readInitialFontScale());
const usingSystemFontScaleSig = signal<boolean>(true);
const activeDisplayEvalSig = signal<AutoDisplayScaleEvaluation>({
  scale: 1,
  horizontalPpi: null,
  verticalPpi: null,
  reason: platform.os === "linux" ? "untrusted_edid" : "platform_managed",
});

/** Current known OS text scale (without app user/Auto multipliers). */
export function currentSystemFontScale(): number {
  return systemFontScaleSig();
}

/** Last Auto display scale evaluation (scale, horizontal/vertical PPI, reason). */
export function activeDisplayScaleEvaluation(): AutoDisplayScaleEvaluation {
  return activeDisplayEvalSig();
}

/** Internal hook called by `theme-bus.ts` whenever `setFontScale` switches between `"system"` and an override. */
export function noteFontScaleMode(followingSystem: boolean): void {
  if (usingSystemFontScaleSig() !== followingSystem) {
    usingSystemFontScaleSig.set(followingSystem);
  }
}

/** Updates the cached OS text scale (ignored if non-finite or <= 0). */
export function setSystemFontScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return systemFontScaleSig();
  const rounded = Number(scale.toFixed(4));
  if (Math.abs(systemFontScaleSig() - rounded) > 1e-4) {
    systemFontScaleSig.set(rounded);
  }
  return systemFontScaleSig();
}

/** Resets cached OS text scale and Auto display scale (for tests). */
export function resetDisplayScaleState(): void {
  usingSystemFontScaleSig.set(true);
  systemFontScaleSig.set(readInitialFontScale());
  setAutoDisplayScale(1);
  activeDisplayEvalSig.set({
    scale: 1,
    horizontalPpi: null,
    verticalPpi: null,
    reason: platform.os === "linux" ? "untrusted_edid" : "platform_managed",
  });
}

/** Matches an NSH `Display` to its physical monitor metadata from `ait-desktop-host`. */
export function matchMonitorForDisplay(
  display: Pick<Display, "id" | "bounds"> | null | undefined,
  monitors: readonly MonitorPhysicalInfo[],
  totalNshDisplays = 1,
): MonitorPhysicalInfo | null {
  if (monitors.length === 0) return null;
  if (display) {
    const exact = monitors.find((m) => m.displayId === display.id);
    if (exact) return exact;
    const alias = monitors.find((m) => m.altDisplayIds.includes(display.id));
    if (alias) return alias;
  }
  if (monitors.length === 1 && totalNshDisplays <= 1) {
    return monitors[0]!;
  }
  if (display) {
    const w = Math.round(display.bounds.size.width);
    const h = Math.round(display.bounds.size.height);
    const byDims = monitors.filter((m) => m.logicalWidth === w && m.logicalHeight === h);
    if (byDims.length === 1) return byDims[0]!;
  }
  return null;
}

function safeReadHostDisplayInfo(): SystemDisplayInfo | null {
  if (!platform.desktop) return null;
  try {
    if (typeof DesktopHost?.readDisplayInfo === "function") {
      return DesktopHost.readDisplayInfo();
    }
  } catch {
    // Headless or unsupported environments return null cleanly.
  }
  return null;
}

function safeActiveWindowDisplay(explicitDisplay?: Display | null): {
  readonly display: Display | null;
  readonly all: readonly Display[];
} {
  if (!platform.desktop) return { display: null, all: [] };
  let all: readonly Display[] = [];
  try {
    all = displays();
  } catch {
    all = [];
  }
  if (explicitDisplay) return { display: explicitDisplay, all };
  try {
    const main = Window.get("main");
    const winDisplay = main?.state()?.display ?? null;
    if (winDisplay) return { display: winDisplay, all };
  } catch {
    // Ignore when no window is mounted yet.
  }
  return {
    display: all.find((d) => d.primary) ?? all[0] ?? null,
    all,
  };
}

export interface RefreshDisplayScaleOptions {
  readonly platformOs?: string;
  readonly display?: Display | null;
  readonly hostInfo?: SystemDisplayInfo | null;
  readonly fallbackScaleFactor?: number;
}

/**
 * Re-reads OS text scale and active monitor physical dimensions, updating both
 * `currentSystemFontScale()` and `autoDisplayScale()`. Returns true if either changed.
 */
export function refreshDisplayScale(options?: RefreshDisplayScaleOptions): boolean {
  const prevSys = systemFontScaleSig();
  const prevAuto = autoDisplayScale();

  const os = options?.platformOs ?? platform.os;
  const hostInfo =
    options && "hostInfo" in options
      ? options.hostInfo
      : os === "linux"
        ? safeReadHostDisplayInfo()
        : null;

  if (hostInfo?.systemFontScale != null && Number.isFinite(hostInfo.systemFontScale) && hostInfo.systemFontScale > 0) {
    setSystemFontScale(hostInfo.systemFontScale);
  } else if (usingSystemFontScaleSig()) {
    setSystemFontScale(readInitialFontScale());
  }

  const { display, all } =
    options && "display" in options
      ? { display: options.display ?? null, all: options.display ? [options.display] : [] }
      : safeActiveWindowDisplay();

  const matched = hostInfo ? matchMonitorForDisplay(display, hostInfo.monitors, all.length) : null;
  const logicalWidth = display?.bounds.size.width ?? matched?.logicalWidth ?? 0;
  const logicalHeight = display?.bounds.size.height ?? matched?.logicalHeight ?? 0;
  const scaleFactor =
    display?.scaleFactor ??
    matched?.scaleFactor ??
    options?.fallbackScaleFactor ??
    (platform.desktop ? pixelRatio() : 1);

  const evaluation = evaluateAutoDisplayScale({
    platformOs: os,
    logicalWidth,
    logicalHeight,
    widthMm: matched?.widthMm ?? null,
    heightMm: matched?.heightMm ?? null,
    scaleFactor,
    systemFontScale: systemFontScaleSig(),
  });

  activeDisplayEvalSig.set(evaluation);
  setAutoDisplayScale(evaluation.scale);

  return (
    Math.abs(systemFontScaleSig() - prevSys) > 1e-4 ||
    Math.abs(autoDisplayScale() - prevAuto) > 1e-4
  );
}

/**
 * Installs live reactive tracking for OS text scaling and multi-monitor display changes.
 * Calls `onChange` whenever `currentSystemFontScale()` or `autoDisplayScale()` changes.
 */
export function installDisplayScaleMonitor(onChange: () => void): () => void {
  let disposed = false;
  let unsubDisplay: (() => void) | null = null;
  let unsubFocus: (() => void) | null = null;
  let boundWindowId: string | null = null;
  let pendingNotify = false;

  const notify = () => {
    if (disposed || pendingNotify) return;
    pendingNotify = true;
    queueMicrotask(() => {
      pendingNotify = false;
      if (!disposed) onChange();
    });
  };

  const detachWindow = () => {
    unsubDisplay?.();
    unsubDisplay = null;
    unsubFocus?.();
    unsubFocus = null;
    boundWindowId = null;
  };

  const bindMainWindow = () => {
    if (!platform.desktop) return;
    let main = null;
    try {
      main = Window.get("main");
    } catch {
      return;
    }
    if (!main) {
      detachWindow();
      return;
    }
    if (boundWindowId === main.id && unsubDisplay) return;
    detachWindow();
    boundWindowId = main.id;
    unsubDisplay = main.on("displayChange", (event) => {
      if (refreshDisplayScale({ display: event.display })) {
        notify();
      }
    });
    unsubFocus = main.on("focusChange", (event) => {
      if (event.focused && refreshDisplayScale()) {
        notify();
      }
    });
  };

  // Initial synchronous read before first paint.
  if (refreshDisplayScale()) {
    notify();
  }

  // Track live OS fontScale() updates whenever the app is in `"system"` mode,
  // plus display hotplug and pixelRatio changes across monitors.
  effect(() => {
    if (disposed) return;
    const liveScale = fontScale();
    if (platform.desktop) {
      try {
        displays();
        pixelRatio();
      } catch {
        // Ignore in headless environments.
      }
    }
    queueMicrotask(() => {
      if (disposed) return;
      bindMainWindow();
      let changed = false;
      if (usingSystemFontScaleSig() && Number.isFinite(liveScale) && liveScale > 0) {
        const before = systemFontScaleSig();
        setSystemFontScale(liveScale);
        if (Math.abs(systemFontScaleSig() - before) > 1e-4) changed = true;
      }
      if (refreshDisplayScale()) changed = true;
      if (changed) notify();
    });
  });

  return () => {
    disposed = true;
    detachWindow();
  };
}
