//! `ait-hub-v1`, the protocol of the online service.
//!
//! A frame is one binary WebSocket message: the length of its header as a big-endian `u16`, the
//! JSON header, then the payload. There is no end-to-end encryption: every hop has its own TLS and
//! the center sees the payloads.

pub mod directory;
pub mod inbound;
pub mod inflate;
pub mod outbound;

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// The WebSocket subprotocol.
pub const HUB_PROTOCOL: &str = "ait-hub-v1";
/// The path of the Hub's WebSocket below its base.
pub const HUB_PATH: &str = "/v1/hub";
/// The most bytes of a header.
pub const MAX_HEADER_BYTES: usize = 4 * 1024;
/// The most bytes of a payload, compressed or not.
pub const MAX_PAYLOAD_BYTES: usize = 1024 * 1024;
/// The largest receive window of a session.
pub const MAX_WINDOW_BYTES: u64 = 1024 * 1024;

/// Features every main link announces and the center must enable.
pub const REQUIRED_FEATURES: [&str; 5] = ["lease", "hosts", "state", "credit", "download"];
/// Features a bulk link announces, and nothing else.
pub const BULK_FEATURES: [&str; 2] = ["credit", "download"];
/// Optional: hosts of other data planes are listed, and sessions to them redirected.
pub const REDIRECT_FEATURE: &str = "redirect";
/// Optional: session payloads may arrive compressed. This client never compresses.
pub const DEFLATE_FEATURE: &str = "deflate";
/// Advertised over HTTP by centers that issue tickets for bulk links.
pub const BULK_FEATURE: &str = "bulk";

/// The largest integer a JSON number carries exactly in every implementation.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// Why a Hub frame could not be made or read.
#[derive(Debug, Error)]
pub enum HubError {
    /// The message ends before its header does.
    #[error("truncated hub frame")]
    Truncated,
    /// The header is longer than allowed.
    #[error("a hub header of {0} bytes exceeds the limit")]
    HeaderTooLarge(usize),
    /// The payload is longer than allowed.
    #[error("a hub payload of {0} bytes exceeds the limit")]
    PayloadTooLarge(usize),
    /// The header or a JSON payload is malformed.
    #[error("invalid hub header: {0}")]
    Json(#[from] serde_json::Error),
    /// A compressed payload is corrupt or ends early.
    #[error("corrupt compressed hub payload")]
    CorruptDeflate,
    /// A compressed payload has bytes after its end.
    #[error("bytes follow the compressed hub payload")]
    TrailingBytes,
    /// A compressed payload grows beyond the limit.
    #[error("a compressed hub payload grows beyond {0} bytes")]
    InflatedTooLarge(usize),
    /// A compressed payload came for a session that did not offer to inflate.
    #[error("unexpected compressed hub payload")]
    UnexpectedDeflate,
}

/// What a link carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HubLane {
    /// Everything.
    #[default]
    Main,
    /// Downloads only.
    Bulk,
}

impl HubLane {
    /// The name in ticket requests and device proofs.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Bulk => "bulk",
        }
    }
}

/// How the payload of a session message is meant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PayloadType {
    /// A text message of the daemon protocol.
    Text,
    /// A binary message of the daemon protocol.
    Binary,
}

/// What a session is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionKind {
    /// The daemon protocol.
    #[default]
    Rpc,
    /// The bytes of a file.
    Download,
}

fn split_frame(bytes: &[u8]) -> Result<(&[u8], &[u8]), HubError> {
    let (length, rest) = bytes.split_first_chunk::<2>().ok_or(HubError::Truncated)?;
    let length = usize::from(u16::from_be_bytes(*length));
    if length > MAX_HEADER_BYTES {
        return Err(HubError::HeaderTooLarge(length));
    }
    let (header, payload) = rest.split_at_checked(length).ok_or(HubError::Truncated)?;
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(HubError::PayloadTooLarge(payload.len()));
    }
    Ok((header, payload))
}

fn join_frame(header: &[u8], payload: &[u8]) -> Result<Vec<u8>, HubError> {
    let length = u16::try_from(header.len())
        .ok()
        .filter(|_| header.len() <= MAX_HEADER_BYTES)
        .ok_or(HubError::HeaderTooLarge(header.len()))?;
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err(HubError::PayloadTooLarge(payload.len()));
    }
    let mut frame = Vec::with_capacity(2 + header.len() + payload.len());
    frame.extend_from_slice(&length.to_be_bytes());
    frame.extend_from_slice(header);
    frame.extend_from_slice(payload);
    Ok(frame)
}

#[cfg(test)]
mod tests;
