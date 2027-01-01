//! The environment a new sign-in to Windows would have. The app's own may be older than the
//! last installed tool: it comes from whatever started the app.

use std::collections::BTreeMap;
use std::ffi::OsString;

use serde::Deserialize;

use super::{Environment, Found, LookupError};

/// Prints both sets as JSON, with references to other variables already replaced.
#[cfg(windows)]
const SCRIPT: &str = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); \
    @{ machine = [Environment]::GetEnvironmentVariables('Machine'); \
    user = [Environment]::GetEnvironmentVariables('User') } | ConvertTo-Json -Compress";
#[cfg(windows)]
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// Set per process: the registry's values are those of the system's own services.
const PROCESS_VARIABLES: [&str; 3] = ["USERNAME", "TEMP", "TMP"];

/// What the registry holds.
#[derive(Debug, Deserialize)]
struct Registry {
    machine: BTreeMap<String, String>,
    user: BTreeMap<String, String>,
}

/// The variables of the system and of the user, over the app's own.
#[cfg(windows)]
pub(super) async fn lookup(inherited: &Environment) -> Result<Found, LookupError> {
    let failed = |message: String| LookupError {
        message,
        shell: None,
    };
    let asked = crate::desktop::process::helper("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            SCRIPT,
        ])
        .stdin(std::process::Stdio::null())
        .output();
    let output = tokio::time::timeout(TIMEOUT, asked)
        .await
        .map_err(|_| failed("PowerShell did not answer in time".to_owned()))?
        .map_err(|error| failed(format!("PowerShell did not start: {error}")))?;
    merge(inherited, &output.stdout)
}

/// Lays the user's variables over the system's. Names keep the spelling the app's own
/// environment has, as Windows ignores their case; `Path` is the system's, then the user's, then
/// what only the app's own has.
fn merge(inherited: &Environment, json: &[u8]) -> Result<Found, LookupError> {
    let registry: Registry = serde_json::from_slice(json).map_err(|error| LookupError {
        message: format!("the registry's environment cannot be read: {error}"),
        shell: None,
    })?;
    let mut merged: BTreeMap<String, (String, String)> = BTreeMap::new();
    for (name, value) in registry.machine.into_iter().chain(registry.user) {
        let key = name.to_ascii_uppercase();
        if PROCESS_VARIABLES.contains(&key.as_str()) {
            continue;
        }
        if key == "PATH"
            && let Some((_, system)) = merged.get_mut(&key)
        {
            *system = join_paths(system, &value);
            continue;
        }
        merged.insert(key, (name, value));
    }
    if let Some((_, path)) = merged.get_mut("PATH")
        && let Some(own) = inherited.path().and_then(|path| path.to_str())
    {
        *path = join_paths(path, own);
    }
    let variables = merged
        .into_iter()
        .map(|(key, (name, value))| (spelling(inherited, &key, name), value.into()))
        .collect();
    Ok(Found {
        variables,
        shell: None,
    })
}

fn spelling(inherited: &Environment, key: &str, name: String) -> OsString {
    inherited
        .iter()
        .map(|(own, _)| own)
        .find(|own| {
            own.to_str()
                .is_some_and(|own| own.eq_ignore_ascii_case(key))
        })
        .cloned()
        .unwrap_or_else(|| name.into())
}

/// Appends the entries of `more` that `path` does not have yet.
fn join_paths(path: &str, more: &str) -> String {
    let mut entries: Vec<&str> = Vec::new();
    for entry in path.split(';').chain(more.split(';')) {
        let same = |known: &&str| {
            known
                .trim_end_matches('\\')
                .eq_ignore_ascii_case(entry.trim_end_matches('\\'))
        };
        if !entry.is_empty() && !entries.iter().any(same) {
            entries.push(entry);
        }
    }
    entries.join(";")
}

#[cfg(test)]
mod tests;
