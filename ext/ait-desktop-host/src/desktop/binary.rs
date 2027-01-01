//! Finds the `aitd` to run. It is always a program of its own.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use super::environment::{BINARY_VARIABLE, Environment};
use super::process;
use crate::{BinarySource, DaemonBinary};

const NAME: &str = "aitd";
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);

/// Where the app's resources hold the daemon.
pub fn bundled_path(resources: &Path) -> PathBuf {
    resources.join(format!(
        "resources/bin/{NAME}{}",
        std::env::consts::EXE_SUFFIX
    ))
}

/// The programs to try, in order. One the user names, in the settings or by variable, stands
/// alone: running another instead would hide the mistake.
pub fn candidates(
    chosen: Option<&str>,
    environment: &Environment,
    bundled: &[PathBuf],
) -> Vec<(PathBuf, BinarySource)> {
    if let Some(path) = chosen {
        return vec![(path.into(), BinarySource::Settings)];
    }
    if let Some(path) = environment.get(BINARY_VARIABLE) {
        return vec![(path.into(), BinarySource::Environment)];
    }
    bundled
        .iter()
        .map(|path| (path.clone(), BinarySource::Bundled))
        .chain(
            process::find_in_path(NAME, environment.path()).map(|path| (path, BinarySource::Path)),
        )
        .collect()
}

/// The first candidate the system runs.
pub async fn locate(
    candidates: Vec<(PathBuf, BinarySource)>,
    environment: &Environment,
) -> Option<DaemonBinary> {
    for (path, source) in candidates {
        let Ok(path) = std::path::absolute(path) else {
            continue;
        };
        if !process::is_executable(&path) {
            continue;
        }
        if let Ok(version) = version(&path, environment).await {
            return Some(DaemonBinary {
                path: path.to_string_lossy().into_owned(),
                source,
                version,
            });
        }
    }
    None
}

/// Asks the program for its version. The error is that of a program that does not start; one
/// that starts and does not tell may still be a daemon.
async fn version(path: &Path, environment: &Environment) -> std::io::Result<Option<String>> {
    let child = process::helper(path)
        .arg("--version")
        .env_clear()
        .envs(environment.for_daemon().iter())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let answer = tokio::time::timeout(VERSION_TIMEOUT, child.wait_with_output()).await;
    Ok(answer
        .ok()
        .and_then(Result::ok)
        .filter(|output| output.status.success())
        .and_then(|output| parse_version(&String::from_utf8_lossy(&output.stdout))))
}

/// `aitd 0.4.3` is `0.4.3`, the way the daemon's handshake names it.
fn parse_version(text: &str) -> Option<String> {
    let line = text.lines().next()?.trim();
    let version = line.strip_prefix(NAME).unwrap_or(line).trim();
    (!version.is_empty()).then(|| version.to_owned())
}

#[cfg(test)]
mod tests;
