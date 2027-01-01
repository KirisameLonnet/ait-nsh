//! The core against a real `aitd`. Run it with
//! `AITD_BIN=<path> cargo test -p ait-client-core --features testkit -- --ignored`.
//!
//! The daemon gets a data directory and a port of its own.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use ait_client_core::testkit::TestCore;
use ait_client_core::{HostInput, HostStatus};
use serde_json::json;
use tokio::task::LocalSet;

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        // It may have ended by itself.
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        // Left behind in the temporary directory at worst.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn start(binary: &Path, data: &Path, port: u16) -> Daemon {
    let child = Command::new(binary)
        // Nothing of the caller's daemon or accounts: its token, address and home stay out.
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("HOME", data)
        // A remote speech provider: the offline models are not downloaded.
        .env("AIT_SPEECH_PROVIDER", "openai")
        .arg("--data-dir")
        .arg(data)
        .args(["--listen", &format!("127.0.0.1:{port}"), "run"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("aitd starts");
    Daemon(child)
}

/// The daemon is another process: there is no event to wait for but what the core shows.
async fn until(what: &str, mut done: impl FnMut() -> bool) {
    let ended = tokio::time::timeout(Duration::from_secs(60), async {
        let mut tick = tokio::time::interval(Duration::from_millis(100));
        while !done() {
            tick.tick().await;
        }
    })
    .await;
    assert!(ended.is_ok(), "never happened: {what}");
}

#[tokio::test]
#[ignore = "needs AITD_BIN"]
async fn a_real_daemon_is_followed_over_a_restart() {
    let binary = PathBuf::from(std::env::var("AITD_BIN").expect("AITD_BIN names aitd"));
    let scratch = Scratch(std::env::temp_dir().join(format!("ait-core-{}", uuid::Uuid::new_v4())));
    let data = scratch.0.join("data");
    let project = scratch.0.join("sample-project");
    std::fs::create_dir_all(&data).expect("data directory");
    std::fs::create_dir_all(&project).expect("project directory");
    let port = TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .expect("a free port")
        .port();

    LocalSet::new()
        .run_until(async {
            let daemon = start(&binary, &data, port);
            let token_file = data.join("local-api.token");
            until("the daemon listens", || {
                std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() && token_file.exists()
            })
            .await;
            let token = std::fs::read_to_string(&token_file).expect("a token");

            let core = TestCore::start().await;
            let host = core
                .add_host(HostInput::DirectTcp {
                    host: "127.0.0.1".to_owned(),
                    port,
                    tls: false,
                    token: Some(token.trim().to_owned()),
                })
                .await
                .expect("added");
            let id = host.server_id.clone();
            let status = || core.hosts().first().map(|host| host.status);
            until("online", || status() == Some(HostStatus::Online)).await;
            let view = core.hosts().remove(0);
            assert!(view.features.iter().any(|name| name == "directorySync"));

            core.request(&id, "project.add.request", json!({ "cwd": project }))
                .await
                .expect("the project is added");
            let path = project.to_str().expect("UTF-8").to_owned();
            let shown = || {
                core.tree()
                    .projects
                    .iter()
                    .any(|row| row.root_path == path && row.name == "sample-project")
            };
            until("the project shows", shown).await;
            let first_instance = view.instance_id;

            drop(daemon);
            until("offline", || status() != Some(HostStatus::Online)).await;
            assert!(shown(), "the tree stays while offline");
            let _daemon = start(&binary, &data, port);
            until("online again", || {
                status() == Some(HostStatus::Online)
                    && core.hosts()[0].instance_id != first_instance
            })
            .await;

            // A change after the restart reaches the tree: the subscriptions are back.
            let second = scratch.0.join("second-project");
            std::fs::create_dir_all(&second).expect("second directory");
            core.request(&id, "project.add.request", json!({ "cwd": second }))
                .await
                .expect("the second project is added");
            until("both projects show", || core.tree().projects.len() == 2).await;
            core.shutdown();
        })
        .await;
}

/// No agent is created: every request names one that does not exist, and the daemon must get
/// far enough to say so. It looks the agent up before it reads the other parameters, so this
/// shows the methods, the envelope and the agent's id are accepted, not every field; those are
/// held to the protocol by the fake daemon tests.
#[tokio::test]
#[ignore = "needs AITD_BIN"]
async fn a_real_daemon_reads_every_agent_request() {
    let binary = PathBuf::from(std::env::var("AITD_BIN").expect("AITD_BIN names aitd"));
    let scratch = Scratch(std::env::temp_dir().join(format!("ait-core-{}", uuid::Uuid::new_v4())));
    let data = scratch.0.join("data");
    std::fs::create_dir_all(&data).expect("data directory");
    let port = TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .expect("a free port")
        .port();

    LocalSet::new()
        .run_until(async {
            let _daemon = start(&binary, &data, port);
            let token_file = data.join("local-api.token");
            until("the daemon listens", || {
                std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() && token_file.exists()
            })
            .await;
            let token = std::fs::read_to_string(&token_file).expect("a token");
            let core = TestCore::start().await;
            let host = core
                .add_host(HostInput::DirectTcp {
                    host: "127.0.0.1".to_owned(),
                    port,
                    tls: false,
                    token: Some(token.trim().to_owned()),
                })
                .await
                .expect("added");
            let id = host.server_id;
            until("online", || {
                core.hosts().first().map(|host| host.status) == Some(HostStatus::Online)
            })
            .await;

            let missing = uuid::Uuid::new_v4().to_string();
            let probed = core.probe_agent(&id, &missing).await.expect("probed");
            let mut rejected = Vec::new();
            for (request, outcome) in &probed {
                let answer = outcome.as_ref().map_or_else(
                    |error| format!("{}: {}", error.code, error.message),
                    |()| "ok".to_owned(),
                );
                println!("{request} -> {answer}");
                if let Err(error) = outcome
                    && [
                        "invalid_message",
                        "invalid_params",
                        "invalid_request",
                        "core_",
                    ]
                    .iter()
                    .any(|code| error.code.starts_with(code))
                {
                    rejected.push(format!("{request}: {answer}"));
                }
            }
            assert_eq!(probed.len(), 19, "every request ran");
            assert!(rejected.is_empty(), "rejected: {rejected:#?}");
            core.shutdown();
        })
        .await;
}
