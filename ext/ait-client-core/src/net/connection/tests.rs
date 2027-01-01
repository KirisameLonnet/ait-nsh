use std::time::Duration;

use serde_json::json;

use super::{ConnectMode, DaemonConnection};
use crate::testkit::harness::local;
use crate::testkit::{FakeDaemon, FakeDaemonConfig, ScriptedAction};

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
