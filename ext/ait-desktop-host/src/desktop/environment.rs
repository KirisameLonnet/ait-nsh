//! The environment of a terminal, for programs a graphical start would leave without it.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::time::Instant;

use tokio::sync::OnceCell;

use crate::{ShellEnvReport, ShellEnvSource};

#[cfg(unix)]
mod shell;
#[cfg(any(windows, test))]
mod windows;

/// What Ait's own variables start with. They configure the app or another daemon, not the one
/// this app starts.
const SERVER_PREFIX: &str = "AIT_SERVER_";
/// Variables with that prefix that configure providers, which the daemon does read.
const PROVIDER_VARIABLES: [&str; 10] = [
    "AIT_SERVER_CODEX_BIN",
    "AIT_SERVER_CLAUDE_BIN",
    "AIT_SERVER_ANTIGRAVITY_BIN",
    "AIT_SERVER_OPENCODE_BIN",
    "AIT_SERVER_DEEPSEEK_HARNESS_BIN",
    "AIT_SERVER_DEEPSEEK_HARNESS_PROFILE",
    "AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT",
    "AIT_SERVER_PI_BIN",
    "AIT_SERVER_OMP_BIN",
    "AIT_SERVER_MINIMAX_CODE_BIN",
];
/// Phones register for notifications over the account's own way to the Hub.
const HUB_NOTIFICATIONS: &str = "AIT_SERVER_HUB_NOTIFICATIONS";
/// Names the `aitd` to run.
pub const BINARY_VARIABLE: &str = "AITD_BIN";
/// Holds the credential of the daemon's API.
pub const TOKEN_VARIABLE: &str = "AIT_SERVER_TOKEN";
/// Holds the address the daemon listens on; it wins over the settings.
pub const LISTEN_VARIABLE: &str = "AIT_SERVER_LISTEN";

/// Environment variables. Empty ones count as missing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Environment(BTreeMap<OsString, OsString>);

impl Environment {
    /// The app's own.
    pub fn inherited() -> Self {
        std::env::vars_os().collect()
    }

    /// A variable that is set to something.
    pub fn get(&self, name: &str) -> Option<&OsString> {
        self.0
            .get(OsStr::new(name))
            .filter(|value| !value.is_empty())
    }

    /// The same as text.
    pub fn text(&self, name: &str) -> Option<&str> {
        self.get(name)?.to_str()
    }

    /// Sets a variable.
    pub fn set(&mut self, name: impl Into<OsString>, value: impl Into<OsString>) {
        self.0.insert(name.into(), value.into());
    }

    /// The search path.
    pub fn path(&self) -> Option<&OsString> {
        // Windows spells it `Path`.
        self.get("PATH").or_else(|| self.get("Path"))
    }

    /// Every variable.
    pub fn iter(&self) -> impl Iterator<Item = (&OsString, &OsString)> {
        self.0.iter()
    }

    /// The daemon's: this one without what configures the app or another daemon.
    pub fn for_daemon(&self) -> Self {
        let mut daemon: Self = self
            .iter()
            .filter(|(name, _)| belongs_to_daemon(name))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        let notifications = self.get(HUB_NOTIFICATIONS).cloned();
        daemon.set(
            HUB_NOTIFICATIONS,
            notifications.unwrap_or_else(|| "true".into()),
        );
        daemon
    }
}

impl FromIterator<(OsString, OsString)> for Environment {
    fn from_iter<T: IntoIterator<Item = (OsString, OsString)>>(variables: T) -> Self {
        Self(variables.into_iter().collect())
    }
}

fn belongs_to_daemon(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return true;
    };
    name != BINARY_VARIABLE
        && (!name.starts_with(SERVER_PREFIX) || PROVIDER_VARIABLES.contains(&name))
}

/// The variables another source has over the app's own.
#[derive(Debug, Default, PartialEq, Eq)]
struct Found {
    variables: Vec<(OsString, OsString)>,
    shell: Option<String>,
}

/// Why the user's environment could not be read.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
struct LookupError {
    message: String,
    shell: Option<String>,
}

/// The user's environment, read once.
#[derive(Debug)]
pub struct UserEnvironment {
    inherited: Environment,
    resolved: OnceCell<(Environment, ShellEnvReport)>,
}

impl UserEnvironment {
    /// Starts from the app's own.
    pub fn new(inherited: Environment) -> Self {
        Self {
            inherited,
            resolved: OnceCell::new(),
        }
    }

    /// The app's own.
    pub fn inherited(&self) -> &Environment {
        &self.inherited
    }

    /// Returns the resolved environment when ready, otherwise the inherited one.
    pub fn current(&self) -> Environment {
        self.resolved
            .get()
            .map_or_else(|| self.inherited.clone(), |(env, _)| env.clone())
    }

    /// The user's. The first caller asks for it and every caller waits for the answer. When
    /// there is none, the app's own has to do.
    pub async fn resolve(&self) -> &Environment {
        let resolve = async {
            let started = Instant::now();
            let found = lookup(&self.inherited).await;
            let duration = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
            self.apply(found, duration)
        };
        &self.resolved.get_or_init(|| resolve).await.0
    }

    fn apply(
        &self,
        found: Result<Found, LookupError>,
        duration_ms: u32,
    ) -> (Environment, ShellEnvReport) {
        let mut environment = self.inherited.clone();
        let (source, shell, error) = match found {
            Ok(found) => {
                for (name, value) in found.variables {
                    environment.set(name, value);
                }
                let source = if found.shell.is_some() {
                    ShellEnvSource::LoginShell
                } else {
                    ShellEnvSource::Inherited
                };
                (source, found.shell, None)
            }
            Err(error) => (ShellEnvSource::Failed, error.shell, Some(error.message)),
        };
        let report = ShellEnvReport {
            source,
            shell,
            duration_ms,
            path: path_entries(&environment),
            error,
        };
        (environment, report)
    }

    /// What is known of it now; only the search path of it all may reach TSX.
    pub fn report(&self) -> ShellEnvReport {
        self.resolved.get().map_or_else(
            || ShellEnvReport {
                source: ShellEnvSource::Inherited,
                shell: None,
                duration_ms: 0,
                path: path_entries(&self.inherited),
                error: None,
            },
            |(_, report)| report.clone(),
        )
    }
}

fn path_entries(environment: &Environment) -> Vec<String> {
    environment.path().map_or_else(Vec::new, |path| {
        std::env::split_paths(path)
            .map(|entry| entry.to_string_lossy().into_owned())
            .collect()
    })
}

#[cfg(unix)]
async fn lookup(inherited: &Environment) -> Result<Found, LookupError> {
    shell::lookup(inherited).await
}

#[cfg(windows)]
async fn lookup(inherited: &Environment) -> Result<Found, LookupError> {
    windows::lookup(inherited).await
}

#[cfg(test)]
mod tests;
