use crate::{DaemonPhase, DaemonSettings, DesktopHost, ShellEnvSource};
use nsh_core::prelude::System;

#[test]
fn platform_flags_match_target() {
    let expected_daemon = cfg!(any(target_os = "macos", target_os = "linux"));
    let expected_ssh = cfg!(any(
        target_os = "macos",
        target_os = "linux",
        target_os = "windows"
    ));
    assert_eq!(DesktopHost::is_supported(), expected_daemon);
    assert_eq!(DesktopHost::supports_ssh(), expected_ssh);
}

#[test]
fn daemon_settings_default_and_serde_roundtrip() {
    let defaults = DaemonSettings::default();
    assert!(defaults.enabled);
    assert_eq!(defaults.listen, "127.0.0.1:0");
    assert!(!defaults.keep_running_after_quit);
    assert_eq!(defaults.binary_path, None);

    let json = serde_json::to_string(&defaults).expect("settings serialize");
    assert!(json.contains("keepRunningAfterQuit"));
    assert!(json.contains("binaryPath"));
    let restored: DaemonSettings = serde_json::from_str(&json).expect("settings deserialize");
    assert_eq!(restored, defaults);

    let partial: DaemonSettings =
        serde_json::from_str(r#"{"enabled":false}"#).expect("partial settings deserialize");
    assert!(!partial.enabled);
    assert_eq!(partial.listen, "127.0.0.1:0");
}

#[test]
fn fresh_system_reports_initial_status_and_shell_env() {
    let temp =
        std::env::temp_dir().join(format!("ait-desktop-host-lib-test-{}", std::process::id()));
    let mut sys = System::default();
    sys.data_dir = Some(temp.clone());

    let status = DesktopHost::status(sys.clone());
    if DesktopHost::is_supported() {
        assert_eq!(status.phase, DaemonPhase::Stopped);
        assert!(!status.data_dir.is_empty());
    } else {
        assert_eq!(status.phase, DaemonPhase::Unsupported);
    }

    let report = DesktopHost::shell_env(sys);
    assert_eq!(report.source, ShellEnvSource::Inherited);
    assert_eq!(report.error, None);

    let _ = std::fs::remove_dir_all(&temp);
}
