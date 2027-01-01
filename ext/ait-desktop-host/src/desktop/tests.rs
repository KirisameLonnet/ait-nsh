use std::path::PathBuf;

use nsh_core::image::AssetBase;
use nsh_core::prelude::System;

use super::{
    bundled_candidates, has_builtin, home_dir, manager::ManagerError, manager_error_to_js,
    unsupported_error, unsupported_status,
};
use crate::DaemonPhase;
use crate::desktop::environment::Environment;

#[test]
fn resolves_bundled_candidates_from_asset_base_and_installed_assets() {
    let mut sys = System::default();
    sys.asset_base = Some(AssetBase::Directories(vec![
        PathBuf::from("/opt/app-a"),
        PathBuf::from("/opt/app-b"),
    ]));
    sys.paths.installed_assets = Some(PathBuf::from("/opt/installed"));

    let paths = bundled_candidates(&sys);
    let suffix = format!("resources/bin/aitd{}", std::env::consts::EXE_SUFFIX);
    assert!(
        paths
            .iter()
            .any(|p| p == &PathBuf::from("/opt/app-a").join(&suffix))
    );
    assert!(
        paths
            .iter()
            .any(|p| p == &PathBuf::from("/opt/app-b").join(&suffix))
    );
    assert!(
        paths
            .iter()
            .any(|p| p == &PathBuf::from("/opt/installed").join(&suffix))
    );
}

#[test]
fn home_dir_prefers_system_trusted_paths_then_environment() {
    let mut sys = System::default();
    let mut env = Environment::default();
    env.set("HOME", "/home/from-env");
    assert_eq!(home_dir(&sys, &env), PathBuf::from("/home/from-env"));

    sys.paths.home_dir = Some(PathBuf::from("/home/from-sys"));
    assert_eq!(home_dir(&sys, &env), PathBuf::from("/home/from-sys"));
}

#[test]
fn formats_unsupported_and_manager_errors_with_contract_codes() {
    let status = unsupported_status(std::path::Path::new("/tmp/data"));
    assert_eq!(status.phase, DaemonPhase::Unsupported);
    assert_eq!(status.data_dir, "/tmp/data");

    let unsupported = unsupported_error();
    assert_eq!(unsupported.code(), Some("core_unsupported"));

    let js = manager_error_to_js(ManagerError {
        code: "pid_mismatch",
        message: "wrong pid".to_owned(),
        retryable: false,
    });
    assert_eq!(js.code(), Some("pid_mismatch"));
    assert_eq!(js.message(), "wrong pid");
}

#[test]
fn a_daemon_is_built_in_only_when_bundled_or_named_by_variable() {
    let mut environment = Environment::default();
    let missing = [PathBuf::from("/nonexistent/resources/bin/aitd")];
    let present = [std::env::current_exe().expect("test binary")];

    assert!(!has_builtin(&environment, &[]));
    assert!(!has_builtin(&environment, &missing));
    assert!(has_builtin(&environment, &present));

    environment.set("AITD_BIN", "/opt/aitd");
    assert!(has_builtin(&environment, &missing));
}
