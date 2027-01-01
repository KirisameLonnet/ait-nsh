use std::ffi::OsString;

use super::{
    BINARY_VARIABLE, Environment, Found, LookupError, PROVIDER_VARIABLES, TOKEN_VARIABLE,
    UserEnvironment,
};
use crate::ShellEnvSource;

#[test]
fn for_daemon_filters_app_vars_keeps_providers_and_sets_hub_notifications() {
    let mut env = Environment::default();
    env.set("PATH", "/usr/bin:/bin");
    env.set(BINARY_VARIABLE, "/tmp/custom-aitd");
    env.set(TOKEN_VARIABLE, "super-secret-token");
    env.set("AIT_SERVER_DATA_DIR", "/tmp/other");
    env.set("AIT_SERVER_LISTEN", "127.0.0.1:9999");
    env.set("UNRELATED_SECRET", "keep-for-tools");
    for provider in PROVIDER_VARIABLES {
        env.set(provider, format!("/opt/{provider}"));
    }

    let daemon = env.for_daemon();
    assert_eq!(daemon.text("PATH"), Some("/usr/bin:/bin"));
    assert_eq!(daemon.get(BINARY_VARIABLE), None);
    assert_eq!(daemon.get(TOKEN_VARIABLE), None);
    assert_eq!(daemon.get("AIT_SERVER_DATA_DIR"), None);
    assert_eq!(daemon.get("AIT_SERVER_LISTEN"), None);
    assert_eq!(daemon.text("UNRELATED_SECRET"), Some("keep-for-tools"));
    assert_eq!(daemon.text("AIT_SERVER_HUB_NOTIFICATIONS"), Some("true"));
    for provider in PROVIDER_VARIABLES {
        assert_eq!(
            daemon.text(provider),
            Some(format!("/opt/{provider}")).as_deref()
        );
    }

    // Explicit AIT_SERVER_HUB_NOTIFICATIONS is preserved.
    env.set("AIT_SERVER_HUB_NOTIFICATIONS", "false");
    assert_eq!(
        env.for_daemon().text("AIT_SERVER_HUB_NOTIFICATIONS"),
        Some("false")
    );
}

#[test]
fn apply_merges_found_vars_and_report_only_exposes_path() {
    let mut inherited = Environment::default();
    inherited.set("PATH", "/usr/bin");
    inherited.set("OPENAI_API_KEY", "sk-never-leak-to-tsx");
    let user = UserEnvironment::new(inherited);

    let initial = user.report();
    assert_eq!(initial.source, ShellEnvSource::Inherited);
    assert_eq!(initial.path, vec!["/usr/bin".to_owned()]);

    let (merged, report) = user.apply(
        Ok(Found {
            variables: vec![
                (OsString::from("PATH"), OsString::from("/opt/bin:/usr/bin")),
                (
                    OsString::from("ANTHROPIC_API_KEY"),
                    OsString::from("sk-secret"),
                ),
            ],
            shell: Some("/bin/zsh".to_owned()),
        }),
        42,
    );
    assert_eq!(merged.text("ANTHROPIC_API_KEY"), Some("sk-secret"));
    assert_eq!(report.source, ShellEnvSource::LoginShell);
    assert_eq!(report.shell.as_deref(), Some("/bin/zsh"));
    assert_eq!(report.duration_ms, 42);
    assert_eq!(
        report.path,
        vec!["/opt/bin".to_owned(), "/usr/bin".to_owned()]
    );
    assert_eq!(report.error, None);

    let (fallback, failed_report) = user.apply(
        Err(LookupError {
            message: "timed out".to_owned(),
            shell: Some("/bin/bash".to_owned()),
        }),
        30_000,
    );
    assert_eq!(fallback.text("PATH"), Some("/usr/bin"));
    assert_eq!(failed_report.source, ShellEnvSource::Failed);
    assert_eq!(failed_report.error.as_deref(), Some("timed out"));
}
