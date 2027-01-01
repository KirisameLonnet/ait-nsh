use std::ffi::OsString;

use super::{join_paths, merge};
use crate::desktop::environment::Environment;

#[test]
fn joins_windows_paths_deduplicating_case_and_trailing_slashes() {
    let joined = join_paths(
        r"C:\Windows\System32;C:\Program Files\Git\bin\",
        r"c:\program files\git\bin;C:\Tools\;C:\Tools",
    );
    assert_eq!(
        joined,
        r"C:\Windows\System32;C:\Program Files\Git\bin\;C:\Tools\"
    );
}

#[test]
fn merges_machine_user_and_inherited_windows_environment() {
    let mut inherited = Environment::default();
    inherited.set("Path", r"C:\OwnOnly;C:\Windows");
    inherited.set("CustomVar", "old");

    let json = br#"{
        "machine": {
            "PATH": "C:\\Windows;C:\\System",
            "USERNAME": "SYSTEM",
            "TEMP": "C:\\Windows\\Temp",
            "CUSTOMVAR": "machine-value"
        },
        "user": {
            "Path": "C:\\UserBin;C:\\Windows",
            "TMP": "C:\\User\\Tmp",
            "CUSTOMVAR": "user-value"
        }
    }"#;

    let found = merge(&inherited, json).expect("merge registry json");
    assert_eq!(found.shell, None);
    assert!(found.variables.iter().all(|(k, _)| {
        let name = k.to_string_lossy().to_ascii_uppercase();
        name != "USERNAME" && name != "TEMP" && name != "TMP"
    }));
    assert!(
        found
            .variables
            .contains(&(OsString::from("CustomVar"), OsString::from("user-value"),))
    );
    let path = found
        .variables
        .iter()
        .find(|(k, _)| k == "Path")
        .map(|(_, v)| v.to_string_lossy().into_owned())
        .expect("Path preserved with inherited casing");
    assert_eq!(path, r"C:\Windows;C:\System;C:\UserBin;C:\OwnOnly");

    assert!(merge(&inherited, b"not-json").is_err());
}
