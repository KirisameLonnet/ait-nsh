//! C1 transport, handshake, 1/5-channel multiplexing, chunking, binary frame routing, and retry
//! engine.

pub(crate) mod connection;
pub(crate) mod endpoint;
pub(crate) mod http;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod native;
pub(crate) mod transport;
#[cfg(target_arch = "wasm32")]
pub(crate) mod web;

pub(crate) use connection::{
    ConnectMode, DaemonConnection, DaemonEvent, IncomingTerminalFrame, UploadProgressCallback,
};
pub(crate) use endpoint::{EndpointSelector, ReconnectBackoff};
pub(crate) use transport::{DialConfig, SocketDialer};
