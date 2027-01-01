use super::{
    DEFAULT_ANSI_16, DEFAULT_BG, DEFAULT_FG, ResolvedTerminalPalette, blend_rgb, format_hex,
    is_dark_css_color, parse_css_rgba8, relative_luminance, rgba8_to_premul_f32,
    to_nsh_terminal_palette,
};
use crate::TerminalColors;

#[test]
fn parses_hex_rgb_and_named_css_colors() {
    assert_eq!(parse_css_rgba8("#000000"), Some([0, 0, 0, 255]));
    assert_eq!(parse_css_rgba8("#fff"), Some([255, 255, 255, 255]));
    assert_eq!(parse_css_rgba8("#11223380"), Some([0x11, 0x22, 0x33, 0x80]));
    assert_eq!(parse_css_rgba8("rgb(10, 20, 30)"), Some([10, 20, 30, 255]));
    assert_eq!(parse_css_rgba8("  "), None);
    assert_eq!(parse_css_rgba8("not-a-color"), None);
}

#[test]
fn premultiplied_srgb_scales_rgb_by_alpha() {
    let premul = rgba8_to_premul_f32([255, 0, 128, 128]);
    let alpha = 128.0 / 255.0;
    assert!((premul[3] - alpha).abs() < 1e-5);
    assert!((premul[0] - alpha).abs() < 1e-5);
    assert!((premul[1]).abs() < 1e-5);
    assert!((premul[2] - (128.0 / 255.0) * alpha).abs() < 1e-5);
}

#[test]
fn dark_detection_distinguishes_dark_and_light_backgrounds() {
    assert!(is_dark_css_color("#09090b"));
    assert!(is_dark_css_color("#1e1e2e"));
    assert!(!is_dark_css_color("#ffffff"));
    assert!(!is_dark_css_color("#f8fafc"));
    assert!(relative_luminance([0, 0, 0, 255]) < relative_luminance([255, 255, 255, 255]));
}

#[test]
fn resolves_256_color_palette_and_overrides_ansi_16() {
    let custom = TerminalColors {
        background: "#101418".to_owned(),
        foreground: "#f0f4f8".to_owned(),
        cursor: "#ff8800".to_owned(),
        cursor_text: "#000000".to_owned(),
        selection_background: "#334455cc".to_owned(),
        selection_foreground: Some("#ffffff".to_owned()),
        ansi: vec!["#123456".to_owned(), "#abcdef".to_owned()],
    };
    let resolved = ResolvedTerminalPalette::from_terminal_colors(Some(&custom));
    assert_eq!(resolved.background, [0x10, 0x14, 0x18, 0xff]);
    assert_eq!(resolved.foreground, [0xf0, 0xf4, 0xf8, 0xff]);
    assert_eq!(resolved.cursor, [0xff, 0x88, 0x00, 0xff]);
    assert_eq!(
        resolved.selection_foreground,
        Some([0xff, 0xff, 0xff, 0xff])
    );
    assert_eq!(resolved.palette_256[0], [0x12, 0x34, 0x56, 0xff]);
    assert_eq!(resolved.palette_256[1], [0xab, 0xcd, 0xef, 0xff]);
    // Unspecified ANSI slots stay at defaults.
    assert_eq!(resolved.palette_256[2], DEFAULT_ANSI_16[2]);
    // 6x6x6 cube index 16 is black, 231 is white.
    assert_eq!(resolved.palette_256[16], [0, 0, 0, 255]);
    assert_eq!(resolved.palette_256[231], [255, 255, 255, 255]);
    // Grayscale ramp index 232 is (8, 8, 8).
    assert_eq!(resolved.palette_256[232], [8, 8, 8, 255]);
}

#[test]
fn converts_terminal_colors_to_nsh_palette_and_handles_defaults() {
    let default_palette = ResolvedTerminalPalette::default();
    assert_eq!(default_palette.background, DEFAULT_BG);
    assert_eq!(default_palette.foreground, DEFAULT_FG);

    let colors = TerminalColors {
        background: "#111827".to_owned(),
        foreground: "#f9fafb".to_owned(),
        cursor: "#38bdf8".to_owned(),
        cursor_text: "#111827".to_owned(),
        selection_background: "#1e3a8a".to_owned(),
        selection_foreground: None,
        ansi: vec!["#000000".to_owned(), "#ef4444".to_owned()],
    };
    let nsh_palette = to_nsh_terminal_palette(&colors);
    assert!(nsh_palette.background.is_some());
    assert!(nsh_palette.foreground.is_some());
    assert!(nsh_palette.ansi.is_some());
}

#[test]
fn formats_hex_and_blends_rgb() {
    assert_eq!(format_hex([0x12, 0x34, 0x56, 0xff]), "#123456");
    assert_eq!(format_hex([0x12, 0x34, 0x56, 0x80]), "#12345680");
    assert_eq!(
        blend_rgb([0, 0, 0, 255], [100, 200, 50, 255], 0.5),
        [50, 100, 25, 255]
    );
}
