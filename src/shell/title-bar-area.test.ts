import { describe, expect, test } from "nsh/test";

import { FULL_SCREEN_TITLE_BAR_HEIGHT, resolveTitleBarArea } from "./title-bar-area";

describe("resolveTitleBarArea", () => {
  test("reserves 44pt with zero insets on macOS full screen when system area collapses to 0", () => {
    expect(
      resolveTitleBarArea({
        os: "macos",
        mode: "fullScreen",
        area: { height: 0, left: 0, right: 0 },
      }),
    ).toEqual({ height: FULL_SCREEN_TITLE_BAR_HEIGHT, left: 0, right: 0 });
  });

  test("preserves original area on macOS full screen when the menu bar stays visible", () => {
    const withLights = { height: 44, left: 78, right: 0 };
    expect(
      resolveTitleBarArea({
        os: "macos",
        mode: "fullScreen",
        area: withLights,
      }),
    ).toEqual(withLights);

    const hiddenLights = { height: 44, left: 0, right: 0 };
    expect(
      resolveTitleBarArea({
        os: "macos",
        mode: "fullScreen",
        area: hiddenLights,
      }),
    ).toEqual(hiddenLights);
  });

  test("preserves original area on macOS outside full screen", () => {
    const normal = { height: 44, left: 78, right: 0 };
    expect(resolveTitleBarArea({ os: "macos", mode: "normal", area: normal })).toEqual(normal);

    const zero = { height: 0, left: 0, right: 0 };
    expect(resolveTitleBarArea({ os: "macos", mode: "normal", area: zero })).toEqual(zero);
    expect(resolveTitleBarArea({ os: "macos", mode: "maximized", area: zero })).toEqual(zero);
    expect(resolveTitleBarArea({ os: "macos", mode: null, area: zero })).toEqual(zero);
  });

  test("preserves original area on non-macOS platforms even in full screen with height 0", () => {
    const zero = { height: 0, left: 0, right: 0 };
    for (const os of ["linux", "windows", "ios", "android", "web"]) {
      expect(resolveTitleBarArea({ os, mode: "fullScreen", area: zero })).toEqual(zero);
    }
  });
});
