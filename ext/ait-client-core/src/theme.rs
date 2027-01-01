use nsh_core::{JsonValue, prelude::*};
use serde_json::{Map, Value, json};

use crate::CoreError;

mod derive;

/// The 16 ANSI colors and the rest of a terminal, `#rrggbb`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TerminalPalette {
    /// Behind the text.
    pub background: String,
    /// Text without a color of its own.
    pub foreground: String,
    /// The cursor.
    pub cursor: String,
    /// The character under the cursor.
    pub cursor_text: String,
    /// Behind selected text.
    pub selection_background: String,
    /// Selected text; null keeps its color.
    #[prop(nullable)]
    pub selection_foreground: Option<String>,
    /// Black to white, then the bright ones: always 16.
    pub ansi: Vec<String>,
}

/// Something of a theme that was changed or left out.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ThemeIssue {
    /// `cssVars.dark.primary`.
    pub path: String,
    /// What was wrong with it.
    pub message: String,
}

/// A theme that was read: whole, checked, both appearances filled.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ThemeDocument {
    /// Its id, unique among the themes of this device.
    pub id: String,
    /// Its name.
    pub label: String,
    /// What `theme-bus.ts` compiles: `cssVars` with `theme`, `light`, `dark`.
    #[prop(
        ts = "{ theme: Record<string, string | number>; light: Record<string, string | number>; dark: Record<string, string | number> }"
    )]
    pub css_vars: JsonValue,
    /// The code colors, per appearance.
    #[prop(ts = "{ light: Record<string, unknown>; dark: Record<string, unknown> }")]
    pub syntax: JsonValue,
    /// The terminal's colors in light appearance.
    pub terminal_light: TerminalPalette,
    /// The terminal's colors in dark appearance.
    pub terminal_dark: TerminalPalette,
    /// What was changed or left out while reading it.
    pub issues: Vec<ThemeIssue>,
}

/// Reads themes.
#[module]
pub struct AitTheme;

#[module]
impl AitTheme {
    /// Reads a theme file (NSH, shadcn registry, tweakcn or Ait's own). Throws
    /// `core_theme_invalid` with `issues` when it cannot be used.
    pub fn parse(text: String) -> Result<ThemeDocument, JsError> {
        parse_theme_document(&text).map_err(|(err, issues)| {
            let details = Value::Array(
                issues
                    .into_iter()
                    .map(|issue| json!({ "path": issue.path, "message": issue.message }))
                    .collect(),
            );
            err.into_js_error_with_details(details)
        })
    }

    /// Writes a theme as Ait's own format.
    pub fn stringify(theme: ThemeDocument) -> String {
        stringify_theme_document(&theme)
    }
}

/// Parses a theme document into a validated [`ThemeDocument`].
#[expect(
    clippy::too_many_lines,
    reason = "one state machine step; split with its protocol fixes"
)]
pub(crate) fn parse_theme_document(
    text: &str,
) -> Result<ThemeDocument, (CoreError, Vec<ThemeIssue>)> {
    let refused = |path: &str, message: &str| {
        let issue = ThemeIssue {
            path: path.to_owned(),
            message: message.to_owned(),
        };
        (CoreError::theme_invalid(message), vec![issue])
    };
    if text.len() > derive::MAX_BYTES {
        return Err(refused("$", "Theme file is larger than 256 KiB."));
    }
    let root: Value = serde_json::from_str(text).map_err(|err| {
        let issue = ThemeIssue {
            path: "$".to_owned(),
            message: format!("Invalid JSON: {err}"),
        };
        (
            CoreError::theme_invalid("Theme file is not valid JSON."),
            vec![issue],
        )
    })?;

    let Some(obj) = root.as_object() else {
        let issue = ThemeIssue {
            path: "$".to_owned(),
            message: "Theme root must be a JSON object.".to_owned(),
        };
        return Err((
            CoreError::theme_invalid("Theme root must be a JSON object."),
            vec![issue],
        ));
    };

    if derive::loads_url(&root) {
        return Err(refused("$", "Theme values must not use `url(`."));
    }

    let mut issues: Vec<ThemeIssue> = Vec::new();

    // Extract raw cssVars / palette from Ait, shadcn, tweakcn, or NSH format.
    let (raw_theme, raw_light, raw_dark, found_any_vars) = extract_css_var_sections(obj);
    if !found_any_vars {
        let issue = ThemeIssue {
            path: "cssVars".to_owned(),
            message: "Theme must define `cssVars`, `palette`, or `light`/`dark` color tokens."
                .to_owned(),
        };
        return Err((
            CoreError::theme_invalid("Theme does not contain any recognizable color sections."),
            vec![issue],
        ));
    }

    if !derive::has_base_colors(raw_light) && !derive::has_base_colors(raw_dark) {
        return Err(refused(
            "cssVars",
            "A theme needs `background` and `foreground` in `light` or `dark`.",
        ));
    }

    let label = obj
        .get("label")
        .or_else(|| obj.get("title"))
        .or_else(|| obj.get("name"))
        .or_else(|| obj.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(
            || {
                issues.push(ThemeIssue {
                    path: "label".to_owned(),
                    message: "Missing theme label; defaulted to `Custom Theme`.".to_owned(),
                });
                "Custom Theme".to_owned()
            },
            str::to_owned,
        );

    let id = obj
        .get("id")
        .or_else(|| obj.get("name"))
        .and_then(Value::as_str)
        .map(slugify)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let derived = slugify(&label);
            if derived.is_empty() {
                "custom-theme".to_owned()
            } else {
                derived
            }
        });

    let theme_vars = sanitize_var_map(raw_theme, "cssVars.theme", &mut issues);

    let mut light_vars = if let Some(raw) = raw_light {
        sanitize_var_map(Some(raw), "cssVars.light", &mut issues)
    } else {
        issues.push(ThemeIssue {
            path: "cssVars.light".to_owned(),
            message: "Missing light appearance; filled from defaults.".to_owned(),
        });
        Map::new()
    };

    let mut dark_vars = if let Some(raw) = raw_dark {
        sanitize_var_map(Some(raw), "cssVars.dark", &mut issues)
    } else {
        issues.push(ThemeIssue {
            path: "cssVars.dark".to_owned(),
            message: "Missing dark appearance; filled from defaults.".to_owned(),
        });
        Map::new()
    };

    fill_appearance_defaults(&mut light_vars, false);
    fill_appearance_defaults(&mut dark_vars, true);
    for (vars, dark, path) in [
        (&mut light_vars, false, "cssVars.light"),
        (&mut dark_vars, true, "cssVars.dark"),
    ] {
        derive::fill_derived(vars, dark);
        if derive::low_contrast(vars) {
            issues.push(ThemeIssue {
                path: format!("{path}.foreground"),
                message: "Contrast of `foreground` on `background` is below 4.5.".to_owned(),
            });
        }
    }

    let syntax = extract_syntax(obj, raw_light, raw_dark);

    let ait_terminal = obj.get("ait").and_then(|ait| ait.get("terminal"));
    let raw_term_light = obj
        .get("terminalLight")
        .or_else(|| obj.get("terminal_light"))
        .or_else(|| obj.get("terminal").and_then(|t| t.get("light")))
        .or_else(|| ait_terminal.and_then(|t| t.get("light")));
    let raw_term_dark = obj
        .get("terminalDark")
        .or_else(|| obj.get("terminal_dark"))
        .or_else(|| obj.get("terminal").and_then(|t| t.get("dark")))
        .or_else(|| ait_terminal.and_then(|t| t.get("dark")));

    let terminal_light = build_terminal_palette(
        raw_term_light,
        &light_vars,
        false,
        "terminalLight",
        &mut issues,
    );
    let terminal_dark =
        build_terminal_palette(raw_term_dark, &dark_vars, true, "terminalDark", &mut issues);

    let css_vars = json!({
        "theme": Value::Object(theme_vars),
        "light": Value::Object(light_vars),
        "dark": Value::Object(dark_vars),
    });

    Ok(ThemeDocument {
        id,
        label,
        css_vars,
        syntax,
        terminal_light,
        terminal_dark,
        issues,
    })
}

/// Serializes a [`ThemeDocument`] in Ait's canonical JSON format.
pub(crate) fn stringify_theme_document(theme: &ThemeDocument) -> String {
    let payload = json!({
        "format": "ait-theme-v1",
        "id": theme.id,
        "label": theme.label,
        "cssVars": theme.css_vars,
        "syntax": theme.syntax,
        "terminalLight": serialize_terminal_palette(&theme.terminal_light),
        "terminalDark": serialize_terminal_palette(&theme.terminal_dark),
    });
    serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_owned())
}

fn serialize_terminal_palette(p: &TerminalPalette) -> Value {
    json!({
        "background": p.background,
        "foreground": p.foreground,
        "cursor": p.cursor,
        "cursorText": p.cursor_text,
        "selectionBackground": p.selection_background,
        "selectionForeground": p.selection_foreground,
        "ansi": p.ansi,
    })
}

#[expect(clippy::type_complexity, reason = "the four parts of one document")]
fn extract_css_var_sections(
    obj: &Map<String, Value>,
) -> (
    Option<&Map<String, Value>>,
    Option<&Map<String, Value>>,
    Option<&Map<String, Value>>,
    bool,
) {
    if let Some(css_vars) = obj
        .get("cssVars")
        .or_else(|| obj.get("css_vars"))
        .and_then(Value::as_object)
    {
        let theme = css_vars.get("theme").and_then(Value::as_object);
        let light = css_vars.get("light").and_then(Value::as_object);
        let dark = css_vars.get("dark").and_then(Value::as_object);
        let found = theme.is_some() || light.is_some() || dark.is_some();
        return (theme, light, dark, found);
    }
    if let Some(palette) = obj.get("palette").and_then(Value::as_object) {
        let theme = obj.get("theme").and_then(Value::as_object);
        let light = palette.get("light").and_then(Value::as_object);
        let dark = palette.get("dark").and_then(Value::as_object);
        let found = light.is_some() || dark.is_some();
        return (theme, light, dark, found);
    }
    let theme = obj.get("theme").and_then(Value::as_object);
    let light = obj.get("light").and_then(Value::as_object);
    let dark = obj.get("dark").and_then(Value::as_object);
    let found = light.is_some() || dark.is_some();
    (theme, light, dark, found)
}

fn sanitize_var_map(
    raw: Option<&Map<String, Value>>,
    prefix: &str,
    issues: &mut Vec<ThemeIssue>,
) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(map) = raw else {
        return out;
    };
    for (key, value) in map {
        if key == "syntax" {
            // Handled separately in `extract_syntax`.
            continue;
        }
        let clean_key = key.strip_prefix("--").unwrap_or(key).to_owned();
        match value {
            Value::String(text) => {
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    issues.push(ThemeIssue {
                        path: format!("{prefix}.{clean_key}"),
                        message: "Empty token value was omitted.".to_owned(),
                    });
                    continue;
                }
                if let Some(hex) = normalize_hsl_triplet(trimmed) {
                    out.insert(clean_key, Value::String(hex));
                } else if derive::is_color_token(&clean_key)
                    && !trimmed.starts_with("var(")
                    && nsh_core::Color::parse(trimmed).is_none()
                {
                    issues.push(ThemeIssue {
                        path: format!("{prefix}.{clean_key}"),
                        message: "Unsupported color value was omitted.".to_owned(),
                    });
                } else {
                    out.insert(clean_key, Value::String(trimmed.to_owned()));
                }
            }
            Value::Number(num) => {
                out.insert(clean_key, Value::Number(num.clone()));
            }
            _ => {
                issues.push(ThemeIssue {
                    path: format!("{prefix}.{clean_key}"),
                    message: "Unsupported non-scalar CSS variable value was omitted.".to_owned(),
                });
            }
        }
    }
    out
}

fn fill_appearance_defaults(vars: &mut Map<String, Value>, dark: bool) {
    let defaults: &[(&str, &str)] = if dark {
        &[
            ("background", "#09090b"),
            ("foreground", "#fafafa"),
            ("card", "#111114"),
            ("card-foreground", "#fafafa"),
            ("popover", "#111114"),
            ("popover-foreground", "#fafafa"),
            ("primary", "#fafafa"),
            ("primary-foreground", "#18181b"),
            ("secondary", "#27272a"),
            ("secondary-foreground", "#fafafa"),
            ("muted", "#1c1c1f"),
            ("muted-foreground", "#a1a1aa"),
            ("accent", "#27272a"),
            ("accent-foreground", "#fafafa"),
            ("destructive", "#ef4444"),
            ("border", "#27272a"),
            ("input", "#27272a"),
            ("ring", "#d4d4d8"),
        ]
    } else {
        &[
            ("background", "#ffffff"),
            ("foreground", "#09090b"),
            ("card", "#ffffff"),
            ("card-foreground", "#09090b"),
            ("popover", "#ffffff"),
            ("popover-foreground", "#09090b"),
            ("primary", "#18181b"),
            ("primary-foreground", "#fafafa"),
            ("secondary", "#f4f4f5"),
            ("secondary-foreground", "#18181b"),
            ("muted", "#f4f4f5"),
            ("muted-foreground", "#71717a"),
            ("accent", "#f4f4f5"),
            ("accent-foreground", "#18181b"),
            ("destructive", "#dc2626"),
            ("border", "#e4e4e7"),
            ("input", "#e4e4e7"),
            ("ring", "#18181b"),
        ]
    };
    for &(key, fallback) in defaults {
        vars.entry(key.to_owned())
            .or_insert_with(|| Value::String(fallback.to_owned()));
    }
}

fn extract_syntax(
    root: &Map<String, Value>,
    raw_light: Option<&Map<String, Value>>,
    raw_dark: Option<&Map<String, Value>>,
) -> Value {
    let default_light = json!({
        "comment": { "color": "#6b7280", "font_style": "italic" },
        "keyword": { "color": "#be185d", "font_style": "normal" },
        "string": { "color": "#15803d", "font_style": "normal" },
        "number": { "color": "#1d4ed8", "font_style": "normal" },
        "title": { "color": "#6d28d9", "font_style": "normal" },
        "attribute": { "color": "#b45309", "font_style": "normal" },
        "type": { "color": "#0f766e", "font_style": "normal" }
    });
    let default_dark = json!({
        "comment": { "color": "#8b92a1", "font_style": "italic" },
        "keyword": { "color": "#f472b6", "font_style": "normal" },
        "string": { "color": "#4ade80", "font_style": "normal" },
        "number": { "color": "#60a5fa", "font_style": "normal" },
        "title": { "color": "#c084fc", "font_style": "normal" },
        "attribute": { "color": "#fbbf24", "font_style": "normal" },
        "type": { "color": "#2dd4bf", "font_style": "normal" }
    });

    let root_syntax = root.get("syntax").and_then(Value::as_object);
    let light = root_syntax
        .and_then(|s| s.get("light"))
        .or_else(|| raw_light.and_then(|l| l.get("syntax")))
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or(default_light);
    let dark = root_syntax
        .and_then(|s| s.get("dark"))
        .or_else(|| raw_dark.and_then(|d| d.get("syntax")))
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or(default_dark);

    json!({
        "light": light,
        "dark": dark,
    })
}

#[expect(
    clippy::too_many_lines,
    reason = "one state machine step; split with its protocol fixes"
)]
#[expect(clippy::similar_names, reason = "the usual names of a colour pair")]
fn build_terminal_palette(
    raw: Option<&Value>,
    vars: &Map<String, Value>,
    dark: bool,
    prefix: &str,
    issues: &mut Vec<ThemeIssue>,
) -> TerminalPalette {
    let default_ansi: [&str; 16] = if dark {
        [
            "#18181b", "#ef4444", "#22c55e", "#eab308", "#3b82f6", "#a855f7", "#06b6d4", "#e4e4e7",
            "#52525b", "#f87171", "#4ade80", "#facc15", "#60a5fa", "#c084fc", "#22d3ee", "#fafafa",
        ]
    } else {
        [
            "#18181b", "#dc2626", "#16a34a", "#ca8a04", "#2563eb", "#9333ea", "#0891b2", "#71717a",
            "#52525b", "#ef4444", "#22c55e", "#eab308", "#3b82f6", "#a855f7", "#06b6d4", "#09090b",
        ]
    };

    let default_bg = var_as_hex(vars, "background")
        .unwrap_or_else(|| if dark { "#09090b" } else { "#ffffff" }.to_owned());
    let default_fg = var_as_hex(vars, "foreground")
        .unwrap_or_else(|| if dark { "#fafafa" } else { "#09090b" }.to_owned());
    let default_cursor = var_as_hex(vars, "primary").unwrap_or_else(|| default_fg.clone());
    let default_cursor_text = default_bg.clone();
    let default_sel_bg = var_as_hex(vars, "accent")
        .unwrap_or_else(|| if dark { "#27272a" } else { "#e4e4e7" }.to_owned());

    let Some(obj) = raw.and_then(Value::as_object) else {
        return TerminalPalette {
            background: default_bg,
            foreground: default_fg,
            cursor: default_cursor,
            cursor_text: default_cursor_text,
            selection_background: default_sel_bg,
            selection_foreground: None,
            ansi: default_ansi.iter().map(|s| (*s).to_owned()).collect(),
        };
    };

    let pick =
        |keys: &[&str], fallback: &str, field: &str, issues: &mut Vec<ThemeIssue>| -> String {
            for &k in keys {
                if let Some(val) = obj.get(k) {
                    if let Some(s) = val.as_str().and_then(normalize_hex6) {
                        return s;
                    }
                    issues.push(ThemeIssue {
                        path: format!("{prefix}.{field}"),
                        message: format!("Invalid color for `{field}`; used default `{fallback}`."),
                    });
                    return fallback.to_owned();
                }
            }
            fallback.to_owned()
        };

    let background = pick(&["background"], &default_bg, "background", issues);
    let foreground = pick(&["foreground"], &default_fg, "foreground", issues);
    let cursor = pick(&["cursor"], &default_cursor, "cursor", issues);
    let cursor_text = pick(
        &["cursorText", "cursor_text"],
        &default_cursor_text,
        "cursorText",
        issues,
    );
    let selection_background = pick(
        &["selectionBackground", "selection_background"],
        &default_sel_bg,
        "selectionBackground",
        issues,
    );
    let selection_foreground = obj
        .get("selectionForeground")
        .or_else(|| obj.get("selection_foreground"))
        .and_then(|v| {
            if v.is_null() {
                None
            } else if let Some(hex) = v.as_str().and_then(normalize_hex6) {
                Some(hex)
            } else {
                issues.push(ThemeIssue {
                    path: format!("{prefix}.selectionForeground"),
                    message: "Invalid selectionForeground color; reset to null.".to_owned(),
                });
                None
            }
        });

    let mut ansi: Vec<String> = Vec::with_capacity(16);
    if let Some(arr) = obj.get("ansi").and_then(Value::as_array) {
        for (idx, fallback) in default_ansi.iter().enumerate() {
            if let Some(val) = arr.get(idx) {
                if let Some(hex) = val.as_str().and_then(normalize_hex6) {
                    ansi.push(hex);
                } else {
                    issues.push(ThemeIssue {
                        path: format!("{prefix}.ansi[{idx}]"),
                        message: format!("Invalid ANSI color at index {idx}; used default."),
                    });
                    ansi.push((*fallback).to_owned());
                }
            } else {
                issues.push(ThemeIssue {
                    path: format!("{prefix}.ansi[{idx}]"),
                    message: format!("Missing ANSI color at index {idx}; used default."),
                });
                ansi.push((*fallback).to_owned());
            }
        }
    } else {
        ansi.extend(default_ansi.iter().map(|s| (*s).to_owned()));
    }

    TerminalPalette {
        background,
        foreground,
        cursor,
        cursor_text,
        selection_background,
        selection_foreground,
        ansi,
    }
}

fn var_as_hex(vars: &Map<String, Value>, key: &str) -> Option<String> {
    vars.get(key)
        .and_then(Value::as_str)
        .and_then(normalize_hex6)
}

/// Normalizes a color NSH reads, or a space-separated HSL triplet, to `#rrggbb`.
fn normalize_hex6(input: &str) -> Option<String> {
    let s = input.trim();
    if let Some(hex) = s.strip_prefix('#') {
        let bytes = hex.as_bytes();
        if !bytes.iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        return match bytes.len() {
            3 => {
                let mut out = String::with_capacity(7);
                out.push('#');
                for &b in bytes {
                    let c = char::from(b).to_ascii_lowercase();
                    out.push(c);
                    out.push(c);
                }
                Some(out)
            }
            6 => Some(format!("#{}", hex.to_ascii_lowercase())),
            8 => Some(format!("#{}", hex[..6].to_ascii_lowercase())),
            _ => None,
        };
    }
    normalize_hsl_triplet(s)
        .or_else(|| nsh_core::Color::parse(s).map(|color| format!("#{:06x}", color.0 >> 8)))
}

/// Converts shadcn's space-separated HSL triplet (e.g. `240 10% 3.9%` or `hsl(240 10% 3.9%)`) into `#rrggbb`.
#[expect(clippy::many_single_char_names, reason = "the names of the standard")]
fn normalize_hsl_triplet(input: &str) -> Option<String> {
    let body = input
        .trim()
        .strip_prefix("hsl(")
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(input.trim());
    let main = body.split('/').next()?.trim();
    let parts: Vec<&str> = main
        .split(|c: char| c.is_ascii_whitespace() || c == ',')
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() != 3 || !parts[1].ends_with('%') || !parts[2].ends_with('%') {
        return None;
    }
    let h: f64 = parts[0]
        .strip_suffix("deg")
        .unwrap_or(parts[0])
        .parse()
        .ok()?;
    let s: f64 = parts[1].strip_suffix('%')?.parse().ok()?;
    let l: f64 = parts[2].strip_suffix('%')?.parse().ok()?;
    if !h.is_finite() || !s.is_finite() || !l.is_finite() {
        return None;
    }
    let s = (s / 100.0).clamp(0.0, 1.0);
    let l = (l / 100.0).clamp(0.0, 1.0);
    let h = h.rem_euclid(360.0);

    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0).rem_euclid(2.0) - 1.0).abs());
    let m = l - c / 2.0;
    let (r1, g1, b1) = match h {
        h if h < 60.0 => (c, x, 0.0),
        h if h < 120.0 => (x, c, 0.0),
        h if h < 180.0 => (0.0, c, x),
        h if h < 240.0 => (0.0, x, c),
        h if h < 300.0 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "channel values are clamped to [0.0, 255.0]"
    )]
    let to_u8 = |v: f64| ((v + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    Some(format!(
        "#{:02x}{:02x}{:02x}",
        to_u8(r1),
        to_u8(g1),
        to_u8(b1)
    ))
}

fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

#[cfg(test)]
mod tests;
