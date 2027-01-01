//! The daemon's data directory and the files in it this crate touches.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::environment::Environment;

/// Names the data directory.
pub const DATA_DIR_VARIABLE: &str = "AIT_SERVER_DATA_DIR";
/// The default first, then those of retired releases, which are used where they are.
const HOME_NAMES: [&str; 3] = [".ait", ".ait-server-desktop", ".ait-server"];

/// Where a development build keeps its daemon's data: never in the user's directory.
fn development_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .map_or_else(
            || Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.nsh/dev-data"),
            |root| root.join(".nsh/dev-data"),
        )
}

/// The daemon's data directory.
///
/// # Arguments
///
/// * `environment` - The app's environment.
/// * `home` - The user's home directory.
/// * `development` - Whether the user's own data is out of bounds.
pub fn data_dir(environment: &Environment, home: &Path, development: bool) -> PathBuf {
    if let Some(chosen) = environment.get(DATA_DIR_VARIABLE) {
        return std::path::absolute(chosen).unwrap_or_else(|_| chosen.into());
    }
    if development {
        return development_dir();
    }
    let mut known = HOME_NAMES.iter().map(|name| home.join(name));
    known
        .find(|path| path.exists())
        .unwrap_or_else(|| home.join(HOME_NAMES[0]))
}

/// The files of one data directory.
#[derive(Debug, Clone)]
pub struct DataDir(PathBuf);

impl DataDir {
    /// The files below `root`.
    pub fn new(root: PathBuf) -> Self {
        Self(root)
    }

    /// The directory itself.
    pub fn root(&self) -> &Path {
        &self.0
    }

    /// The daemon's stderr.
    pub fn log(&self) -> PathBuf {
        self.0.join("daemon.log")
    }

    /// The handover record, shared with Ait Desktop.
    pub fn record(&self) -> PathBuf {
        self.0.join("desktop-daemon.json")
    }

    /// The credential of the daemon's API.
    pub fn token(&self) -> PathBuf {
        self.0.join("local-api.token")
    }

    /// Makes the directory, readable by the user alone.
    pub fn create(&self) -> io::Result<()> {
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&self.0)
    }

    /// Whether a daemon holds this directory. The shared lock is let go at once; it is the
    /// daemon's own way to tell.
    pub fn is_held(&self) -> bool {
        let Ok(lock) = fs::File::open(self.0.join("instance.lock")) else {
            return false;
        };
        match lock.try_lock_shared() {
            // Closing is not enough: a process forked meanwhile shares the lock until it execs.
            Ok(()) => {
                let _ = lock.unlock();
                false
            }
            Err(error) => matches!(error, fs::TryLockError::WouldBlock),
        }
    }
}

/// Replaces `path` in one step with a file only the user can read.
pub fn write_private(path: &Path, contents: &[u8]) -> io::Result<()> {
    use std::io::Write;

    let mut temporary = path.as_os_str().to_owned();
    temporary.push(format!(
        ".{}.{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let temporary = PathBuf::from(temporary);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let written = options.open(&temporary).and_then(|mut file| {
        file.write_all(contents)?;
        file.sync_all()
    });
    let replaced = written.and_then(|()| fs::rename(&temporary, path));
    if replaced.is_err() {
        // The first error is the one to report.
        let _ = fs::remove_file(&temporary);
    }
    replaced
}

#[cfg(test)]
mod tests;
