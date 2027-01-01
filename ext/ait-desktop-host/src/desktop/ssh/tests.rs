use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ait_client_core::bridge::{ConnectTarget, Connector};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use uuid::Uuid;

use super::{SshConnector, arguments};
use crate::desktop::environment::{Environment, UserEnvironment};

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-ssh-{tag}-{}",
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
fn builds_ssh_arguments_and_rejects_option_injection() {
    let args = arguments(&ConnectTarget::Ssh {
        target: "alice@example.com".to_owned(),
        ssh_port: Some(2222),
        daemon_port: 7316,
    })
    .expect("valid ssh args");
    assert_eq!(
        args,
        vec![
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "ExitOnForwardFailure=yes",
            "-p",
            "2222",
            "-W",
            "127.0.0.1:7316",
            "alice@example.com",
        ]
    );

    for bad in [
        ConnectTarget::Ssh {
            target: "-oProxyCommand=evil".to_owned(),
            ssh_port: None,
            daemon_port: 7316,
        },
        ConnectTarget::Ssh {
            target: "alice example.com".to_owned(),
            ssh_port: None,
            daemon_port: 7316,
        },
        ConnectTarget::Ssh {
            target: "   ".to_owned(),
            ssh_port: None,
            daemon_port: 7316,
        },
        ConnectTarget::Ssh {
            target: "alice@example.com".to_owned(),
            ssh_port: Some(0),
            daemon_port: 7316,
        },
        ConnectTarget::Ssh {
            target: "alice@example.com".to_owned(),
            ssh_port: None,
            daemon_port: 0,
        },
    ] {
        let err = arguments(&bad).expect_err("invalid ssh target rejected");
        assert_eq!(err.code, "core_invalid_input");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn bridges_bidirectional_bytes_over_ephemeral_loopback_and_cleans_up() {
    use std::os::unix::fs::PermissionsExt;

    let temp = TempDir::new("bridge");
    let args_file = temp.0.join("captured-args.txt");
    let pid_file = temp.0.join("ssh-child.pid");
    let fake_ssh = temp.0.join("ssh");
    let fake_shell = temp.0.join("fake-sh");

    // Fast deterministic shell for UserEnvironment::resolve.
    fs::write(&fake_shell, "#!/bin/sh\nshift 2\nexec /bin/sh -c \"$1\"\n")
        .expect("write fake shell");
    fs::set_permissions(&fake_shell, fs::Permissions::from_mode(0o755)).expect("chmod shell");

    // Fake ssh records its PID & arguments, echoes stdin to stdout, and writes stderr on exit.
    fs::write(
        &fake_ssh,
        format!(
            "#!/bin/sh\n\
             echo \"$$\" > \"{}\"\n\
             printf '%s\\n' \"$@\" > \"{}\"\n\
             echo 'fake-ssh-stderr-note' >&2\n\
             exec /bin/cat\n",
            pid_file.display(),
            args_file.display(),
        ),
    )
    .expect("write fake ssh");
    fs::set_permissions(&fake_ssh, fs::Permissions::from_mode(0o755)).expect("chmod fake ssh");

    let mut env = Environment::default();
    env.set("PATH", format!("{}:/usr/bin:/bin", temp.0.display()));
    env.set("SHELL", fake_shell.as_os_str());
    let connector = SshConnector::new(Arc::new(UserEnvironment::new(env)));

    let endpoint = connector
        .open(
            ConnectTarget::Ssh {
                target: "dev@remote-box".to_owned(),
                ssh_port: Some(2200),
                daemon_port: 7316,
            },
            Duration::from_secs(5),
        )
        .await
        .expect("open ssh bridge");

    assert!(endpoint.addr.ip().is_loopback());
    assert_ne!(endpoint.addr.port(), 0);

    let mut client = TcpStream::connect(endpoint.addr)
        .await
        .expect("connect loopback bridge");
    client.write_all(b"ping-over-ssh").await.expect("write");
    let mut reply = [0u8; 13];
    client.read_exact(&mut reply).await.expect("read echo");
    assert_eq!(&reply, b"ping-over-ssh");

    // Verify exact arguments passed to ssh.
    let recorded = fs::read_to_string(&args_file).expect("read captured args");
    let lines: Vec<&str> = recorded.lines().collect();
    assert!(lines.contains(&"-W"));
    assert!(lines.contains(&"127.0.0.1:7316"));
    assert!(lines.contains(&"dev@remote-box"));
    assert!(lines.contains(&"2200"));

    // Closing the TCP client ends the fake ssh child and delivers stderr through `failure`.
    drop(client);
    let reason = endpoint.failure.await;
    assert!(reason.contains("fake-ssh-stderr-note"), "got: {reason}");

    let child_pid: u32 = fs::read_to_string(&pid_file)
        .expect("read pid")
        .trim()
        .parse()
        .expect("parse pid");
    crate::desktop::process::gone(child_pid, Duration::from_millis(10)).await;
    assert!(!crate::desktop::process::is_alive(child_pid).await);
}

#[cfg(unix)]
#[tokio::test]
async fn dropping_endpoint_guard_terminates_active_ssh_process() {
    use std::os::unix::fs::PermissionsExt;

    let temp = TempDir::new("drop-guard");
    let pid_file = temp.0.join("ssh-drop.pid");
    let fake_ssh = temp.0.join("ssh");
    let fake_shell = temp.0.join("fake-sh");

    fs::write(&fake_shell, "#!/bin/sh\nshift 2\nexec /bin/sh -c \"$1\"\n")
        .expect("write fake shell");
    fs::set_permissions(&fake_shell, fs::Permissions::from_mode(0o755)).expect("chmod shell");

    fs::write(
        &fake_ssh,
        format!(
            "#!/bin/sh\n\
             echo \"$$\" > \"{}\"\n\
             printf 'ready'\n\
             exec /bin/cat\n",
            pid_file.display(),
        ),
    )
    .expect("write fake ssh");
    fs::set_permissions(&fake_ssh, fs::Permissions::from_mode(0o755)).expect("chmod fake ssh");

    let mut env = Environment::default();
    env.set("PATH", format!("{}:/usr/bin:/bin", temp.0.display()));
    env.set("SHELL", fake_shell.as_os_str());
    let connector = SshConnector::new(Arc::new(UserEnvironment::new(env)));

    let endpoint = connector
        .open(
            ConnectTarget::Ssh {
                target: "dev@drop-box".to_owned(),
                ssh_port: None,
                daemon_port: 7316,
            },
            Duration::from_secs(5),
        )
        .await
        .expect("open ssh bridge");

    let mut client = TcpStream::connect(endpoint.addr).await.expect("connect");
    let mut ready = [0u8; 5];
    client.read_exact(&mut ready).await.expect("read ready");
    assert_eq!(&ready, b"ready");

    let child_pid: u32 = fs::read_to_string(&pid_file)
        .expect("read pid")
        .trim()
        .parse()
        .expect("parse pid");

    // Dropping the endpoint guard aborts the bridge task and kills ssh (`kill_on_drop`).
    drop(endpoint.guard);
    tokio::time::timeout(
        Duration::from_secs(5),
        crate::desktop::process::gone(child_pid, Duration::from_millis(10)),
    )
    .await
    .expect("ssh child reaped after guard drop");
    drop(client);
}
