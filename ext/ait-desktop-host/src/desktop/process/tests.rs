use std::ffi::OsString;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use super::{Owned, StderrTail, detached, find_in_path, is_alive, is_before_boot, is_executable};
use crate::desktop::timestamp;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-process-{tag}-{}",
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

#[tokio::test]
async fn stderr_tail_keeps_only_final_bounded_bytes() {
    let (mut writer, reader) = tokio::io::duplex(256);
    let tail = StderrTail::collect(reader, 10);
    writer.write_all(b"0123456789abcdef").await.expect("write");
    drop(writer);

    let result = tail.finish(Duration::from_secs(1)).await;
    assert_eq!(result, "6789abcdef");
}

#[tokio::test]
async fn boot_time_check_classifies_ancient_vs_current_timestamps() {
    assert!(!is_before_boot(timestamp::now_ms()).await);
    #[cfg(unix)]
    assert!(is_before_boot(1_000).await);
}

#[cfg(unix)]
#[tokio::test]
async fn owned_spawns_detached_terminates_and_kills_trapping_child() {
    use std::os::unix::fs::PermissionsExt;

    let temp = TempDir::new("owned");
    let bin = temp.0.join("fake-prog");
    fs::write(&bin, "#!/bin/sh\nexit 0\n").expect("write prog");
    fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).expect("chmod");
    assert!(is_executable(&bin));
    let path_var = OsString::from(temp.0.as_os_str());
    assert_eq!(find_in_path("fake-prog", Some(&path_var)), Some(bin));

    // A child that blocks waiting on stdin closes immediately on SIGTERM.
    let mut cmd = detached(std::path::Path::new("/bin/cat"));
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let owned = Owned::spawn(&mut cmd).expect("spawn cat");
    assert!(is_alive(owned.pid()).await);
    owned.terminate();
    let how = owned.ended().await;
    assert!(!how.is_empty());
    assert!(!is_alive(owned.pid()).await);

    // A child that ignores SIGTERM is ended by SIGKILL.
    let trap_script = temp.0.join("ignore-term.sh");
    fs::write(
        &trap_script,
        "#!/bin/sh\ntrap '' TERM\necho ready\nwhile read -r _; do :; done\n",
    )
    .expect("write trap script");
    fs::set_permissions(&trap_script, fs::Permissions::from_mode(0o755)).expect("chmod trap");
    let mut trap_cmd = detached(&trap_script);
    trap_cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let stubborn = Owned::spawn(&mut trap_cmd).expect("spawn stubborn");
    stubborn.kill();
    let killed_how = stubborn.ended().await;
    assert!(killed_how.contains("signal 9"));
}
