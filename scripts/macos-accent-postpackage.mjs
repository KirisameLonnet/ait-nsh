#!/usr/bin/env node
/**
 * Post-package macOS helper: compiles `macos/Assets.xcassets` (AccentColor)
 * into `<App>.app/Contents/Resources/Assets.car` and re-signs the bundle while
 * preserving its existing entitlements.
 *
 * NSH 0.12 compiles `ios/Assets.xcassets` automatically, but does not compile
 * `macos/Assets.xcassets` during `nsh package --target macos` (see
 * `website/docs/packaging.md` and `website/docs/macos.md`).
 *
 * Usage (macOS only; pass `--dry-run` to inspect commands on any platform):
 *   node scripts/macos-accent-postpackage.mjs .nsh/out/Ait.app \
 *     [--sign "-"] [--entitlements path] [--icon path.icon] [--dry-run]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
export const DEFAULT_XCASSETS = path.join(REPO_ROOT, "macos/Assets.xcassets");
export const DEFAULT_NSH_CONFIG = path.join(REPO_ROOT, "nsh.json");
export const EXPECTED_ACCENT_NAME = "AccentColor";

/**
 * Parses CLI flags for the post-package script.
 */
export function parseArgs(argv) {
  let appPath = null;
  let signIdentity = "-";
  let entitlementsPath = null;
  let iconPath = null;
  let xcassetsPath = DEFAULT_XCASSETS;
  let configPath = DEFAULT_NSH_CONFIG;
  let minOsVersion = "14.0";
  let dryRun = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--sign") {
      signIdentity = argv[++i] ?? "";
    } else if (arg === "--entitlements") {
      entitlementsPath = argv[++i] ?? null;
    } else if (arg === "--icon") {
      iconPath = argv[++i] ?? null;
    } else if (arg === "--xcassets") {
      xcassetsPath = argv[++i] ?? DEFAULT_XCASSETS;
    } else if (arg === "--config") {
      configPath = argv[++i] ?? DEFAULT_NSH_CONFIG;
    } else if (arg === "--min-os") {
      minOsVersion = argv[++i] ?? "14.0";
    } else if (!arg.startsWith("-") && appPath === null) {
      appPath = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!appPath) {
    throw new Error("Missing required <App>.app path.");
  }

  return {
    appPath: path.resolve(appPath),
    signIdentity,
    entitlementsPath: entitlementsPath ? path.resolve(entitlementsPath) : null,
    iconPath: iconPath ? path.resolve(iconPath) : null,
    xcassetsPath: path.resolve(xcassetsPath),
    configPath: path.resolve(configPath),
    minOsVersion,
    dryRun,
  };
}

/**
 * Resolves an Icon Composer `.icon` directory path from `nsh.json` when present.
 */
export function resolveMacosIconComposerPath(configPath, explicitIconPath = null) {
  if (explicitIconPath) {
    return explicitIconPath.endsWith(".icon") ? explicitIconPath : null;
  }
  if (!existsSync(configPath)) return null;
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const rawIcon = typeof config.icon === "string" ? config.icon : config.icon?.macos;
  if (typeof rawIcon === "string" && rawIcon.trim().endsWith(".icon")) {
    return path.resolve(path.dirname(configPath), rawIcon.trim());
  }
  return null;
}

/**
 * Extracts `NSAccentColorName` from an XML `Info.plist` string.
 */
export function readPlistAccentColorName(plistXml) {
  const match = /<key>\s*NSAccentColorName\s*<\/key>\s*<string>([^<]*)<\/string>/.exec(plistXml);
  return match?.[1]?.trim() ?? null;
}

/**
 * Extracts `LSMinimumSystemVersion` from an XML `Info.plist` string.
 */
export function readPlistMinSystemVersion(plistXml) {
  const match = /<key>\s*LSMinimumSystemVersion\s*<\/key>\s*<string>([^<]*)<\/string>/.exec(
    plistXml,
  );
  return match?.[1]?.trim() || "14.0";
}

/**
 * Builds the `xcrun actool` invocation arguments.
 * When `existingAssetsCar` is true, `iconComposerPath` MUST be provided so the
 * existing Icon Composer icon is compiled together with `AccentColor` rather
 * than overwritten.
 */
export function buildActoolArgs(input) {
  const {
    xcassetsPath,
    resourcesDir,
    partialPlistPath,
    minOsVersion,
    existingAssetsCar,
    iconComposerPath,
  } = input;

  if (existingAssetsCar && !iconComposerPath) {
    throw new Error(
      "Contents/Resources/Assets.car already exists (e.g. from an Icon Composer .icon). " +
        "Pass --icon <path.icon> (or set a .icon path in nsh.json) so the icon and AccentColor " +
        "are compiled together instead of overwriting the icon.",
    );
  }

  const sources = [];
  if (iconComposerPath) {
    sources.push(iconComposerPath);
  }
  sources.push(xcassetsPath);

  return [
    "actool",
    ...sources,
    "--compile",
    resourcesDir,
    "--platform",
    "macosx",
    "--minimum-deployment-target",
    minOsVersion,
    "--output-partial-info-plist",
    partialPlistPath,
  ];
}

/**
 * Builds the `codesign` invocation arguments for re-signing `<App>.app`.
 * Uses Hardened Runtime + secure timestamp for real signing identities, and
 * preserves entitlements when present.
 */
export function buildCodesignArgs(input) {
  const { appPath, signIdentity, entitlementsPath } = input;
  const args = ["--force", "--sign", signIdentity];
  if (signIdentity !== "-") {
    args.push("--options", "runtime", "--timestamp");
  }
  if (entitlementsPath) {
    args.push("--entitlements", entitlementsPath);
  }
  args.push(appPath);
  return args;
}

/**
 * Plans all paths and checks without executing macOS tools.
 */
export function planPostPackage(options) {
  const contentsDir = path.join(options.appPath, "Contents");
  const infoPlistPath = path.join(contentsDir, "Info.plist");
  const resourcesDir = path.join(contentsDir, "Resources");
  const assetsCarPath = path.join(resourcesDir, "Assets.car");
  const plugInsDir = path.join(contentsDir, "PlugIns");

  if (!existsSync(options.appPath)) {
    throw new Error(`App bundle does not exist: ${options.appPath}`);
  }
  if (!existsSync(infoPlistPath)) {
    throw new Error(`Missing Info.plist: ${infoPlistPath}`);
  }
  if (!existsSync(options.xcassetsPath)) {
    throw new Error(`Missing macOS asset catalog: ${options.xcassetsPath}`);
  }

  const plistText = readFileSync(infoPlistPath, "utf8");
  const plistAccentName = readPlistAccentColorName(plistText);
  const minOsVersion =
    options.minOsVersion !== "14.0" ? options.minOsVersion : readPlistMinSystemVersion(plistText);
  const existingAssetsCar = existsSync(assetsCarPath);
  const iconComposerPath = resolveMacosIconComposerPath(options.configPath, options.iconPath);

  if (existingAssetsCar && iconComposerPath && !existsSync(iconComposerPath)) {
    throw new Error(`Icon Composer directory not found: ${iconComposerPath}`);
  }

  const siblingEntitlements = findSiblingEntitlements(options.appPath);
  const resolvedEntitlements = options.entitlementsPath ?? siblingEntitlements;
  const hasPlugIns =
    existsSync(plugInsDir) && readdirSync(plugInsDir).some((entry) => entry.endsWith(".appex"));

  return {
    contentsDir,
    infoPlistPath,
    resourcesDir,
    assetsCarPath,
    existingAssetsCar,
    iconComposerPath,
    plistAccentName,
    minOsVersion,
    resolvedEntitlements,
    hasPlugIns,
  };
}

function findSiblingEntitlements(appPath) {
  const baseName = path.basename(appPath, ".app").replace(/[^A-Za-z0-9_-]/g, "");
  const candidate = path.join(path.dirname(appPath), `${baseName}.entitlements`);
  return existsSync(candidate) ? candidate : null;
}

function runOrThrow(cmd, args, label) {
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if (res.error) throw new Error(`${label} failed to spawn: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`${label} exited with code ${res.status}`);
}

function main(argv) {
  const options = parseArgs(argv);
  const plan = planPostPackage(options);

  if (plan.plistAccentName !== EXPECTED_ACCENT_NAME) {
    console.warn(
      `Warning: ${plan.infoPlistPath} has NSAccentColorName=${JSON.stringify(plan.plistAccentName)}, ` +
        `expected ${JSON.stringify(EXPECTED_ACCENT_NAME)}. Ensure nsh.json macos.infoPlist sets it.`,
    );
  }

  if (plan.hasPlugIns) {
    console.warn(
      "Warning: Contents/PlugIns contains .appex extensions. Ensure extensions are signed " +
        "with matching identity and their own entitlements before distributing.",
    );
  }

  const workDir = mkdtempSync(path.join(tmpdir(), "ait-macos-accent-"));
  try {
    const partialPlistPath = path.join(workDir, "partial-info.plist");
    const actoolArgs = buildActoolArgs({
      xcassetsPath: options.xcassetsPath,
      resourcesDir: plan.resourcesDir,
      partialPlistPath,
      minOsVersion: plan.minOsVersion,
      existingAssetsCar: plan.existingAssetsCar,
      iconComposerPath: plan.iconComposerPath,
    });

    if (options.dryRun) {
      const codesignArgs = buildCodesignArgs({
        appPath: options.appPath,
        signIdentity: options.signIdentity,
        entitlementsPath: plan.resolvedEntitlements,
      });
      console.log(`xcrun ${actoolArgs.join(" ")}`);
      console.log(`codesign ${codesignArgs.join(" ")}`);
      console.log(`codesign --verify --deep --strict ${options.appPath}`);
      return 0;
    }

    if (process.platform !== "darwin") {
      throw new Error(
        `macos-accent-postpackage.mjs must run on macOS (current platform: ${process.platform}).`,
      );
    }

    let entitlementsToUse = plan.resolvedEntitlements;
    if (!entitlementsToUse) {
      // Preserve entitlements already embedded in the signed .app bundle.
      const dump = spawnSync(
        "codesign",
        ["-d", "--entitlements", "-", "--xml", options.appPath],
        { encoding: "utf8" },
      );
      if (dump.status === 0 && dump.stdout.includes("<plist")) {
        const dumpedPath = path.join(workDir, "existing.entitlements");
        writeFileSync(dumpedPath, dump.stdout, "utf8");
        entitlementsToUse = dumpedPath;
      }
    }

    runOrThrow("xcrun", actoolArgs, "xcrun actool");

    const codesignArgs = buildCodesignArgs({
      appPath: options.appPath,
      signIdentity: options.signIdentity,
      entitlementsPath: entitlementsToUse,
    });
    runOrThrow("codesign", codesignArgs, "codesign");
    runOrThrow("codesign", ["--verify", "--deep", "--strict", options.appPath], "codesign verify");
    return 0;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
