use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use super::*;
use crate::bridge::{Connector, LocalEndpoint, register_connector};

const STDERR: &str = "user@box: Permission denied (publickey).";

/// Accepts the one connection and closes it, as `ssh` does when it cannot log in.
struct Refusing;

impl Connector for Refusing {
    fn open(
        &self,
        _target: ConnectTarget,
        _timeout: Duration,
    ) -> LocalFuture<'_, Result<LocalEndpoint, CoreError>> {
        Box::pin(async {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|error| CoreError::offline(error.to_string()))?;
            let addr = listener
                .local_addr()
                .map_err(|error| CoreError::offline(error.to_string()))?;
            // Answers 403 to a `Host` that is not the daemon's own, then closes.
            let server = tokio::spawn(async move {
                let Ok((mut stream, _)) = listener.accept().await else {
                    return;
                };
                let mut request = [0; 1024];
                let Ok(read) = stream.read(&mut request).await else {
                    return;
                };
                let request = String::from_utf8_lossy(&request[..read]).to_ascii_lowercase();
                if !request.contains("host: 127.0.0.1:7316\r\n") {
                    // The test sees whether this arrived.
                    let _ = stream.write_all(b"HTTP/1.1 403 Forbidden\r\n\r\n").await;
                }
            });
            Ok(LocalEndpoint {
                addr,
                failure: Box::pin(async { STDERR.to_owned() }),
                guard: Box::new(server),
            })
        })
    }
}

#[tokio::test]
async fn a_refused_ssh_connection_says_what_ssh_said() {
    register_connector(HostTransport::RemoteSsh, Rc::new(Refusing));
    let dialed = dial_ssh(
        "user@box".to_owned(),
        None,
        7316,
        Secret::new(&"t".repeat(32)),
        &[],
    )
    .await;
    let Err(error) = dialed else {
        panic!("a closed connection must not open a socket");
    };
    assert_eq!(error.message, format!("Remote SSH failed: {STDERR}"));
}
