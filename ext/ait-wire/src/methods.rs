//! Every method a client uses, with its connection channel, its answer and its retry rules.

use std::time::Duration;

use serde_json::{Map, Value};

mod table;

/// Capabilities one connection of the split mode may declare.
pub const MAX_CHANNEL_CAPABILITIES: usize = 64;
/// How long a caller waits for an answer.
const REQUEST_TIMEOUT: Duration = Duration::from_mins(1);
/// How long an upload may take.
const UPLOAD_TIMEOUT: Duration = Duration::from_mins(30);
/// How much longer than the daemon this client waits for the end of a wait.
const WAIT_MARGIN: Duration = Duration::from_secs(5);

/// What an envelope of a method is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MethodKind {
    /// A request the daemon answers.
    Request,
    /// A notification without an answer.
    Event,
    /// The answer to a request of the daemon.
    Response,
}

/// One connection of the split mode, for daemons without `ait-rust-single-v1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Channel {
    /// Agents, providers, voice, session and creation.
    Agents = 0,
    /// The daemon, projects, workspaces and terminals.
    Workspaces = 1,
    /// Checkouts, files, uploads, forges and completion.
    Files = 2,
    /// Publication, shares, schedules, browser automation, notepads and side questions.
    Background = 3,
    /// Shared tasks, rules, storage, and rewinding and forking of turns.
    Extra = 4,
}

impl Channel {
    /// Every channel, in the order of its index.
    pub const ALL: [Self; 5] = [
        Self::Agents,
        Self::Workspaces,
        Self::Files,
        Self::Background,
        Self::Extra,
    ];

    /// The position of the channel in [`Channel::ALL`].
    #[must_use]
    pub const fn index(self) -> usize {
        self as usize
    }

    /// The capabilities the hello of this channel declares: its own methods, the release of its
    /// subscriptions and, on the first channel, the ping.
    #[must_use]
    pub fn capabilities(self) -> Vec<&'static str> {
        METHODS
            .iter()
            .filter(|spec| spec.channel == Some(self) || spec.name == RELEASE)
            .map(|spec| spec.name)
            .collect()
    }

    /// The channel a binary frame travels on, by its first byte. `None` for a part of a large
    /// message, which travels on the channel of that message's method, and for unknown frames.
    #[must_use]
    pub const fn of_binary(opcode: u8) -> Option<Self> {
        match opcode {
            0x01..=0x05 => Some(Self::Workspaces),
            0x10..=0x12 | 0x40..=0x42 => Some(Self::Files),
            _ => None,
        }
    }
}

/// How the client's own vocabulary names an answer. Results themselves carry no name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResponseName {
    /// The answer has no name: nobody waits for more than its arrival.
    Unnamed,
    /// A message of this type.
    Message(&'static str),
    /// A `status` message with this `status`.
    Status(&'static str),
}

/// A method and its rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MethodSpec {
    name: &'static str,
    kind: MethodKind,
    channel: Option<Channel>,
    response: ResponseName,
    retries_admission: bool,
    replay_safe: bool,
}

/// Closes a subscription; travels on the channel that opened it.
pub const RELEASE: &str = "subscription.release.request";

/// Methods of a connection made for tunnels alone; the main connection never declares them.
const TUNNEL_METHODS: [MethodSpec; 3] = [
    dedicated("browser.tunnel.open.request"),
    dedicated("browser.tunnel.read.request"),
    dedicated("browser.tunnel.write.request"),
];

pub use table::METHODS;

const fn spec(name: &'static str, kind: MethodKind, channel: Option<Channel>) -> MethodSpec {
    MethodSpec {
        name,
        kind,
        channel,
        response: ResponseName::Unnamed,
        retries_admission: matches!(kind, MethodKind::Request),
        replay_safe: false,
    }
}

const fn request(name: &'static str, channel: Channel) -> MethodSpec {
    spec(name, MethodKind::Request, Some(channel))
}

const fn event(name: &'static str, channel: Channel) -> MethodSpec {
    spec(name, MethodKind::Event, Some(channel))
}

const fn response(name: &'static str, channel: Channel) -> MethodSpec {
    spec(name, MethodKind::Response, Some(channel))
}

/// A tunnel moves bytes in order: no request of one is ever sent twice.
const fn dedicated(name: &'static str) -> MethodSpec {
    spec(name, MethodKind::Request, None).once()
}

impl MethodSpec {
    const fn answers(mut self, name: &'static str) -> Self {
        self.response = ResponseName::Message(name);
        self
    }

    const fn status(mut self, status: &'static str) -> Self {
        self.response = ResponseName::Status(status);
        self
    }

    const fn once(mut self) -> Self {
        self.retries_admission = false;
        self
    }

    const fn replayed(mut self) -> Self {
        self.replay_safe = true;
        self
    }

    /// The canonical method name, which is also its capability.
    #[must_use]
    pub const fn name(&self) -> &'static str {
        self.name
    }

    /// What an envelope of the method is.
    #[must_use]
    pub const fn kind(&self) -> MethodKind {
        self.kind
    }

    /// The channel of the split mode, or `None` for a method of a dedicated connection.
    #[must_use]
    pub const fn channel(&self) -> Option<Channel> {
        self.channel
    }

    /// The name of the answer.
    #[must_use]
    pub const fn response(&self) -> ResponseName {
        self.response
    }

    /// Whether a request a busy daemon refused before it did anything may be sent again.
    #[must_use]
    pub const fn retries_admission(&self) -> bool {
        self.retries_admission
    }

    /// Whether the request may be asked again after its connection was lost: it changes nothing
    /// that outlives the connection. Some of these open a subscription, so on the same connection
    /// a second request is not harmless.
    #[must_use]
    pub const fn replay_safe(&self) -> bool {
        self.replay_safe
    }

    /// Whether `requestId` is a field of the request itself, not only the caller's correlation:
    /// the permission a provider asked for, or the idempotency key of a side question.
    #[must_use]
    pub fn has_business_request_id(&self) -> bool {
        matches!(
            self.name,
            "agent.permission.resolve.request" | "agent.side_question.ask.request"
        )
    }

    /// How long to wait for the answer to a request with these parameters; `None` waits until the
    /// connection ends.
    #[must_use]
    pub fn timeout(&self, params: &Map<String, Value>) -> Option<Duration> {
        match self.name {
            "file.upload.request" => Some(UPLOAD_TIMEOUT),
            // The daemon itself waits as long as it is told, or until the agent finishes.
            "agent.finish.wait.request" => params
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .map(|wait| Duration::from_millis(wait).saturating_add(WAIT_MARGIN)),
            _ => Some(REQUEST_TIMEOUT),
        }
    }
}

/// The rules of `name`, or `None` for a method this client does not know.
#[must_use]
pub fn lookup(name: &str) -> Option<&'static MethodSpec> {
    METHODS
        .binary_search_by(|spec| spec.name.cmp(name))
        .ok()
        .and_then(|index| METHODS.get(index))
        .or_else(|| TUNNEL_METHODS.iter().find(|spec| spec.name == name))
}

/// The capabilities one connection declares when it carries everything.
#[must_use]
pub fn single_capabilities() -> Vec<&'static str> {
    METHODS.iter().map(MethodSpec::name).collect()
}

#[cfg(test)]
mod tests;
