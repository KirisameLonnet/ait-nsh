//! The daemon's settings, a small file among the app's own data.

use std::io;
use std::path::PathBuf;
use std::sync::{PoisonError, RwLock};

use super::listen;
use super::paths::write_private;
use crate::DaemonSettings;

/// The file's name in the app's data directory.
pub const FILE_NAME: &str = "desktop-host.json";

/// The settings in use and where they are kept.
#[derive(Debug)]
pub struct SettingsStore {
    path: Option<PathBuf>,
    current: RwLock<DaemonSettings>,
}

impl SettingsStore {
    /// Reads the saved settings. What is missing or unusable has its default.
    pub fn load(path: Option<PathBuf>) -> Self {
        let saved = path
            .as_ref()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .and_then(normalize)
            .unwrap_or_default();
        Self {
            path,
            current: RwLock::new(saved),
        }
    }

    /// The settings now.
    pub fn get(&self) -> DaemonSettings {
        self.current
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Saves settings that [`normalize`] accepted, and only then uses them.
    pub fn set(&self, settings: DaemonSettings) -> io::Result<()> {
        let path = self
            .path
            .as_ref()
            .ok_or_else(|| io::Error::other("the app has no data directory"))?;
        if let Some(directory) = path.parent() {
            std::fs::create_dir_all(directory)?;
        }
        write_private(path, &serde_json::to_vec_pretty(&settings)?)?;
        *self.current.write().unwrap_or_else(PoisonError::into_inner) = settings;
        Ok(())
    }
}

/// Brings settings into their one form; `None` when the address is none.
pub fn normalize(settings: DaemonSettings) -> Option<DaemonSettings> {
    Some(DaemonSettings {
        listen: listen::parse(&settings.listen)?.to_string(),
        binary_path: settings
            .binary_path
            .map(|path| path.trim().to_owned())
            .filter(|path| !path.is_empty()),
        ..settings
    })
}

#[cfg(test)]
mod tests;
