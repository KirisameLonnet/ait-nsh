//! Native WebSocket transport powered by `tokio-tungstenite` + `rustls`, with Unix domain socket,
//! Windows named pipe, and SSH connector support.

use std::any::Any;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::ClientRequestBuilder;
use tokio_tungstenite::tungstenite::error::Error as WsError;
use tokio_tungstenite::tungstenite::http::Uri;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, client_async, connect_async};

use crate::bridge::{self, ConnectTarget, LocalFuture, Secret};
use crate::net::transport::{DialConfig, Incoming, Outgoing, Socket, SocketClosed};
use crate::{CoreError, HostTransport};

/// Default timeout when opening an SSH endpoint via a registered [`bridge::Connector`].
const SSH_OPEN_TIMEOUT: Duration = Duration::from_secs(15);

/// How long a broken SSH connection may take to tell why.
const SSH_FAILURE_PATIENCE: Duration = Duration::from_secs(3);

/// Dials a native WebSocket according to `config`.
pub(crate) async fn dial(
    config: DialConfig,
    extra_subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    match config {
        DialConfig::Tcp {
            url,
            token,
            mut subprotocols,
        } => {
            subprotocols.extend(extra_subprotocols.iter().cloned());
            dial_tcp(&url, token.as_ref(), &subprotocols, None).await
        }
        DialConfig::UnixSocket { path, token } => {
            dial_unix(&path, token.as_ref(), extra_subprotocols).await
        }
        DialConfig::NamedPipe { path, token } => {
            dial_named_pipe(&path, token.as_ref(), extra_subprotocols).await
        }
        DialConfig::Ssh {
            target,
            ssh_port,
            daemon_port,
            token,
        } => dial_ssh(target, ssh_port, daemon_port, token, extra_subprotocols).await,
        DialConfig::Custom(dialer) => dialer.dial(extra_subprotocols).await,
    }
}

/// Dials a TCP or TLS WebSocket using `tokio-tungstenite`.
pub(crate) async fn dial_tcp(
    url: &str,
    token: Option<&Secret>,
    subprotocols: &[String],
    guard: Option<Box<dyn Any>>,
) -> Result<Rc<dyn Socket>, CoreError> {
    let request = build_request(url, token, subprotocols)?;
    let (stream, _response) = connect_async(request).await.map_err(map_ws_error)?;
    Ok(Rc::new(NativeSocket::spawn(stream, guard)))
}

async fn dial_ssh(
    target: String,
    ssh_port: Option<u16>,
    daemon_port: u16,
    token: Secret,
    subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    let connector = bridge::connector_for(HostTransport::RemoteSsh).ok_or_else(|| {
        CoreError::unsupported_transport("SSH transport connector is not registered.")
    })?;
    let endpoint = connector
        .open(
            ConnectTarget::Ssh {
                target,
                ssh_port,
                daemon_port,
            },
            SSH_OPEN_TIMEOUT,
        )
        .await?;
    // The request names the daemon's own address, not the local port the way starts at: the
    // daemon refuses a `Host` that is not its own.
    let url = format!("ws://127.0.0.1:{daemon_port}/v1/ws");
    // The guard stays until `ssh` has told why the way broke: dropping it ends `ssh`.
    let request = build_request(&url, Some(&token), subprotocols)?;
    let opened = async {
        let stream = TcpStream::connect(endpoint.addr)
            .await
            .map_err(WsError::Io)?;
        client_async(request, MaybeTlsStream::Plain(stream)).await
    };
    match opened.await.map_err(map_ws_error) {
        Ok((stream, _response)) => Ok(Rc::new(NativeSocket::spawn(stream, Some(endpoint.guard)))),
        Err(mut error) => {
            if error.code == "core_offline"
                && let Ok(detail) =
                    tokio::time::timeout(SSH_FAILURE_PATIENCE, endpoint.failure).await
                && !detail.trim().is_empty()
            {
                error.message = format!("Remote SSH failed: {}", detail.trim());
            }
            drop(endpoint.guard);
            Err(error)
        }
    }
}

#[cfg(unix)]
async fn dial_unix(
    path: &str,
    token: Option<&Secret>,
    subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    let stream = tokio::net::UnixStream::connect(path).await.map_err(|err| {
        CoreError::offline(format!("Failed to connect to Unix socket `{path}`: {err}"))
    })?;
    let request = build_request("ws://localhost/v1/ws", token, subprotocols)?;
    let (ws, _response) = client_async(request, stream).await.map_err(map_ws_error)?;
    Ok(Rc::new(NativeSocket::spawn(ws, None)))
}

#[cfg(not(unix))]
async fn dial_unix(
    _path: &str,
    _token: Option<&Secret>,
    _subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    Err(CoreError::unsupported_transport(
        "Unix domain sockets are not supported on this platform.",
    ))
}

#[cfg(windows)]
async fn dial_named_pipe(
    path: &str,
    token: Option<&Secret>,
    subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    let stream = tokio::net::windows::named_pipe::ClientOptions::new()
        .open(path)
        .map_err(|err| CoreError::offline(format!("Failed to open named pipe `{path}`: {err}")))?;
    let request = build_request("ws://localhost/v1/ws", token, subprotocols)?;
    let (ws, _response) = client_async(request, stream).await.map_err(map_ws_error)?;
    Ok(Rc::new(NativeSocket::spawn(ws, None)))
}

#[cfg(not(windows))]
#[expect(clippy::unused_async, reason = "the Windows one awaits")]
async fn dial_named_pipe(
    _path: &str,
    _token: Option<&Secret>,
    _subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    Err(CoreError::unsupported_transport(
        "Windows named pipes are not supported on this platform.",
    ))
}

fn build_request(
    url: &str,
    token: Option<&Secret>,
    subprotocols: &[String],
) -> Result<ClientRequestBuilder, CoreError> {
    let uri: Uri = url
        .parse()
        .map_err(|err| CoreError::invalid_input(format!("Invalid WebSocket URL `{url}`: {err}")))?;
    let mut builder = ClientRequestBuilder::new(uri);
    if let Some(secret) = token
        && !secret.expose().is_empty()
    {
        builder = builder.with_header("Authorization", format!("Bearer {}", secret.expose()));
    }
    for protocol in subprotocols {
        builder = builder.with_sub_protocol(protocol.clone());
    }
    Ok(builder)
}

fn map_ws_error(err: WsError) -> CoreError {
    match err {
        WsError::Http(resp) => {
            let status = resp.status().as_u16();
            match status {
                401 => CoreError::new(
                    "unauthorized",
                    "Host rejected authentication token (HTTP 401).",
                    false,
                ),
                403 => CoreError::new("forbidden", "Host refused access (HTTP 403).", false),
                429 => CoreError::new(
                    "resource_exhausted",
                    "Host connection limit reached (HTTP 429).",
                    true,
                ),
                503 => CoreError::new(
                    "server_draining",
                    "Host is shutting down or unavailable (HTTP 503).",
                    true,
                ),
                _ => CoreError::offline(format!("WebSocket upgrade failed with HTTP {status}.")),
            }
        }
        other => CoreError::offline(format!("WebSocket connection failed: {other}")),
    }
}

/// Native WebSocket backed by a background Tokio read/write task pair.
struct NativeSocket {
    tx: mpsc::UnboundedSender<Outgoing>,
    rx: RefCell<mpsc::UnboundedReceiver<Incoming>>,
    closed: Arc<AtomicBool>,
    buffered_bytes: Arc<AtomicUsize>,
    _guard: Option<Box<dyn Any>>,
}

impl NativeSocket {
    fn spawn<S>(stream: WebSocketStream<S>, guard: Option<Box<dyn Any>>) -> Self
    where
        S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Outgoing>();
        let (in_tx, in_rx) = mpsc::unbounded_channel::<Incoming>();
        let closed = Arc::new(AtomicBool::new(false));
        let buffered_bytes = Arc::new(AtomicUsize::new(0));

        let writer_closed = closed.clone();
        let writer_buffered = buffered_bytes.clone();
        let reader_closed = closed.clone();

        let (mut sink, mut source) = stream.split();

        tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                let len = msg.byte_len();
                let is_close = matches!(msg, Outgoing::Close { .. });
                let ws_msg = match msg {
                    Outgoing::Text(text) => Message::text(text),
                    Outgoing::Binary(bytes) => Message::binary(bytes),
                    Outgoing::Close { code, reason } => Message::Close(Some(CloseFrame {
                        code: CloseCode::from(code),
                        reason: reason.into(),
                    })),
                };
                let send_res = sink.send(ws_msg).await;
                writer_buffered.fetch_sub(
                    len.min(writer_buffered.load(Ordering::Relaxed)),
                    Ordering::Relaxed,
                );
                if send_res.is_err() || is_close {
                    break;
                }
            }
            writer_closed.store(true, Ordering::Release);
            let _ = sink.close().await;
        });

        tokio::spawn(async move {
            let mut terminal: Option<(u16, String)> = None;
            while let Some(next) = source.next().await {
                match next {
                    Ok(Message::Text(text)) => {
                        if in_tx.send(Incoming::Text(text.to_string())).is_err() {
                            break;
                        }
                    }
                    Ok(Message::Binary(bytes)) => {
                        if in_tx.send(Incoming::Binary(bytes.to_vec())).is_err() {
                            break;
                        }
                    }
                    Ok(Message::Close(frame)) => {
                        let (code, reason) = frame.map_or_else(
                            || (1005, String::new()),
                            |f| (u16::from(f.code), f.reason.to_string()),
                        );
                        terminal = Some((code, reason));
                        break;
                    }
                    Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_)) => {}
                    Err(err) => {
                        terminal = Some((1006, err.to_string()));
                        break;
                    }
                }
            }
            reader_closed.store(true, Ordering::Release);
            let (code, reason) = terminal.unwrap_or_else(|| (1006, "connection closed".to_owned()));
            let _ = in_tx.send(Incoming::Closed { code, reason });
        });

        Self {
            tx: out_tx,
            rx: RefCell::new(in_rx),
            closed,
            buffered_bytes,
            _guard: guard,
        }
    }
}

impl Socket for NativeSocket {
    fn send(&self, message: Outgoing) -> Result<(), SocketClosed> {
        if self.closed.load(Ordering::Acquire) {
            return Err(SocketClosed);
        }
        let len = message.byte_len();
        self.buffered_bytes.fetch_add(len, Ordering::Relaxed);
        if self.tx.send(message).is_err() {
            self.buffered_bytes.fetch_sub(
                len.min(self.buffered_bytes.load(Ordering::Relaxed)),
                Ordering::Relaxed,
            );
            self.closed.store(true, Ordering::Release);
            return Err(SocketClosed);
        }
        Ok(())
    }

    fn next(&self) -> LocalFuture<'_, Incoming> {
        Box::pin(async move {
            let next = std::future::poll_fn(|cx| self.rx.borrow_mut().poll_recv(cx)).await;
            match next {
                Some(incoming) => incoming,
                None => Incoming::Closed {
                    code: 1006,
                    reason: "socket closed".to_owned(),
                },
            }
        })
    }

    fn buffered(&self) -> usize {
        self.buffered_bytes.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod tests;
