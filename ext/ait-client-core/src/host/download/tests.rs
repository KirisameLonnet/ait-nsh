use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use super::*;
use crate::bridge::Secret;
use crate::host::route::Route;

#[test]
fn sanitizes_filenames_and_builds_url() {
    assert_eq!(sanitize_file_name("a/b:c*d?.md"), "a_b_c_d_.md");
    assert_eq!(sanitize_file_name("  "), "export");
    let route = Route::DirectTcp {
        host: "127.0.0.1".to_owned(),
        port: 7316,
        tls: false,
    };
    let secret = Secret::new("tok");
    let target = artifact_target(&route, Some(&secret), "abc+1=2", "chat.md", 42.0)
        .expect("direct tcp target");
    assert_eq!(
        target.url,
        "http://127.0.0.1:7316/api/files/download?token=abc%2B1%3D2"
    );
    assert_eq!(target.auth_header.as_deref(), Some("Bearer tok"));
    assert_eq!(target.expected_size, 42);
}

#[test]
fn downloads_artifact_and_respects_cancel() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let payload = b"# Exported chat\n\nhello\n".to_vec();
    let body = payload.clone();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let mut req = [0u8; 1024];
        let _ = stream.read(&mut req);
        let header = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        stream.write_all(header.as_bytes()).expect("write header");
        stream.write_all(&body).expect("write body");
    });

    let dir = std::env::temp_dir().join(format!("ait-dl-test-{}", uuid::Uuid::new_v4()));
    let target = ArtifactTarget {
        url: format!("http://{addr}/api/files/download?token=t1"),
        auth_header: Some("Bearer tok".to_owned()),
        file_name: "chat.md".to_owned(),
        expected_size: payload.len() as u64,
    };
    let cancelled = Arc::new(AtomicBool::new(false));
    let mut progress_seen = None;
    let saved = download_to_dir(&target, &dir, &cancelled, |p| {
        progress_seen = Some(p.done);
    })
    .expect("downloaded");
    assert_eq!(std::fs::read(&saved.path).expect("read"), payload);
    assert_eq!(progress_seen, Some(byte_count(payload.len() as u64)));

    let pre_cancelled = Arc::new(AtomicBool::new(true));
    let err = download_to_dir(&target, &dir, &pre_cancelled, |_| {}).expect_err("cancelled");
    assert_eq!(err.code, "core_cancelled");

    server.join().expect("server");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn reads_the_localized_download_folder() {
    let home = std::path::Path::new("/home/me");
    let text = "# comment\nXDG_DESKTOP_DIR=\"$HOME/桌面\"\nXDG_DOWNLOAD_DIR=\"$HOME/下载\"\n";
    assert_eq!(download_entry(text, home), Some(home.join("下载")));
    assert_eq!(
        download_entry("XDG_DOWNLOAD_DIR=\"/data/dl\"", home),
        Some("/data/dl".into())
    );
    assert_eq!(download_entry("XDG_DOWNLOAD_DIR=\"dl\"", home), None);
    assert_eq!(download_entry("", home), None);
}
