//! macOS full-screen slide-down title bar background customization.
//!
//! On platforms other than macOS this module is a no-op; hex parsing remains cross-platform so it
//! can be unit-tested everywhere.

#[cfg(target_os = "macos")]
mod macos;

/// Parsed opaque sRGB color with channel values in `0.0..=1.0`.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct RgbColor {
    pub(crate) r: f64,
    pub(crate) g: f64,
    pub(crate) b: f64,
}

/// Parses `#rgb`, `#rrggbb`, or `#rrggbbaa` into an opaque [`RgbColor`], ignoring any alpha suffix.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub(crate) fn parse_hex_color(raw: &str) -> Option<RgbColor> {
    let hex = raw.trim().strip_prefix('#')?;
    let (r, g, b) = match hex.len() {
        3 => {
            let r = parse_nibble(hex.as_bytes()[0])?;
            let g = parse_nibble(hex.as_bytes()[1])?;
            let b = parse_nibble(hex.as_bytes()[2])?;
            (r * 17, g * 17, b * 17)
        }
        6 | 8 => {
            let r = u8::from_str_radix(hex.get(0..2)?, 16).ok()?;
            let g = u8::from_str_radix(hex.get(2..4)?, 16).ok()?;
            let b = u8::from_str_radix(hex.get(4..6)?, 16).ok()?;
            (r, g, b)
        }
        _ => return None,
    };
    Some(RgbColor {
        r: f64::from(r) / 255.0,
        g: f64::from(g) / 255.0,
        b: f64::from(b) / 255.0,
    })
}

#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn parse_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Applies `color` (an opaque hex string) to macOS full-screen auto-hide title bars, or restores
/// the system appearance when `color` is `None`. Invalid color strings are quietly ignored.
pub(crate) fn set_full_screen_bar_color(color: Option<String>) {
    #[cfg(target_os = "macos")]
    {
        match color {
            None => macos::set_color(None),
            Some(raw) => {
                if let Some(parsed) = parse_hex_color(&raw) {
                    macos::set_color(Some(parsed));
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = color;
    }
}

#[cfg(test)]
mod tests;
