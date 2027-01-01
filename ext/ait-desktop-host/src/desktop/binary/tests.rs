use std::fs;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use super::{bundled_path, candidates, locate, parse_version};
use crate::BinarySource;
use crate::desktop::environment::{BINARY_VARIABLE, Environment};

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-binary-{tag}-{}",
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
fn parses_version_output_and_resolves_bundled_path() {
    assert_eq!(parse_version("aitd 0.4.3\n"), Some("0.4.3".to_owned()));
    assert_eq!(parse_version("0.5.0-rc.1"), Some("0.5.0-rc.1".to_owned()));
    assert_eq!(parse_version("   \n"), None);
    assert_eq!(parse_version("aitd   "), None);

    let expected_suffix = format!("resources/bin/aitd{}", std::env::consts::EXE_SUFFIX);
    assert!(bundled_path(Path::new("/app")).ends_with(expected_suffix));
}

#[test]
fn candidate_order_isolates_explicit_overrides() {
    let bundled = vec![PathBuf::from("/bundle/aitd")];
    let mut env = Environment::default();
    env.set(BINARY_VARIABLE, "/env/aitd");

    // Settings override stands alone.
    assert_eq!(
        candidates(Some("/settings/aitd"), &env, &bundled),
        vec![(PathBuf::from("/settings/aitd"), BinarySource::Settings)]
    );

    // Environment override stands alone when no settings override is given.
    assert_eq!(
        candidates(None, &env, &bundled),
        vec![(PathBuf::from("/env/aitd"), BinarySource::Environment)]
    );

    // Without overrides, bundled precedes PATH.
    let empty = Environment::default();
    assert_eq!(
        candidates(None, &empty, &bundled),
        vec![(PathBuf::from("/bundle/aitd"), BinarySource::Bundled)]
    );
}

#[cfg(unix)]
#[tokio::test]
async fn locates_first_executable_and_reads_version() {
    use std::os::unix::fs::PermissionsExt;

    let temp = TempDir::new("locate");
    let non_exec = temp.0.join("not-exec");
    fs::write(&non_exec, "#!/bin/sh\necho aitd 0.0.1\n").expect("write non-exec");
    fs::set_permissions(&non_exec, fs::Permissions::from_mode(0o644)).expect("chmod 644");

    let valid = temp.0.join("aitd");
    fs::write(&valid, "#!/bin/sh\necho 'aitd 0.4.3'\n").expect("write fake aitd");
    fs::set_permissions(&valid, fs::Permissions::from_mode(0o755)).expect("chmod 755");

    let mut env = Environment::default();
    env.set("PATH", "/usr/bin:/bin");

    let found = locate(
        vec![
            (temp.0.join("missing"), BinarySource::Settings),
            (non_exec, BinarySource::Environment),
            (valid.clone(), BinarySource::Bundled),
        ],
        &env,
    )
    .await
    .expect("located binary");

    assert_eq!(found.path, valid.to_string_lossy());
    assert_eq!(found.source, BinarySource::Bundled);
    assert_eq!(found.version.as_deref(), Some("0.4.3"));
}
