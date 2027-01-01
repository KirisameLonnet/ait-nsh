//! A tunnel through the real `aitd`: its own data directory, home and port.

use std::io::{BufRead, BufReader};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::rc::Rc;

use ait_client_core::testkit::TestCore;
use ait_client_core::{HostInput, bridge};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::LocalSet;
use uuid::Uuid;

use super::super::{CAPABILITIES, REQUIRED, Tunnels};

/// The daemon and its directory, both gone on drop.
struct Daemon {
    child: Child,
    scratch: PathBuf,
}

impl Drop for Daemon {
    fn drop(&mut self) {
        // It may have ended by itself; the directory is left in the temporary one at worst.
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.scratch);
    }
}

fn start(port: u16) -> (Daemon, PathBuf) {
    let binary = std::env::var_os("AITD_BIN").expect("AITD_BIN names the daemon");
    let scratch = std::env::temp_dir().join(format!("ait-tunnel-{}", Uuid::new_v4().simple()));
    let data = scratch.join("data");
    std::fs::create_dir_all(&data).expect("data directory");
    let mut child = Command::new(binary)
        // Nothing of the caller's daemon or accounts: its token, address and home stay out.
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &scratch)
        .env("AIT_SPEECH_PROVIDER", "openai")
        .arg("--data-dir")
        .arg(&data)
        .args(["--listen", &format!("127.0.0.1:{port}"), "run"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("aitd starts");
    // Its own word that it listens; the rest is read so that it never blocks on a full pipe.
    let mut log = BufReader::new(child.stderr.take().expect("a piped log")).lines();
    assert!(
        log.by_ref()
            .map_while(Result::ok)
            .any(|line| line.contains("daemon ready")),
        "aitd ended before it was ready"
    );
    std::thread::spawn(move || log.map_while(Result::ok).for_each(drop));
    (Daemon { child, scratch }, data.join("local-api.token"))
}

/// Answers every connection with `body`.
async fn serve(listener: TcpListener, body: &'static str) {
    while let Ok((mut socket, _)) = listener.accept().await {
        let mut request = [0; 1024];
        let _ = socket.read(&mut request).await;
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = socket.write_all(response.as_bytes()).await;
        let _ = socket.shutdown().await;
    }
}

async fn get(port: u16) -> String {
    let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .expect("the forward listens");
    socket
        .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .await
        .expect("request sent");
    let mut response = Vec::new();
    // A refused target ends the connection, with or without a reset.
    let _ = socket.read_to_end(&mut response).await;
    String::from_utf8_lossy(&response).into_owned()
}

#[tokio::test]
#[ignore = "runs the real aitd named by AITD_BIN"]
async fn a_page_is_read_through_the_real_daemon() {
    let free = std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .expect("a free port")
        .port();
    assert_ne!(free, 7316);
    LocalSet::new()
        .run_until(async {
            let (_daemon, token_file) = start(free);
            let token = std::fs::read_to_string(&token_file).expect("a token");
            let core = TestCore::start().await;
            let host = core
                .add_host(HostInput::DirectTcp {
                    host: "127.0.0.1".to_owned(),
                    port: free,
                    tls: false,
                    token: Some(token.trim().to_owned()),
                })
                .await
                .expect("added");

            let tunnels = Tunnels::new(Rc::new(|server_id: &str| {
                bridge::open_link(server_id, &CAPABILITIES, &REQUIRED)
            }));
            let tasks = tunnels.tasks.clone();
            tasks.run_until(read_pages(&tunnels, &host.server_id)).await;
            core.shutdown();
        })
        .await;
}

async fn read_pages(tunnels: &Rc<Tunnels>, server_id: &str) {
    // A server on 127.0.0.1, and one on ::1 alone, which the daemon's `localhost` misses.
    let v4 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .expect("an HTTP server");
    let v6 = TcpListener::bind((Ipv6Addr::LOCALHOST, 0))
        .await
        .expect("an HTTP server on ::1");
    for (listener, body) in [(v4, "over ipv4"), (v6, "over ipv6")] {
        let port = listener.local_addr().expect("its port").port();
        tokio::task::spawn_local(serve(listener, body));
        let forward = tunnels
            .forward(server_id, "localhost", port)
            .await
            .expect("forwarded");
        assert_ne!(forward.local_port(), port);
        let response = get(forward.local_port()).await;
        assert!(response.ends_with(body), "{response:?}");
        assert_eq!(forward.view().error, None);
        forward.close();
    }

    // Nothing listens at the target: no bytes, the reason on the forward, no other server.
    let unused = std::net::TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .expect("a free port")
        .port();
    let forward = tunnels
        .forward(server_id, "localhost", unused)
        .await
        .expect("forwarded");
    assert_eq!(get(forward.local_port()).await, "");
    assert!(forward.view().error.is_some(), "{:?}", forward.view());
    forward.close();
}
