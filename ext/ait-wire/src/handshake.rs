//! The first exchange of every connection: `hello`, answered by `server_info`.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::capabilities::server;
use crate::envelope::ErrorCode;
use crate::id::valid_id;
use crate::lenient;
use crate::methods::{Channel, MAX_CHANNEL_CAPABILITIES, single_capabilities};

/// The capability a single connection requires.
pub const SINGLE_CONNECTION_CAPABILITY: &str = "connection.single.v1";
/// The most distinct capabilities a single connection may declare.
pub const MAX_SINGLE_CAPABILITIES: usize = 512;
/// The path of a daemon's WebSocket.
pub const DAEMON_PATH: &str = "/v1/ws";
/// The subprotocol a browser sends its one-use ticket with, as `<prefix><ticket>`.
pub const TICKET_SUBPROTOCOL_PREFIX: &str = "ait.ticket.";

/// Why a handshake failed.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum HandshakeError {
    /// The client id or a capability is not a valid identifier.
    #[error("`{0}` is not a valid identifier")]
    InvalidId(String),
    /// More capabilities than the connection may declare.
    #[error("{count} capabilities exceed the limit of {limit}")]
    TooManyCapabilities {
        /// Declared capabilities.
        count: usize,
        /// The limit of the connection's mode.
        limit: usize,
    },
    /// The daemon does not speak protocol 1.0.
    #[error("the daemon speaks an unsupported protocol version")]
    UnsupportedProtocol,
    /// The channels of one connection reached different daemon processes.
    #[error("the daemon restarted during the handshake")]
    DaemonRestarted,
}

/// The protocol versions a client accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolOffer {
    /// The incompatible generation.
    pub major: u16,
    /// The lowest acceptable revision.
    pub min_minor: u16,
    /// The highest acceptable revision.
    pub max_minor: u16,
}

/// The versions this crate speaks: exactly 1.0.
pub const PROTOCOL_OFFER: ProtocolOffer = ProtocolOffer {
    major: 1,
    min_minor: 0,
    max_minor: 0,
};

/// The first message of a connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename = "hello")]
pub struct Hello<'a> {
    /// Names this installation in the daemon's diagnostics; it proves nothing.
    pub client_id: &'a str,
    /// The acceptable versions.
    pub protocol: ProtocolOffer,
    /// What the client understands.
    pub capabilities: Vec<&'a str>,
    /// What the client cannot work without.
    pub required_capabilities: Vec<&'a str>,
}

impl<'a> Hello<'a> {
    /// The hello of a connection that carries everything.
    #[must_use]
    pub fn single(client_id: &'a str) -> Self {
        Self::new(
            client_id,
            single_capabilities(),
            vec![SINGLE_CONNECTION_CAPABILITY],
        )
    }

    /// The hello of one channel of the split mode.
    #[must_use]
    pub fn split(client_id: &'a str, channel: Channel) -> Self {
        Self::new(client_id, channel.capabilities(), Vec::new())
    }

    /// The hello of a connection made for one purpose, which requires all it declares.
    #[must_use]
    pub fn dedicated(client_id: &'a str, capabilities: &[&'a str]) -> Self {
        let mut required = capabilities.to_vec();
        required.push(SINGLE_CONNECTION_CAPABILITY);
        Self::new(client_id, capabilities.to_vec(), required)
    }

    fn new(client_id: &'a str, capabilities: Vec<&'a str>, required: Vec<&'a str>) -> Self {
        Self {
            client_id,
            protocol: PROTOCOL_OFFER,
            capabilities,
            required_capabilities: required,
        }
    }

    /// The text message to send.
    ///
    /// # Errors
    ///
    /// Refuses what a daemon would: invalid identifiers and too many capabilities.
    ///
    /// # Panics
    ///
    /// Never: strings and numbers always serialize.
    pub fn encode(&self) -> Result<String, HandshakeError> {
        let single = self
            .required_capabilities
            .contains(&SINGLE_CONNECTION_CAPABILITY);
        let limit = if single {
            MAX_SINGLE_CAPABILITIES
        } else {
            MAX_CHANNEL_CAPABILITIES
        };
        let count = self
            .capabilities
            .len()
            .max(self.required_capabilities.len());
        if count > limit {
            return Err(HandshakeError::TooManyCapabilities { count, limit });
        }
        let names = self.capabilities.iter().chain(&self.required_capabilities);
        if let Some(name) = std::iter::once(&self.client_id)
            .chain(names)
            .find(|name| !valid_id(name))
        {
            return Err(HandshakeError::InvalidId((*name).to_owned()));
        }
        Ok(serde_json::to_string(self).expect("a hello holds only strings and numbers"))
    }
}

/// A protocol version of a daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProtocolVersion {
    /// The incompatible generation.
    pub major: u16,
    /// The compatible revision.
    pub minor: u16,
}

/// Budgets a daemon enforces on a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Limits {
    /// The most bytes of one incoming message.
    pub message_bytes: u64,
    /// The most outgoing messages in a queue.
    pub queue_messages: u64,
    /// The most outgoing bytes in a queue.
    pub queue_bytes: u64,
    /// The most connections at once.
    pub connections: u64,
}

/// What a daemon says about itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ServerInfo {
    /// The host's lasting identity.
    pub server_id: String,
    /// The identity of this daemon process; a new one makes every cursor void.
    #[serde(default)]
    pub instance_id: Option<String>,
    /// The daemon's software version.
    #[serde(default)]
    pub version: Option<String>,
    /// The protocol the daemon speaks.
    #[serde(default)]
    pub protocol: Option<ProtocolVersion>,
    /// Methods the daemon implements.
    #[serde(default)]
    pub implemented_capabilities: Vec<String>,
    /// Behaviors the daemon has; see [`crate::capabilities::server`].
    #[serde(default)]
    pub features: Vec<String>,
    /// Budgets of the connection.
    #[serde(default, deserialize_with = "lenient::optional")]
    pub limits: Option<Limits>,
    /// Fields of newer daemons.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl ServerInfo {
    /// Whether the daemon has the behavior `feature`.
    #[must_use]
    pub fn has_feature(&self, feature: &str) -> bool {
        self.features.iter().any(|name| name == feature)
    }

    /// Whether the daemon implements `method`.
    #[must_use]
    pub fn implements(&self, method: &str) -> bool {
        self.implemented_capabilities
            .iter()
            .any(|name| name == method)
    }

    /// Whether one connection can carry everything.
    #[must_use]
    pub fn supports_single_connection(&self) -> bool {
        self.has_feature(server::SINGLE_CONNECTION)
    }
}

/// An accepted hello.
#[derive(Debug, Clone, PartialEq)]
pub struct ServerHello {
    /// The daemon behind the connection.
    pub info: ServerInfo,
    /// Capabilities this connection may use.
    pub negotiated_capabilities: Vec<String>,
    /// The identity of this connection.
    pub connection_id: Option<String>,
    /// The grant of a guest: a preset name, or `{"custom": …}`.
    pub share_permission: Option<Value>,
}

impl ServerHello {
    /// Checks that the daemon speaks protocol 1.0.
    ///
    /// # Errors
    ///
    /// [`HandshakeError::UnsupportedProtocol`] for any other version, or none.
    pub fn check_protocol(&self) -> Result<(), HandshakeError> {
        match self.info.protocol {
            Some(ProtocolVersion { major: 1, minor: 0 }) => Ok(()),
            _ => Err(HandshakeError::UnsupportedProtocol),
        }
    }

    /// Checks that `other`, the hello of another channel, came from the same daemon process.
    ///
    /// # Errors
    ///
    /// [`HandshakeError::DaemonRestarted`] when it did not.
    pub fn check_same_daemon(&self, other: &Self) -> Result<(), HandshakeError> {
        if self.info.server_id == other.info.server_id
            && self.info.instance_id == other.info.instance_id
        {
            Ok(())
        } else {
            Err(HandshakeError::DaemonRestarted)
        }
    }

    /// Whether this connection may use `method` and the daemon implements it.
    #[must_use]
    pub fn supports(&self, method: &str) -> bool {
        self.info.implements(method)
            && self
                .negotiated_capabilities
                .iter()
                .any(|name| name == method)
    }
}

/// Whether refusing a single hello with `code` marks a daemon that only knows the split mode.
/// Remember such an endpoint and connect again with [`Hello::split`] on every channel.
#[must_use]
pub fn needs_split_mode(code: &ErrorCode) -> bool {
    matches!(
        code.as_str(),
        ErrorCode::UNSUPPORTED_CAPABILITY | ErrorCode::INVALID_MESSAGE
    )
}

#[cfg(test)]
mod tests;
