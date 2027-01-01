//! Frames a client sends to the Hub.

use serde::Serialize;

use super::{HubError, PayloadType, SessionKind, join_frame};

/// What to continue after a lost connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Resume<'a> {
    /// The link, as `welcome` named it.
    pub link: &'a str,
    /// The last sequence number received.
    pub recv: u64,
}

/// What the user looks at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Focus<'a> {
    /// The host.
    pub host: &'a str,
    /// The agent in front.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<&'a str>,
    /// The terminal in front.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<&'a str>,
}

/// Where a session goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SessionTarget<'a> {
    /// The node of the host.
    pub node: &'a str,
}

/// The header of a frame to the Hub. Variants with `seq` are numbered, kept until acknowledged and
/// sent again after a resume.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum OutboundHeader<'a> {
    /// Opens or resumes a link.
    Hello {
        /// The protocol version, 1.
        v: u8,
        /// The link to resume; `null` for a new one.
        resume: Option<Resume<'a>>,
        /// Announced features.
        #[serde(skip_serializing_if = "Option::is_none")]
        f: Option<&'a [&'a str]>,
    },
    /// Acknowledges everything up to a sequence number.
    Ack {
        /// The last sequence number received.
        a: u64,
    },
    /// Asks for a `pong`.
    Ping {
        /// Echoed by the answer.
        n: u64,
    },
    /// Tells whether the user looks at the application.
    State {
        /// Whether it is visible.
        visible: bool,
        /// What is in front.
        #[serde(skip_serializing_if = "Option::is_none")]
        focus: Option<Focus<'a>>,
    },
    /// Lets the peer of a session send up to a total.
    Credit {
        /// The session.
        s: &'a str,
        /// The total of bytes allowed since the session opened.
        c: u64,
    },
    /// Calls a method of the center; the payload is its JSON parameters.
    Call {
        /// The sequence number.
        seq: u64,
        /// Correlates the `reply`.
        id: &'a str,
        /// The method.
        method: &'a str,
    },
    /// Opens a session to a host.
    Open {
        /// The sequence number.
        seq: u64,
        /// The new session.
        s: &'a str,
        /// The host's node.
        to: SessionTarget<'a>,
        /// The share a guest comes through.
        #[serde(skip_serializing_if = "Option::is_none")]
        share: Option<&'a str>,
        /// What the session is for; without it, the daemon protocol.
        #[serde(skip_serializing_if = "Option::is_none")]
        k: Option<SessionKind>,
        /// This side's receive window.
        #[serde(skip_serializing_if = "Option::is_none")]
        w: Option<u64>,
        /// Whether this side inflates payloads of the session.
        #[serde(skip_serializing_if = "is_false")]
        za: bool,
    },
    /// A message of a session.
    Msg {
        /// The sequence number.
        seq: u64,
        /// The session.
        s: &'a str,
        /// How the payload is meant.
        pt: PayloadType,
    },
    /// Ends a session.
    Close {
        /// The sequence number.
        seq: u64,
        /// The session.
        s: &'a str,
        /// Why.
        code: &'a str,
    },
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde calls the predicate with a reference"
)]
const fn is_false(value: &bool) -> bool {
    !*value
}

impl OutboundHeader<'_> {
    /// The binary message with this header and `payload`.
    ///
    /// # Errors
    ///
    /// Refuses headers and payloads above the limits.
    pub fn encode(&self, payload: &[u8]) -> Result<Vec<u8>, HubError> {
        join_frame(&serde_json::to_vec(self)?, payload)
    }
}

#[cfg(test)]
mod tests;
