use super::{encode_key_name, encode_paste, encode_paste_pure, interactive_key_bindings};
use crate::emulator::EmulatorModes;

#[test]
fn encodes_basic_and_application_cursor_keys() {
    let normal = EmulatorModes::default();
    let app = EmulatorModes {
        application_cursor: true,
        ..EmulatorModes::default()
    };

    assert_eq!(encode_key_name("escape", normal), Some(b"\x1b".to_vec()));
    assert_eq!(encode_key_name("tab", normal), Some(b"\t".to_vec()));
    assert_eq!(
        encode_key_name("shift+tab", normal),
        Some(b"\x1b[Z".to_vec())
    );
    assert_eq!(encode_key_name("enter", normal), Some(b"\r".to_vec()));
    assert_eq!(encode_key_name("backspace", normal), Some(b"\x7f".to_vec()));
    assert_eq!(encode_key_name("up", normal), Some(b"\x1b[A".to_vec()));
    assert_eq!(encode_key_name("up", app), Some(b"\x1bOA".to_vec()));
    assert_eq!(encode_key_name("down", app), Some(b"\x1bOB".to_vec()));
    assert_eq!(encode_key_name("right", app), Some(b"\x1bOC".to_vec()));
    assert_eq!(encode_key_name("left", app), Some(b"\x1bOD".to_vec()));
    assert_eq!(encode_key_name("home", app), Some(b"\x1bOH".to_vec()));
    assert_eq!(encode_key_name("end", app), Some(b"\x1bOF".to_vec()));
}

#[test]
fn encodes_ctrl_alt_and_modified_navigation_keys() {
    let modes = EmulatorModes::default();
    assert_eq!(encode_key_name("ctrl+c", modes), Some(vec![0x03]));
    assert_eq!(encode_key_name("ctrl+d", modes), Some(vec![0x04]));
    assert_eq!(encode_key_name("ctrl+z", modes), Some(vec![0x1a]));
    assert_eq!(encode_key_name("ctrl+space", modes), Some(vec![0x00]));
    assert_eq!(encode_key_name("ctrl+[", modes), Some(vec![0x1b]));
    assert_eq!(encode_key_name("alt+left", modes), Some(b"\x1bb".to_vec()));
    assert_eq!(encode_key_name("alt+right", modes), Some(b"\x1bf".to_vec()));
    assert_eq!(encode_key_name("alt+x", modes), Some(b"\x1bx".to_vec()));
    assert_eq!(
        encode_key_name("ctrl+up", modes),
        Some(b"\x1b[1;5A".to_vec())
    );
    assert_eq!(
        encode_key_name("shift+pageup", modes),
        Some(b"\x1b[5;2~".to_vec())
    );
    assert_eq!(encode_key_name("f1", modes), Some(b"\x1bOP".to_vec()));
    assert_eq!(encode_key_name("f12", modes), Some(b"\x1b[24~".to_vec()));
    assert_eq!(encode_key_name("A", modes), Some(b"A".to_vec()));
    assert_eq!(encode_key_name("unknown_key_name", modes), None);
    assert_eq!(encode_key_name("", modes), None);
}

#[test]
fn encodes_bracketed_and_plain_paste_safely() {
    let bracketed = encode_paste("hello\nworld", true);
    assert!(bracketed.starts_with(b"\x1b[200~"));
    assert!(bracketed.ends_with(b"\x1b[201~"));

    let injected = encode_paste("safe\x1b[201~evil", true);
    let inner = &injected[6..injected.len() - 6];
    assert!(
        !inner.windows(6).any(|w| w == b"\x1b[201~"),
        "nested bracketed-paste terminator must be neutralized"
    );

    let plain = encode_paste_pure("line1\r\nline2\nline3", false);
    assert_eq!(plain, b"line1\rline2\rline3");
}

#[test]
fn interactive_key_bindings_respect_platform() {
    let linux = interactive_key_bindings(false);
    let apple = interactive_key_bindings(true);
    assert!(linux.iter().any(|k| k == "ctrl+c"));
    assert!(!linux.iter().any(|k| k == "ctrl+q"));
    assert!(apple.iter().any(|k| k == "ctrl+q"));
    assert!(apple.iter().any(|k| k == "f11"));
}
