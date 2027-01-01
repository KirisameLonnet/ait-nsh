//! One session of a link: a daemon connection carried by the Hub, seen as a [`Socket`].

use std::cell::RefCell;
use std::collections::VecDeque;
use std::future::poll_fn;
use std::rc::{Rc, Weak};
use std::task::{Poll, Waker};

use ait_wire::hub::outbound::{OutboundHeader, SessionTarget};
use ait_wire::hub::{MAX_PAYLOAD_BYTES, MAX_WINDOW_BYTES, PayloadType, SessionKind};

use super::Deadline;
use super::link::{Inner, SendError};
use crate::bridge::LocalFuture;
use crate::net::transport::{Incoming, Outgoing, Socket, SocketClosed};

/// Messages queued while the peer's window or the link's buffer is full.
pub(crate) const MAX_QUEUED_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stage {
    /// Nothing sent: the first message opens the session.
    Hello,
    /// `open` sent, waiting for the accept.
    Accept,
    Ready,
    Closed,
}

pub(crate) struct SessionData {
    pub(crate) id: String,
    pub(crate) node: String,
    pub(crate) share: Option<String>,
    pub(crate) kind: SessionKind,
    /// The link that holds it now; a redirect moves it.
    pub(crate) link: Weak<Inner>,
    pub(crate) stage: Stage,
    /// Grant credit only for what the consumer reports, such as after a disk write.
    pub(crate) manual_credit: bool,
    /// The peer's window; `None` without flow control.
    pub(crate) peer_window: Option<u64>,
    /// The latest cumulative credit of the peer.
    pub(crate) peer_credit: u64,
    /// Payload bytes sent.
    pub(crate) sent: u64,
    /// Payload bytes the consumer finished with.
    pub(crate) delivered: u64,
    pub(crate) queue: VecDeque<(PayloadType, Vec<u8>)>,
    pub(crate) queued_bytes: usize,
    /// The business hello, kept until the accept so a redirected `open` can be repeated.
    pub(crate) hello: Option<Vec<u8>>,
    pub(crate) redirects: u32,
    /// The location epoch of the latest redirect followed.
    pub(crate) epoch: u64,
    /// The `open` carried `za`: compressed payloads may come.
    pub(crate) inflating: bool,
    pub(crate) accept_by: Option<Deadline>,
    /// What waits for the consumer, with the bytes its credit counts.
    inbox: VecDeque<(Incoming, u64)>,
    waker: Option<Waker>,
    /// The center's close code.
    pub(crate) close_code: Option<String>,
}

pub(crate) type SessionRef = Rc<RefCell<SessionData>>;

impl SessionData {
    pub(crate) fn new(
        link: Weak<Inner>,
        id: String,
        node: String,
        share: Option<String>,
        kind: SessionKind,
    ) -> SessionRef {
        Rc::new(RefCell::new(Self {
            id,
            node,
            share,
            kind,
            link,
            stage: Stage::Hello,
            manual_credit: kind == SessionKind::Download,
            peer_window: None,
            peer_credit: 0,
            sent: 0,
            delivered: 0,
            queue: VecDeque::new(),
            queued_bytes: 0,
            hello: None,
            redirects: 0,
            epoch: 0,
            inflating: false,
            accept_by: None,
            inbox: VecDeque::new(),
            waker: None,
            close_code: None,
        }))
    }

    /// Adds what the consumer reads next.
    pub(crate) fn deliver(&mut self, incoming: Incoming, wire: u64) {
        self.inbox.push_back((incoming, wire));
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }

    /// Ends it: nothing more is sent, and the consumer reads the close after what came before.
    pub(crate) fn finish(&mut self, reason: &str) {
        if self.stage == Stage::Closed {
            return;
        }
        self.stage = Stage::Closed;
        self.hello = None;
        self.queue.clear();
        self.queued_bytes = 0;
        self.accept_by = None;
        self.deliver(
            Incoming::Closed {
                code: 1006,
                reason: reason.to_owned(),
            },
            0,
        );
    }
}

/// Sends the `open` carrying the hello.
pub(crate) fn open(session: &SessionRef) -> Result<(), SendError> {
    let Some(link) = session.borrow().link.upgrade() else {
        return Err(SendError::Stopped);
    };
    link.send_open(session)?;
    let mut data = session.borrow_mut();
    data.stage = Stage::Accept;
    data.accept_by = Some(Deadline::after(super::link::ACCEPT_TIMEOUT));
    link.wake.notify();
    Ok(())
}

/// The `open` frame of a session, without its sequence number.
pub(crate) fn open_header(data: &SessionData, seq: u64) -> OutboundHeader<'_> {
    OutboundHeader::Open {
        seq,
        s: &data.id,
        to: SessionTarget { node: &data.node },
        share: data.share.as_deref(),
        k: (data.kind == SessionKind::Download).then_some(SessionKind::Download),
        w: Some(MAX_WINDOW_BYTES),
        za: data.inflating,
    }
}

/// Sends queued messages the peer window and the link buffer admit.
pub(crate) fn pump(session: &SessionRef) {
    loop {
        let (link, too_large) = {
            let data = session.borrow();
            let Some((_, payload)) = data.queue.front() else {
                return;
            };
            if data.stage != Stage::Ready {
                return;
            }
            let length = payload.len() as u64;
            let too_large = data.peer_window.is_some_and(|window| length > window);
            if !too_large
                && data.peer_window.is_some_and(|window| {
                    data.sent + length > data.peer_credit.saturating_add(window)
                })
            {
                return;
            }
            (data.link.upgrade(), too_large)
        };
        let Some(link) = link else { return };
        if too_large {
            abort(session, "A message exceeds the peer's window.", "failed");
            return;
        }
        let result = {
            let data = session.borrow();
            let Some((pt, payload)) = data.queue.front() else {
                return;
            };
            link.send_msg(&data.id, *pt, payload)
        };
        match result {
            Ok(()) => {
                let mut data = session.borrow_mut();
                if let Some((_, payload)) = data.queue.pop_front() {
                    data.queued_bytes -= payload.len();
                    data.sent += payload.len() as u64;
                }
            }
            Err(SendError::Full) => return,
            Err(SendError::Stopped | SendError::Invalid) => {
                abort(session, "A message could not be sent.", "failed");
                return;
            }
        }
    }
}

/// Sends a message of the daemon protocol; the first one opens the session.
pub(crate) fn send(
    session: &SessionRef,
    pt: PayloadType,
    payload: Vec<u8>,
) -> Result<(), SocketClosed> {
    let stage = session.borrow().stage;
    if stage == Stage::Closed {
        return Err(SocketClosed);
    }
    if payload.len() > MAX_PAYLOAD_BYTES {
        abort(session, "A message exceeds the Hub's size limit.", "failed");
        return Err(SocketClosed);
    }
    if stage == Stage::Hello {
        if pt != PayloadType::Text {
            return Err(SocketClosed);
        }
        session.borrow_mut().hello = Some(payload);
        if open(session).is_err() {
            abort(session, "The Hub session could not be opened.", "failed");
            return Err(SocketClosed);
        }
        return Ok(());
    }
    let full = session.borrow().queued_bytes + payload.len() > MAX_QUEUED_BYTES;
    if full {
        abort(session, "The Hub session's send buffer is full.", "failed");
        return Err(SocketClosed);
    }
    {
        let mut data = session.borrow_mut();
        data.queued_bytes += payload.len();
        data.queue.push_back((pt, payload));
    }
    pump(session);
    Ok(())
}

/// Reports bytes the consumer finished with and grants them as credit at once.
pub(crate) fn consumed(session: &SessionRef, length: u64) {
    let (link, id, credit) = {
        let mut data = session.borrow_mut();
        if data.peer_window.is_none() || data.stage == Stage::Closed || length == 0 {
            return;
        }
        data.delivered += length;
        (data.link.upgrade(), data.id.clone(), data.delivered)
    };
    if let Some(link) = link {
        link.send_credit(&id, credit);
    }
}

/// Ends the session, telling the peer when it was opened.
pub(crate) fn close(session: &SessionRef, code: &str) {
    release(session, code);
    session.borrow_mut().finish("The Hub session was closed.");
}

/// Ends the session because of a failure here.
pub(crate) fn abort(session: &SessionRef, reason: &str, code: &str) {
    release(session, code);
    session.borrow_mut().finish(reason);
}

fn release(session: &SessionRef, code: &str) {
    let (link, id, stage) = {
        let data = session.borrow();
        (data.link.upgrade(), data.id.clone(), data.stage)
    };
    if stage == Stage::Closed {
        return;
    }
    if let Some(link) = link {
        link.release_session(&id, (stage != Stage::Hello).then_some(code));
    }
}

/// A session as a socket. Dropping it closes the session.
pub(crate) struct HubSocket {
    pub(crate) session: SessionRef,
}

#[cfg(test)]
impl HubSocket {
    /// The center's close code, such as `share_revoked`.
    pub(crate) fn close_code(&self) -> Option<String> {
        self.session.borrow().close_code.clone()
    }

    /// Reports bytes of a download written to their destination.
    pub(crate) fn consumed(&self, length: u64) {
        consumed(&self.session, length);
    }
}

impl Socket for HubSocket {
    fn send(&self, message: Outgoing) -> Result<(), SocketClosed> {
        match message {
            Outgoing::Text(text) => send(&self.session, PayloadType::Text, text.into_bytes()),
            Outgoing::Binary(bytes) => send(&self.session, PayloadType::Binary, bytes),
            Outgoing::Close { .. } => {
                close(&self.session, "closed");
                Ok(())
            }
        }
    }

    fn next(&self) -> LocalFuture<'_, Incoming> {
        Box::pin(async move {
            let (incoming, wire, manual) = poll_fn(|cx| {
                let mut data = self.session.borrow_mut();
                if let Some((incoming, wire)) = data.inbox.pop_front() {
                    return Poll::Ready((incoming, wire, data.manual_credit));
                }
                if data.stage == Stage::Closed {
                    let closed = Incoming::Closed {
                        code: 1006,
                        reason: "The Hub session was closed.".to_owned(),
                    };
                    return Poll::Ready((closed, 0, true));
                }
                data.waker = Some(cx.waker().clone());
                Poll::Pending
            })
            .await;
            if !manual {
                consumed(&self.session, wire);
            }
            incoming
        })
    }

    fn buffered(&self) -> usize {
        self.session.borrow().queued_bytes
    }
}

impl Drop for HubSocket {
    fn drop(&mut self) {
        close(&self.session, "closed");
    }
}
