//! The client of the Hub (`ait-hub-v1`): one persistent link per account, the sessions on it and
//! the links beside it (other data planes, bulk downloads).
//!
//! The frames are [`ait_wire::hub`]'s. The behaviour and its numbers follow
//! `vendor/ait/packages/client/src/hub/link.ts` and `session.ts`. The Hub terminates TLS and sees
//! what it relays.

use std::rc::Rc;
use std::time::Duration;

use ait_wire::hub::HubLane;
use serde::Deserialize;
use serde_json::Value;

use crate::CoreError;
use crate::bridge::{LocalFuture, Secret};
use crate::net::SocketDialer;

mod link;
mod session;

pub(crate) use link::{Link, LinkOptions};
pub(crate) use session::HubSocket;

/// A one-use credential for the Hub, from the center that issued it. The issuer has checked
/// that the center advertises every required feature.
pub(crate) struct Ticket {
    pub(crate) center_url: String,
    #[expect(clippy::struct_field_names, reason = "the name the protocol gives it")]
    pub(crate) ticket: Secret,
    /// The center's `hub_features`; optional ones are announced only when it lists them.
    pub(crate) features: Vec<String>,
}

/// Why no ticket came.
pub(crate) struct TicketError {
    /// The HTTP status, when the center answered.
    pub(crate) status: Option<u16>,
    pub(crate) error: CoreError,
}

/// Issues tickets.
pub(crate) trait Tickets {
    fn ticket(&self, lane: HubLane) -> LocalFuture<'static, Result<Ticket, TicketError>>;
}

/// The dialer of one WebSocket of the Hub: its URL and its credential.
pub(crate) type HubDial = Rc<dyn Fn(&str, &Secret) -> Rc<dyn SocketDialer>>;

/// The platform's way to the Hub: native stacks send the credential as a Bearer header,
/// browsers as a subprotocol.
pub(crate) fn platform_dial() -> HubDial {
    Rc::new(|url, credential| {
        let config = if cfg!(target_arch = "wasm32") {
            crate::net::DialConfig::Tcp {
                url: url.to_owned(),
                token: None,
                subprotocols: vec![format!("ait.ticket.{}", credential.expose())],
            }
        } else {
            crate::net::DialConfig::Tcp {
                url: url.to_owned(),
                token: Some(credential.clone()),
                subprotocols: Vec::new(),
            }
        };
        config.into_dialer()
    })
}

/// How far a link is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum LinkPhase {
    /// Not started, or stopped.
    #[default]
    Stopped,
    /// Getting a ticket or making the first handshake of a new link.
    Connecting,
    /// Welcomed on the current connection.
    Online,
    /// Within the grace period and resuming; sessions stay open.
    Reconnecting,
    /// The last attempt failed and a retry is scheduled.
    Unavailable,
}

/// What the user looks at, for `state` frames.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct HubPresence {
    pub(crate) visible: bool,
    pub(crate) host: Option<String>,
    pub(crate) agent: Option<String>,
    pub(crate) terminal: Option<String>,
}

/// A resource another account shares with this one. Its `permission` field on the wire is a
/// placeholder: only the guest handshake tells what the guest may do.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HubShare {
    pub(crate) share_id: String,
    pub(crate) host_id: String,
    pub(crate) node_id: String,
    pub(crate) host_name: String,
    /// `node`, `project`, `workspace` or `agent`.
    pub(crate) resource_kind: String,
    /// The shared resource on its host; empty for a whole node.
    #[serde(default)]
    pub(crate) resource_key: String,
    /// What the sharer calls it.
    #[serde(default)]
    pub(crate) display_name: Option<String>,
}

/// The shares of a `share_presence` payload; unreadable ones are left out.
pub(crate) fn parse_shares(payload: &[u8]) -> Option<Vec<HubShare>> {
    let mut value: Value = serde_json::from_slice(payload).ok()?;
    let Value::Array(items) = value.get_mut("shares")?.take() else {
        return None;
    };
    Some(
        items
            .into_iter()
            .filter_map(|item| serde_json::from_value::<HubShare>(item).ok())
            .filter(|share| !share.share_id.is_empty() && !share.node_id.is_empty())
            .collect(),
    )
}

/// A point of the clock that timers use; a paused test clock moves it.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
pub(crate) struct Deadline {
    #[cfg(not(target_arch = "wasm32"))]
    at: tokio::time::Instant,
    #[cfg(target_arch = "wasm32")]
    at: f64,
}

impl Deadline {
    pub(crate) fn now() -> Self {
        Self {
            #[cfg(not(target_arch = "wasm32"))]
            at: tokio::time::Instant::now(),
            #[cfg(target_arch = "wasm32")]
            at: crate::time::now_ms(),
        }
    }

    pub(crate) fn after(duration: Duration) -> Self {
        let now = Self::now();
        Self {
            #[cfg(not(target_arch = "wasm32"))]
            at: now.at + duration,
            #[cfg(target_arch = "wasm32")]
            at: now.at + duration.as_secs_f64() * 1000.0,
        }
    }

    /// The time left; zero once it has passed.
    pub(crate) fn left(self) -> Duration {
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.at
                .saturating_duration_since(tokio::time::Instant::now())
        }
        #[cfg(target_arch = "wasm32")]
        {
            Duration::from_secs_f64((self.at - crate::time::now_ms()).max(0.0) / 1000.0)
        }
    }

    pub(crate) fn passed(self) -> bool {
        self.left().is_zero()
    }
}

#[cfg(test)]
mod tests;
