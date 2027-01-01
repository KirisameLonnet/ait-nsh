//! Asks a daemon who it is, whether it is busy, and to stop.

use std::io;
use std::net::SocketAddr;
use std::time::Duration;

use ait_wire::envelope::{ServerMessage, decode_message, encode_message};
use ait_wire::handshake::{Hello, PROTOCOL_OFFER, ServerInfo};
use serde_json::{Map, Value, json};
use thiserror::Error;

use super::record::Token;
use super::websocket::WebSocket;

const CLIENT_ID: &str = "desktop-readiness";
/// Declared by a daemon whose terminals live on when it restarts.
const TERMINAL_HOST_FEATURE: &str = "terminal-host-v1";

/// Why a daemon could not be asked.
#[derive(Debug, Error)]
pub enum ProbeError {
    /// Nothing answers, or what answers is no daemon that takes the token.
    #[error("the daemon cannot be reached: {0}")]
    Connection(#[from] io::Error),
    /// It refused the hello or the request.
    #[error("the daemon refused: {0}")]
    Refused(String),
    /// It answered with something else.
    #[error("the daemon's answer makes no sense: {0}")]
    Invalid(String),
    /// It took too long.
    #[error("the daemon did not answer in time")]
    TimedOut,
}

/// A daemon and the credential it takes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    /// Where it is reached.
    pub address: SocketAddr,
    /// Its credential.
    pub token: Token,
}

/// What a daemon that proved itself is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    /// Its lasting identity.
    pub server_id: String,
    /// Its version.
    pub version: Option<String>,
}

impl From<ServerInfo> for Identity {
    fn from(info: ServerInfo) -> Self {
        Self {
            server_id: info.server_id,
            version: info.version,
        }
    }
}

impl Endpoint {
    /// Only shakes hands: enough for a process this app started, and it needs no free capacity
    /// of the daemon.
    pub async fn hello(&self, timeout: Duration) -> Result<Identity, ProbeError> {
        within(timeout, async {
            let (_, info) = self.open(None).await?;
            Ok(info.into())
        })
        .await
    }

    /// Asks which process it is, too: the proof a daemon needs that this app did not just start.
    pub async fn identify(&self, timeout: Duration) -> Result<(Identity, u32), ProbeError> {
        let (info, status) = self
            .request("daemon.get_status.request", Map::new(), timeout)
            .await?;
        let pid = status
            .get("pid")
            .and_then(Value::as_u64)
            .and_then(|pid| u32::try_from(pid).ok())
            .ok_or_else(|| ProbeError::Invalid("its status names no process".to_owned()))?;
        Ok((info.into(), pid))
    }

    /// Asks it to finish what it does and end.
    pub async fn shut_down(&self, timeout: Duration) -> Result<(), ProbeError> {
        self.request("server.shutdown.request", Map::new(), timeout)
            .await
            .map(drop)
    }

    /// Whether a restart would interrupt nothing: no agent runs or starts, and no terminal that
    /// would end with the daemon reports work. An answer in doubt is an error, never a yes.
    pub async fn is_idle(&self, timeout: Duration) -> Result<bool, ProbeError> {
        let mut params = Map::new();
        params.insert("scope".to_owned(), json!("active"));
        params.insert(
            "filter".to_owned(),
            json!({ "statuses": ["running", "initializing"] }),
        );
        params.insert("page".to_owned(), json!({ "limit": 1 }));
        let (info, agents) = self.request("agent.list.request", params, timeout).await?;
        if !list(&agents, "entries")?.is_empty() {
            return Ok(false);
        }
        if info.has_feature(TERMINAL_HOST_FEATURE) {
            return Ok(true);
        }
        let (_, terminals) = self
            .request("terminal.list.request", Map::new(), timeout)
            .await?;
        let working = |terminal: &Value| {
            terminal.pointer("/activity/state").and_then(Value::as_str) == Some("working")
        };
        Ok(!list(&terminals, "terminals")?.iter().any(working))
    }

    async fn request(
        &self,
        method: &'static str,
        params: Map<String, Value>,
        timeout: Duration,
    ) -> Result<(ServerInfo, Value), ProbeError> {
        within(timeout, async {
            let (mut socket, info) = self.open(Some(method)).await?;
            let request = encode_message(method, None, params, &info).map_err(invalid)?;
            socket.send(&request.text).await?;
            loop {
                match receive(&mut socket).await? {
                    ServerMessage::Response { request_id, result }
                        if Some(&request_id) == request.request_id.as_ref() =>
                    {
                        return Ok((info, result));
                    }
                    ServerMessage::Error(error) => {
                        return Err(ProbeError::Refused(error.message));
                    }
                    // Events may come in between.
                    _ => {}
                }
            }
        })
        .await
    }

    async fn open(&self, method: Option<&str>) -> Result<(WebSocket, ServerInfo), ProbeError> {
        let mut socket = WebSocket::connect(self.address, &self.token).await?;
        let hello = Hello {
            client_id: CLIENT_ID,
            protocol: PROTOCOL_OFFER,
            capabilities: method.into_iter().collect(),
            required_capabilities: method.into_iter().collect(),
        };
        socket.send(&hello.encode().map_err(invalid)?).await?;
        match receive(&mut socket).await? {
            ServerMessage::Hello(hello) => {
                hello.check_protocol().map_err(invalid)?;
                Ok((socket, hello.info))
            }
            ServerMessage::Error(error) => Err(ProbeError::Refused(error.message)),
            _ => Err(ProbeError::Invalid("no hello came back".to_owned())),
        }
    }
}

async fn receive(socket: &mut WebSocket) -> Result<ServerMessage, ProbeError> {
    decode_message(&socket.receive().await?).map_err(invalid)
}

async fn within<T>(
    timeout: Duration,
    work: impl Future<Output = Result<T, ProbeError>>,
) -> Result<T, ProbeError> {
    tokio::time::timeout(timeout, work)
        .await
        .unwrap_or(Err(ProbeError::TimedOut))
}

fn invalid(error: impl std::fmt::Display) -> ProbeError {
    ProbeError::Invalid(error.to_string())
}

fn list<'a>(result: &'a Value, field: &str) -> Result<&'a Vec<Value>, ProbeError> {
    result
        .get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| ProbeError::Invalid(format!("the answer has no `{field}`")))
}

#[cfg(test)]
mod tests;
