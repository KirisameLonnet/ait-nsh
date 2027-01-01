//! `daemon.log`: rotation, its end, and the line that says the daemon is ready.

use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use super::timestamp;

/// A log longer than this is set aside before a daemon starts.
pub const ROTATE_BYTES: u64 = 10 * 1024 * 1024;
const READY: &str = "daemon ready";
/// What a follower reads at once, and what it keeps of what it read.
const FOLLOW_BYTES: u64 = 64 * 1024;
const FOLLOW_KEEP: usize = 16 * 1024;
/// How a search from the end proceeds; the overlap holds a line cut in two.
const SCAN_BYTES: u64 = 256 * 1024;
const SCAN_OVERLAP: u64 = 4 * 1024;

/// Renames a log longer than `limit`, keeping one older generation. Best effort: when it fails,
/// the daemon goes on in the same file.
pub fn rotate(path: &Path, limit: u64) {
    if size(path) > limit {
        let mut older = path.as_os_str().to_owned();
        older.push(".1");
        let _ = fs::rename(path, PathBuf::from(older));
    }
}

/// The length of the log; zero when there is none.
pub fn size(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |metadata| metadata.len())
}

/// Opens the log for a daemon to append to, readable by the user alone.
pub fn open(path: &Path) -> io::Result<File> {
    let mut options = fs::OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// The end of the log, at most `limit` bytes and whole lines only; empty when there is no log.
pub fn tail(path: &Path, limit: u64) -> io::Result<String> {
    let length = match fs::metadata(path) {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(String::new()),
        Err(error) => return Err(error),
    };
    let start = length.saturating_sub(limit);
    let bytes = read_range(path, start, limit)?;
    let cut = if start == 0 {
        0
    } else {
        bytes
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(0, |end| end + 1)
    };
    Ok(String::from_utf8_lossy(&bytes[cut..]).into_owned())
}

fn read_range(path: &Path, start: u64, limit: u64) -> io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    file.take(limit).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// A daemon's own word that it accepts connections.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ready {
    /// Where it listens.
    pub listen: SocketAddr,
    /// When it said so, in epoch milliseconds.
    pub at_ms: Option<u64>,
}

/// The last ready line in `text`. The address counts only once something follows it: the line
/// may still be being written.
fn find_ready(text: &str) -> Option<Ready> {
    text.rmatch_indices(READY).find_map(|(at, _)| {
        let rest = text[at + READY.len()..].trim_start_matches([' ', '\t']);
        let value = rest.strip_prefix("listen=")?;
        let listen = value[..value.find(char::is_whitespace)?].parse().ok()?;
        let line = text[..at].rfind('\n').map_or(0, |end| end + 1);
        let at_ms = text[line..at]
            .split_whitespace()
            .next()
            .and_then(timestamp::parse);
        Some(Ready { listen, at_ms })
    })
}

/// Searches the log from its end for the newest ready line.
pub fn last_ready(path: &Path) -> Option<Ready> {
    let mut end = size(path);
    while end > 0 {
        let start = end.saturating_sub(SCAN_BYTES);
        let bytes = read_range(path, start, end - start + SCAN_OVERLAP).ok()?;
        if let Some(ready) = find_ready(&String::from_utf8_lossy(&bytes)) {
            return Some(ready);
        }
        end = start;
    }
    None
}

/// Waits for the ready line of a daemon that was just started. It keeps its place, so another
/// attempt goes on with the same start.
#[derive(Debug)]
pub struct Follower {
    path: PathBuf,
    offset: u64,
    text: String,
}

impl Follower {
    /// Follows what is appended from now on.
    pub fn new(path: PathBuf) -> Self {
        let offset = size(&path);
        Self {
            path,
            offset,
            text: String::new(),
        }
    }

    /// Reads what came since the last call; the ready line once it is there.
    pub fn poll(&mut self) -> Option<Ready> {
        let bytes = read_range(&self.path, self.offset, FOLLOW_BYTES).ok()?;
        if bytes.is_empty() {
            return None;
        }
        self.offset += bytes.len() as u64;
        self.text.push_str(&String::from_utf8_lossy(&bytes));
        let ready = find_ready(&self.text);
        let cut = self
            .text
            .ceil_char_boundary(self.text.len().saturating_sub(FOLLOW_KEEP));
        self.text.drain(..cut);
        ready
    }

    /// The last lines this start wrote.
    pub fn text(&self) -> &str {
        self.text.trim()
    }
}

#[cfg(test)]
mod tests;
