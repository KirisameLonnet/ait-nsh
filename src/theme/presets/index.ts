import type { RegisteredThemePreset, StandardShadcnThemeJson } from "../theme-bus";

import defaultThemeJson from "../default-theme.json";
import claudeJson from "./ait/claude.json";
import ghosttyJson from "./ait/ghostty.json";
import midnightJson from "./ait/midnight.json";
import pureBlackJson from "./ait/pure-black.json";
import amberJson from "./ely/amber.json";
import blueJson from "./ely/blue.json";
import cyanJson from "./ely/cyan.json";
import emeraldJson from "./ely/emerald.json";
import fuchsiaJson from "./ely/fuchsia.json";
import greenJson from "./ely/green.json";
import indigoJson from "./ely/indigo.json";
import limeJson from "./ely/lime.json";
import mauveJson from "./ely/mauve.json";
import mistJson from "./ely/mist.json";
import neutralJson from "./ely/neutral.json";
import oliveJson from "./ely/olive.json";
import orangeJson from "./ely/orange.json";
import pinkJson from "./ely/pink.json";
import purpleJson from "./ely/purple.json";
import redJson from "./ely/red.json";
import roseJson from "./ely/rose.json";
import skyJson from "./ely/sky.json";
import stoneJson from "./ely/stone.json";
import taupeJson from "./ely/taupe.json";
import tealJson from "./ely/teal.json";
import violetJson from "./ely/violet.json";
import yellowJson from "./ely/yellow.json";
import zincJson from "./ely/zinc.json";

function swatchOf(json: StandardShadcnThemeJson): string | undefined {
  const primary = json.cssVars.light.primary;
  return typeof primary === "string" ? primary : undefined;
}

function makeElyPreset(slug: string, label: string, json: StandardShadcnThemeJson): RegisteredThemePreset {
  return {
    id: `ely-${slug}`,
    label,
    source: "ely",
    swatch: swatchOf(json),
    json,
  };
}

export const AIT_DEFAULT_PRESET: RegisteredThemePreset = {
  id: "ait-quiet-default",
  label: "Ait Quiet Default",
  source: "builtin",
  swatch: swatchOf(defaultThemeJson as StandardShadcnThemeJson),
  json: defaultThemeJson as StandardShadcnThemeJson,
};

export const AIT_MIDNIGHT_PRESET: RegisteredThemePreset = {
  id: "ait-midnight",
  label: "Midnight",
  source: "builtin",
  swatch: "#4A6BA8",
  json: midnightJson as StandardShadcnThemeJson,
};

export const AIT_CLAUDE_PRESET: RegisteredThemePreset = {
  id: "ait-claude",
  label: "Claude",
  source: "builtin",
  swatch: "#D97757",
  json: claudeJson as StandardShadcnThemeJson,
};

export const AIT_GHOSTTY_PRESET: RegisteredThemePreset = {
  id: "ait-ghostty",
  label: "Ghostty",
  source: "builtin",
  swatch: "#8caaee",
  json: ghosttyJson as StandardShadcnThemeJson,
};

export const AIT_PURE_BLACK_PRESET: RegisteredThemePreset = {
  id: "ait-pure-black",
  label: "Pure black",
  source: "builtin",
  swatch: "#000000",
  json: pureBlackJson as StandardShadcnThemeJson,
};

export const AIT_BUILTIN_PRESETS: readonly RegisteredThemePreset[] = [
  AIT_DEFAULT_PRESET,
  AIT_MIDNIGHT_PRESET,
  AIT_CLAUDE_PRESET,
  AIT_GHOSTTY_PRESET,
  AIT_PURE_BLACK_PRESET,
];

export const ELY_THEME_PRESETS: readonly RegisteredThemePreset[] = [
  makeElyPreset("zinc", "Zinc", zincJson as StandardShadcnThemeJson),
  makeElyPreset("neutral", "Neutral", neutralJson as StandardShadcnThemeJson),
  makeElyPreset("stone", "Stone", stoneJson as StandardShadcnThemeJson),
  makeElyPreset("mist", "Mist", mistJson as StandardShadcnThemeJson),
  makeElyPreset("mauve", "Mauve", mauveJson as StandardShadcnThemeJson),
  makeElyPreset("olive", "Olive", oliveJson as StandardShadcnThemeJson),
  makeElyPreset("taupe", "Taupe", taupeJson as StandardShadcnThemeJson),
  makeElyPreset("blue", "Blue", blueJson as StandardShadcnThemeJson),
  makeElyPreset("indigo", "Indigo", indigoJson as StandardShadcnThemeJson),
  makeElyPreset("violet", "Violet", violetJson as StandardShadcnThemeJson),
  makeElyPreset("purple", "Purple", purpleJson as StandardShadcnThemeJson),
  makeElyPreset("fuchsia", "Fuchsia", fuchsiaJson as StandardShadcnThemeJson),
  makeElyPreset("pink", "Pink", pinkJson as StandardShadcnThemeJson),
  makeElyPreset("rose", "Rose", roseJson as StandardShadcnThemeJson),
  makeElyPreset("red", "Red", redJson as StandardShadcnThemeJson),
  makeElyPreset("orange", "Orange", orangeJson as StandardShadcnThemeJson),
  makeElyPreset("amber", "Amber", amberJson as StandardShadcnThemeJson),
  makeElyPreset("yellow", "Yellow", yellowJson as StandardShadcnThemeJson),
  makeElyPreset("lime", "Lime", limeJson as StandardShadcnThemeJson),
  makeElyPreset("green", "Green", greenJson as StandardShadcnThemeJson),
  makeElyPreset("emerald", "Emerald", emeraldJson as StandardShadcnThemeJson),
  makeElyPreset("teal", "Teal", tealJson as StandardShadcnThemeJson),
  makeElyPreset("cyan", "Cyan", cyanJson as StandardShadcnThemeJson),
  makeElyPreset("sky", "Sky", skyJson as StandardShadcnThemeJson),
];

export const BUILTIN_THEME_PRESETS: readonly RegisteredThemePreset[] = [
  ...AIT_BUILTIN_PRESETS,
  ...ELY_THEME_PRESETS,
];

export type BuiltinThemePresetId =
  | "ait-quiet-default"
  | "ait-midnight"
  | "ait-claude"
  | "ait-ghostty"
  | "ait-pure-black"
  | "ely-zinc"
  | "ely-neutral"
  | "ely-stone"
  | "ely-mist"
  | "ely-mauve"
  | "ely-olive"
  | "ely-taupe"
  | "ely-blue"
  | "ely-indigo"
  | "ely-violet"
  | "ely-purple"
  | "ely-fuchsia"
  | "ely-pink"
  | "ely-rose"
  | "ely-red"
  | "ely-orange"
  | "ely-amber"
  | "ely-yellow"
  | "ely-lime"
  | "ely-green"
  | "ely-emerald"
  | "ely-teal"
  | "ely-cyan"
  | "ely-sky";

export function findBuiltinThemePreset(id: string): RegisteredThemePreset | undefined {
  return BUILTIN_THEME_PRESETS.find((preset) => preset.id === id);
}
