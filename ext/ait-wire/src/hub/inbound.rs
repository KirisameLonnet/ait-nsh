//! Frames the Hub sends to a client.

use std::borrow::Cow;
use std::fmt;

use serde::de::Error as _;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

use super::inflate::inflate;
use super::{HubError, MAX_PAYLOAD_BYTES, MAX_SAFE_INTEGER, PayloadType, split_frame};
use crate::lenient;

/// The secret that resumes a link. Its `Debug` says nothing, so a logged frame does not leak it.
#[derive(Clone, PartialEq, Eq)]
pub struct ResumeToken(String);

impl ResumeToken {
    /// The secret itself.
    #[must_use]
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for ResumeToken {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ResumeToken(..)")
    }
}

impl<'de> Deserialize<'de> for ResumeToken {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        text(deserializer).map(Self)
    }
}

/// The answer to `hello`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Welcome {
    /// The link.
    #[serde(deserialize_with = "text")]
    pub link: String,
    /// Whether the link of `hello.resume` goes on.
    pub resumed: bool,
    /// The last sequence number the center received.
    #[serde(deserialize_with = "count")]
    pub recv: u64,
    /// The secret that resumes the link; absent when it was resumed.
    #[serde(default)]
    pub resume_token: Option<ResumeToken>,
    /// This client's node.
    #[serde(deserialize_with = "text")]
    pub node_id: String,
    /// How long a lost link can be resumed.
    #[serde(deserialize_with = "count")]
    pub grace_seconds: u64,
    /// How often to send a `ping`.
    #[serde(default, deserialize_with = "lenient::optional")]
    pub ping_seconds: Option<u64>,
    /// The most bytes of a payload.
    #[serde(default, deserialize_with = "lenient::optional")]
    pub max_payload: Option<u64>,
    /// Methods `call` may use.
    #[serde(default)]
    pub center_methods: Vec<String>,
    /// Enabled features.
    #[serde(default)]
    pub f: Vec<String>,
    /// The default window of a session.
    #[serde(default)]
    pub win: Option<u64>,
}

impl Welcome {
    /// The features of `required` that the center did not enable.
    #[must_use]
    pub fn missing_features<'a>(&self, required: &[&'a str]) -> Vec<&'a str> {
        required
            .iter()
            .copied()
            .filter(|feature| !self.f.iter().any(|enabled| enabled == feature))
            .collect()
    }

    /// The most bytes a compressed payload of this link may grow to.
    #[must_use]
    pub fn inflate_limit(&self) -> usize {
        self.max_payload
            .and_then(|limit| usize::try_from(limit).ok())
            .filter(|limit| *limit > 0)
            .map_or(MAX_PAYLOAD_BYTES, |limit| limit.min(MAX_PAYLOAD_BYTES))
    }
}

/// The header of a frame from the Hub. Variants with `seq` must be acknowledged.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum InboundHeader {
    /// The link is ready.
    Welcome(Welcome),
    /// The center received everything up to a sequence number.
    Ack {
        /// The last sequence number.
        #[serde(deserialize_with = "count")]
        a: u64,
    },
    /// Answers a `ping`.
    Pong {
        /// The number of the ping.
        #[serde(deserialize_with = "count")]
        n: u64,
    },
    /// The link failed.
    Error {
        /// Why.
        #[serde(deserialize_with = "text")]
        code: String,
    },
    /// Someone opens a session to this node. Access clients ignore it.
    Open {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The session.
        #[serde(deserialize_with = "text")]
        s: String,
    },
    /// The host accepted a session. The payload is its first message, if any.
    Accept {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The session.
        #[serde(deserialize_with = "text")]
        s: String,
        /// The peer's receive window.
        #[serde(default)]
        w: Option<u64>,
        /// Whether the peer inflates payloads.
        #[serde(default)]
        za: bool,
        /// Whether the payload is compressed.
        #[serde(default)]
        z: bool,
    },
    /// A message of a session, or a broadcast without one.
    Msg {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The session.
        #[serde(default, deserialize_with = "optional_text")]
        s: Option<String>,
        /// How the payload is meant, once inflated.
        pt: PayloadType,
        /// Whether the payload is compressed.
        #[serde(default)]
        z: bool,
    },
    /// A session ended.
    Close {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The session.
        #[serde(deserialize_with = "text")]
        s: String,
        /// Why.
        #[serde(default)]
        code: String,
        /// With the code `redirect`, where to go; read it with
        /// [`super::directory::RedirectTarget::parse`].
        #[serde(default)]
        redirect: Option<Value>,
    },
    /// The peer of a session allows sending up to a total.
    Credit {
        /// The session.
        #[serde(deserialize_with = "text")]
        s: String,
        /// The total of bytes allowed since the session opened.
        #[serde(deserialize_with = "count")]
        c: u64,
    },
    /// The account's hosts; read the payload with [`super::directory::HostsUpdate::parse`].
    Hosts {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The version of the directory after this update.
        #[serde(deserialize_with = "count")]
        ver: u64,
        /// Whether the payload is the whole directory.
        #[serde(default)]
        full: bool,
    },
    /// The account's groups, as a JSON payload.
    Groups {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
    },
    /// Who uses the account's shares, as a JSON payload.
    SharePresence {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
    },
    /// A private signal to a desktop application, as a JSON payload.
    Desktop {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
    },
    /// Answers a `call`; read the payload with [`super::directory::parse_reply`].
    Reply {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The id of the call.
        #[serde(deserialize_with = "text")]
        id: String,
    },
    /// An event of a host, with its parameters as a JSON payload.
    Event {
        /// The sequence number.
        #[serde(deserialize_with = "count")]
        seq: u64,
        /// The subscription.
        #[serde(deserialize_with = "text")]
        sub: String,
        /// Where to continue the subscription.
        #[serde(deserialize_with = "count")]
        cursor: u64,
        /// The host.
        #[serde(deserialize_with = "text")]
        host_id: String,
        /// The event.
        #[serde(deserialize_with = "text")]
        event_id: String,
        /// What the event is about.
        #[serde(default, deserialize_with = "optional_text")]
        resource_id: Option<String>,
        /// The method of the event.
        #[serde(deserialize_with = "text")]
        method: String,
    },
    /// A frame of a newer center. Ignore it.
    #[serde(other)]
    Unknown,
}

impl InboundHeader {
    /// The sequence number, for frames that have one.
    #[must_use]
    pub const fn seq(&self) -> Option<u64> {
        match self {
            Self::Open { seq, .. }
            | Self::Accept { seq, .. }
            | Self::Msg { seq, .. }
            | Self::Close { seq, .. }
            | Self::Hosts { seq, .. }
            | Self::Groups { seq }
            | Self::SharePresence { seq }
            | Self::Desktop { seq }
            | Self::Reply { seq, .. }
            | Self::Event { seq, .. } => Some(*seq),
            Self::Welcome(_)
            | Self::Ack { .. }
            | Self::Pong { .. }
            | Self::Error { .. }
            | Self::Credit { .. }
            | Self::Unknown => None,
        }
    }

    const fn is_compressed(&self) -> bool {
        matches!(
            self,
            Self::Accept { z: true, .. }
                | Self::Msg {
                    z: true,
                    s: Some(_),
                    ..
                }
        )
    }
}

/// One frame from the Hub.
#[derive(Debug, Clone, PartialEq)]
pub struct InboundFrame<'a> {
    /// What the frame is.
    pub header: InboundHeader,
    /// The payload as it arrived. Credit counts these bytes, not the inflated ones.
    pub payload: &'a [u8],
}

impl<'a> InboundFrame<'a> {
    /// Reads a binary message.
    ///
    /// # Errors
    ///
    /// Fails for frames that are cut short or too large, and for invalid headers of known kinds.
    pub fn decode(bytes: &'a [u8]) -> Result<Self, HubError> {
        let (header, payload) = split_frame(bytes)?;
        Ok(Self {
            header: serde_json::from_slice(header)?,
            payload,
        })
    }

    /// The payload, inflated when it is compressed. A failure ends only its session.
    ///
    /// # Arguments
    ///
    /// * `inflate_limit` - [`Welcome::inflate_limit`] when the session was opened with `za`, else
    ///   `None`.
    ///
    /// # Errors
    ///
    /// Fails for a compressed payload that is corrupt, too large or was not offered.
    pub fn content(&self, inflate_limit: Option<usize>) -> Result<Cow<'a, [u8]>, HubError> {
        if !self.header.is_compressed() {
            return Ok(Cow::Borrowed(self.payload));
        }
        let limit = inflate_limit.ok_or(HubError::UnexpectedDeflate)?;
        inflate(self.payload, limit).map(Cow::Owned)
    }
}

/// An integer every JSON implementation reads the same.
fn count<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    let value = u64::deserialize(deserializer)?;
    if value > MAX_SAFE_INTEGER {
        return Err(D::Error::custom("integer is not safe"));
    }
    Ok(value)
}

fn text<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if value.is_empty() {
        return Err(D::Error::custom("text is empty"));
    }
    Ok(value)
}

fn optional_text<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    let value = Option::<String>::deserialize(deserializer)?;
    if value.as_deref() == Some("") {
        return Err(D::Error::custom("text is empty"));
    }
    Ok(value)
}

#[cfg(test)]
mod tests;
