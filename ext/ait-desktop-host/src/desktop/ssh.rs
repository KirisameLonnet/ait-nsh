//! Reaches a remote daemon through the system's `ssh`, one process for each connection.
//!
//! `ssh -W` carries one connection over its stdin and stdout. The core dials a loopback port that
//! takes that one connection and is closed right after, so there is no forwarding to keep alive.

use std::any::Any;
use std::io;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::Arc;
use std::time::Duration;

use ait_client_core::CoreError;
use ait_client_core::bridge::{ConnectTarget, Connector, LocalEndpoint, LocalFuture};
use tokio::io::copy;
use tokio::net::{TcpListener, TcpStream};
use tokio::process::{Child, Command};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use super::environment::{Environment, UserEnvironment};
use super::process::{self, StderrTail};

const STDERR_BYTES: usize = 8192;
/// How long `ssh` may take to end once it carries nothing more.
const EXIT_PATIENCE: Duration = Duration::from_secs(2);
/// A shared master connection that `ssh` left behind may hold its stderr open.
const STDERR_PATIENCE: Duration = Duration::from_millis(250);

/// Opens ways to hosts with the user's own SSH configuration, keys and agent.
#[derive(Debug)]
pub struct SshConnector {
    environment: Arc<UserEnvironment>,
}

impl SshConnector {
    /// Runs `ssh` in the user's environment, where its agent's socket is named.
    pub fn new(environment: Arc<UserEnvironment>) -> Self {
        Self { environment }
    }
}

impl Connector for SshConnector {
    fn open(
        &self,
        target: ConnectTarget,
        timeout: Duration,
    ) -> LocalFuture<'_, Result<LocalEndpoint, CoreError>> {
        Box::pin(async move {
            let arguments = arguments(&target)?;
            let environment = self.environment.resolve().await;
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
                .await
                .map_err(|error| unavailable(&error))?;
            let addr = listener.local_addr().map_err(|error| unavailable(&error))?;
            let (failed, failure) = oneshot::channel();
            let command = command(environment, &arguments);
            let bridge = tokio::spawn(serve(listener, command, timeout, failed));
            Ok(LocalEndpoint {
                addr,
                failure: Box::pin(async move {
                    failure
                        .await
                        .unwrap_or_else(|_| "the SSH connection was closed".to_owned())
                }),
                guard: Box::new(Bridge(bridge)) as Box<dyn Any>,
            })
        })
    }
}

fn unavailable(error: &io::Error) -> CoreError {
    CoreError {
        code: "core_offline".to_owned(),
        message: format!("no local port for the SSH connection: {error}"),
        retryable: true,
    }
}

/// The arguments of `ssh`. A target that `ssh` could read as an option is refused.
fn arguments(target: &ConnectTarget) -> Result<Vec<String>, CoreError> {
    let ConnectTarget::Ssh {
        target,
        ssh_port,
        daemon_port,
    } = target;
    let invalid = |message: &str| CoreError {
        code: "core_invalid_input".to_owned(),
        message: message.to_owned(),
        retryable: false,
    };
    let host = target.trim();
    if host.is_empty() || host.starts_with('-') || host.contains(char::is_whitespace) {
        return Err(invalid("the SSH host is not valid"));
    }
    if *ssh_port == Some(0) || *daemon_port == 0 {
        return Err(invalid("a port must be between 1 and 65535"));
    }
    let mut arguments: Vec<String> = [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ExitOnForwardFailure=yes",
    ]
    .map(str::to_owned)
    .into();
    if let Some(port) = ssh_port {
        arguments.extend(["-p".to_owned(), port.to_string()]);
    }
    arguments.extend([
        "-W".to_owned(),
        format!("127.0.0.1:{daemon_port}"),
        host.to_owned(),
    ]);
    Ok(arguments)
}

fn command(environment: &Environment, arguments: &[String]) -> Command {
    let program =
        process::find_in_path("ssh", environment.path()).unwrap_or_else(|| PathBuf::from("ssh"));
    // The helper is killed when dropped, which is how the bridge's end reaches it.
    let mut command = process::helper(program);
    command
        .args(arguments)
        .env_clear()
        .envs(environment.iter())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// Ends the bridge, and `ssh` with it, when the core lets go of the endpoint.
#[derive(Debug)]
struct Bridge(JoinHandle<()>);

impl Drop for Bridge {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Waits for the one connection and carries it. The failure is told before the connection
/// closes, so whoever sees it close can learn why.
async fn serve(
    listener: TcpListener,
    command: Command,
    timeout: Duration,
    failed: oneshot::Sender<String>,
) {
    let accepted = tokio::time::timeout(timeout, listener.accept()).await;
    drop(listener);
    let (message, connection) = match accepted {
        Ok(Ok((mut connection, _))) => (carry(command, &mut connection).await, Some(connection)),
        Ok(Err(error)) => (error.to_string(), None),
        Err(_) => ("nothing used the SSH connection in time".to_owned(), None),
    };
    // Nobody listens any more when the core gave the endpoint up.
    let _ = failed.send(message);
    drop(connection);
}

/// Connects the socket with `ssh` until either side ends; tells how it ended.
async fn carry(mut command: Command, connection: &mut TcpStream) -> String {
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return format!("ssh did not start: {error}"),
    };
    let (Some(mut stdin), Some(mut stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        return "ssh has no pipes".to_owned();
    };
    let stderr = StderrTail::collect(stderr, STDERR_BYTES);
    // Small messages must not wait for one another.
    let _ = connection.set_nodelay(true);
    let (mut from_core, mut to_core) = connection.split();
    let core_left = {
        let upload = async {
            if copy(&mut from_core, &mut stdin).await.is_err() {
                // `ssh` closed its stdin or the core its socket; the other direction tells which.
                std::future::pending::<()>().await;
            }
        };
        tokio::select! {
            () = upload => true,
            _ = copy(&mut stdout, &mut to_core) => false,
        }
    };
    if core_left {
        // A WebSocket never closes one direction only: nothing more is wanted.
        let _ = child.start_kill();
    }
    let status = finish(&mut child).await;
    describe(&stderr.finish(STDERR_PATIENCE).await, status)
}

/// Reaps `ssh`, ending it when it stays.
async fn finish(child: &mut Child) -> io::Result<ExitStatus> {
    if let Ok(status) = tokio::time::timeout(EXIT_PATIENCE, child.wait()).await {
        return status;
    }
    child.kill().await?;
    child.wait().await
}

/// What `ssh` itself said, else how it ended.
fn describe(stderr: &str, status: io::Result<ExitStatus>) -> String {
    if !stderr.is_empty() {
        return stderr.to_owned();
    }
    match status {
        Ok(status) => format!("ssh ended with {}", process::describe(status)),
        Err(error) => format!("ssh cannot be waited for: {error}"),
    }
}

#[cfg(test)]
mod tests;
