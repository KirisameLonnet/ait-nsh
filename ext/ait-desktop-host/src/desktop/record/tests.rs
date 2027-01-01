use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;

use uuid::Uuid;

use super::{Record, Token};
use crate::desktop::paths::DataDir;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-record-{tag}-{}",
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
fn token_validates_length_charset_and_redacts_debug() {
    let valid_text = "a".repeat(32);
    let token = Token::parse(&format!("{valid_text}\r\n")).expect("valid token");
    assert_eq!(token.expose(), valid_text);
    assert_eq!(format!("{token:?}"), "Token(..)");

    assert!(Token::parse(&"b".repeat(256)).is_some());
    assert!(Token::parse(&"c".repeat(31)).is_none());
    assert!(Token::parse(&"d".repeat(257)).is_none());
    assert!(Token::parse(&format!("{} space", "e".repeat(30))).is_none());
}

#[test]
fn reads_token_and_roundtrips_our_and_foreign_records() {
    let temp = TempDir::new("roundtrip");
    let data = DataDir::new(temp.0.clone());
    let raw_token = "T".repeat(48);
    fs::write(data.token(), format!("{raw_token}\n")).expect("write token");

    let token = Token::read(&data).expect("read token");
    assert_eq!(token.expose(), raw_token);

    let record = Record {
        pid: 4242,
        token: token.clone(),
        listen: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 7316),
        configured: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0),
        started_at_ms: 1_798_699_289_798,
        ours: true,
    };
    record.write(&data).expect("write record");
    assert_eq!(Record::read(&data), Some(record.clone()));
    assert!(Record::still_ours(&data, 4242));
    assert!(!Record::still_ours(&data, 9999));

    // A record written by Ait Desktop omits `app`, marking it foreign (`ours == false`).
    let foreign_json = format!(
        r#"{{"pid":4242,"token":"{raw_token}","listen":"127.0.0.1:7316","configuredListen":"127.0.0.1:0","startedAt":"2026-12-31T06:54:49.798Z"}}"#
    );
    fs::write(data.record(), foreign_json).expect("write foreign record");
    let parsed = Record::read(&data).expect("parse foreign record");
    assert!(!parsed.ours);
    assert!(!Record::still_ours(&data, 4242));

    // Zero PID or corrupt JSON is rejected.
    fs::write(data.record(), r#"{"pid":0}"#).expect("write bad record");
    assert_eq!(Record::read(&data), None);

    Record::remove(&data);
    assert!(!data.record().exists());
}
