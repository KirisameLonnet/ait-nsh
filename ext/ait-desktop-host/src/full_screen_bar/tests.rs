use super::{RgbColor, parse_hex_color, set_full_screen_bar_color};

fn assert_approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-9,
        "expected {expected}, got {actual}"
    );
}

#[test]
fn parses_six_digit_hex_colors() {
    let dark = parse_hex_color("#19191b").expect("valid 6-digit hex");
    assert_approx(dark.r, 25.0 / 255.0);
    assert_approx(dark.g, 25.0 / 255.0);
    assert_approx(dark.b, 27.0 / 255.0);

    let light = parse_hex_color("  #FAFAFA  ").expect("uppercase hex with whitespace");
    assert_approx(light.r, 250.0 / 255.0);
    assert_approx(light.g, 250.0 / 255.0);
    assert_approx(light.b, 250.0 / 255.0);
}

#[test]
fn parses_eight_digit_and_three_digit_hex_as_opaque_rgb() {
    assert_eq!(
        parse_hex_color("#19191b80"),
        Some(RgbColor {
            r: 25.0 / 255.0,
            g: 25.0 / 255.0,
            b: 27.0 / 255.0,
        })
    );
    assert_eq!(
        parse_hex_color("#abc"),
        Some(RgbColor {
            r: f64::from(0xaa) / 255.0,
            g: f64::from(0xbb) / 255.0,
            b: f64::from(0xcc) / 255.0,
        })
    );
}

#[test]
fn rejects_invalid_hex_inputs() {
    for bad in [
        "",
        "19191b",
        "#12",
        "#1234",
        "#12345",
        "#1234567",
        "#gggggg",
        "rgb(0,0,0)",
    ] {
        assert_eq!(parse_hex_color(bad), None, "should reject {bad:?}");
    }
}

#[test]
fn set_full_screen_bar_color_is_safe_on_non_macos() {
    set_full_screen_bar_color(Some("#19191b".to_owned()));
    set_full_screen_bar_color(Some("not-a-color".to_owned()));
    set_full_screen_bar_color(None);
}
