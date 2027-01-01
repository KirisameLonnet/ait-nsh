//! One `ait-hub-v1` link. Frames are numbered per direction and kept until acknowledged; a lost
//! connection resumes the same link within the center's grace period, so open sessions go on
//! without a new hello.

use std::cell::{Ref, RefCell, RefMut};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::future::{Future, poll_fn};
use std::pin::pin;
use std::rc::{Rc, Weak};
use std::task::Poll;
use std::time::Duration;

use ait_wire::hub::directory::{
    HostState, HostsUpdate, HubHost, HubRoute, RedirectTarget, parse_reply,
};
use ait_wire::hub::inbound::{InboundFrame, InboundHeader, ResumeToken, Welcome};
use ait_wire::hub::outbound::{Focus, OutboundHeader, Resume};
use ait_wire::hub::{
    BULK_FEATURES, DEFLATE_FEATURE, HUB_PATH, HubLane, PayloadType, REDIRECT_FEATURE,
    REQUIRED_FEATURES, SessionKind,
};
use serde_json::Value;

use super::session::{self, SessionData, SessionRef, Stage};
use super::{
    Deadline, HubDial, HubPresence, HubShare, LinkPhase, Ticket, TicketError, Tickets, parse_shares,
};
use crate::CoreError;
use crate::bridge::{LocalFuture, Secret};
use crate::listeners::Changes;
use crate::net::transport::{Incoming, Outgoing, Socket};
use crate::time;

const RECONNECT_BASE_MS: u64 = 300;
const RECONNECT_MAX_MS: u64 = 8_000;
/// The slowest retry of a new link while the center answers with errors.
const FRESH_RETRY_MAX_MS: u64 = 30_000;
/// A center without a Hub (404) is asked again after this.
const UNAVAILABLE_RETRY: Duration = Duration::from_mins(5);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const ACK_DELAY: Duration = Duration::from_millis(50);
const ACK_EVERY: u64 = 32;
/// The most bytes kept for replay.
pub(crate) const MAX_UNACKED_BYTES: usize = 8 * 1024 * 1024;
/// Resume with a fresh ticket after this many failed resume-token connections.
const TOKEN_ATTEMPTS: u32 = 2;
const VERIFY_TIMEOUT: Duration = Duration::from_secs(3);
const HEARTBEAT: Duration = Duration::from_secs(20);
const PONG_TIMEOUT: Duration = Duration::from_secs(15);
const SHARE_RETRY: Duration = Duration::from_secs(3);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const SHARE_SUBSCRIBE: &str = "share.subscribe";
pub(crate) const MAX_SESSIONS: usize = 16;
/// A link to another data plane closes after this long without sessions.
const REMOTE_IDLE: Duration = Duration::from_secs(60);
pub(crate) const ACCEPT_TIMEOUT: Duration = Duration::from_secs(30);
/// Redirects one session follows before it fails.
const MAX_REDIRECTS: u32 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SendError {
    /// The replay buffer cannot take the frame until something is acknowledged.
    Full,
    Stopped,
    /// The frame is above the protocol's limits.
    Invalid,
}

#[derive(Clone)]
pub(crate) struct LinkOptions {
    pub(crate) tickets: Rc<dyn Tickets>,
    pub(crate) dial: HubDial,
    pub(crate) lane: HubLane,
    /// Connect here instead of `/v1/hub` of the ticket's center: another data plane.
    pub(crate) hub_url: Option<String>,
    /// Stop after this long without sessions.
    pub(crate) idle: Option<Duration>,
}

struct Identity {
    id: String,
    token: Option<ResumeToken>,
    center_url: String,
    grace: Duration,
    /// Since when the connection is lost.
    lost: Option<Deadline>,
    methods: Vec<String>,
    ping: Duration,
    /// `hello.f` of this link; every resume repeats it.
    features: Vec<&'static str>,
    redirect: bool,
    deflate: bool,
    inflate_limit: usize,
}

#[derive(Default)]
struct State {
    phase: LinkPhase,
    socket: Option<Rc<dyn Socket>>,
    generation: u64,
    welcomed: bool,
    identity: Option<Identity>,
    /// The home data plane's endpoints survive a reset of its link.
    home_route: Option<HubRoute>,
    sent: u64,
    recv: u64,
    acked: u64,
    unacked: VecDeque<(u64, Vec<u8>)>,
    unacked_bytes: usize,
    failures: u32,
    token_failures: u32,
    use_ticket: bool,
    retry_at: Option<Deadline>,
    handshake_by: Option<Deadline>,
    ack_at: Option<Deadline>,
    ping_at: Option<Deadline>,
    pong_by: Option<Deadline>,
    grace_at: Option<Deadline>,
    idle_at: Option<Deadline>,
    next_ping: u64,
    hosts: Option<BTreeMap<String, HubHost>>,
    hosts_version: u64,
    shares: Option<Vec<HubShare>>,
    /// The `share.subscribe` in flight, and the link it was accepted or is pending on.
    share_call: Option<(String, Deadline)>,
    share_link: Option<String>,
    share_retry_at: Option<Deadline>,
    presence: Option<HubPresence>,
    sent_presence: Option<HubPresence>,
    paused: bool,
    sessions: HashMap<String, SessionRef>,
    /// Sessions of a link to another data plane that wait for its first welcome.
    pending_opens: Vec<SessionRef>,
    remotes: HashMap<String, Link>,
    /// The last reason a connection or an attempt failed, without secrets.
    last_error: Option<CoreError>,
}

pub(crate) struct Inner {
    options: LinkOptions,
    state: RefCell<State>,
    /// Wakes the driving task.
    pub(crate) wake: Rc<Changes>,
    /// Told when the phase, the hosts or the shares change.
    changed: Rc<Changes>,
    /// The account link that opened this link to another data plane.
    home: Weak<Inner>,
    is_remote: bool,
}

/// A handle of a link.
#[derive(Clone)]
pub(crate) struct Link(Rc<Inner>);

/// Tickets of the account's center, for the data plane of `route`.
struct RouteTickets {
    base: Rc<dyn Tickets>,
    center: String,
}

impl Tickets for RouteTickets {
    fn ticket(&self, lane: HubLane) -> LocalFuture<'static, Result<Ticket, super::TicketError>> {
        let ticket = self.base.ticket(lane);
        let center = self.center.clone();
        Box::pin(async move {
            ticket.await.map(|ticket| Ticket {
                center_url: center,
                ..ticket
            })
        })
    }
}

/// What the driving task woke for.
enum Woke {
    Incoming(Incoming),
    Changed,
    Timer,
}

async fn select(
    socket: &Rc<dyn Socket>,
    wake: &Changes,
    version: u64,
    timer: Option<Duration>,
) -> Woke {
    let mut incoming = socket.next();
    let mut changed = pin!(wake.after(version));
    let mut sleep = pin!(async move {
        match timer {
            Some(left) => time::sleep(left).await,
            None => std::future::pending().await,
        }
    });
    poll_fn(|cx| {
        if let Poll::Ready(incoming) = incoming.as_mut().poll(cx) {
            return Poll::Ready(Woke::Incoming(incoming));
        }
        if changed.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Woke::Changed);
        }
        if sleep.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Woke::Timer);
        }
        Poll::Pending
    })
    .await
}

fn random_unit() -> f64 {
    f64::from(uuid::Uuid::new_v4().as_bytes()[0]) / 255.0
}

fn ws_url(center_url: &str) -> String {
    let base = center_url.trim_end_matches('/');
    let base = base
        .strip_prefix("https://")
        .map(|rest| format!("wss://{rest}"))
        .or_else(|| {
            base.strip_prefix("http://")
                .map(|rest| format!("ws://{rest}"))
        })
        .unwrap_or_else(|| base.to_owned());
    format!("{base}{HUB_PATH}")
}

fn http_url(ws: &str) -> String {
    ws.replacen("ws", "http", 1)
}

fn same_route(a: &HubRoute, b: &HubRoute) -> bool {
    // Local clusters can advertise 127.0.0.1 while the account connects through localhost.
    let identity = |value: &str| value.replacen("//localhost", "//127.0.0.1", 1);
    identity(&a.center) == identity(&b.center) || identity(&a.hub_url) == identity(&b.hub_url)
}

fn missing_features() -> CoreError {
    CoreError::new(
        "core_hub_unsupported",
        "The online service lacks features this app requires. Update the service.",
        false,
    )
}

impl Link {
    /// A stopped link that tells `changed` what changes.
    pub(crate) fn new(options: LinkOptions, changed: Rc<Changes>) -> Self {
        Self::build(options, changed, Weak::new(), false)
    }

    fn build(
        options: LinkOptions,
        changed: Rc<Changes>,
        home: Weak<Inner>,
        is_remote: bool,
    ) -> Self {
        Self(Rc::new(Inner {
            options,
            state: RefCell::default(),
            wake: Rc::default(),
            changed,
            home,
            is_remote,
        }))
    }

    /// Starts, or resumes after [`Self::pause`].
    pub(crate) fn start(&self) {
        let (paused, stopped) = {
            let state = self.0.state.borrow();
            (state.paused, state.phase == LinkPhase::Stopped)
        };
        if paused {
            let remotes = {
                let mut state = self.0.state.borrow_mut();
                state.paused = false;
                state.retry_at = None;
                state.remotes.values().cloned().collect::<Vec<_>>()
            };
            for remote in remotes {
                remote.start();
            }
            self.0.wake.notify();
            return;
        }
        if !stopped {
            return;
        }
        {
            let mut state = self.0.state.borrow_mut();
            state.retry_at = None;
            state.phase = LinkPhase::Connecting;
        }
        self.0.changed.notify();
        self.0.arm_idle();
        time::spawn_local(drive(Rc::downgrade(&self.0), self.0.wake.clone()));
    }

    /// Closes only the connection, e.g. while a mobile app is in the background. The link, its
    /// resume token and sessions stay.
    pub(crate) fn pause(&self) {
        let (remotes, generation) = {
            let mut state = self.0.state.borrow_mut();
            if state.phase == LinkPhase::Stopped || state.paused {
                return;
            }
            state.paused = true;
            (
                state.remotes.values().cloned().collect::<Vec<_>>(),
                state.generation,
            )
        };
        for remote in remotes {
            remote.pause();
        }
        self.0.lost(generation, "paused");
    }

    /// Closes the connection and ends every session.
    pub(crate) fn stop(&self) {
        self.0.stop();
    }

    /// Probes the connection after returning to the foreground; an unanswered ping drops it, and
    /// a pending reconnect skips its backoff.
    pub(crate) fn verify(&self) {
        let remotes: Vec<Link> = self.0.state.borrow().remotes.values().cloned().collect();
        for remote in remotes {
            remote.verify();
        }
        if self.0.state.borrow().welcomed {
            self.0.ping(VERIFY_TIMEOUT);
        } else {
            self.0.state.borrow_mut().retry_at = None;
        }
        self.0.wake.notify();
    }

    pub(crate) fn phase(&self) -> LinkPhase {
        self.0.state.borrow().phase
    }

    /// Online with a full `hosts` snapshot; a bulk link is ready once online.
    pub(crate) fn ready(&self) -> bool {
        let state = self.0.state.borrow();
        state.phase == LinkPhase::Online
            && (self.0.options.lane == HubLane::Bulk || state.hosts.is_some())
    }

    /// The center of the current link, `None` before the first welcome.
    pub(crate) fn center_url(&self) -> Option<String> {
        let state = self.0.state.borrow();
        state.identity.as_ref().map(|id| id.center_url.clone())
    }

    /// The account's hosts, `None` before the first full snapshot.
    pub(crate) fn hosts(&self) -> Option<Vec<HubHost>> {
        let state = self.0.state.borrow();
        state
            .hosts
            .as_ref()
            .map(|hosts| hosts.values().cloned().collect())
    }

    /// What other accounts share, `None` before the first snapshot.
    pub(crate) fn shares(&self) -> Option<Vec<HubShare>> {
        self.0.state.borrow().shares.clone()
    }

    /// Why the last attempt failed.
    pub(crate) fn last_error(&self) -> Option<CoreError> {
        self.0.state.borrow().last_error.clone()
    }

    /// Reports what the user looks at: a `state` frame when it changes and after every attach.
    pub(crate) fn set_presence(&self, presence: HubPresence) {
        if self.0.options.lane == HubLane::Bulk {
            return;
        }
        self.0.state.borrow_mut().presence = Some(presence);
        self.0.send_presence();
    }

    /// A new session to `node`; its first message opens it.
    pub(crate) fn open_session(
        &self,
        node: &str,
        share: Option<&str>,
        kind: SessionKind,
    ) -> Result<session::HubSocket, CoreError> {
        if self.phase() == LinkPhase::Stopped {
            return Err(CoreError::offline("The online service is not connected."));
        }
        if self.0.options.lane == HubLane::Bulk && kind != SessionKind::Download {
            return Err(CoreError::unsupported("Bulk links carry only downloads."));
        }
        // A host another data plane serves is reached through a link to that one.
        if let Some(route) = self.0.route_for(node) {
            let remote = self.link_to(&route);
            if !Rc::ptr_eq(&remote.0, &self.0) {
                return remote.open_session(node, share, kind);
            }
        }
        let mut state = self.0.state.borrow_mut();
        if state.sessions.len() >= MAX_SESSIONS {
            return Err(CoreError::new(
                "resource_exhausted",
                "Too many connections through the online service.",
                true,
            ));
        }
        state.idle_at = None;
        let id = uuid::Uuid::new_v4().to_string();
        let session = SessionData::new(
            Rc::downgrade(&self.0),
            id.clone(),
            node.to_owned(),
            share.map(str::to_owned),
            kind,
        );
        state.sessions.insert(id, session.clone());
        Ok(session::HubSocket { session })
    }

    /// The link of the account link's center that serves `route`.
    fn link_to(&self, route: &HubRoute) -> Link {
        let home = self.0.home.upgrade().map_or_else(|| self.clone(), Link);
        let existing = {
            let state = home.0.state.borrow();
            if state
                .home_route
                .as_ref()
                .is_some_and(|own| same_route(own, route))
            {
                return home.clone();
            }
            state.remotes.get(&route.center).cloned()
        };
        if let Some(existing) = existing
            && existing.phase() != LinkPhase::Stopped
        {
            return existing;
        }
        let options = LinkOptions {
            tickets: Rc::new(RouteTickets {
                base: home.0.options.tickets.clone(),
                center: route.center.clone(),
            }),
            dial: home.0.options.dial.clone(),
            lane: HubLane::Main,
            hub_url: Some(route.hub_url.clone()),
            idle: Some(REMOTE_IDLE),
        };
        let link = Link::build(
            options,
            home.0.changed.clone(),
            Rc::downgrade(&home.0),
            true,
        );
        let paused = home.0.state.borrow().paused;
        home.0
            .state
            .borrow_mut()
            .remotes
            .insert(route.center.clone(), link.clone());
        link.start();
        if paused {
            link.pause();
        }
        link
    }
}

impl Inner {
    fn borrow(&self) -> Ref<'_, State> {
        self.state.borrow()
    }

    fn borrow_mut(&self) -> RefMut<'_, State> {
        self.state.borrow_mut()
    }

    fn required(&self) -> &'static [&'static str] {
        match self.options.lane {
            HubLane::Main => &REQUIRED_FEATURES,
            HubLane::Bulk => &BULK_FEATURES,
        }
    }

    /// Takes a new socket and says `hello` on it.
    fn greet(&self, socket: Rc<dyn Socket>, features: &[&str]) {
        {
            let mut state = self.borrow_mut();
            state.socket = Some(socket);
            state.welcomed = false;
            state.acked = state.recv;
            state.handshake_by = Some(Deadline::after(HANDSHAKE_TIMEOUT));
        }
        let resume = {
            let state = self.borrow();
            state
                .identity
                .as_ref()
                .map(|id| (id.id.clone(), state.recv))
        };
        self.write_header(&OutboundHeader::Hello {
            v: 1,
            resume: resume
                .as_ref()
                .map(|(link, recv)| Resume { link, recv: *recv }),
            f: Some(features),
        });
    }

    /// `hello.f` of a new link: the required set, and the optional features the center lists.
    fn announced(&self, advertised: &[String]) -> Vec<&'static str> {
        let mut features = self.required().to_vec();
        if self.options.lane == HubLane::Main {
            for optional in [REDIRECT_FEATURE, DEFLATE_FEATURE] {
                if advertised.iter().any(|name| name == optional) {
                    features.push(optional);
                }
            }
        }
        features
    }

    fn route_for(&self, node: &str) -> Option<HubRoute> {
        let state = self.borrow();
        if self.is_remote
            || self.options.lane == HubLane::Bulk
            || !state.identity.as_ref().is_some_and(|id| id.redirect)
        {
            return None;
        }
        state
            .hosts
            .as_ref()?
            .values()
            .find(|host| host.node_id.as_deref() == Some(node) && host.state != HostState::Offline)?
            .route()
    }

    fn set_phase(&self, phase: LinkPhase) {
        let changed = {
            let mut state = self.borrow_mut();
            std::mem::replace(&mut state.phase, phase) != phase
        };
        if changed {
            self.changed.notify();
        }
    }

    fn arm_idle(&self) {
        let Some(idle) = self.options.idle else {
            return;
        };
        let mut state = self.borrow_mut();
        if state.sessions.is_empty() && state.phase != LinkPhase::Stopped {
            state.idle_at = Some(Deadline::after(idle));
        }
        drop(state);
        self.wake.notify();
    }

    fn write(&self, frame: Vec<u8>) {
        let (socket, generation) = {
            let state = self.borrow();
            (state.socket.clone(), state.generation)
        };
        if let Some(socket) = socket
            && socket.send(Outgoing::Binary(frame)).is_err()
        {
            self.lost(generation, "send_failed");
        }
    }

    fn write_header(&self, header: &OutboundHeader<'_>) {
        // Link frames are small and fixed; one that cannot be encoded is not sent.
        if let Ok(frame) = header.encode(&[]) {
            self.write(frame);
        }
    }

    /// Numbers a frame, keeps it for replay and sends it when the link is attached.
    fn send_sequenced(
        &self,
        header: impl FnOnce(u64) -> Result<Vec<u8>, SendError>,
    ) -> Result<(), SendError> {
        let (frame, welcomed) = {
            let mut state = self.borrow_mut();
            if state.phase == LinkPhase::Stopped {
                return Err(SendError::Stopped);
            }
            let seq = state.sent + 1;
            let frame = header(seq)?;
            if state.unacked_bytes + frame.len() > MAX_UNACKED_BYTES {
                return Err(SendError::Full);
            }
            state.sent = seq;
            state.unacked_bytes += frame.len();
            state.unacked.push_back((seq, frame.clone()));
            (frame, state.welcomed)
        };
        // While reconnecting, frames wait in the buffer and are resent after the welcome.
        if welcomed {
            self.write(frame);
        }
        Ok(())
    }

    pub(crate) fn send_open(&self, session: &SessionRef) -> Result<(), SendError> {
        if self.is_remote && self.borrow().identity.is_none() {
            // Before the first welcome the peer cannot have seen it: held without a number.
            self.borrow_mut().pending_opens.push(session.clone());
            return Ok(());
        }
        let deflate = self.borrow().identity.as_ref().is_some_and(|id| id.deflate);
        {
            let mut data = session.borrow_mut();
            data.inflating = deflate && data.kind == SessionKind::Rpc;
        }
        let data = session.borrow();
        let hello = data.hello.as_deref().ok_or(SendError::Invalid)?;
        self.send_sequenced(|seq| {
            session::open_header(&data, seq)
                .encode(hello)
                .map_err(|_| SendError::Invalid)
        })
    }

    pub(crate) fn send_msg(
        &self,
        session: &str,
        pt: PayloadType,
        payload: &[u8],
    ) -> Result<(), SendError> {
        self.send_sequenced(|seq| {
            OutboundHeader::Msg {
                seq,
                s: session,
                pt,
            }
            .encode(payload)
            .map_err(|_| SendError::Invalid)
        })
    }

    pub(crate) fn send_credit(&self, session: &str, credit: u64) {
        if self.borrow().welcomed {
            self.write_header(&OutboundHeader::Credit {
                s: session,
                c: credit,
            });
        }
    }

    /// Forgets a session; `code` closes it at the peer.
    pub(crate) fn release_session(&self, id: &str, code: Option<&str>) {
        let held = {
            let mut state = self.borrow_mut();
            state.sessions.remove(id);
            let before = state.pending_opens.len();
            state
                .pending_opens
                .retain(|session| session.try_borrow().is_ok_and(|data| data.id != id));
            before != state.pending_opens.len()
        };
        if let Some(code) = code
            && !held
        {
            // A stopped link ended every session already; a full buffer expires with the link.
            let _ = self.send_sequenced(|seq| {
                OutboundHeader::Close { seq, s: id, code }
                    .encode(&[])
                    .map_err(|_| SendError::Invalid)
            });
        }
        self.arm_idle();
    }

    fn send_presence(&self) {
        let presence = {
            let mut state = self.borrow_mut();
            let Some(presence) = state.presence.clone() else {
                return;
            };
            if !state.welcomed || state.sent_presence.as_ref() == Some(&presence) {
                return;
            }
            state.sent_presence = Some(presence.clone());
            presence
        };
        let focus = presence
            .host
            .as_deref()
            .filter(|_| presence.visible)
            .map(|host| Focus {
                host,
                agent: presence.agent.as_deref(),
                terminal: presence.terminal.as_deref(),
            });
        self.write_header(&OutboundHeader::State {
            visible: presence.visible,
            focus,
        });
    }

    fn ping(&self, timeout: Duration) {
        let n = {
            let mut state = self.borrow_mut();
            state.next_ping += 1;
            state.ping_at = None;
            state.pong_by = Some(Deadline::after(timeout));
            state.next_ping
        };
        self.write_header(&OutboundHeader::Ping { n });
    }

    fn flush_ack(&self) {
        let ack = {
            let mut state = self.borrow_mut();
            state.ack_at = None;
            if !state.welcomed || state.recv <= state.acked {
                return;
            }
            state.acked = state.recv;
            state.recv
        };
        self.write_header(&OutboundHeader::Ack { a: ack });
    }

    fn sessions(&self) -> Vec<SessionRef> {
        self.borrow().sessions.values().cloned().collect()
    }

    fn session(&self, id: &str) -> Option<SessionRef> {
        self.borrow().sessions.get(id).cloned()
    }

    /// Drops frames the center has acknowledged; sessions waiting for buffer space send again.
    fn release(&self, acknowledged: u64) {
        let released = {
            let mut state = self.borrow_mut();
            let before = state.unacked.len();
            while state
                .unacked
                .front()
                .is_some_and(|(seq, _)| *seq <= acknowledged)
            {
                if let Some((_, frame)) = state.unacked.pop_front() {
                    state.unacked_bytes -= frame.len();
                }
            }
            before != state.unacked.len()
        };
        if released {
            for session in self.sessions() {
                session::pump(&session);
            }
        }
    }

    fn close_socket(state: &mut State) -> Option<Rc<dyn Socket>> {
        state.welcomed = false;
        state.generation += 1;
        state.handshake_by = None;
        state.ack_at = None;
        state.ping_at = None;
        state.pong_by = None;
        state.socket.take()
    }

    fn hang_up(socket: Option<Rc<dyn Socket>>) {
        if let Some(socket) = socket {
            // An already closed socket needs no close frame.
            let _ = socket.send(Outgoing::Close {
                code: 1000,
                reason: String::new(),
            });
        }
    }

    /// The connection ended: resume within the grace period, else begin a new link.
    fn lost(&self, generation: u64, reason: &str) {
        let (socket, welcomed) = {
            let mut state = self.borrow_mut();
            if generation != state.generation || state.phase == LinkPhase::Stopped {
                return;
            }
            let welcomed = state.welcomed;
            let had_token = state.identity.as_ref().is_some_and(|id| id.token.is_some());
            if state.identity.is_some() && !welcomed && had_token && !state.use_ticket {
                state.token_failures += 1;
                state.use_ticket = state.token_failures >= TOKEN_ATTEMPTS;
            }
            let grace = state.identity.as_mut().and_then(|id| {
                id.lost.is_none().then(|| {
                    id.lost = Some(Deadline::now());
                    id.grace
                })
            });
            if let Some(grace) = grace {
                state.grace_at = Some(Deadline::after(grace));
            }
            (Self::close_socket(&mut state), welcomed)
        };
        Self::hang_up(socket);
        // The first reconnect after a live connection is immediate; later ones back off.
        let error = CoreError::offline(format!(
            "The online service connection was lost ({reason})."
        ));
        self.retry(error, None, welcomed.then_some(Duration::ZERO), false);
    }

    /// Schedules the next attempt. `status` is an HTTP status, `rejected` an error frame.
    fn retry(
        &self,
        error: CoreError,
        status: Option<u16>,
        delay: Option<Duration>,
        rejected: bool,
    ) {
        let (paused, unreachable, phase) = {
            let mut state = self.borrow_mut();
            if state.phase == LinkPhase::Stopped {
                return;
            }
            state.last_error = Some(error);
            let unreachable =
                self.is_remote && state.identity.is_none() && !state.sessions.is_empty();
            if state.paused {
                let phase = if state.identity.is_some() {
                    LinkPhase::Reconnecting
                } else {
                    LinkPhase::Unavailable
                };
                state.retry_at = None;
                (true, unreachable, phase)
            } else {
                let answered = rejected || status.is_some();
                let delay = delay.unwrap_or_else(|| {
                    if status == Some(404) {
                        return UNAVAILABLE_RETRY;
                    }
                    let cap = if state.identity.is_some() || !answered {
                        RECONNECT_MAX_MS
                    } else {
                        FRESH_RETRY_MAX_MS
                    };
                    let ms = cap.min(RECONNECT_BASE_MS << state.failures.min(10));
                    state.failures += 1;
                    Duration::from_millis(ms).mul_f64(0.8 + random_unit() * 0.4)
                });
                state.retry_at = Some(Deadline::after(delay));
                let phase = if state.identity.is_some() {
                    LinkPhase::Reconnecting
                } else if delay.is_zero() {
                    LinkPhase::Connecting
                } else {
                    LinkPhase::Unavailable
                };
                (false, unreachable, phase)
            }
        };
        // Sessions opened on a link to another data plane before it ever connected fail at once.
        if unreachable && !paused {
            self.reset("unreachable");
        }
        self.set_phase(phase);
        self.wake.notify();
    }

    /// An error frame ends the link at the center: connect again with a fresh ticket.
    fn server_error(&self, code: &str) {
        let socket = {
            let mut state = self.borrow_mut();
            Self::close_socket(&mut state)
        };
        Self::hang_up(socket);
        self.reset(code);
        let resume = matches!(code, "resume_expired" | "invalid_resume");
        let error = CoreError::new(
            "core_hub_rejected",
            format!("The online service refused the connection ({code})."),
            true,
        );
        self.retry(error, None, resume.then_some(Duration::ZERO), true);
    }

    /// Forgets the link: ends its sessions and restarts sequence numbers.
    fn reset(&self, reason: &str) {
        let sessions: Vec<SessionRef> = {
            let mut state = self.borrow_mut();
            state.identity = None;
            state.sent = 0;
            state.recv = 0;
            state.acked = 0;
            state.unacked.clear();
            state.unacked_bytes = 0;
            state.pending_opens.clear();
            state.hosts = None;
            state.hosts_version = 0;
            state.shares = None;
            state.share_link = None;
            state.share_call = None;
            state.share_retry_at = None;
            state.use_ticket = false;
            state.token_failures = 0;
            state.grace_at = None;
            state.sessions.drain().map(|(_, session)| session).collect()
        };
        for session in sessions {
            session
                .borrow_mut()
                .finish(&format!("The online service link was reset ({reason})."));
        }
        self.arm_idle();
        self.changed.notify();
    }

    fn stop(&self) {
        if self.borrow().phase == LinkPhase::Stopped {
            return;
        }
        // Links to other data planes belong to this one.
        let remotes: Vec<Link> = self.borrow_mut().remotes.drain().map(|(_, l)| l).collect();
        for remote in remotes {
            remote.stop();
        }
        // Release the peer's resources now instead of after the grace period.
        let welcomed = self.borrow().welcomed;
        if welcomed {
            for session in self.sessions() {
                let (id, opened) = {
                    let data = session.borrow();
                    (data.id.clone(), data.stage != Stage::Hello)
                };
                if opened {
                    self.release_session(&id, Some("closed"));
                    session
                        .borrow_mut()
                        .finish("Signed out of the online service.");
                }
            }
        }
        let socket = {
            let mut state = self.borrow_mut();
            state.paused = false;
            state.home_route = None;
            state.retry_at = None;
            state.idle_at = None;
            Self::close_socket(&mut state)
        };
        Self::hang_up(socket);
        self.reset("stopped");
        self.set_phase(LinkPhase::Stopped);
        self.wake.notify();
    }

    fn welcome(&self, welcome: Welcome, center_url: &str, features: &[&'static str]) {
        self.borrow_mut().handshake_by = None;
        if welcome.resumed {
            let valid = {
                let state = self.borrow();
                state
                    .identity
                    .as_ref()
                    .is_some_and(|id| id.id == welcome.link)
                    && welcome.recv <= state.sent
            };
            if !valid {
                self.server_error("invalid_resume");
                return;
            }
            if let Some(identity) = self.borrow_mut().identity.as_mut() {
                identity.lost = None;
                identity.methods.clone_from(&welcome.center_methods);
            }
        } else if !self.new_identity(&welcome, center_url, features) {
            return;
        }
        {
            let mut state = self.borrow_mut();
            state.sent_presence = None;
            state.failures = 0;
            state.token_failures = 0;
            state.use_ticket = false;
            state.grace_at = None;
        }
        let pending = std::mem::take(&mut self.borrow_mut().pending_opens);
        for session in pending {
            if self.send_open(&session).is_err() {
                session::abort(&session, "The Hub session could not be opened.", "failed");
            }
        }
        // Frames pumped by this release join the buffer so the replay sends them in order.
        self.release(welcome.recv);
        let replay: Vec<Vec<u8>> = {
            let mut state = self.borrow_mut();
            state.welcomed = true;
            state.last_error = None;
            state
                .unacked
                .iter()
                .map(|(_, frame)| frame.clone())
                .collect()
        };
        for frame in replay {
            self.write(frame);
        }
        if !self.borrow().welcomed {
            return;
        }
        // Link frames are not replayed: repeat the latest credit and visibility.
        if welcome.resumed {
            for session in self.sessions() {
                let (id, credit) = {
                    let data = session.borrow();
                    (data.id.clone(), data.peer_window.map(|_| data.delivered))
                };
                if let Some(credit) = credit.filter(|credit| *credit > 0) {
                    self.send_credit(&id, credit);
                }
                session::pump(&session);
            }
        }
        self.send_presence();
        let ping = self.borrow().identity.as_ref().map(|id| id.ping);
        if let Some(ping) = ping {
            self.borrow_mut().ping_at = Some(Deadline::after(ping));
        }
        self.set_phase(LinkPhase::Online);
    }

    /// A new link replaces the old one: its sessions and sequence numbers are gone.
    fn new_identity(&self, welcome: &Welcome, center_url: &str, features: &[&'static str]) -> bool {
        let generation = self.borrow().generation;
        if self.borrow().identity.is_some() {
            self.reset("link_reset");
        }
        if welcome.resume_token.is_none() {
            self.lost(generation, "invalid_welcome");
            return false;
        }
        // Without every required feature there are no hosts, leases or presence to rely on.
        if !welcome.missing_features(self.required()).is_empty() {
            self.lost(generation, "missing_features");
            self.borrow_mut().last_error = Some(missing_features());
            self.changed.notify();
            return false;
        }
        let enabled = |feature: &str| {
            features.contains(&feature) && welcome.f.iter().any(|name| name == feature)
        };
        self.borrow_mut().identity = Some(Identity {
            id: welcome.link.clone(),
            token: welcome.resume_token.clone(),
            center_url: center_url.to_owned(),
            grace: Duration::from_secs(welcome.grace_seconds),
            lost: None,
            methods: welcome.center_methods.clone(),
            ping: welcome
                .ping_seconds
                .filter(|seconds| *seconds > 0)
                .map_or(HEARTBEAT, Duration::from_secs),
            features: features.to_vec(),
            redirect: enabled(REDIRECT_FEATURE),
            deflate: enabled(DEFLATE_FEATURE),
            inflate_limit: welcome.inflate_limit(),
        });
        true
    }

    fn receive(&self, bytes: &[u8], center_url: &str, features: &[&'static str]) {
        let generation = self.borrow().generation;
        let Ok(frame) = InboundFrame::decode(bytes) else {
            self.lost(generation, "invalid_frame");
            return;
        };
        let welcomed = self.borrow().welcomed;
        match &frame.header {
            InboundHeader::Error { code } => return self.server_error(code),
            InboundHeader::Credit { s, c } => {
                if welcomed && let Some(session) = self.session(s) {
                    let more = {
                        let mut data = session.borrow_mut();
                        let more = data.peer_window.is_some() && *c > data.peer_credit;
                        if more {
                            data.peer_credit = *c;
                        }
                        more
                    };
                    if more {
                        session::pump(&session);
                    }
                }
                return;
            }
            InboundHeader::Welcome(welcome) if !welcomed => {
                return self.welcome(welcome.clone(), center_url, features);
            }
            _ if !welcomed => return self.lost(generation, "unexpected_frame"),
            InboundHeader::Welcome(_) => return self.lost(generation, "unexpected_frame"),
            InboundHeader::Ack { a } => return self.release(*a),
            InboundHeader::Pong { .. } => {
                let mut state = self.borrow_mut();
                state.pong_by = None;
                let ping = state.identity.as_ref().map_or(HEARTBEAT, |id| id.ping);
                state.ping_at = Some(Deadline::after(ping));
                return;
            }
            _ => {}
        }
        let Some(seq) = frame.header.seq() else {
            return;
        };
        // Coalesce acknowledgements: one per short burst, or sooner under sustained traffic.
        let flush = {
            let mut state = self.borrow_mut();
            let flush = state.recv.saturating_sub(state.acked) >= ACK_EVERY;
            if !flush && state.ack_at.is_none() {
                state.ack_at = Some(Deadline::after(ACK_DELAY));
            }
            flush
        };
        if flush {
            self.flush_ack();
        }
        // Duplicates can follow a resume; frames already delivered are dropped.
        if seq <= self.borrow().recv {
            return;
        }
        self.borrow_mut().recv = seq;
        self.dispatch(&frame);
    }

    fn dispatch(&self, frame: &InboundFrame<'_>) {
        match &frame.header {
            InboundHeader::Hosts { ver, full, .. } => {
                self.hosts_received(*ver, *full, frame.payload);
            }
            InboundHeader::SharePresence { .. } => self.shares_received(frame.payload),
            InboundHeader::Reply { id, .. } => self.reply_received(id, frame.payload),
            InboundHeader::Accept { s, w, .. } => self.accepted(s, *w, frame),
            InboundHeader::Msg { s: Some(s), pt, .. } => self.message(s, *pt, frame),
            InboundHeader::Close {
                s, code, redirect, ..
            } => self.closed(s, code, redirect.as_ref()),
            // Groups, events and private signals have no consumer here; `open` is for hosts.
            _ => {}
        }
    }

    /// The payload of a session, inflated; a failure ends only that session.
    fn content(&self, session: &SessionRef, frame: &InboundFrame<'_>) -> Option<Vec<u8>> {
        let limit = session.borrow().inflating.then(|| {
            self.borrow()
                .identity
                .as_ref()
                .map_or(ait_wire::hub::MAX_PAYLOAD_BYTES, |id| id.inflate_limit)
        });
        if let Ok(content) = frame.content(limit) {
            Some(content.into_owned())
        } else {
            session::abort(session, "An invalid compressed Hub message.", "failed");
            None
        }
    }

    fn accepted(&self, id: &str, window: Option<u64>, frame: &InboundFrame<'_>) {
        let Some(session) = self.session(id) else {
            return;
        };
        if session.borrow().stage != Stage::Accept {
            session::abort(&session, "An unexpected Hub session accept.", "failed");
            return;
        }
        let Some(payload) = self.content(&session, frame) else {
            return;
        };
        {
            let mut data = session.borrow_mut();
            data.stage = Stage::Ready;
            data.hello = None;
            data.accept_by = None;
            // An accept without a window means the host has no flow control.
            data.peer_window = window;
            if !payload.is_empty() {
                let text = String::from_utf8_lossy(&payload).into_owned();
                data.deliver(Incoming::Text(text), 0);
            }
        }
        session::pump(&session);
    }

    fn message(&self, id: &str, pt: PayloadType, frame: &InboundFrame<'_>) {
        let Some(session) = self.session(id) else {
            return;
        };
        let wire = frame.payload.len() as u64;
        let Some(payload) = self.content(&session, frame) else {
            return;
        };
        let incoming = match pt {
            PayloadType::Text => Incoming::Text(String::from_utf8_lossy(&payload).into_owned()),
            PayloadType::Binary => Incoming::Binary(payload),
        };
        session.borrow_mut().deliver(incoming, wire);
    }

    fn closed(&self, id: &str, code: &str, redirect: Option<&Value>) {
        let Some(session) = self.session(id) else {
            return;
        };
        if code == "redirect" && self.follow(&session, redirect) {
            return;
        }
        self.borrow_mut().sessions.remove(id);
        {
            let mut data = session.borrow_mut();
            data.close_code = Some(code.to_owned());
            data.finish(&format!("Hub session closed ({code})."));
        }
        self.arm_idle();
    }

    /// Repeats an `open` the center refused with `redirect` on the link of the named data plane.
    fn follow(&self, session: &SessionRef, redirect: Option<&Value>) -> bool {
        let Some(target) = redirect.and_then(RedirectTarget::parse) else {
            return false;
        };
        let allowed = {
            let data = session.borrow();
            data.stage == Stage::Accept
                && data.hello.is_some()
                && target.node == data.node
                && target.epoch >= data.epoch
                && data.redirects < MAX_REDIRECTS
                && self
                    .borrow()
                    .identity
                    .as_ref()
                    .is_some_and(|id| id.redirect)
        };
        // A link to another data plane redirects through its account link.
        let Some(this) = session.borrow().link.upgrade() else {
            return false;
        };
        if !allowed {
            return false;
        }
        let next = Link(this).link_to(&target.route);
        if std::ptr::eq(Rc::as_ptr(&next.0), self) || next.phase() == LinkPhase::Stopped {
            return false;
        }
        let id = session.borrow().id.clone();
        {
            let mut state = next.0.borrow_mut();
            if state.sessions.len() >= MAX_SESSIONS || state.sessions.contains_key(&id) {
                return false;
            }
            state.idle_at = None;
            state.sessions.insert(id.clone(), session.clone());
        }
        self.borrow_mut().sessions.remove(&id);
        self.arm_idle();
        {
            let mut data = session.borrow_mut();
            data.link = Rc::downgrade(&next.0);
            data.redirects += 1;
            data.epoch = target.epoch;
        }
        if session::open(session).is_err() {
            session::abort(session, "The Hub session redirect failed.", "failed");
        }
        true
    }

    /// Applies a full `hosts` snapshot or a delta. A delta whose version does not follow is
    /// dropped, and later ones with it, until the next full snapshot.
    fn hosts_received(&self, version: u64, full: bool, payload: &[u8]) {
        let Ok(update) = HostsUpdate::parse(payload, full) else {
            return;
        };
        {
            let mut state = self.borrow_mut();
            match update {
                HostsUpdate::Full(hosts) => {
                    state.hosts = Some(
                        hosts
                            .into_iter()
                            .map(|host| (host.host_id.clone(), host))
                            .collect(),
                    );
                }
                HostsUpdate::Delta { upsert, remove } => {
                    let follows = state.hosts_version.checked_add(1) == Some(version);
                    let Some(hosts) = state.hosts.as_mut().filter(|_| follows) else {
                        state.hosts_version = u64::MAX;
                        return;
                    };
                    for id in remove {
                        hosts.remove(&id);
                    }
                    for host in upsert {
                        hosts.insert(host.host_id.clone(), host);
                    }
                }
            }
            state.hosts_version = version;
        }
        self.changed.notify();
    }

    fn shares_received(&self, payload: &[u8]) {
        let Some(shares) = parse_shares(payload) else {
            return;
        };
        let changed = {
            let mut state = self.borrow_mut();
            let changed = state.shares.as_ref() != Some(&shares);
            state.shares = Some(shares);
            changed
        };
        if changed {
            self.changed.notify();
        }
    }

    fn reply_received(&self, id: &str, payload: &[u8]) {
        let mut state = self.borrow_mut();
        if state.share_call.as_ref().is_none_or(|(call, _)| call != id) {
            return;
        }
        state.share_call = None;
        if parse_reply(payload).is_err() {
            state.share_link = None;
            state.share_retry_at = Some(Deadline::after(SHARE_RETRY));
        }
    }

    /// Asks for the shares once on every new account link.
    fn subscribe_shares(&self) {
        if self.is_remote || self.options.lane == HubLane::Bulk {
            return;
        }
        let id = uuid::Uuid::new_v4().to_string();
        {
            let mut state = self.borrow_mut();
            if !state.welcomed || state.share_retry_at.is_some_and(|at| !at.passed()) {
                return;
            }
            let Some(identity) = state.identity.as_ref() else {
                return;
            };
            if state.share_link.as_deref() == Some(identity.id.as_str())
                || !identity.methods.iter().any(|name| name == SHARE_SUBSCRIBE)
            {
                return;
            }
            state.share_link = Some(identity.id.clone());
            state.share_retry_at = None;
            state.share_call = Some((id.clone(), Deadline::after(CALL_TIMEOUT)));
        }
        let sent = self.send_sequenced(|seq| {
            OutboundHeader::Call {
                seq,
                id: &id,
                method: SHARE_SUBSCRIBE,
            }
            .encode(b"{}")
            .map_err(|_| SendError::Invalid)
        });
        if sent.is_err() {
            let mut state = self.borrow_mut();
            state.share_link = None;
            state.share_call = None;
            state.share_retry_at = Some(Deadline::after(SHARE_RETRY));
        }
    }

    /// The next moment a timer is due.
    fn next_timer(&self) -> Option<Duration> {
        let state = self.borrow();
        let sessions = state
            .sessions
            .values()
            .filter_map(|session| session.borrow().accept_by);
        [
            state.retry_at.filter(|_| state.socket.is_none()),
            state.handshake_by,
            state.ack_at,
            state.ping_at,
            state.pong_by,
            state.grace_at,
            state.idle_at,
            state.share_retry_at,
            state.share_call.as_ref().map(|(_, at)| *at),
        ]
        .into_iter()
        .flatten()
        .chain(sessions)
        .map(Deadline::left)
        .min()
    }

    /// Runs every timer that is due.
    fn timers(&self) {
        let due = |slot: Option<Deadline>| slot.is_some_and(Deadline::passed);
        for session in self.sessions() {
            if due(session.borrow().accept_by) {
                session::abort(
                    &session,
                    "The Hub session was not accepted in time.",
                    "failed",
                );
            }
        }
        if due(self.borrow().idle_at) {
            self.borrow_mut().idle_at = None;
            if self.borrow().sessions.is_empty() {
                self.stop();
                return;
            }
        }
        if due(self.borrow().grace_at) {
            self.borrow_mut().grace_at = None;
            if self
                .borrow()
                .identity
                .as_ref()
                .is_some_and(|id| id.lost.is_some())
            {
                self.reset("grace_expired");
                if self.borrow().phase == LinkPhase::Reconnecting {
                    let paused = self.borrow().paused;
                    self.set_phase(if paused {
                        LinkPhase::Unavailable
                    } else {
                        LinkPhase::Connecting
                    });
                }
            }
        }
        let generation = self.borrow().generation;
        if due(self.borrow().handshake_by) {
            return self.lost(generation, "handshake_timeout");
        }
        if due(self.borrow().pong_by) {
            return self.lost(generation, "verify_timeout");
        }
        if due(self.borrow().ping_at) {
            self.ping(PONG_TIMEOUT);
        }
        if due(self.borrow().ack_at) {
            self.flush_ack();
        }
        if due(self.borrow().share_call.as_ref().map(|(_, at)| *at)) {
            let mut state = self.borrow_mut();
            state.share_call = None;
            state.share_link = None;
            state.share_retry_at = Some(Deadline::after(SHARE_RETRY));
        }
        if due(self.borrow().share_retry_at) {
            self.borrow_mut().share_retry_at = None;
        }
    }
}

/// What one connection attempt uses.
struct Attempt {
    socket: Rc<dyn Socket>,
    center_url: String,
    features: Vec<&'static str>,
    generation: u64,
}

/// What a new link connects with, unless the ticket failed or the attempt was given up.
fn redeem(
    weak: &Weak<Inner>,
    generation: u64,
    ticket: Result<Ticket, TicketError>,
) -> Option<(String, Secret, Vec<&'static str>)> {
    let inner = weak.upgrade()?;
    if inner.borrow().generation != generation {
        return None;
    }
    let ticket = match ticket {
        Ok(ticket) => ticket,
        Err(failed) => {
            inner.retry(failed.error, failed.status, None, false);
            return None;
        }
    };
    // A ticket from another center can never resume this link.
    let moved = inner
        .borrow()
        .identity
        .as_ref()
        .is_some_and(|id| id.center_url != ticket.center_url);
    if moved {
        inner.reset("center_changed");
    }
    let kept = inner
        .borrow()
        .identity
        .as_ref()
        .map(|id| id.features.clone());
    let features = kept.unwrap_or_else(|| inner.announced(&ticket.features));
    Some((ticket.center_url, ticket.ticket, features))
}

/// Gets a credential and opens the socket; `None` when the attempt failed or was given up.
async fn connect(weak: &Weak<Inner>) -> Option<Attempt> {
    let inner = weak.upgrade()?;
    let expired = inner.borrow().identity.as_ref().is_some_and(|id| {
        id.lost.is_some() && inner.borrow().grace_at.is_some_and(Deadline::passed)
    });
    if expired {
        inner.reset("grace_expired");
    }
    let (generation, resumable, phase) = {
        let mut state = inner.borrow_mut();
        state.generation += 1;
        state.retry_at = None;
        let resumable = state
            .identity
            .as_ref()
            .filter(|_| !state.use_ticket)
            .and_then(|id| {
                let token = id.token.as_ref()?;
                Some((
                    id.center_url.clone(),
                    Secret::new(token.expose()),
                    id.features.clone(),
                ))
            });
        let phase = if state.identity.is_some() {
            LinkPhase::Reconnecting
        } else {
            LinkPhase::Connecting
        };
        (state.generation, resumable, phase)
    };
    inner.set_phase(phase);
    let (center_url, credential, features) = if let Some(resumable) = resumable {
        resumable
    } else {
        let tickets = inner.options.tickets.clone();
        let lane = inner.options.lane;
        drop(inner);
        let ticket = tickets.ticket(lane).await;
        redeem(weak, generation, ticket)?
    };
    let inner = weak.upgrade()?;
    let url = inner
        .options
        .hub_url
        .clone()
        .unwrap_or_else(|| ws_url(&center_url));
    if !inner.is_remote {
        inner.borrow_mut().home_route =
            HubRoute::new(&http_url(&url), &url).map(|route| HubRoute {
                center: center_url.clone(),
                ..route
            });
    }
    let dialer = (inner.options.dial)(&url, &credential);
    drop(inner);
    let opened = time::timeout(HANDSHAKE_TIMEOUT, dialer.dial(&[])).await;
    let inner = weak.upgrade()?;
    if inner.borrow().generation != generation {
        if let Ok(Ok(socket)) = opened {
            Inner::hang_up(Some(socket));
        }
        return None;
    }
    let socket = match opened {
        Ok(Ok(socket)) => socket,
        Ok(Err(error)) => {
            inner.lost(generation, &error.code);
            return None;
        }
        Err(()) => {
            inner.lost(generation, "handshake_timeout");
            return None;
        }
    };
    inner.greet(socket.clone(), &features);
    Some(Attempt {
        socket,
        center_url,
        features,
        generation,
    })
}

/// Runs a link until it is stopped.
async fn drive(weak: Weak<Inner>, wake: Rc<Changes>) {
    loop {
        // Wait until an attempt is due.
        loop {
            let version = wake.version();
            let Some(inner) = weak.upgrade() else { return };
            inner.timers();
            let (phase, paused, retry_at) = {
                let state = inner.borrow();
                (state.phase, state.paused, state.retry_at)
            };
            if phase == LinkPhase::Stopped {
                return;
            }
            if !paused && retry_at.is_none_or(Deadline::passed) {
                break;
            }
            let timer = inner.next_timer().filter(|left| !left.is_zero());
            drop(inner);
            match timer {
                // Either way the loop looks again.
                Some(left) => drop(time::timeout(left, wake.after(version)).await),
                None => wake.after(version).await,
            }
        }
        let Some(attempt) = connect(&weak).await else {
            continue;
        };
        loop {
            let version = wake.version();
            let Some(inner) = weak.upgrade() else { return };
            inner.timers();
            inner.subscribe_shares();
            if inner.borrow().generation != attempt.generation {
                break;
            }
            let timer = inner.next_timer();
            drop(inner);
            let event = select(&attempt.socket, &wake, version, timer).await;
            let Some(inner) = weak.upgrade() else { return };
            if inner.borrow().generation != attempt.generation {
                break;
            }
            match event {
                Woke::Incoming(Incoming::Binary(bytes)) => {
                    inner.receive(&bytes, &attempt.center_url, &attempt.features);
                }
                Woke::Incoming(Incoming::Text(_)) => {
                    inner.lost(attempt.generation, "invalid_frame");
                }
                Woke::Incoming(Incoming::Closed { .. }) => {
                    inner.lost(attempt.generation, "closed");
                }
                Woke::Changed | Woke::Timer => {}
            }
        }
    }
}
