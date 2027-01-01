use std::path::Path;

use super::{
    OpenerError, TargetOs, build_editor_launch, build_open_default_spec, build_reveal_spec,
    check_directory, is_launchable_bundle, list_editor_targets_for,
};
use crate::desktop::environment::Environment;
use crate::{EditorTargetKind, OpenEditorRequest};

#[test]
fn detects_editors_and_os_file_manager() {
    let mut env = Environment::default();
    env.set("PATH", "/usr/local/bin:/opt/bin");
    let home = Path::new("/home/tester");
    let exists = |p: &str| {
        matches!(
            p,
            "/usr/local/bin/code" | "/opt/bin/zed" | "/Applications/Cursor.app"
        )
    };

    let linux = list_editor_targets_for(TargetOs::Linux, &env, home, &exists);
    let linux_ids: Vec<&str> = linux.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(linux_ids, vec!["vscode", "zed", "file-manager"]);
    assert_eq!(linux[2].kind, EditorTargetKind::FileManager);

    let mac = list_editor_targets_for(TargetOs::Macos, &env, home, &exists);
    let mac_ids: Vec<&str> = mac.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(mac_ids, vec!["cursor", "vscode", "zed", "finder"]);
}

#[test]
fn builds_argv_without_shell_for_editors_and_locations() {
    let mut env = Environment::default();
    env.set("PATH", "/usr/bin");
    let home = Path::new("/home/tester");
    let exists = |p: &str| {
        matches!(
            p,
            "/usr/bin/code"
                | "/usr/bin/zed"
                | "/usr/bin/kiro"
                | "/usr/bin/idea"
                | "/usr/bin/studio"
        )
    };

    let tricky_path = "/tmp/my project; rm -rf /";
    let vscode = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "vscode".to_owned(),
            workspace_path: tricky_path.to_owned(),
            file_path: Some("/tmp/a.rs".to_owned()),
            line: Some(12),
            column: Some(4),
        },
        TargetOs::Linux,
        &env,
        home,
        &exists,
    )
    .expect("vscode launch");
    assert_eq!(vscode.command, "/usr/bin/code");
    assert_eq!(vscode.args, vec![tricky_path, "--goto", "/tmp/a.rs:12:4"]);

    let zed = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "zed".to_owned(),
            workspace_path: "/ws".to_owned(),
            file_path: Some("/ws/main.rs".to_owned()),
            line: Some(3),
            column: None,
        },
        TargetOs::Linux,
        &env,
        home,
        &exists,
    )
    .expect("zed launch");
    assert_eq!(zed.args, vec!["/ws", "/ws/main.rs:3"]);

    let kiro = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "kiro".to_owned(),
            workspace_path: "/ws".to_owned(),
            file_path: Some("/ws/lib.rs".to_owned()),
            line: Some(5),
            column: Some(2),
        },
        TargetOs::Linux,
        &env,
        home,
        &exists,
    )
    .expect("kiro launch");
    assert_eq!(kiro.args, vec!["ide", "/ws", "--goto", "/ws/lib.rs:5:2"]);

    let idea = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "intellij-idea".to_owned(),
            workspace_path: "/ws".to_owned(),
            file_path: Some("/ws/Main.kt".to_owned()),
            line: Some(9),
            column: Some(1),
        },
        TargetOs::Linux,
        &env,
        home,
        &exists,
    )
    .expect("idea launch");
    assert_eq!(
        idea.args,
        vec!["--line", "9", "--column", "1", "/ws", "/ws/Main.kt"]
    );

    let studio = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "android-studio".to_owned(),
            workspace_path: "/ws".to_owned(),
            file_path: Some("/ws/App.kt".to_owned()),
            line: Some(7),
            column: None,
        },
        TargetOs::Linux,
        &env,
        home,
        &exists,
    )
    .expect("studio launch");
    assert_eq!(studio.args, vec!["/ws", "--line", "7", "/ws/App.kt"]);
}

#[test]
fn rejects_unsafe_windows_batch_arguments() {
    let mut env = Environment::default();
    env.set("PATH", "C:/bin");
    let home = Path::new("C:/Users/me");
    let exists = |p: &str| p == "C:/bin/code.cmd";

    let err = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "vscode".to_owned(),
            workspace_path: "C:/ws\" & calc".to_owned(),
            file_path: None,
            line: None,
            column: None,
        },
        TargetOs::Windows,
        &env,
        home,
        &exists,
    )
    .expect_err("should reject quotes");
    assert!(matches!(err, OpenerError::UnsafeArgument(_)));
}

#[test]
fn falls_back_to_open_a_for_macos_bundles() {
    let env = Environment::default();
    let home = Path::new("/Users/tester");
    let exists = |p: &str| p == "/Applications/Visual Studio Code.app";

    let spec = build_editor_launch(
        &OpenEditorRequest {
            editor_id: "vscode".to_owned(),
            workspace_path: "/ws".to_owned(),
            file_path: Some("/ws/index.ts".to_owned()),
            line: None,
            column: None,
        },
        TargetOs::Macos,
        &env,
        home,
        &exists,
    )
    .expect("mac fallback");
    assert_eq!(spec.command, "/usr/bin/open");
    assert_eq!(
        spec.args,
        vec!["-a", "Visual Studio Code", "/ws", "/ws/index.ts"]
    );
}

#[test]
fn reveal_default_and_bundle_detection_match_platform() {
    assert!(is_launchable_bundle(
        "/Applications/Demo.app/",
        TargetOs::Macos
    ));
    assert!(!is_launchable_bundle(
        "/Applications/Demo.app",
        TargetOs::Linux
    ));

    assert_eq!(
        build_reveal_spec("/a/b/c.txt", TargetOs::Macos).args,
        vec!["-R", "/a/b/c.txt"]
    );
    assert_eq!(
        build_reveal_spec("C:\\a\\b.txt", TargetOs::Windows).args,
        vec!["/select,C:\\a\\b.txt"]
    );
    assert_eq!(
        build_reveal_spec("/a/b/c.txt", TargetOs::Linux).args,
        vec!["/a/b"]
    );
    assert_eq!(
        build_open_default_spec("/a/b", TargetOs::Linux).command,
        "xdg-open"
    );
}

#[test]
fn check_directory_requires_existing_absolute_directory() {
    let temp = std::env::temp_dir().join(format!("ait-opener-check-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&temp);
    std::fs::create_dir_all(&temp).expect("mkdir");
    let file = temp.join("plain.txt");
    std::fs::write(&file, "hi").expect("write");

    assert!(check_directory(&temp.to_string_lossy()));
    assert!(!check_directory(&file.to_string_lossy()));
    assert!(!check_directory("relative/path"));
    assert!(!check_directory(""));
    assert!(!check_directory("/nonexistent/ait-opener-missing"));

    let _ = std::fs::remove_dir_all(&temp);
}
