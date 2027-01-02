use std::time::Duration;

use serde_json::json;

use ait_wire::frames::file::FileEncoding;

use super::{ConnectMode, DaemonConnection};
use crate::testkit::harness::local;
use crate::testkit::{FakeDaemon, FakeDaemonConfig, ScriptedAction, ScriptedFileDownload};

const AUTO: ConnectMode = ConnectMode::Auto {
    prefer_split: false,
};

async fn connect(daemon: &FakeDaemon) -> DaemonConnection {
    let conn = DaemonConnection::connect(daemon.dialer().as_ref(), "client-1", AUTO)
        .await
        .expect("connected");
    tokio::task::spawn_local(conn.drive());
    conn
}

#[tokio::test(start_paused = true)]
async fn a_daemon_that_wants_channels_gets_five() {
    local(async {
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            require_split_mode: true,
            ..FakeDaemonConfig::default()
        });
        let conn = connect(&daemon).await;
        assert_eq!(daemon.handshake_count(), 5);
        assert!(conn.should_remember_split());
        assert!(conn.ping(Duration::from_secs(1)).await.is_ok());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_timeout_or_a_drop_leaves_the_outcome_unknown_and_sends_once() {
    local(async {
        let daemon = FakeDaemon::new(FakeDaemonConfig::default());
        let conn = connect(&daemon).await;
        daemon.push_action("agent.list.request", ScriptedAction::Hang);
        let error = conn
            .request(
                "agent.list.request",
                json!({}),
                Some(Duration::from_secs(5)),
            )
            .await
            .expect_err("no answer");
        assert_eq!(error.code, "core_timeout");
        daemon.push_action("agent.list.request", ScriptedAction::DropConnection);
        let error = conn
            .request("agent.list.request", json!({}), None)
            .await
            .expect_err("dropped");
        assert_eq!(error.code, "core_connection_lost");
        assert!(conn.is_closed());
        assert_eq!(daemon.request_count("agent.list.request"), 2);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn read_file_enforces_max_bytes_for_binary_and_inline_payloads() {
    local(async {
        let daemon = FakeDaemon::new(FakeDaemonConfig::default());
        let conn = connect(&daemon).await;

        daemon.push_action(
            "fs.explorer.request",
            ScriptedAction::StreamFile(ScriptedFileDownload {
                mime: "image/png".to_owned(),
                encoding: FileEncoding::Binary,
                revision: Some("rev-1".to_owned()),
                modified_at: "2026-01-01T00:00:00Z".to_owned(),
                file_name: Some("small.png".to_owned()),
                bytes: vec![1, 2, 3, 4],
            }),
        );
        let ok = conn
            .read_file(json!({
                "cwd": "/host",
                "path": "small.png",
                "mode": "file",
                "acceptBinary": true,
                "maxBytes": 8
            }))
            .await
            .expect("within limit");
        assert_eq!(ok.mime, "image/png");
        assert_eq!(ok.bytes, vec![1, 2, 3, 4]);

        daemon.push_action(
            "fs.explorer.request",
            ScriptedAction::StreamFile(ScriptedFileDownload {
                mime: "image/png".to_owned(),
                encoding: FileEncoding::Binary,
                revision: None,
                modified_at: "2026-01-01T00:00:00Z".to_owned(),
                file_name: Some("huge.png".to_owned()),
                bytes: vec![7; 32],
            }),
        );
        let err = conn
            .read_file(json!({
                "cwd": "/host",
                "path": "huge.png",
                "mode": "file",
                "acceptBinary": true,
                "maxBytes": 8
            }))
            .await
            .expect_err("binary over limit");
        assert_eq!(err.code, "file_too_large");

        daemon.push_action(
            "fs.explorer.request",
            ScriptedAction::Respond(json!({
                "file": {
                    "content": "YWJjZGVmZ2hpamts",
                    "encoding": "binary",
                    "mime": "image/png",
                    "size": 12,
                    "modifiedAt": "2026-01-01T00:00:00Z"
                },
                "error": null
            })),
        );
        let inline_err = conn
            .read_file(json!({
                "cwd": "/host",
                "path": "inline.png",
                "mode": "file",
                "acceptBinary": true,
                "maxBytes": 4
            }))
            .await
            .expect_err("inline over limit");
        assert_eq!(inline_err.code, "file_too_large");
    })
    .await;
}
