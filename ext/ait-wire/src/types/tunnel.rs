//! `browser.tunnel.*`: TCP streams opened from the host's side.
//!
//! Tunnels use a connection of their own, whose hello declares and requires [`CAPABILITIES`]. A
//! stream has at most one read and one write waiting. `subscription.release.request` closes it.

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::base64_data::Base64Data;
use crate::methods::RELEASE;

/// The most bytes of one read or write.
pub const MAX_TUNNEL_BYTES: usize = 64 * 1024;
/// The most streams of one connection.
pub const MAX_STREAMS: usize = 16;
/// Opens a stream: [`TunnelOpen`], answered by [`StreamId`].
pub const OPEN: &str = "browser.tunnel.open.request";
/// Reads from a stream: [`StreamId`], answered by [`TunnelData`].
pub const READ: &str = "browser.tunnel.read.request";
/// Writes to a stream: [`TunnelWrite`], answered by an empty object.
pub const WRITE: &str = "browser.tunnel.write.request";
/// Everything a tunnel connection declares.
pub const CAPABILITIES: [&str; 4] = [OPEN, READ, WRITE, RELEASE];

/// A stream cannot go to this address.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("`{0}` is not a host and a port to connect to")]
pub struct InvalidTarget(String);

/// Where a stream goes, resolved at the host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TunnelOpen {
    host: String,
    port: u16,
}

impl TunnelOpen {
    /// Checks the address.
    ///
    /// # Arguments
    ///
    /// * `host` - A name or an address, IPv6 without brackets.
    /// * `port` - The port.
    ///
    /// # Errors
    ///
    /// Refuses port 0 and hosts that are neither a name nor an address.
    pub fn new(host: &str, port: u16) -> Result<Self, InvalidTarget> {
        let valid = host.parse::<std::net::IpAddr>().is_ok()
            || (host.len() <= 253 && url::Host::parse(host).is_ok());
        if port == 0 || !valid {
            return Err(InvalidTarget(format!("{host}:{port}")));
        }
        Ok(Self {
            host: host.to_owned(),
            port,
        })
    }
}

/// Names a stream.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamId {
    /// The stream; `subscription.release.request` takes the same.
    pub subscription_id: String,
}

/// Bytes read from a stream. No bytes without `eof` means none came for 30 seconds: read again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelData {
    /// The bytes.
    #[serde(rename = "dataBase64")]
    pub data: Base64Data<MAX_TUNNEL_BYTES>,
    /// The other side sends nothing more.
    pub eof: bool,
}

/// Bytes for a stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelWrite {
    /// The stream.
    pub subscription_id: String,
    /// The bytes.
    #[serde(rename = "dataBase64")]
    pub data: Base64Data<MAX_TUNNEL_BYTES>,
    /// This side sends nothing more; reading goes on.
    #[serde(default)]
    pub eof: bool,
}

#[cfg(test)]
mod tests;
