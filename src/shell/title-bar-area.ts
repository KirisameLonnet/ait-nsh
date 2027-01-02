// Effective title bar area for desktop chrome. On macOS in full screen with an auto-hiding menu
// bar, NSH reports an all-zero area because AppKit slides its own bar down over the window; keeping
// the app's 44pt header strip prevents the title and sidebar Back row from slamming into y=0.

import { platform } from "nsh";
import {
  isAvailable as desktopAvailable,
  titleBar,
  type TitleBarArea,
  windowState,
  type WindowMode,
} from "nsh/desktop";

/** Reserved top strip height matching `nsh.json`'s `window.titleBar.height`. */
export const FULL_SCREEN_TITLE_BAR_HEIGHT = 44;

export interface ResolveTitleBarAreaParams {
  readonly os: string;
  readonly mode: WindowMode | null | undefined;
  readonly area: TitleBarArea;
}

/**
 * Pure resolver for the effective title bar area: returns `area` unchanged except on macOS when
 * the window is in `fullScreen` with an auto-hiding menu bar (`area.height === 0`), where it
 * reserves the 44pt top strip with zero left/right control insets.
 */
export function resolveTitleBarArea(params: ResolveTitleBarAreaParams): TitleBarArea {
  if (params.os === "macos" && params.mode === "fullScreen" && params.area.height === 0) {
    return { height: FULL_SCREEN_TITLE_BAR_HEIGHT, left: 0, right: 0 };
  }
  return params.area;
}

/** Reactive effective title bar area for the current window. */
export function titleBarArea(): TitleBarArea {
  const area = titleBar();
  if (!desktopAvailable) return area;
  return resolveTitleBarArea({
    os: platform.os,
    mode: windowState()?.mode,
    area,
  });
}
