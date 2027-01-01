//! JSON payloads of the Hub: hosts, redirects and answers of the center.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use url::{Host, Url};

use super::{HubError, MAX_SAFE_INTEGER};
use crate::lenient;

/// Whether a host can be reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostState {
    /// It has a link.
    Online,
    /// It lost its link and may resume it.
    Reconnecting,
    /// It has no link.
    Offline,
}

/// A host of the account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HubHost {
    /// The host.
    pub host_id: String,
    /// Its node, the target of a session.
    #[serde(default)]
    pub node_id: Option<String>,
    /// Its daemon's lasting identity.
    #[serde(default)]
    pub server_id: Option<String>,
    /// Its daemon's process.
    #[serde(default)]
    pub instance_id: Option<String>,
    /// The name shown to the user.
    #[serde(default)]
    pub name: String,
    /// The machine's name.
    #[serde(default)]
    pub hostname: Option<String>,
    /// The operating system.
    #[serde(default)]
    pub platform: Option<String>,
    /// The version of Ait there.
    #[serde(default)]
    pub app_version: Option<String>,
    /// Whether it can be reached.
    pub state: HostState,
    /// Since when it cannot, as an RFC 3339 time.
    #[serde(default)]
    pub offline_since: Option<String>,
    /// Features of its link.
    #[serde(default)]
    pub f: Vec<String>,
    /// The data plane that serves it, when that is another one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dp: Option<String>,
    /// That data plane's Hub; not checked yet, see [`HubHost::route`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_url: Option<String>,
    /// That data plane's API; not checked yet, see [`HubHost::route`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub center: Option<String>,
}

impl HubHost {
    /// The other data plane that serves this host, or `None` when this link's does.
    #[must_use]
    pub fn route(&self) -> Option<HubRoute> {
        HubRoute::new(self.center.as_deref()?, self.hub_url.as_deref()?)
    }
}

/// A data plane, with addresses that are safe to connect to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HubRoute {
    /// Its API: `https`, or `http` on this machine.
    pub center: String,
    /// Its Hub: `wss`, or `ws` on this machine.
    pub hub_url: String,
}

impl HubRoute {
    /// Checks the two addresses. Neither may hold credentials, a query or a fragment.
    #[must_use]
    pub fn new(center: &str, hub_url: &str) -> Option<Self> {
        Some(Self {
            center: endpoint(center, "https", "http")?,
            hub_url: endpoint(hub_url, "wss", "ws")?,
        })
    }
}

fn endpoint(value: &str, secure: &str, local: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    let plain = url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    let loopback = match url.host()? {
        Host::Domain(name) => name == "localhost",
        Host::Ipv4(address) => address.is_loopback(),
        Host::Ipv6(address) => address.is_loopback(),
    };
    let allowed = url.scheme() == secure || (url.scheme() == local && loopback);
    (plain && allowed).then(|| url.as_str().trim_end_matches('/').to_owned())
}

/// Where to open a session the center refused with the code `redirect`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedirectTarget {
    /// The data plane to connect to.
    pub route: HubRoute,
    /// The node to open there.
    pub node: String,
    /// The version of this location; a higher one is newer.
    pub epoch: u64,
}

impl RedirectTarget {
    /// Reads `close.redirect`, or `None` when it is malformed or not safe to follow.
    #[must_use]
    pub fn parse(value: &Value) -> Option<Self> {
        let text = |key| value.get(key).and_then(Value::as_str);
        Some(Self {
            route: HubRoute::new(text("center")?, text("hub_url")?)?,
            node: text("node").filter(|node| !node.is_empty())?.to_owned(),
            epoch: value
                .get("epoch")?
                .as_u64()
                .filter(|epoch| *epoch <= MAX_SAFE_INTEGER)?,
        })
    }
}

/// The payload of a `hosts` frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostsUpdate {
    /// All hosts.
    Full(Vec<HubHost>),
    /// Changes to the directory of the version before. Drop it, and all that follow until the next
    /// full one, when that is not the version at hand.
    Delta {
        /// New and changed hosts.
        upsert: Vec<HubHost>,
        /// Removed hosts.
        remove: Vec<String>,
    },
}

#[derive(Deserialize)]
struct RawFull {
    hosts: Vec<Value>,
}

#[derive(Deserialize)]
struct RawDelta {
    #[serde(default, deserialize_with = "lenient::list")]
    upsert: Vec<Value>,
    #[serde(default, deserialize_with = "lenient::list")]
    remove: Vec<String>,
}

impl HostsUpdate {
    /// Reads the payload; `full` comes from the header. Hosts that cannot be read are left out.
    ///
    /// # Errors
    ///
    /// Fails when the payload is not a host list. Ignore the frame then.
    pub fn parse(payload: &[u8], full: bool) -> Result<Self, HubError> {
        if full {
            let RawFull { hosts } = serde_json::from_slice(payload)?;
            return Ok(Self::Full(readable(hosts)));
        }
        let RawDelta { upsert, remove } = serde_json::from_slice(payload)?;
        Ok(Self::Delta {
            upsert: readable(upsert),
            remove,
        })
    }
}

fn readable(hosts: Vec<Value>) -> Vec<HubHost> {
    hosts
        .into_iter()
        .filter_map(|host| serde_json::from_value::<HubHost>(host).ok())
        .filter(|host| !host.host_id.is_empty())
        .collect()
}

/// The center refused a call, or its answer made no sense.
#[derive(Debug, Clone, PartialEq, Eq, Error, Deserialize)]
#[error("{message} ({code})")]
pub struct CallError {
    /// The center's code, or `invalid_reply`.
    pub code: String,
    /// The center's explanation.
    pub message: String,
}

#[derive(Deserialize)]
struct RawReply {
    // Tells `"result": null` from no result at all.
    #[serde(default, deserialize_with = "present")]
    result: Option<Value>,
    #[serde(default)]
    error: Option<CallError>,
}

fn present<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

/// Reads the payload of a `reply` frame.
///
/// # Errors
///
/// The center's error, or `invalid_reply` when there is neither a result nor an error.
pub fn parse_reply(payload: &[u8]) -> Result<Value, CallError> {
    let invalid = || CallError {
        code: "invalid_reply".to_owned(),
        message: "The center's reply is invalid.".to_owned(),
    };
    let reply: RawReply = serde_json::from_slice(payload).map_err(|_| invalid())?;
    match reply {
        RawReply {
            error: Some(error), ..
        } => Err(error),
        RawReply { result, .. } => result.ok_or_else(invalid),
    }
}

#[cfg(test)]
mod tests;
