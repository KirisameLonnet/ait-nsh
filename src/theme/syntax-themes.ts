/**
 * Independent syntax highlighting themes matching `@ait/highlight` in upstream Ait
 * (`vendor/ait/packages/highlight/src/themes.ts` and `colors.ts`).
 */

import type { SyntaxThemeMap } from "./theme-bus";

export type SyntaxThemeId =
  | "github"
  | "catppuccin"
  | "dracula"
  | "tokyo-night"
  | "one"
  | "nord"
  | "gruvbox"
  | "solarized";

export const DEFAULT_SYNTAX_THEME_ID: SyntaxThemeId = "one";

export interface SyntaxThemeOption {
  readonly id: SyntaxThemeId;
  readonly label: string;
}

export const SYNTAX_THEME_IDS: readonly SyntaxThemeId[] = [
  "github",
  "catppuccin",
  "dracula",
  "tokyo-night",
  "one",
  "nord",
  "gruvbox",
  "solarized",
];

export const SYNTAX_THEME_OPTIONS: readonly SyntaxThemeOption[] = [
  { id: "github", label: "GitHub" },
  { id: "catppuccin", label: "Catppuccin" },
  { id: "dracula", label: "Dracula" },
  { id: "tokyo-night", label: "Tokyo Night" },
  { id: "one", label: "One" },
  { id: "nord", label: "Nord" },
  { id: "gruvbox", label: "Gruvbox" },
  { id: "solarized", label: "Solarized" },
];

export interface RolePalette {
  readonly base: string;
  readonly keyword: string;
  readonly comment: string;
  readonly string: string;
  readonly number: string;
  readonly function: string;
  readonly type: string;
  readonly tag: string;
  readonly attribute: string;
  readonly operator: string;
}

const GITHUB_LIGHT: RolePalette = {
  base: "#24292f",
  keyword: "#cf222e",
  comment: "#6e7781",
  string: "#0a3069",
  number: "#0550ae",
  function: "#8250df",
  type: "#cf222e",
  tag: "#116329",
  attribute: "#0550ae",
  operator: "#0550ae",
};

const GITHUB_DARK: RolePalette = {
  base: "#c9d1d9",
  keyword: "#ff7b72",
  comment: "#8b949e",
  string: "#a5d6ff",
  number: "#79c0ff",
  function: "#d2a8ff",
  type: "#ff7b72",
  tag: "#7ee787",
  attribute: "#79c0ff",
  operator: "#79c0ff",
};

const CATPPUCCIN_LATTE: RolePalette = {
  base: "#4c4f69",
  keyword: "#8839ef",
  comment: "#8c8fa1",
  string: "#40a02b",
  number: "#fe640b",
  function: "#1e66f5",
  type: "#df8e1d",
  tag: "#8839ef",
  attribute: "#df8e1d",
  operator: "#04a5e5",
};

const CATPPUCCIN_MOCHA: RolePalette = {
  base: "#cdd6f4",
  keyword: "#cba6f7",
  comment: "#9399b2",
  string: "#a6e3a1",
  number: "#fab387",
  function: "#89b4fa",
  type: "#f9e2af",
  tag: "#cba6f7",
  attribute: "#f9e2af",
  operator: "#89dceb",
};

const DRACULA: RolePalette = {
  base: "#f8f8f2",
  keyword: "#ff79c6",
  comment: "#6272a4",
  string: "#f1fa8c",
  number: "#bd93f9",
  function: "#50fa7b",
  type: "#8be9fd",
  tag: "#ff79c6",
  attribute: "#50fa7b",
  operator: "#ff79c6",
};

const TOKYO_DAY: RolePalette = {
  base: "#3760bf",
  keyword: "#9854f1",
  comment: "#848cb5",
  string: "#587539",
  number: "#b15c00",
  function: "#2e7de9",
  type: "#007197",
  tag: "#f52a65",
  attribute: "#8c6c3e",
  operator: "#006a83",
};

const TOKYO_NIGHT: RolePalette = {
  base: "#c0caf5",
  keyword: "#bb9af7",
  comment: "#565f89",
  string: "#9ece6a",
  number: "#ff9e64",
  function: "#7aa2f7",
  type: "#2ac3de",
  tag: "#f7768e",
  attribute: "#e0af68",
  operator: "#89ddff",
};

const ONE_LIGHT: RolePalette = {
  base: "#383a42",
  keyword: "#a626a4",
  comment: "#a0a1a7",
  string: "#50a14f",
  number: "#986801",
  function: "#4078f2",
  type: "#c18401",
  tag: "#e45649",
  attribute: "#986801",
  operator: "#0184bc",
};

const ONE_DARK: RolePalette = {
  base: "#abb2bf",
  keyword: "#c678dd",
  comment: "#5c6370",
  string: "#98c379",
  number: "#d19a66",
  function: "#61afef",
  type: "#e5c07b",
  tag: "#e06c75",
  attribute: "#d19a66",
  operator: "#56b6c2",
};

const NORD_LIGHT: RolePalette = {
  base: "#2e3440",
  keyword: "#5e81ac",
  comment: "#6b7280",
  string: "#4f6f3a",
  number: "#8f5e91",
  function: "#2e6f8e",
  type: "#3b7f87",
  tag: "#5e81ac",
  attribute: "#8f5e91",
  operator: "#5e81ac",
};

const NORD_DARK: RolePalette = {
  base: "#d8dee9",
  keyword: "#81a1c1",
  comment: "#616e88",
  string: "#a3be8c",
  number: "#b48ead",
  function: "#88c0d0",
  type: "#8fbcbb",
  tag: "#81a1c1",
  attribute: "#8fbcbb",
  operator: "#81a1c1",
};

const GRUVBOX_LIGHT: RolePalette = {
  base: "#3c3836",
  keyword: "#9d0006",
  comment: "#928374",
  string: "#79740e",
  number: "#8f3f71",
  function: "#427b58",
  type: "#b57614",
  tag: "#076678",
  attribute: "#b57614",
  operator: "#af3a03",
};

const GRUVBOX_DARK: RolePalette = {
  base: "#ebdbb2",
  keyword: "#fb4934",
  comment: "#928374",
  string: "#b8bb26",
  number: "#d3869b",
  function: "#8ec07c",
  type: "#fabd2f",
  tag: "#83a598",
  attribute: "#fabd2f",
  operator: "#fe8019",
};

const SOLARIZED_LIGHT: RolePalette = {
  base: "#657b83",
  keyword: "#859900",
  comment: "#93a1a1",
  string: "#2aa198",
  number: "#d33682",
  function: "#268bd2",
  type: "#b58900",
  tag: "#268bd2",
  attribute: "#b58900",
  operator: "#859900",
};

const SOLARIZED_DARK: RolePalette = {
  base: "#839496",
  keyword: "#859900",
  comment: "#586e75",
  string: "#2aa198",
  number: "#d33682",
  function: "#268bd2",
  type: "#b58900",
  tag: "#268bd2",
  attribute: "#b58900",
  operator: "#859900",
};

export function isSyntaxThemeId(value: string): value is SyntaxThemeId {
  return (SYNTAX_THEME_IDS as readonly string[]).includes(value);
}

export function resolveSyntaxPalette(id: SyntaxThemeId, mode: "light" | "dark"): RolePalette {
  const dark = mode === "dark";
  switch (id) {
    case "github":
      return dark ? GITHUB_DARK : GITHUB_LIGHT;
    case "catppuccin":
      return dark ? CATPPUCCIN_MOCHA : CATPPUCCIN_LATTE;
    case "dracula":
      return DRACULA;
    case "tokyo-night":
      return dark ? TOKYO_NIGHT : TOKYO_DAY;
    case "one":
      return dark ? ONE_DARK : ONE_LIGHT;
    case "nord":
      return dark ? NORD_DARK : NORD_LIGHT;
    case "gruvbox":
      return dark ? GRUVBOX_DARK : GRUVBOX_LIGHT;
    case "solarized":
      return dark ? SOLARIZED_DARK : SOLARIZED_LIGHT;
  }
}

export function resolveSyntaxThemeMap(id: SyntaxThemeId, mode: "light" | "dark"): SyntaxThemeMap {
  const palette = resolveSyntaxPalette(id, mode);
  return {
    comment: { color: palette.comment, font_style: "italic" },
    keyword: { color: palette.keyword, font_style: "normal" },
    string: { color: palette.string, font_style: "normal" },
    number: { color: palette.number, font_style: "normal" },
    title: { color: palette.function, font_style: "normal" },
    attribute: { color: palette.attribute, font_style: "normal" },
    type: { color: palette.type, font_style: "normal" },
    operator: { color: palette.operator, font_style: "normal" },
  };
}
