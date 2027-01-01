use std::fs;
use std::path::PathBuf;

use uuid::Uuid;

use super::{FILE_NAME, SettingsStore, normalize};
use crate::DaemonSettings;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-settings-{tag}-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn normalizes_listen_and_binary_path() {
    let normalized = normalize(DaemonSettings {
        enabled: true,
        listen: "  localhost:7316 ".to_owned(),
        keep_running_after_quit: true,
        binary_path: Some("   ".to_owned()),
    })
    .expect("valid settings");
    assert_eq!(normalized.listen, "127.0.0.1:7316");
    assert_eq!(normalized.binary_path, None);

    let trimmed = normalize(DaemonSettings {
        binary_path: Some("  /opt/bin/aitd  ".to_owned()),
        ..DaemonSettings::default()
    })
    .expect("trimmed binary path");
    assert_eq!(trimmed.binary_path.as_deref(), Some("/opt/bin/aitd"));

    assert_eq!(
        normalize(DaemonSettings {
            listen: "not-a-socket-addr".to_owned(),
            ..DaemonSettings::default()
        }),
        None
    );
}

#[test]
fn loads_saves_and_recovers_from_corrupt_settings_file() {
    let temp = TempDir::new("store");
    let path = temp.0.join("nested").join(FILE_NAME);

    let store = SettingsStore::load(Some(path.clone()));
    assert_eq!(store.get(), DaemonSettings::default());

    let updated = DaemonSettings {
        enabled: false,
        listen: "127.0.0.1:9999".to_owned(),
        keep_running_after_quit: true,
        binary_path: Some("/usr/local/bin/aitd".to_owned()),
    };
    store.set(updated.clone()).expect("save settings");
    assert_eq!(store.get(), updated);

    let reloaded = SettingsStore::load(Some(path.clone()));
    assert_eq!(reloaded.get(), updated);

    fs::write(&path, "not valid json").expect("corrupt settings");
    let recovered = SettingsStore::load(Some(path));
    assert_eq!(recovered.get(), DaemonSettings::default());

    let unbacked = SettingsStore::load(None);
    assert!(unbacked.set(DaemonSettings::default()).is_err());
}
