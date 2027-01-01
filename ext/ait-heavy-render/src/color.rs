//! Color parsing, premultiplied sRGB conversion, and terminal palette resolution.

use nsh_base::{TerminalAnsi, TerminalPalette};
use nsh_core::color::{Hsla, Rgba};

use crate::TerminalColors;

/// Default terminal dark background (`#0b0e14`).
pub(crate) const DEFAULT_BG: [u8; 4] = [0x0b, 0x0e, 0x14, 0xff];
/// Default terminal dark foreground (`#e6edf3`).
pub(crate) const DEFAULT_FG: [u8; 4] = [0xe6, 0xed, 0xf3, 0xff];
/// Default cursor color (`#58a6ff`).
pub(crate) const DEFAULT_CURSOR: [u8; 4] = [0x58, 0xa6, 0xff, 0xff];
/// Default character color under the cursor (`#0b0e14`).
pub(crate) const DEFAULT_CURSOR_TEXT: [u8; 4] = [0x0b, 0x0e, 0x14, 0xff];
/// Default selection background (`#264f78aa`).
pub(crate) const DEFAULT_SELECTION_BG: [u8; 4] = [0x26, 0x4f, 0x78, 0xb8];

/// Standard 16-color ANSI palette fallback (matches NSH / VS Code defaults).
pub(crate) const DEFAULT_ANSI_16: [[u8; 4]; 16] = [
    [0x00, 0x00, 0x00, 0xff],
    [0xcd, 0x31, 0x31, 0xff],
    [0x0d, 0xbc, 0x79, 0xff],
    [0xe5, 0xe5, 0x10, 0xff],
    [0x24, 0x72, 0xc8, 0xff],
    [0xbc, 0x3f, 0xbc, 0xff],
    [0x11, 0xa8, 0xcd, 0xff],
    [0xe5, 0xe5, 0xe5, 0xff],
    [0x66, 0x66, 0x66, 0xff],
    [0xf1, 0x4c, 0x4c, 0xff],
    [0x23, 0xd1, 0x8b, 0xff],
    [0xf5, 0xf5, 0x43, 0xff],
    [0x3b, 0x8e, 0xea, 0xff],
    [0xd6, 0x70, 0xd6, 0xff],
    [0x29, 0xb8, 0xdb, 0xff],
    [0xff, 0xff, 0xff, 0xff],
];

/// Parses any CSS color string (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `hsl()`,
/// `oklch()`, `oklab()`, or CSS named color) into an 8-bit sRGB RGBA tuple.
#[must_use]
pub(crate) fn parse_css_rgba8(input: &str) -> Option<[u8; 4]> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let rgba = Rgba::try_from(trimmed).ok()?;
    Some(rgba_to_u8(rgba))
}

/// Parses any CSS color string into [`Hsla`].
#[must_use]
pub(crate) fn parse_css_hsla(input: &str) -> Option<Hsla> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    Hsla::try_from(trimmed).ok()
}

/// Converts a normalized [`Rgba`] color into `[u8; 4]`.
#[must_use]
pub(crate) fn rgba_to_u8(color: Rgba) -> [u8; 4] {
    [
        channel_to_u8(color.r),
        channel_to_u8(color.g),
        channel_to_u8(color.b),
        channel_to_u8(color.a),
    ]
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped to [0.0, 255.0] before rounding to u8"
)]
fn channel_to_u8(channel: f32) -> u8 {
    if !channel.is_finite() {
        return 0;
    }
    (channel.clamp(0.0, 1.0) * 255.0).round() as u8
}

/// Converts an 8-bit sRGB RGBA tuple to premultiplied sRGB floats for `nsh-gpu` targets.
///
/// NSH GPU targets are 8-bit unsigned normalized (`Rgba8Unorm` / `Bgra8Unorm`), expecting
/// sRGB-encoded premultiplied alpha values.
#[must_use]
pub(crate) fn rgba8_to_premul_f32(rgba: [u8; 4]) -> [f32; 4] {
    let a = f32::from(rgba[3]) / 255.0;
    let r = (f32::from(rgba[0]) / 255.0) * a;
    let g = (f32::from(rgba[1]) / 255.0) * a;
    let b = (f32::from(rgba[2]) / 255.0) * a;
    [r, g, b, a]
}

/// Converts an 8-bit sRGB RGBA tuple to a `wgpu::Color` in premultiplied sRGB space.
#[must_use]
pub(crate) fn rgba8_to_wgpu_color(rgba: [u8; 4]) -> nsh_gpu::wgpu::Color {
    let [r, g, b, a] = rgba8_to_premul_f32(rgba);
    nsh_gpu::wgpu::Color {
        r: f64::from(r),
        g: f64::from(g),
        b: f64::from(b),
        a: f64::from(a),
    }
}

/// Computes the WCAG relative luminance of an 8-bit sRGB color (`0.0` black to `1.0` white).
#[must_use]
pub(crate) fn relative_luminance(rgba: [u8; 4]) -> f32 {
    let lin = |c: u8| {
        let v = f32::from(c) / 255.0;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * lin(rgba[0]) + 0.7152 * lin(rgba[1]) + 0.0722 * lin(rgba[2])
}

/// Returns `true` when the CSS color parses to a dark background (relative luminance < 0.2).
#[must_use]
pub(crate) fn is_dark_css_color(input: &str) -> bool {
    parse_css_rgba8(input).is_some_and(|rgba| relative_luminance(rgba) < 0.2)
}

/// Formats an 8-bit RGBA color as a CSS hex string (`#rrggbb` or `#rrggbbaa`).
#[must_use]
pub(crate) fn format_hex(rgba: [u8; 4]) -> String {
    if rgba[3] == 0xff {
        format!("#{:02x}{:02x}{:02x}", rgba[0], rgba[1], rgba[2])
    } else {
        format!(
            "#{:02x}{:02x}{:02x}{:02x}",
            rgba[0], rgba[1], rgba[2], rgba[3]
        )
    }
}

/// Linearly blends `fg` over `bg` by `factor` in `0.0..=1.0`, returning an opaque sRGB color.
#[must_use]
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "channels are bounded in 0.0..=255.0"
)]
pub(crate) fn blend_rgb(bg: [u8; 4], fg: [u8; 4], factor: f32) -> [u8; 4] {
    let t = factor.clamp(0.0, 1.0);
    let inv = 1.0 - t;
    let mix = |a: u8, b: u8| (f32::from(a) * inv + f32::from(b) * t).round() as u8;
    [
        mix(bg[0], fg[0]),
        mix(bg[1], fg[1]),
        mix(bg[2], fg[2]),
        0xff,
    ]
}

/// Resolved terminal palette ready for both GPU rendering and VT emulators.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedTerminalPalette {
    /// Default background color.
    pub background: [u8; 4],
    /// Default foreground color.
    pub foreground: [u8; 4],
    /// Cursor block / bar color.
    pub cursor: [u8; 4],
    /// Text color drawn on top of a filled block cursor.
    pub cursor_text: [u8; 4],
    /// Selection highlight fill color.
    pub selection_background: [u8; 4],
    /// Optional override for selected text foreground.
    pub selection_foreground: Option<[u8; 4]>,
    /// Full 256-entry indexed palette (0..16 ANSI, 16..232 6x6x6 cube, 232..256 grayscale).
    pub palette_256: [[u8; 4]; 256],
}

impl Default for ResolvedTerminalPalette {
    fn default() -> Self {
        Self::from_terminal_colors(None)
    }
}

impl ResolvedTerminalPalette {
    /// Resolves optional [`TerminalColors`] into a complete 256-color palette.
    #[must_use]
    pub(crate) fn from_terminal_colors(colors: Option<&TerminalColors>) -> Self {
        let mut palette_256 = build_256_palette(&DEFAULT_ANSI_16);
        let Some(colors) = colors else {
            return Self {
                background: DEFAULT_BG,
                foreground: DEFAULT_FG,
                cursor: DEFAULT_CURSOR,
                cursor_text: DEFAULT_CURSOR_TEXT,
                selection_background: DEFAULT_SELECTION_BG,
                selection_foreground: None,
                palette_256,
            };
        };

        for (index, entry) in colors.ansi.iter().take(16).enumerate() {
            if let Some(parsed) = parse_css_rgba8(entry) {
                palette_256[index] = parsed;
            }
        }

        let background = parse_css_rgba8(&colors.background).unwrap_or(DEFAULT_BG);
        let foreground = parse_css_rgba8(&colors.foreground).unwrap_or(DEFAULT_FG);
        let cursor = parse_css_rgba8(&colors.cursor).unwrap_or(DEFAULT_CURSOR);
        let cursor_text = parse_css_rgba8(&colors.cursor_text).unwrap_or(DEFAULT_CURSOR_TEXT);
        let selection_background =
            parse_css_rgba8(&colors.selection_background).unwrap_or(DEFAULT_SELECTION_BG);
        let selection_foreground = colors
            .selection_foreground
            .as_deref()
            .and_then(parse_css_rgba8);

        Self {
            background,
            foreground,
            cursor,
            cursor_text,
            selection_background,
            selection_foreground,
            palette_256,
        }
    }
}

/// Converts [`TerminalColors`] into an [`nsh_base::TerminalPalette`] for the `Text` engine.
#[must_use]
pub(crate) fn to_nsh_terminal_palette(colors: &TerminalColors) -> TerminalPalette {
    let mut palette = TerminalPalette::default();
    palette.background = parse_css_hsla(&colors.background);
    palette.foreground = parse_css_hsla(&colors.foreground);
    if !colors.ansi.is_empty() {
        let mut ansi = TerminalAnsi::default().0;
        for (index, entry) in colors.ansi.iter().take(16).enumerate() {
            if let Some(parsed) = parse_css_hsla(entry) {
                ansi[index] = parsed;
            }
        }
        palette.ansi = Some(TerminalAnsi::from(ansi));
    }
    palette
}

/// Builds the full xterm 256-color table from 16 ANSI colors.
#[must_use]
fn build_256_palette(ansi_16: &[[u8; 4]; 16]) -> [[u8; 4]; 256] {
    let mut table = [[0u8; 4]; 256];
    table[..16].copy_from_slice(ansi_16);
    for idx in 16..=231u8 {
        let n = idx - 16;
        let level = |v: u8| if v == 0 { 0 } else { 55 + v * 40 };
        table[usize::from(idx)] = [level(n / 36), level((n / 6) % 6), level(n % 6), 0xff];
    }
    for idx in 232..=255u8 {
        let v = 8 + (idx - 232) * 10;
        table[usize::from(idx)] = [v, v, v, 0xff];
    }
    table
}

#[cfg(test)]
mod tests;
