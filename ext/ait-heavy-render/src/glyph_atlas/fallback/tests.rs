use std::path::PathBuf;

use super::{face_for, parse_match};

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
fn a_face_found_has_the_character() {
    // Hosts without such fonts find nothing, which draws the replacement box.
    for ch in ['中', '한', '\u{1f600}'] {
        assert!(face_for(ch).is_none_or(|face| face.has(ch)), "{ch}");
    }
    assert!(face_for('\u{10fffd}').is_none());
}
