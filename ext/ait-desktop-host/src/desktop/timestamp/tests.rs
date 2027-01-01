use super::{format, now_ms, parse};

#[test]
fn formats_and_parses_known_timestamps() {
    assert_eq!(format(0), "1970-01-01T00:00:00.000Z");
    assert_eq!(parse("1970-01-01T00:00:00.000Z"), Some(0));
    assert_eq!(parse("1970-01-01T00:00:00Z"), Some(0));

    let sample = "2026-12-31T06:54:49.798Z";
    let ms = parse(sample).expect("valid iso timestamp");
    assert_eq!(format(ms), sample);

    // Leap year and non-leap century boundaries.
    for iso in [
        "2000-02-29T12:34:56.001Z",
        "2024-02-29T23:59:59.999Z",
        "2100-03-01T00:00:00.000Z",
    ] {
        let parsed = parse(iso).expect("valid boundary timestamp");
        assert_eq!(format(parsed), iso);
    }
}

#[test]
fn parses_variable_fractional_precision() {
    let base = parse("2026-01-02T03:04:05Z").expect("base timestamp");
    assert_eq!(parse("2026-01-02T03:04:05.5Z"), Some(base + 500));
    assert_eq!(parse("2026-01-02T03:04:05.05Z"), Some(base + 50));
    assert_eq!(parse("2026-01-02T03:04:05.007999Z"), Some(base + 7));
}

#[test]
fn rejects_malformed_timestamps() {
    for bad in [
        "",
        "not-a-date",
        "2026-12-31 06:54:49Z",
        "2026-12-31T06:54:49+00:00",
        "1969-12-31T23:59:59Z",
        "2026-13-01T00:00:00Z",
        "2026-00-01T00:00:00Z",
        "2026-01-32T00:00:00Z",
        "2026-01-01T24:00:00Z",
        "2026-01-01T00:60:00Z",
        "2026-01-01T00:00:00.Z",
        "2026-01-01T00:00:00.12aZ",
    ] {
        assert_eq!(parse(bad), None, "expected None for {bad:?}");
    }
}

#[test]
fn now_ms_is_after_unix_epoch() {
    assert!(now_ms() > 1_700_000_000_000);
}
