//! The JSON envelopes of a daemon connection: requests, answers, errors, events and host calls.

use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;

use crate::capabilities::server;
use crate::events::{session_event_kind, session_event_method};
use crate::handshake::{ServerHello, ServerInfo};
use crate::id::{new_id, valid_id};
use crate::methods::{self, MethodKind, MethodSpec, ResponseName};

/// The most requests that may wait for an answer on one connection.
pub const MAX_PENDING_REQUESTS: usize = 256;
/// The most bytes of one message; a longer one goes in chunks ([`crate::frames::chunk`]).
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;

/// The host call this client can answer.
const BROWSER_EXECUTE: &str = "browser.automation.execute.request";

/// Why an envelope could not be made or read.
#[derive(Debug, Error)]
pub enum EnvelopeError {
    /// The method is not in the client's table.
    #[error("unknown method `{0}`")]
    UnknownMethod(String),
    /// The parameters are not a JSON object.
    #[error("parameters must be a JSON object")]
    ParamsNotObject,
    /// The request id is empty, too long or has control characters.
    #[error("invalid request id")]
    InvalidRequestId,
    /// The method needs a request id and none was given.
    #[error("`{0}` needs a request id")]
    MissingRequestId(&'static str),
    /// The text is not JSON, or a field has the wrong type.
    #[error("malformed message: {0}")]
    Json(#[from] serde_json::Error),
    /// The envelope lacks a field of its type.
    #[error("the {kind} envelope has no `{field}`")]
    MissingField {
        /// The type of the envelope.
        kind: &'static str,
        /// The missing field.
        field: &'static str,
    },
    /// The envelope has a type this client does not expect.
    #[error("unexpected envelope type `{0}`")]
    UnexpectedType(String),
}

/// A daemon's stable error code. Unknown codes pass through unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ErrorCode(String);

impl ErrorCode {
    /// A budget is used up; nothing was done.
    pub const RESOURCE_EXHAUSTED: &str = "resource_exhausted";
    /// A capability is unknown or was not negotiated.
    pub const UNSUPPORTED_CAPABILITY: &str = "unsupported_capability";
    /// The message or its parameters are invalid.
    pub const INVALID_MESSAGE: &str = "invalid_message";
    /// The method exists but does nothing yet.
    pub const NOT_IMPLEMENTED: &str = "not_implemented";
    /// The daemon is stopping.
    pub const SERVER_DRAINING: &str = "server_draining";
    /// An idempotency key was used before with other parameters.
    pub const IDEMPOTENCY_CONFLICT: &str = "idempotency_conflict";
    /// A guest may not do this.
    pub const FORBIDDEN: &str = "forbidden";

    /// Wraps a code.
    #[must_use]
    pub fn new(code: impl Into<String>) -> Self {
        Self(code.into())
    }

    /// The code as it is on the wire.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl PartialEq<str> for ErrorCode {
    fn eq(&self, other: &str) -> bool {
        self.0 == other
    }
}

impl PartialEq<&str> for ErrorCode {
    fn eq(&self, other: &&str) -> bool {
        self.0 == *other
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientEnvelope<'a> {
    Request {
        request_id: &'a str,
        method: &'a str,
        params: &'a Map<String, Value>,
    },
    Event {
        method: &'a str,
        params: &'a Map<String, Value>,
    },
    Response {
        method: &'a str,
        params: &'a Map<String, Value>,
        request_id: &'a str,
    },
}

/// A message ready to send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutgoingMessage {
    /// The rules of its method.
    pub spec: &'static MethodSpec,
    /// Correlates the answer; `None` for an event.
    pub request_id: Option<String>,
    /// The text of the WebSocket message.
    pub text: String,
}

/// Turns typed parameters into the object an envelope carries.
///
/// # Errors
///
/// [`EnvelopeError::ParamsNotObject`] when `params` is not an object, and
/// [`EnvelopeError::Json`] when it cannot be serialized.
pub fn to_params(params: &impl Serialize) -> Result<Map<String, Value>, EnvelopeError> {
    match serde_json::to_value(params)? {
        Value::Object(params) => Ok(params),
        _ => Err(EnvelopeError::ParamsNotObject),
    }
}

/// Encodes a request, an event or an answer to a host call.
///
/// `params` may still hold the `type` and `requestId` of the protocol's schemas: they belong to
/// the envelope and are taken out. `requestId` stays where it is a field of the request itself, and
/// in answers to host calls.
///
/// # Arguments
///
/// * `method` - The canonical method name.
/// * `request_id` - The id to correlate with; `None` takes `requestId` of `params`, or a new one.
/// * `params` - The method's parameters.
/// * `host` - The daemon, whose features decide about optional fields.
///
/// # Errors
///
/// Refuses unknown methods, invalid ids, and an answer or a business request without an id.
pub fn encode_message(
    method: &str,
    request_id: Option<&str>,
    mut params: Map<String, Value>,
    host: &ServerInfo,
) -> Result<OutgoingMessage, EnvelopeError> {
    let spec =
        methods::lookup(method).ok_or_else(|| EnvelopeError::UnknownMethod(method.to_owned()))?;
    params.remove("type");
    let inner = match params.remove("requestId") {
        Some(Value::String(id)) if !id.is_empty() => Some(id),
        _ => None,
    };
    let id = correlation(spec, request_id, inner.as_deref())?;
    if spec.has_business_request_id() || spec.kind() == MethodKind::Response {
        let inner = inner
            .or_else(|| request_id.map(str::to_owned))
            .ok_or(EnvelopeError::MissingRequestId(spec.name()))?;
        params.insert("requestId".to_owned(), Value::String(inner));
    }
    adapt_params(spec, id.as_deref(), &mut params, host);
    let method = spec.name();
    let params = &params;
    let envelope = match (spec.kind(), id.as_deref()) {
        (MethodKind::Request, Some(request_id)) => ClientEnvelope::Request {
            request_id,
            method,
            params,
        },
        (MethodKind::Response, Some(request_id)) => ClientEnvelope::Response {
            method,
            params,
            request_id,
        },
        (MethodKind::Event, _) => ClientEnvelope::Event { method, params },
        (MethodKind::Request | MethodKind::Response, None) => {
            return Err(EnvelopeError::MissingRequestId(method));
        }
    };
    let text = serde_json::to_string(&envelope)?;
    Ok(OutgoingMessage {
        spec,
        request_id: id,
        text,
    })
}

/// The id of the envelope: the caller's, else the one inside the parameters, else a new one. An
/// event has none.
fn correlation(
    spec: &MethodSpec,
    given: Option<&str>,
    inner: Option<&str>,
) -> Result<Option<String>, EnvelopeError> {
    if spec.kind() == MethodKind::Event {
        return Ok(None);
    }
    if let Some(id) = given {
        return valid_id(id)
            .then(|| Some(id.to_owned()))
            .ok_or(EnvelopeError::InvalidRequestId);
    }
    match (spec.kind(), inner) {
        (MethodKind::Response, None) => Err(EnvelopeError::MissingRequestId(spec.name())),
        (MethodKind::Request | MethodKind::Event, None) => Ok(Some(new_id())),
        (_, Some(id)) if valid_id(id) => Ok(Some(id.to_owned())),
        // A provider chose this id; it may be any string and need not correlate anything.
        (_, Some(_)) if spec.has_business_request_id() => Ok(Some(new_id())),
        (_, Some(_)) => Err(EnvelopeError::InvalidRequestId),
    }
}

/// Applies the few differences between the protocol's schemas and the wire.
fn adapt_params(
    spec: &MethodSpec,
    id: Option<&str>,
    params: &mut Map<String, Value>,
    host: &ServerInfo,
) {
    match spec.name() {
        "connection.ping" => {
            if let Some(id) = id {
                params.insert("nonce".to_owned(), Value::from(id));
            }
        }
        "browser.host.register.request" if !host.has_feature(server::WORKSPACE_BROWSER_TOOLS) => {
            params.remove("workspaceScoped");
        }
        "session.events.set_subscription.request" => {
            if let Some(Value::Array(events)) = params.get_mut("events") {
                for event in events {
                    if let Value::String(name) = event {
                        *event = Value::from(session_event_kind(name));
                    }
                }
            }
        }
        _ => {}
    }
}

/// An error a daemon answered with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ErrorReply {
    /// The request it answers. `None` when an event was refused or no request was read; the
    /// connection stays usable either way.
    pub request_id: Option<String>,
    /// The stable code.
    pub code: ErrorCode,
    /// A safe explanation; the code when the daemon gave none.
    pub message: String,
    /// Whether the same request may work later.
    pub retryable: bool,
}

/// A request the daemon sends to the client. Answer it with [`encode_message`].
#[derive(Debug, Clone, PartialEq)]
pub struct HostCall {
    /// Correlates the answer.
    pub request_id: String,
    /// The method called.
    pub method: String,
    /// All parameters, `requestId` included.
    pub params: Value,
}

/// A message from a daemon.
#[derive(Debug, Clone, PartialEq)]
pub enum ServerMessage {
    /// The hello was accepted.
    Hello(Box<ServerHello>),
    /// A request succeeded.
    Response {
        /// The request it answers.
        request_id: String,
        /// The method's result.
        result: Value,
    },
    /// A request or an event failed.
    Error(ErrorReply),
    /// Something happened.
    Event {
        /// The canonical method.
        method: String,
        /// The event's parameters.
        params: Value,
    },
    /// The daemon asks the client to do something.
    HostCall(HostCall),
    /// The daemon took a chunk of a large message.
    ChunkAck {
        /// The id of the chunked message.
        id: u32,
        /// How many of its bytes have arrived.
        offset: u32,
    },
    /// The daemon took a frame of an upload.
    UploadAck {
        /// The upload.
        request_id: String,
        /// The file opcode it acknowledges, `0x10` to `0x12`.
        opcode: u8,
    },
}

/// All envelopes at once, so a message is parsed in one pass.
#[derive(Deserialize)]
struct RawEnvelope {
    #[serde(rename = "type")]
    kind: String,
    request_id: Option<String>,
    method: Option<String>,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    result: Value,
    code: Option<ErrorCode>,
    message: Option<String>,
    retryable: Option<bool>,
    info: Option<ServerInfo>,
    negotiated_capabilities: Option<Vec<String>>,
    connection_id: Option<String>,
    share_permission: Option<Value>,
}

#[derive(Deserialize)]
struct ChunkAckParams {
    id: u32,
    offset: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadAckParams {
    request_id: String,
    opcode: u8,
}

/// Reads one text message of a daemon.
///
/// # Errors
///
/// Fails for text that is not an envelope of a daemon. The connection cannot be trusted after
/// that and should be closed.
pub fn decode_message(text: &str) -> Result<ServerMessage, EnvelopeError> {
    let raw: RawEnvelope = serde_json::from_str(text)?;
    match raw.kind.as_str() {
        "server_info" => Ok(ServerMessage::Hello(Box::new(ServerHello {
            info: required(raw.info, "server_info", "info")?,
            negotiated_capabilities: required(
                raw.negotiated_capabilities,
                "server_info",
                "negotiated_capabilities",
            )?,
            connection_id: raw.connection_id,
            share_permission: raw.share_permission,
        }))),
        "response" => Ok(ServerMessage::Response {
            request_id: required(raw.request_id, "response", "request_id")?,
            result: raw.result,
        }),
        "error" => {
            let code = required(raw.code, "error", "code")?;
            Ok(ServerMessage::Error(ErrorReply {
                request_id: raw.request_id,
                message: raw
                    .message
                    .filter(|message| !message.is_empty())
                    .unwrap_or_else(|| code.as_str().to_owned()),
                code,
                retryable: raw.retryable.unwrap_or(false),
            }))
        }
        "event" => decode_event(required(raw.method, "event", "method")?, raw.params),
        _ => Err(EnvelopeError::UnexpectedType(raw.kind)),
    }
}

fn required<T>(
    value: Option<T>,
    kind: &'static str,
    field: &'static str,
) -> Result<T, EnvelopeError> {
    value.ok_or(EnvelopeError::MissingField { kind, field })
}

fn decode_event(name: String, params: Value) -> Result<ServerMessage, EnvelopeError> {
    match name.as_str() {
        "connection.chunk.ack" => {
            let ChunkAckParams { id, offset } = serde_json::from_value(params)?;
            Ok(ServerMessage::ChunkAck { id, offset })
        }
        "connection.upload.ack" => {
            let UploadAckParams { request_id, opcode } = serde_json::from_value(params)?;
            Ok(ServerMessage::UploadAck { request_id, opcode })
        }
        BROWSER_EXECUTE => {
            let id = params.get("requestId").and_then(Value::as_str);
            let request_id = id
                .filter(|id| !id.is_empty())
                .ok_or(EnvelopeError::MissingRequestId(BROWSER_EXECUTE))?
                .to_owned();
            Ok(ServerMessage::HostCall(HostCall {
                request_id,
                method: name,
                params,
            }))
        }
        _ => {
            let method = session_event_method(&name);
            let method = if method == name {
                name
            } else {
                method.to_owned()
            };
            Ok(ServerMessage::Event { method, params })
        }
    }
}

/// An answer under the name the protocol's schemas give it.
#[derive(Debug, Clone, PartialEq)]
pub struct NamedResponse {
    /// The message type: the method's own answer, or `status`.
    pub name: &'static str,
    /// The result, with `requestId` and, for a status, `status` and `agentId`.
    pub payload: Map<String, Value>,
}

/// Names the answer to a request, for code written against the protocol's schemas.
///
/// # Arguments
///
/// * `spec` - The method of the request.
/// * `request_id` - The request the result answers.
/// * `result` - The result; anything but an object counts as an empty one.
/// * `agent_id` - The agent of the request. A status that does not name its agent gets this one.
///
/// # Returns
///
/// `None` when nothing but the arrival of the answer matters.
#[must_use]
pub fn name_response(
    spec: &MethodSpec,
    request_id: &str,
    result: Value,
    agent_id: Option<&str>,
) -> Option<NamedResponse> {
    let mut payload = match result {
        Value::Object(payload) => payload,
        _ => Map::new(),
    };
    let name = match spec.response() {
        // Its `requestId` is already there and names the permission, not this request.
        ResponseName::Unnamed
            if spec.has_business_request_id() && payload.contains_key("resolution") =>
        {
            return Some(NamedResponse {
                name: "agent.permission.resolved",
                payload,
            });
        }
        ResponseName::Unnamed => return None,
        ResponseName::Message(name) => name,
        ResponseName::Status(status) => {
            if let Some(agent_id) = agent_id {
                payload
                    .entry("agentId")
                    .or_insert_with(|| Value::from(agent_id));
            }
            payload.insert("status".to_owned(), Value::from(status));
            "status"
        }
    };
    payload.insert("requestId".to_owned(), Value::from(request_id));
    Some(NamedResponse { name, payload })
}

#[cfg(test)]
mod tests;
