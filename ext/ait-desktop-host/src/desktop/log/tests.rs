use std::fs;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use uuid::Uuid;

use super::{Follower, Ready, last_ready, open, rotate, size, tail};

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-log-{tag}-{}",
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
fn rotates_only_when_exceeding_limit() {
    let temp = TempDir::new("rotate");
    let path = temp.0.join("daemon.log");
    fs::write(&path, "12345").expect("write small log");
    assert_eq!(size(&path), 5);

    rotate(&path, 5);
    assert!(path.exists());
    assert!(!temp.0.join("daemon.log.1").exists());

    rotate(&path, 4);
    assert!(!path.exists());
    assert_eq!(
        fs::read_to_string(temp.0.join("daemon.log.1")).expect("read rotated"),
        "12345"
    );
}

#[test]
fn tail_returns_whole_lines_and_empty_when_missing() {
    let temp = TempDir::new("tail");
    let path = temp.0.join("daemon.log");
    assert_eq!(tail(&path, 100).expect("missing log"), "");

    fs::write(&path, "first line\nsecond line\nthird line\n").expect("write log");
    assert_eq!(
        tail(&path, 1024).expect("full tail"),
        "first line\nsecond line\nthird line\n"
    );
    assert_eq!(tail(&path, 18).expect("bounded tail"), "third line\n");
}

#[test]
fn follower_tracks_incremental_writes_and_ring_buffer_bound() {
    let temp = TempDir::new("follow");
    let path = temp.0.join("daemon.log");
    fs::write(
        &path,
        "2026-12-31T00:00:00.000Z INFO daemon ready listen=127.0.0.1:1111 \n",
    )
    .expect("write old ready");

    // Follower starts at current EOF, ignoring earlier runs.
    let mut follower = Follower::new(path.clone());
    assert_eq!(follower.poll(), None);

    let mut file = open(&path).expect("open append");
    // Write a large burst (> 16 KiB) to exercise ring-buffer truncation.
    let padding = "x".repeat(20_000);
    writeln!(file, "{padding}").expect("write padding");
    file.flush().expect("flush padding");
    assert_eq!(follower.poll(), None);
    assert!(follower.text().len() <= 16 * 1024 + 16);

    // Partial ready line without trailing whitespace must not trigger early.
    write!(
        file,
        "2026-12-31T06:54:49.798Z INFO daemon ready listen=127.0.0.1:731"
    )
    .expect("partial");
    file.flush().expect("flush partial");
    assert_eq!(follower.poll(), None);

    // Complete the line with the final digit and newline.
    writeln!(file, "6").expect("complete ready");
    file.flush().expect("flush complete");
    let ready = follower.poll().expect("ready detected");
    assert_eq!(
        ready,
        Ready {
            listen: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 7316),
            at_ms: Some(1_798_700_089_798),
        }
    );

    assert_eq!(last_ready(&path), Some(ready));
}
