//! The supervisor against the real `aitd`, in a temporary directory and on a free port only.

use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use uuid::Uuid;

use super::super::{DaemonManager, ManagerConfig};
use crate::desktop::environment::{BINARY_VARIABLE, Environment, UserEnvironment};
use crate::desktop::listen;
use crate::desktop::paths::DataDir;
use crate::desktop::probe::Endpoint;
use crate::desktop::process;
use crate::desktop::record::Token;
use crate::desktop::settings::SettingsStore;
use crate::{DaemonFailureCode, DaemonPhase, DaemonSettings, DaemonStatus, StopConfirmation};

/// A directory of its own for the daemon and its home; the daemon in it is killed on drop.
struct Sandbox {
    root: PathBuf,
    pids: Vec<u32>,
}

impl Sandbox {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("ait-real-aitd-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(root.join("home")).expect("create sandbox");
        Self {
            root,
            pids: Vec::new(),
        }
    }

    fn data(&self) -> DataDir {
        DataDir::new(self.root.join("data"))
    }

    /// Nothing of this process's environment reaches the daemon: no token, no user's home.
    fn manager(&self, listen: &str) -> Arc<DaemonManager> {
        let binary = std::env::var_os(BINARY_VARIABLE).expect("AITD_BIN names the daemon");
        let mut environment = Environment::default();
        environment.set("HOME", self.root.join("home"));
        environment.set("PATH", "/usr/bin:/bin");
        environment.set("SHELL", "/bin/sh");
        environment.set(BINARY_VARIABLE, binary);
        let settings = SettingsStore::load(Some(self.root.join("settings.json")));
        settings
            .set(DaemonSettings {
                listen: listen.to_owned(),
                keep_running_after_quit: false,
                ..DaemonSettings::default()
            })
            .expect("seed settings");
        DaemonManager::new(
            self.data(),
            Arc::new(UserEnvironment::new(environment)),
            settings,
            Vec::new(),
            ManagerConfig::default(),
        )
    }

    fn started(&mut self, status: &DaemonStatus) -> u32 {
        let pid = status.pid.expect("a running daemon has a PID");
        self.pids.push(pid);
        pid
    }

    fn endpoint(&self, status: &DaemonStatus) -> Endpoint {
        let address = status.listen.as_deref().and_then(listen::parse);
        let address = address.expect("a running daemon listens");
        assert!(address.ip().is_loopback());
        assert_ne!(address.port(), listen::STANDALONE.port());
        Endpoint {
            address,
            token: Token::read(&self.data()).expect("the daemon saved its token"),
        }
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        for pid in self.pids.drain(..) {
            let pid = i32::try_from(pid)
                .ok()
                .and_then(rustix::process::Pid::from_raw);
            // A PID this test started and that may already be gone.
            if let Some(pid) = pid
                && fs::read_to_string(format!("/proc/{}/cmdline", pid.as_raw_nonzero()))
                    .is_ok_and(|line| line.contains(&*self.root.to_string_lossy()))
            {
                let _ = rustix::process::kill_process(pid, rustix::process::Signal::KILL);
            }
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[tokio::test]
#[ignore = "runs the real aitd named by AITD_BIN"]
async fn supervises_the_real_daemon() {
    let mut sandbox = Sandbox::new();
    let manager = sandbox.manager(listen::DEFAULT);
    let mut updates = manager.subscribe();

    // Managed start and handshake.
    let running = manager.start().await.expect("start the real daemon");
    let first = sandbox.started(&running);
    assert_eq!(running.phase, DaemonPhase::Running);
    assert!(!running.reattached);
    let endpoint = sandbox.endpoint(&running);
    let (identity, pid) = endpoint
        .identify(ManagerConfig::default().startup_timeout)
        .await
        .expect("identify");
    assert_eq!(pid, first);
    assert_eq!(Some(&identity.server_id), running.server_id.as_ref());
    assert_eq!(identity.version, running.version);
    assert!(
        endpoint
            .is_idle(Duration::from_secs(10))
            .await
            .expect("an idle answer")
    );

    // Stop, after which the process is gone.
    let stopped = manager
        .stop(StopConfirmation {
            pid: first,
            started_at_ms: running.started_at_ms.expect("start time"),
        })
        .await
        .expect("stop");
    assert_eq!(stopped.phase, DaemonPhase::Stopped);
    assert!(!process::is_alive(first).await);
    assert!(!sandbox.data().is_held());

    // An unexpected exit is reported, and a new daemon can be started.
    let crashing = manager.start().await.expect("start again");
    let second = sandbox.started(&crashing);
    updates.mark_unchanged();
    process::kill(second).await;
    let failed = updates
        .wait_for(|update| update.status.phase == DaemonPhase::Failed)
        .await
        .expect("status channel")
        .status
        .clone();
    assert_eq!(
        failed.failure.map(|failure| failure.code),
        Some(DaemonFailureCode::Exited)
    );
    let recovered = manager.start().await.expect("recover");
    let third = sandbox.started(&recovered);
    assert_ne!(third, second);
    assert_eq!(recovered.server_id, running.server_id);
    manager.prepare_quit().await;
    assert!(!process::is_alive(third).await);
}

#[tokio::test]
#[ignore = "runs the real aitd named by AITD_BIN"]
async fn reports_an_occupied_port_of_the_real_daemon() {
    let sandbox = Sandbox::new();
    let occupant = TcpListener::bind("127.0.0.1:0").expect("occupy a port");
    let address = occupant.local_addr().expect("its address");
    let manager = sandbox.manager(&address.to_string());

    let error = manager.start().await.expect_err("the port is taken");
    assert_eq!(error.code, "address_in_use", "{}", error.message);
    let status = manager.status();
    assert_eq!(status.phase, DaemonPhase::Failed);
    let failure = status.failure.expect("a failure");
    assert_eq!(failure.code, DaemonFailureCode::AddressInUse);
    assert!(manager.active_daemon().is_none());
    manager.prepare_quit().await;
}
