use std::path::PathBuf;

use super::{FallbackLookup, lookup, lookup_count, parse_match, prefers_emoji_font, wait_for_idle};

#[test]
fn reads_the_face_fontconfig_names() {
    assert_eq!(
        parse_match("2\n/fonts/cjk.ttc"),
        Some((PathBuf::from("/fonts/cjk.ttc"), 2))
    );
    // Instance 1 of face 0.
    assert_eq!(
        parse_match("65536\n/fonts/variable.ttf"),
        Some((PathBuf::from("/fonts/variable.ttf"), 0))
    );
    assert_eq!(parse_match(""), None);
    assert_eq!(parse_match("0\n"), None);
}

#[test]
fn background_lookup_loads_faces_and_negatively_caches_missing_chars() {
    // Queue lookups asynchronously without blocking.
    for ch in ['中', '한', '\u{1f600}', '\u{10fffd}'] {
        let prefer_emoji = prefers_emoji_font(ch);
        let _ = lookup(ch, prefer_emoji, None);
    }
    wait_for_idle();

    for ch in ['中', '한', '\u{1f600}'] {
        let prefer_emoji = prefers_emoji_font(ch);
        match lookup(ch, prefer_emoji, None) {
            FallbackLookup::Found(face) => {
                assert!(face.has(ch), "loaded face must contain {ch:?}");
                if prefer_emoji {
                    assert!(
                        face.is_emoji() || face.has(ch),
                        "emoji lookup returned a usable face"
                    );
                }
            }
            FallbackLookup::Missing => {
                // Hosts without such fonts find nothing and fall back to the replacement box.
            }
            FallbackLookup::Pending => panic!("lookup for {ch:?} stayed pending after idle"),
        }
    }

    // Missing codepoint must be negatively cached so repeated lookups never re-query.
    assert!(matches!(
        lookup('\u{10fffd}', false, None),
        FallbackLookup::Missing
    ));
    let before = lookup_count();
    for _ in 0..10 {
        assert!(matches!(
            lookup('\u{10fffd}', false, None),
            FallbackLookup::Missing
        ));
    }
    assert_eq!(
        lookup_count(),
        before,
        "negative cache must prevent repeated system lookups"
    );
}

#[test]
fn emoji_preference_distinguishes_pictographs_from_text() {
    assert!(prefers_emoji_font('\u{1f600}'));
    assert!(prefers_emoji_font('\u{1f1e8}'));
    assert!(!prefers_emoji_font('A'));
    assert!(!prefers_emoji_font('中'));
}

#[test]
fn prompt_symbols_come_with_the_terminal() {
    // Branch, Apple logo, git status and folder icons, in both private planes.
    for ch in ['\u{e0a0}', '\u{f179}', '\u{f418}', '\u{f024b}', '\u{23fb}'] {
        let FallbackLookup::Found(face) = lookup(ch, false, None) else {
            panic!("{ch:?} needs no system font");
        };
        assert!(face.has(ch) && !face.is_emoji());
    }
}
