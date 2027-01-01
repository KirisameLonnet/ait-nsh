//! The daemon's credential and the record that lets a later run take the daemon over.

use std::fmt;
use std::fs;
use std::io;
use std::net::SocketAddr;

use serde::{Deserialize, Serialize};

use super::paths::{DataDir, write_private};
use super::{listen, timestamp};

/// Marks a record as this app's. Ait Desktop writes none; its daemons are never stopped here.
const APP: &str = "dev.ait.client";

/// A credential of the daemon's API: 32 to 256 visible ASCII characters.
#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);

impl Token {
    /// Takes a credential as it is in a file or variable, with or without its line ending.
    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim_end_matches(['\r', '\n']);
        let valid =
            (32..=256).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_graphic());
        valid.then(|| Self(text.to_owned()))
    }

    /// Reads the credential the daemon saved.
    pub fn read(data: &DataDir) -> io::Result<Self> {
        Self::parse(&fs::read_to_string(data.token())?)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "not a valid credential"))
    }

    /// The credential itself.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Token(..)")
    }
}

/// A daemon that outlives the app that started it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    /// Its process.
    pub pid: u32,
    /// Its credential.
    pub token: Token,
    /// The address it listens on.
    pub listen: SocketAddr,
    /// The address the settings asked for.
    pub configured: SocketAddr,
    /// When it was started, in epoch milliseconds.
    pub started_at_ms: u64,
    /// Whether this app started it.
    pub ours: bool,
}

/// `desktop-daemon.json`, as Ait Desktop reads and writes it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordFile {
    pid: u32,
    token: String,
    listen: String,
    configured_listen: String,
    started_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    app: Option<String>,
}

impl Record {
    /// The saved record; `None` when there is none that can be used.
    pub fn read(data: &DataDir) -> Option<Self> {
        let file: RecordFile = serde_json::from_slice(&fs::read(data.record()).ok()?).ok()?;
        Some(Self {
            pid: Some(file.pid).filter(|pid| *pid > 0)?,
            token: Token::parse(&file.token)?,
            listen: listen::parse(&file.listen)?,
            configured: listen::parse(&file.configured_listen)?,
            started_at_ms: timestamp::parse(&file.started_at)?,
            ours: file.app.as_deref() == Some(APP),
        })
    }

    /// Saves the record under this app's name.
    pub fn write(&self, data: &DataDir) -> io::Result<()> {
        let file = RecordFile {
            pid: self.pid,
            token: self.token.expose().to_owned(),
            listen: self.listen.to_string(),
            configured_listen: self.configured.to_string(),
            started_at: timestamp::format(self.started_at_ms),
            app_version: Some(env!("CARGO_PKG_VERSION").to_owned()),
            app: Some(APP.to_owned()),
        };
        write_private(&data.record(), &serde_json::to_vec(&file)?)
    }

    /// Whether the saved record still names the daemon `pid` as this app's. Ait Desktop removes
    /// or rewrites the record when it takes the daemon over.
    pub fn still_ours(data: &DataDir, pid: u32) -> bool {
        Self::read(data).is_some_and(|record| record.ours && record.pid == pid)
    }

    /// Removes the saved record.
    pub fn remove(data: &DataDir) {
        // A record that stays behind names a process that is gone: the next start drops it.
        let _ = fs::remove_file(data.record());
    }
}

#[cfg(test)]
mod tests;
