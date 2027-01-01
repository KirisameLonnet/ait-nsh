//! Browser automation: an agent at the host uses a browser this client shows.
//!
//! The client registers with [`RegisterBrowserHost`]. The host then calls
//! `browser.automation.execute.request` with [`ExecuteRequest`], and the client answers with
//! `browser.automation.execute.response` and [`ExecuteResponse`].

pub mod command;
pub mod result;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use url::Url;
use uuid::{Uuid, Variant};

use self::command::{BrowserCommand, CommandName};
use self::result::ExecuteResponse;

/// The most calls waiting at one browser host.
pub const MAX_PENDING_CALLS: usize = 128;
/// The most tabs one list may hold.
pub const MAX_LISTED_TABS: usize = 4096;
/// Registers a browser host: [`RegisterBrowserHost`], answered by a `subscriptionId`.
pub const REGISTER: &str = "browser.host.register.request";
/// The host's call: [`ExecuteRequest`].
pub const EXECUTE: &str = "browser.automation.execute.request";
/// The client's answer: [`ExecuteResponse`].
pub const EXECUTE_RESPONSE: &str = "browser.automation.execute.response";

/// A field of a command has an invalid value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum InvalidField {
    /// Not an id a tab can have.
    #[error("browserId must be an id of an open tab")]
    BrowserId,
    /// Not a reference of a snapshot.
    #[error("a ref looks like @e12")]
    ElementRef,
    /// Not an address of the web.
    #[error("the URL must use http or https")]
    HttpUrl,
    /// Not exactly one thing to wait for.
    #[error("wait needs exactly one of text or url")]
    WaitCondition,
    /// A number is outside its range.
    #[error("a number is out of range")]
    OutOfRange,
    /// A text or a list is empty.
    #[error("a required value is empty")]
    Empty,
}

/// A tab: a random UUID, or the older form of time and random number.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct BrowserId(String);

impl BrowserId {
    /// The id of a new tab.
    #[must_use]
    pub fn generate() -> Self {
        Self(crate::id::new_id())
    }

    /// The id as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for BrowserId {
    type Error = InvalidField;

    fn try_from(value: String) -> Result<Self, InvalidField> {
        let uuid = value.len() == 36
            && Uuid::parse_str(&value)
                .is_ok_and(|id| id.get_version_num() == 4 && id.get_variant() == Variant::RFC4122);
        // Desktop clients once used the time and a random number.
        let legacy = || {
            value.split_once('-').is_some_and(|(time, random)| {
                time.len() >= 13
                    && time.bytes().all(|byte| byte.is_ascii_digit())
                    && !random.is_empty()
                    && random.bytes().all(|byte| byte.is_ascii_hexdigit())
            })
        };
        if uuid || legacy() {
            Ok(Self(value))
        } else {
            Err(InvalidField::BrowserId)
        }
    }
}

impl From<BrowserId> for String {
    fn from(id: BrowserId) -> Self {
        id.0
    }
}

/// An element of the last snapshot, such as `@e12`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ElementRef(String);

impl ElementRef {
    /// The reference with this number.
    #[must_use]
    pub fn new(number: u32) -> Self {
        Self(format!("@e{number}"))
    }

    /// The reference as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ElementRef {
    type Error = InvalidField;

    fn try_from(value: String) -> Result<Self, InvalidField> {
        let digits = value.strip_prefix("@e").unwrap_or_default();
        if !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()) {
            Ok(Self(value))
        } else {
            Err(InvalidField::ElementRef)
        }
    }
}

impl From<ElementRef> for String {
    fn from(reference: ElementRef) -> Self {
        reference.0
    }
}

/// An address with `http` or `https`, kept as it was written.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct HttpUrl(String);

impl HttpUrl {
    /// The address as text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for HttpUrl {
    type Error = InvalidField;

    fn try_from(value: String) -> Result<Self, InvalidField> {
        let valid = Url::parse(&value)
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host());
        if valid {
            Ok(Self(value))
        } else {
            Err(InvalidField::HttpUrl)
        }
    }
}

impl From<HttpUrl> for String {
    fn from(url: HttpUrl) -> Self {
        url.0
    }
}

/// Offers this client's browser to agents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterBrowserHost {
    host_kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace_scoped: Option<bool>,
    supported_commands: Vec<CommandName>,
}

impl RegisterBrowserHost {
    /// Describes the browser. [`crate::envelope::encode_message`] leaves `workspaceScoped` out for
    /// hosts that do not know it.
    ///
    /// # Arguments
    ///
    /// * `host_kind` - A name for diagnostics.
    /// * `workspace_scoped` - Whether calls carry their workspace and are kept to it.
    /// * `supported_commands` - Only what this platform can do.
    ///
    /// # Errors
    ///
    /// [`InvalidField::Empty`] without a name or without commands.
    pub fn new(
        host_kind: &str,
        workspace_scoped: bool,
        supported_commands: Vec<CommandName>,
    ) -> Result<Self, InvalidField> {
        if host_kind.is_empty() || supported_commands.is_empty() {
            return Err(InvalidField::Empty);
        }
        Ok(Self {
            host_kind: host_kind.to_owned(),
            workspace_scoped: workspace_scoped.then_some(true),
            supported_commands,
        })
    }
}

/// A call of the host. Unknown fields are refused, so no condition is ever overlooked.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecuteRequest {
    /// The registration it comes through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscription_id: Option<String>,
    /// Correlates the answer.
    pub request_id: String,
    /// The agent that asks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    /// The directory the agent works in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// The workspace the agent works in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// What to do.
    pub command: BrowserCommand,
}

impl ExecuteRequest {
    /// Whether the host will take `response` as an answer: a success must name the command and,
    /// if the command has one, the tab.
    #[must_use]
    pub fn accepts(&self, response: &ExecuteResponse) -> bool {
        let ExecuteResponse::Success { result, .. } = response else {
            return true;
        };
        result.name() == self.command.name()
            && self
                .command
                .browser_id()
                .is_none_or(|id| result.browser_id() == Some(id))
    }
}

#[cfg(test)]
mod tests;
