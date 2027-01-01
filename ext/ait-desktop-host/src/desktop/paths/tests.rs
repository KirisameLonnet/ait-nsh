use std::fs::{self, File};
use std::path::PathBuf;

use uuid::Uuid;

use super::{DATA_DIR_VARIABLE, DataDir, data_dir, write_private};
use crate::desktop::environment::Environment;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-paths-{tag}-{}",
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
fn data_dir_honors_override_development_isolation_and_home_order() {
    let temp = TempDir::new("resolve");
    let home = temp.0.join("home");
    fs::create_dir_all(&home).expect("create fake home");

    let custom = temp.0.join("override");
    let mut env = Environment::default();
    env.set(DATA_DIR_VARIABLE, custom.as_os_str());
    assert_eq!(data_dir(&env, &home, true), custom);
    assert_eq!(data_dir(&env, &home, false), custom);

    let empty_env = Environment::default();
    let dev = data_dir(&empty_env, &home, true);
    assert!(dev.ends_with(".nsh/dev-data"));
    assert!(!dev.starts_with(&home));

    // Production picks the first existing legacy directory, or defaults to `.ait`.
    assert_eq!(data_dir(&empty_env, &home, false), home.join(".ait"));
    fs::create_dir_all(home.join(".ait-server")).expect("create .ait-server");
    assert_eq!(data_dir(&empty_env, &home, false), home.join(".ait-server"));
    fs::create_dir_all(home.join(".ait-server-desktop")).expect("create .ait-server-desktop");
    assert_eq!(
        data_dir(&empty_env, &home, false),
        home.join(".ait-server-desktop")
    );
    fs::create_dir_all(home.join(".ait")).expect("create .ait");
    assert_eq!(data_dir(&empty_env, &home, false), home.join(".ait"));
}

#[test]
fn creates_private_directory_and_files_and_detects_instance_lock() {
    let temp = TempDir::new("lock");
    let dir = DataDir::new(temp.0.join("nested/data"));
    dir.create().expect("create data dir");
    assert!(dir.root().is_dir());
    assert_eq!(dir.log(), dir.root().join("daemon.log"));
    assert_eq!(dir.record(), dir.root().join("desktop-daemon.json"));
    assert_eq!(dir.token(), dir.root().join("local-api.token"));

    let secret_file = dir.token();
    write_private(&secret_file, b"secret-token-value").expect("write private");
    assert_eq!(
        fs::read(&secret_file).expect("read private"),
        b"secret-token-value"
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir_mode = fs::metadata(dir.root())
            .expect("dir meta")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        let file_mode = fs::metadata(&secret_file)
            .expect("file meta")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(file_mode, 0o600);
    }

    assert!(!dir.is_held());
    let lock_path = dir.root().join("instance.lock");
    let lock_file = File::create(&lock_path).expect("create lock file");
    assert!(!dir.is_held());
    lock_file.try_lock().expect("acquire exclusive lock");
    assert!(dir.is_held());
    // Unlock rather than only close: a test that spawns a process meanwhile duplicates the handle.
    lock_file.unlock().expect("release lock");
    assert!(!dir.is_held());
}
