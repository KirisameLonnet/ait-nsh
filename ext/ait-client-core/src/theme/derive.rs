//! The checks a theme must pass and the tokens derived from its two main colors.

use serde_json::{Map, Value, json};

use super::{normalize_hex6, var_as_hex};

/// The largest theme file read.
pub(super) const MAX_BYTES: usize = 256 * 1024;
const READABLE_CONTRAST: f64 = 4.5;
const SURFACES: [(&str, f64); 5] = [
    ("ait-sidebar", 0.02),
    ("ait-surface-1", 0.04),
    ("ait-surface-2", 0.07),
    ("ait-surface-3", 0.10),
    ("ait-surface-4", 0.14),
];
const STATUSES: [(&str, &str); 5] = [
    ("ait-status-running", "info"),
    ("ait-status-attention", "primary"),
    ("ait-status-needs-input", "warning"),
    ("ait-status-failed", "destructive"),
    ("ait-status-done", "muted-foreground"),
];
const DIFFS: [(&str, &str, f64); 4] = [
    ("ait-diff-add", "success", 0.12),
    ("ait-diff-add-strong", "success", 0.28),
    ("ait-diff-remove", "destructive", 0.12),
    ("ait-diff-remove-strong", "destructive", 0.28),
];

/// The tokens whose values are colors; others (radius, fonts) are passed on as written.
const COLOR_TOKENS: [&str; 22] = [
    "background",
    "foreground",
    "card",
    "card-foreground",
    "popover",
    "popover-foreground",
    "primary",
    "primary-foreground",
    "secondary",
    "secondary-foreground",
    "muted",
    "muted-foreground",
    "accent",
    "accent-foreground",
    "destructive",
    "destructive-foreground",
    "border",
    "input",
    "ring",
    "info",
    "success",
    "warning",
];

pub(super) fn is_color_token(key: &str) -> bool {
    COLOR_TOKENS.contains(&key)
        || ["chart-", "sidebar", "ait-"]
            .iter()
            .any(|prefix| key.starts_with(prefix))
}

/// Whether any string could load something from elsewhere.
pub(super) fn loads_url(value: &Value) -> bool {
    match value {
        Value::String(text) => text.to_ascii_lowercase().contains("url("),
        Value::Array(items) => items.iter().any(loads_url),
        Value::Object(entries) => entries.values().any(loads_url),
        _ => false,
    }
}

/// Whether an appearance names the two colors everything else derives from.
pub(super) fn has_base_colors(appearance: Option<&Map<String, Value>>) -> bool {
    appearance.is_some_and(|vars| {
        ["background", "foreground"]
            .iter()
            .all(|key| vars.contains_key(*key) || vars.contains_key(&format!("--{key}")))
    })
}

fn channels(hex: &str) -> [f64; 3] {
    let channel = |at: usize| {
        hex.get(at..at + 2)
            .and_then(|pair| u8::from_str_radix(pair, 16).ok())
            .map_or(0.0, f64::from)
    };
    [channel(1), channel(3), channel(5)]
}

/// `share` of `over` on `under`.
fn mix(under: &str, over: &str, share: f64) -> String {
    let (under, over) = (channels(under), channels(over));
    let blend = |at: usize| (under[at] + (over[at] - under[at]) * share).round();
    format!(
        "#{:02.0x}{:02.0x}{:02.0x}",
        Byte(blend(0)),
        Byte(blend(1)),
        Byte(blend(2))
    )
}

/// A channel value, printed as hexadecimal.
struct Byte(f64);

impl std::fmt::LowerHex for Byte {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "clamped to a byte"
        )]
        let byte = self.0.clamp(0.0, 255.0) as u8;
        std::fmt::LowerHex::fmt(&byte, formatter)
    }
}

fn luminance(hex: &str) -> f64 {
    let linear = |channel: f64| {
        let channel = channel / 255.0;
        if channel <= 0.040_45 {
            channel / 12.92
        } else {
            ((channel + 0.055) / 1.055).powf(2.4)
        }
    };
    let [red, green, blue] = channels(hex);
    0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

/// Whether `foreground` is hard to read on `background`; unknown colors pass.
pub(super) fn low_contrast(vars: &Map<String, Value>) -> bool {
    let (Some(background), Some(foreground)) = (
        var_as_hex(vars, "background"),
        var_as_hex(vars, "foreground"),
    ) else {
        return false;
    };
    let (a, b) = (luminance(&background), luminance(&foreground));
    (a.max(b) + 0.05) / (a.min(b) + 0.05) < READABLE_CONTRAST
}

/// Adds the tokens the document does not name, so that it is always whole.
pub(super) fn fill_derived(vars: &mut Map<String, Value>, dark: bool) {
    for (key, light_value, dark_value) in [
        ("info", "#1d4ed8", "#60a5fa"),
        ("success", "#15803d", "#4ade80"),
        ("warning", "#b45309", "#fbbf24"),
    ] {
        vars.entry(key)
            .or_insert_with(|| json!(if dark { dark_value } else { light_value }));
    }
    let color = |vars: &Map<String, Value>, key: &str, fallback: &str| {
        vars.get(key)
            .and_then(Value::as_str)
            .and_then(normalize_hex6)
            .unwrap_or_else(|| fallback.to_owned())
    };
    let (page, ink) = if dark {
        ("#09090b", "#fafafa")
    } else {
        ("#ffffff", "#09090b")
    };
    let background = color(vars, "background", page);
    let foreground = color(vars, "foreground", ink);
    for (key, share) in SURFACES {
        let derived = mix(&background, &foreground, share);
        vars.entry(key).or_insert_with(|| json!(derived));
    }
    for (key, source, share) in DIFFS {
        let derived = mix(&background, &color(vars, source, &foreground), share);
        vars.entry(key).or_insert_with(|| json!(derived));
    }
    for (key, source) in STATUSES {
        let derived = vars
            .get(source)
            .cloned()
            .unwrap_or_else(|| json!(foreground));
        vars.entry(key).or_insert(derived);
    }
}
