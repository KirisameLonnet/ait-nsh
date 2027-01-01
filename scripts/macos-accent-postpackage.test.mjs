import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import {
  buildActoolArgs,
  buildCodesignArgs,
  DEFAULT_XCASSETS,
  parseArgs,
  planPostPackage,
  readPlistAccentColorName,
  readPlistMinSystemVersion,
  resolveMacosIconComposerPath,
} from "./macos-accent-postpackage.mjs";

function makeTempBundle(options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "ait-macos-test-"));
  const appPath = path.join(dir, "Ait.app");
  const contents = path.join(appPath, "Contents");
  const resources = path.join(contents, "Resources");
  mkdirSync(resources, { recursive: true });
  const plist =
    options.plist ??
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.ait.client</string>
  <key>NSAccentColorName</key><string>AccentColor</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>`;
  writeFileSync(path.join(contents, "Info.plist"), plist);
  if (options.assetsCar) {
    writeFileSync(path.join(resources, "Assets.car"), "stub-car");
  }
  if (options.entitlements) {
    writeFileSync(path.join(dir, "Ait.entitlements"), "<plist/>");
  }
  return { dir, appPath, resources };
}

describe("macos-accent-postpackage", () => {
  test("assets catalog defines light #20744A and dark #7CCBA0 AccentColor", () => {
    const raw = readFileSync(path.join(DEFAULT_XCASSETS, "AccentColor.colorset/Contents.json"), "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(parsed.colors.length, 2);
    assert.equal(parsed.colors[0].color.components.red, "0x20");
    assert.equal(parsed.colors[0].color.components.green, "0x74");
    assert.equal(parsed.colors[0].color.components.blue, "0x4A");
    assert.equal(parsed.colors[1].appearances[0].value, "dark");
    assert.equal(parsed.colors[1].color.components.red, "0x7C");
    assert.equal(parsed.colors[1].color.components.green, "0xCB");
    assert.equal(parsed.colors[1].color.components.blue, "0xA0");
  });

  test("parses plist NSAccentColorName and LSMinimumSystemVersion", () => {
    const plist = `
      <plist><dict>
        <key>NSAccentColorName</key><string>AccentColor</string>
        <key>LSMinimumSystemVersion</key><string>15.0</string>
      </dict></plist>`;
    assert.equal(readPlistAccentColorName(plist), "AccentColor");
    assert.equal(readPlistMinSystemVersion(plist), "15.0");
    assert.equal(readPlistAccentColorName("<plist><dict/></plist>"), null);
    assert.equal(readPlistMinSystemVersion("<plist><dict/></plist>"), "14.0");
  });

  test("refuses to overwrite existing Assets.car without Icon Composer .icon source", () => {
    assert.throws(
      () =>
        buildActoolArgs({
          xcassetsPath: "/repo/macos/Assets.xcassets",
          resourcesDir: "/tmp/Ait.app/Contents/Resources",
          partialPlistPath: "/tmp/partial.plist",
          minOsVersion: "14.0",
          existingAssetsCar: true,
          iconComposerPath: null,
        }),
      /Assets\.car already exists/,
    );
  });

  test("compiles .icon and Assets.xcassets together when Assets.car already exists", () => {
    const args = buildActoolArgs({
      xcassetsPath: "/repo/macos/Assets.xcassets",
      resourcesDir: "/tmp/Ait.app/Contents/Resources",
      partialPlistPath: "/tmp/partial.plist",
      minOsVersion: "15.0",
      existingAssetsCar: true,
      iconComposerPath: "/repo/Ait.icon",
    });
    assert.deepEqual(args, [
      "actool",
      "/repo/Ait.icon",
      "/repo/macos/Assets.xcassets",
      "--compile",
      "/tmp/Ait.app/Contents/Resources",
      "--platform",
      "macosx",
      "--minimum-deployment-target",
      "15.0",
      "--output-partial-info-plist",
      "/tmp/partial.plist",
    ]);
  });

  test("builds codesign args with runtime+timestamp for certs and preserves entitlements", () => {
    const adhoc = buildCodesignArgs({
      appPath: "/tmp/Ait.app",
      signIdentity: "-",
      entitlementsPath: "/tmp/Ait.entitlements",
    });
    assert.deepEqual(adhoc, [
      "--force",
      "--sign",
      "-",
      "--entitlements",
      "/tmp/Ait.entitlements",
      "/tmp/Ait.app",
    ]);

    const release = buildCodesignArgs({
      appPath: "/tmp/Ait.app",
      signIdentity: "Developer ID Application: Example (ABCDE)",
      entitlementsPath: "/tmp/Ait.entitlements",
    });
    assert.deepEqual(release, [
      "--force",
      "--sign",
      "Developer ID Application: Example (ABCDE)",
      "--options",
      "runtime",
      "--timestamp",
      "--entitlements",
      "/tmp/Ait.entitlements",
      "/tmp/Ait.app",
    ]);
  });

  test("plans unsigned bundle with sibling entitlements and detects existing Assets.car", () => {
    const bundle = makeTempBundle({ assetsCar: true, entitlements: true });
    try {
      const plan = planPostPackage(parseArgs([bundle.appPath, "--dry-run"]));
      assert.equal(plan.plistAccentName, "AccentColor");
      assert.equal(plan.existingAssetsCar, true);
      assert.equal(plan.resolvedEntitlements, path.join(bundle.dir, "Ait.entitlements"));
    } finally {
      rmSync(bundle.dir, { recursive: true, force: true });
    }
  });

  test("resolves .icon path from nsh.json icon object", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ait-nsh-cfg-"));
    try {
      const cfgPath = path.join(dir, "nsh.json");
      writeFileSync(cfgPath, JSON.stringify({ icon: { macos: "icons/Ait.icon", linux: "icon.png" } }));
      assert.equal(resolveMacosIconComposerPath(cfgPath), path.join(dir, "icons/Ait.icon"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
