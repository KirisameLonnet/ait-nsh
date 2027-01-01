//! One connection of a page, carried byte for byte to the host and back.
//!
//! Nothing here knows HTTP or WebSocket, which is why both work, upgrades included. Each direction
//! holds one chunk at a time and takes the next only when the other side took the last, so a
//! download of any size needs the same little memory.

use std::cell::Cell;
use std::io;
use std::rc::Rc;
use std::time::Duration;

use ait_client_core::CoreError;
use ait_wire::base64_data::Base64Data;
use ait_wire::envelope::ErrorCode;
use ait_wire::methods::RELEASE;
use ait_wire::types::tunnel::{
    MAX_TUNNEL_BYTES, OPEN, READ, StreamId, TunnelData, TunnelWrite, WRITE,
};
use serde::Serialize;
use serde::de::{DeserializeOwned, IgnoredAny};
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::net::tcp::{ReadHalf, WriteHalf};
use tokio::sync::oneshot;

use super::forward::{Forward, OpenConnection};
use super::pool::Lease;
use crate::error::{UNSUPPORTED, permanent};

/// Longer than the host takes for any answer: 30 seconds for a read without data, 10 for others.
const ANSWER_LIMIT: Duration = Duration::from_secs(40);
/// How long the host may take to confirm the end of a stream.
const RELEASE_LIMIT: Duration = Duration::from_secs(10);
/// What the daemon answers when it cannot connect, or a connection broke.
const DAEMON_IO: &str = "daemon_io";
/// How many reads in a row may bring nothing (30 seconds each) once the page sends no more. The
/// system does not tell a page that went from one that only finished sending.
const MAX_IDLE_READS: u32 = 4;

/// Why a stream ended before both sides were done.
#[derive(Debug, Error)]
enum Broken {
    /// The page went away.
    #[error("the page's connection broke: {0}")]
    Page(#[from] io::Error),
    /// The host failed, or its end of the stream.
    #[error("{}", .0.message)]
    Host(CoreError),
    /// The way to the host is gone.
    #[error("the connection to the host was lost")]
    Lost,
    /// The forward was closed.
    #[error("the forward was closed")]
    Closed,
}

impl From<CoreError> for Broken {
    fn from(error: CoreError) -> Self {
        Self::Host(error)
    }
}

/// An open stream of the host.
struct Stream {
    lease: Lease,
    id: StreamId,
}

/// Serves a connection until both sides are done, one breaks, or the forward closes.
pub(super) async fn serve(connection: OpenConnection, mut socket: TcpStream) {
    let opened = tokio::select! {
        biased;
        () = connection.until_closed() => return reset(socket),
        opened = open(connection.forward()) => opened,
    };
    let stream = match opened {
        Ok(stream) => stream,
        Err(error) => {
            connection.note_trouble(Some(error.message));
            return reset(socket);
        }
    };
    connection.note_trouble(None);
    let carried = tokio::select! {
        biased;
        () = connection.until_closed() => Err(Broken::Closed),
        () = stream.lease.lost() => Err(Broken::Lost),
        carried = stream.carry(&mut socket) => carried,
    };
    match carried {
        Ok(()) => drop(socket),
        Err(_) => reset(socket),
    }
    if !matches!(carried, Err(Broken::Lost)) {
        stream.release().await;
    }
}

/// Ends a connection so that the page does not take a part for the whole.
fn reset(socket: TcpStream) {
    // Where the system refuses, the page sees an ordinary end.
    let _ = socket.set_zero_linger();
}

/// Opens a stream to the forward's target. Dropping the future leaves no stream behind: one that
/// opens later is released.
async fn open(forward: &Rc<Forward>) -> Result<Stream, CoreError> {
    let lease = forward.pool().lease().await?;
    let (opened, answer) = oneshot::channel();
    let opening = forward.clone();
    forward.pool().spawn(async move {
        if let Err(Ok(unwanted)) = opened.send(open_with(&opening, lease).await) {
            Stream::release(&unwanted).await;
        }
    });
    answer
        .await
        .unwrap_or_else(|_| Err(permanent(UNSUPPORTED, "the tunnels were stopped")))
}

async fn open_with(forward: &Rc<Forward>, lease: Lease) -> Result<Stream, CoreError> {
    match open_on(forward, lease).await {
        // The host counts streams we do not know of, so another connection has room.
        Err(error) if error.code == ErrorCode::RESOURCE_EXHAUSTED => {
            let lease = forward.pool().lease().await?;
            open_on(forward, lease).await
        }
        opened => opened,
    }
}

/// Opens a stream on this connection, by the first route that has a server.
async fn open_on(forward: &Forward, lease: Lease) -> Result<Stream, CoreError> {
    let target = forward.target();
    let mut failure = None;
    for (route, address) in target.routes() {
        match call::<StreamId>(&lease, OPEN, address).await {
            Ok(id) => {
                target.prefer(route);
                return Ok(Stream { lease, id });
            }
            Err(error) if error.code == DAEMON_IO => failure = Some(error),
            Err(error) => {
                // The host may have opened it all the same, or be out of streams.
                lease.retire();
                return Err(error);
            }
        }
    }
    let mut error = failure.unwrap_or_else(|| permanent(DAEMON_IO, ""));
    error.message = format!("nothing answers at {target} of the host");
    Err(error)
}

/// Sends a request and reads its answer.
async fn call<T: DeserializeOwned>(
    lease: &Lease,
    method: &str,
    params: &impl Serialize,
) -> Result<T, CoreError> {
    let unreadable = |error: serde_json::Error| permanent(UNSUPPORTED, error.to_string());
    let params = serde_json::to_value(params).map_err(unreadable)?;
    let answer = lease.request(method, params, ANSWER_LIMIT).await?;
    serde_json::from_value(answer).map_err(unreadable)
}

impl Stream {
    /// Carries both directions at once until each has ended.
    async fn carry(&self, socket: &mut TcpStream) -> Result<(), Broken> {
        let (reader, writer) = socket.split();
        let page_done = Cell::new(false);
        let host_done = Cell::new(false);
        tokio::try_join!(
            async {
                match self.upload(reader).await {
                    // The page has everything: what became of its last words changes nothing.
                    Err(_) if host_done.get() => Ok(()),
                    uploaded => {
                        page_done.set(true);
                        uploaded
                    }
                }
            },
            async {
                self.download(writer, &page_done).await?;
                host_done.set(true);
                Ok(())
            },
        )?;
        Ok(())
    }

    /// From the page to the host, its end included.
    async fn upload(&self, mut reader: ReadHalf<'_>) -> Result<(), Broken> {
        let mut buffer = Vec::with_capacity(MAX_TUNNEL_BYTES);
        loop {
            buffer.clear();
            let read = (&mut reader)
                .take(MAX_TUNNEL_BYTES as u64)
                .read_buf(&mut buffer)
                .await?;
            let write = TunnelWrite {
                subscription_id: self.id.subscription_id.clone(),
                data: Base64Data::new(buffer)
                    .map_err(|error| permanent(UNSUPPORTED, error.to_string()))?,
                eof: read == 0,
            };
            call::<IgnoredAny>(&self.lease, WRITE, &write).await?;
            if write.eof {
                return Ok(());
            }
            buffer = write.data.into_bytes();
        }
    }

    /// From the host to the page, its end included.
    async fn download(
        &self,
        mut writer: WriteHalf<'_>,
        page_done: &Cell<bool>,
    ) -> Result<(), Broken> {
        let mut idle_reads = 0;
        loop {
            let read: TunnelData = call(&self.lease, READ, &self.id).await?;
            let bytes = read.data.as_bytes();
            if !bytes.is_empty() {
                idle_reads = 0;
                writer.write_all(bytes).await?;
            }
            if read.eof {
                writer.shutdown().await?;
                return Ok(());
            }
            if bytes.is_empty() && page_done.get() {
                idle_reads += 1;
                if idle_reads == MAX_IDLE_READS {
                    return Ok(());
                }
            }
        }
    }

    /// Ends the stream at the host.
    async fn release(&self) {
        let Ok(params) = serde_json::to_value(&self.id) else {
            return;
        };
        if self
            .lease
            .request(RELEASE, params, RELEASE_LIMIT)
            .await
            .is_err()
        {
            // The host may still hold it; closing the connection ends it for certain.
            self.lease.retire();
        }
    }
}
