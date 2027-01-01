//! The ways to a host, as they are saved and dialed.

use serde::{Deserialize, Serialize};

use crate::bridge::{LocalFuture, Secret};
use crate::net::transport::Socket;
use crate::net::{DialConfig, SocketDialer};
use crate::{CoreError, HostInput, HostTransport};

/// Where a daemon listens unless told otherwise.
const DEFAULT_DAEMON_PORT: u16 = 7316;

/// One way to a host, without its token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Route {
    /// A WebSocket to an address.
    DirectTcp { host: String, port: u16, tls: bool },
    /// A Unix domain socket.
    DirectSocket { path: String },
    /// A Windows named pipe.
    DirectPipe { path: String },
    /// A port behind `ssh`.
    RemoteSsh {
        target: String,
        ssh_port: Option<u16>,
        daemon_port: u16,
    },
    /// The account's Hub, to a host of the account or one shared with it.
    AccountRelay {
        host_id: String,
        node_id: String,
        share: Option<String>,
    },
}

impl Route {
    /// The share a guest comes through.
    pub(crate) fn share(&self) -> Option<&str> {
        match self {
            Self::AccountRelay { share, .. } => share.as_deref(),
            _ => None,
        }
    }

    /// Whether it goes through the Hub.
    pub(crate) const fn is_relay(&self) -> bool {
        matches!(self, Self::AccountRelay { .. })
    }

    /// The way an input describes, and its token.
    ///
    /// # Errors
    ///
    /// `core_invalid_input` when an address or path is empty or cannot be one.
    pub(crate) fn from_input(input: HostInput) -> Result<(Self, Option<Secret>), CoreError> {
        let token = |token: Option<String>| {
            token
                .map(|token| token.trim().to_owned())
                .filter(|token| !token.is_empty())
                .map(|token| Secret::new(&token))
        };
        let path = |path: String| {
            let trimmed = path.trim();
            if trimmed.is_empty() {
                return Err(CoreError::invalid_input("`path` is empty."));
            }
            Ok(trimmed.to_owned())
        };
        Ok(match input {
            HostInput::DirectTcp {
                host,
                port,
                tls,
                token: secret,
            } => {
                let host = host.trim().trim_matches(['[', ']']).to_owned();
                if host.is_empty() || host.contains(['/', '@', '?', '#', ' ']) || port == 0 {
                    return Err(CoreError::invalid_input(
                        "`host` must be a name or an IP address, and `port` not 0.",
                    ));
                }
                (Self::DirectTcp { host, port, tls }, token(secret))
            }
            HostInput::DirectSocket {
                path: socket,
                token: secret,
            } => (
                Self::DirectSocket {
                    path: path(socket)?,
                },
                token(secret),
            ),
            HostInput::DirectPipe {
                path: pipe,
                token: secret,
            } => (Self::DirectPipe { path: path(pipe)? }, token(secret)),
            HostInput::RemoteSsh {
                target,
                ssh_port,
                daemon_port,
                token: secret,
            } => {
                let target = target.trim().to_owned();
                // `ssh` would read a leading dash as an option.
                if target.is_empty() || target.starts_with('-') || target.contains(' ') {
                    return Err(CoreError::invalid_input(
                        "`target` must be `user@host` or a host of the SSH configuration.",
                    ));
                }
                let route = Self::RemoteSsh {
                    target,
                    ssh_port,
                    daemon_port: daemon_port.unwrap_or(DEFAULT_DAEMON_PORT),
                };
                (route, token(Some(secret)))
            }
        })
    }

    /// How it goes to the host.
    pub(crate) const fn transport(&self) -> HostTransport {
        match self {
            Self::DirectTcp { .. } => HostTransport::DirectTcp,
            Self::DirectSocket { .. } => HostTransport::DirectSocket,
            Self::DirectPipe { .. } => HostTransport::DirectPipe,
            Self::RemoteSsh { .. } => HostTransport::RemoteSsh,
            Self::AccountRelay { .. } => HostTransport::AccountRelay,
        }
    }

    /// What the user sees of it.
    pub(crate) fn display(&self) -> String {
        match self {
            Self::DirectTcp { host, port, .. } if host.contains(':') => format!("[{host}]:{port}"),
            Self::DirectTcp { host, port, .. } => format!("{host}:{port}"),
            Self::DirectSocket { path } | Self::DirectPipe { path } => path.clone(),
            Self::RemoteSsh {
                target,
                ssh_port: Some(port),
                ..
            } => format!("{target}:{port}"),
            Self::RemoteSsh { target, .. } => target.clone(),
            Self::AccountRelay { share: None, .. } => "Online service".to_owned(),
            Self::AccountRelay { .. } => "Shared through the online service".to_owned(),
        }
    }

    /// Its id: the same way always has the same one, so adding it twice keeps one.
    pub(crate) fn connection_id(&self) -> String {
        match self {
            Self::DirectTcp { tls, .. } => {
                format!("{}://{}", if *tls { "wss" } else { "ws" }, self.display())
            }
            Self::DirectSocket { path } => format!("unix:{path}"),
            Self::DirectPipe { path } => format!("pipe:{path}"),
            Self::RemoteSsh { daemon_port, .. } => {
                format!("ssh://{}/{daemon_port}", self.display())
            }
            Self::AccountRelay {
                host_id,
                share: None,
                ..
            } => format!("hub://{host_id}"),
            Self::AccountRelay {
                share: Some(share), ..
            } => format!("hub://share/{share}"),
        }
    }

    /// How to dial it.
    pub(crate) fn dial(&self, token: Option<Secret>) -> DialConfig {
        match self {
            Self::DirectTcp { tls, .. } => DialConfig::Tcp {
                url: format!(
                    "{}://{}{}",
                    if *tls { "wss" } else { "ws" },
                    self.display(),
                    ait_wire::handshake::DAEMON_PATH
                ),
                token,
                subprotocols: Vec::new(),
            },
            Self::DirectSocket { path } => DialConfig::UnixSocket {
                path: path.clone(),
                token,
            },
            Self::DirectPipe { path } => DialConfig::NamedPipe {
                path: path.clone(),
                token,
            },
            Self::RemoteSsh {
                target,
                ssh_port,
                daemon_port,
            } => DialConfig::Ssh {
                target: target.clone(),
                ssh_port: *ssh_port,
                daemon_port: *daemon_port,
                token: token.unwrap_or_else(|| Secret::new("")),
            },
            // The core dials the Hub through the account, never from here.
            Self::AccountRelay { .. } => DialConfig::Custom(std::rc::Rc::new(NoDialer)),
        }
    }
}

struct NoDialer;

impl SocketDialer for NoDialer {
    fn dial(&self, _: &[String]) -> LocalFuture<'_, Result<std::rc::Rc<dyn Socket>, CoreError>> {
        Box::pin(async { Err(CoreError::offline("Sign in to reach this host.")) })
    }
}

#[cfg(test)]
mod tests;
