//! An in-memory `ait-hub-v1` center: links with resume and replay, and sessions piped to
//! [`FakeDaemon`]s.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Write as _;
use std::rc::Rc;

use serde_json::{Value, json};

use super::FakeDaemon;
use crate::CoreError;
use crate::bridge::{LocalFuture, Secret};
use crate::hub::HubDial;
use crate::net::SocketDialer;
use crate::net::transport::{Incoming, MemorySocket, Outgoing, Socket, memory_socket_pair};

/// One frame a client sent: its header and payload.
#[derive(Clone)]
pub(crate) struct ClientFrame {
    pub(crate) header: Value,
    pub(crate) payload: Vec<u8>,
}

struct Session {
    daemon: Rc<dyn Socket>,
    accepted: bool,
    za: bool,
    download: bool,
    received: u64,
}

struct Link {
    token: String,
    socket: Option<Rc<MemorySocket>>,
    /// The last sequence number sent to the client.
    sent: u64,
    /// The last sequence number received from the client.
    recv: u64,
    unacked: VecDeque<(u64, Vec<u8>)>,
    features: Vec<String>,
    sessions: HashMap<String, Session>,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "independent switches of a test double"
)]
pub(crate) struct Config {
    /// The features `welcome` enables of those `hello` announces.
    pub(crate) features: Vec<String>,
    pub(crate) grace_seconds: u64,
    pub(crate) window: Option<u64>,
    /// Grant credit for what the client sends.
    pub(crate) grant: bool,
    /// Acknowledge the client's frames.
    pub(crate) ack: bool,
    /// Compress payloads of sessions that asked for it.
    pub(crate) deflate: bool,
    /// Answer every `open` with `close{redirect}`, each time to another data plane.
    pub(crate) redirect: bool,
    /// Answer pings.
    pub(crate) pong: bool,
}

struct State {
    config: Config,
    links: HashMap<String, Link>,
    next_link: u32,
    daemons: HashMap<String, FakeDaemon>,
    hosts: Vec<Value>,
    shares: Vec<Value>,
    frames: Vec<ClientFrame>,
    credentials: Vec<(String, String)>,
    refuse_dials: bool,
    hosts_version: u64,
    downloads: Vec<String>,
    redirects: u32,
}

/// A Hub answering in memory.
#[derive(Clone)]
pub(crate) struct FakeHub {
    state: Rc<RefCell<State>>,
    tickets: Rc<RefCell<HashSet<String>>>,
}

pub(crate) fn frame(header: &Value, payload: &[u8]) -> Vec<u8> {
    let header = header.to_string();
    let mut frame = u16::try_from(header.len())
        .expect("a short header")
        .to_be_bytes()
        .to_vec();
    frame.extend_from_slice(header.as_bytes());
    frame.extend_from_slice(payload);
    frame
}

pub(crate) fn deflated(payload: &[u8]) -> Vec<u8> {
    let mut encoder =
        flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(payload).expect("written to memory");
    encoder.finish().expect("finished")
}

/// A host as a `hosts` frame lists it.
pub(crate) fn host(host_id: &str, node_id: &str, server_id: &str, state: &str) -> Value {
    json!({
        "host_id": host_id, "node_id": node_id, "server_id": server_id, "instance_id": "i",
        "name": format!("Host {host_id}"), "platform": "linux", "state": state,
        "offline_since": null, "f": ["download"],
    })
}

impl FakeHub {
    pub(crate) fn new(tickets: Rc<RefCell<HashSet<String>>>) -> Self {
        Self {
            tickets,
            state: Rc::new(RefCell::new(State {
                config: Config {
                    features: ["lease", "hosts", "state", "credit", "download"]
                        .map(str::to_owned)
                        .to_vec(),
                    grace_seconds: 60,
                    window: Some(1024 * 1024),
                    grant: true,
                    ack: true,
                    deflate: false,
                    redirect: false,
                    pong: true,
                },
                links: HashMap::new(),
                next_link: 0,
                daemons: HashMap::new(),
                hosts: Vec::new(),
                shares: Vec::new(),
                frames: Vec::new(),
                credentials: Vec::new(),
                refuse_dials: false,
                hosts_version: 0,
                downloads: Vec::new(),
                redirects: 0,
            })),
        }
    }

    pub(crate) fn config(&self, change: impl FnOnce(&mut Config)) {
        change(&mut self.state.borrow_mut().config);
    }

    /// The daemon behind a node.
    pub(crate) fn serve(&self, node_id: &str, daemon: &FakeDaemon) {
        self.state
            .borrow_mut()
            .daemons
            .insert(node_id.to_owned(), daemon.clone());
    }

    /// Replaces the hosts and tells every link.
    pub(crate) fn set_hosts(&self, hosts: Vec<Value>) {
        let links: Vec<String> = {
            let mut state = self.state.borrow_mut();
            state.hosts = hosts;
            state.links.keys().cloned().collect()
        };
        for link in links {
            self.send_hosts(&link);
        }
    }

    pub(crate) fn set_shares(&self, shares: Vec<Value>) {
        self.state.borrow_mut().shares = shares;
        let links: Vec<String> = self.state.borrow().links.keys().cloned().collect();
        for link in links {
            self.send_shares(&link);
        }
    }

    pub(crate) fn frames(&self) -> Vec<ClientFrame> {
        self.state.borrow().frames.clone()
    }

    pub(crate) fn frames_of(&self, t: &str) -> Vec<ClientFrame> {
        self.frames()
            .into_iter()
            .filter(|frame| frame.header["t"] == t)
            .collect()
    }

    /// The URL and credential of every connection.
    pub(crate) fn credentials(&self) -> Vec<(String, String)> {
        self.state.borrow().credentials.clone()
    }

    /// Tokens of the downloads opened.
    pub(crate) fn downloads(&self) -> Vec<String> {
        self.state.borrow().downloads.clone()
    }

    pub(crate) fn link_count(&self) -> usize {
        self.state.borrow().links.len()
    }

    pub(crate) fn refuse_dials(&self, refuse: bool) {
        self.state.borrow_mut().refuse_dials = refuse;
    }

    /// Cuts every connection; the links stay for a resume.
    pub(crate) fn cut(&self) {
        let sockets: Vec<Rc<MemorySocket>> = self
            .state
            .borrow_mut()
            .links
            .values_mut()
            .filter_map(|link| link.socket.take())
            .collect();
        for socket in sockets {
            socket.force_close(1006, "cut");
        }
    }

    /// Forgets every link, so none can be resumed.
    pub(crate) fn forget(&self) {
        self.cut();
        self.state.borrow_mut().links.clear();
    }

    /// Sends a session message to the client as if the host had; kept for replay while cut.
    pub(crate) fn push(&self, link: &str, header: Value, payload: &[u8]) {
        let mut state = self.state.borrow_mut();
        let Some(link) = state.links.get_mut(link) else {
            return;
        };
        let mut header = header;
        link.sent += 1;
        header["seq"] = json!(link.sent);
        let bytes = frame(&header, payload);
        link.unacked.push_back((link.sent, bytes.clone()));
        if let Some(socket) = &link.socket {
            // A closed socket replays it after the resume.
            let _ = socket.send(Outgoing::Binary(bytes));
        }
    }

    /// Sends an unsequenced or hand-made frame on the newest connection.
    pub(crate) fn raw(&self, header: &Value, payload: &[u8]) {
        let state = self.state.borrow();
        for link in state.links.values() {
            if let Some(socket) = &link.socket {
                let _ = socket.send(Outgoing::Binary(frame(header, payload)));
            }
        }
    }

    fn send_hosts(&self, link: &str) {
        let (hosts, version) = {
            let mut state = self.state.borrow_mut();
            state.hosts_version += 1;
            (state.hosts.clone(), state.hosts_version)
        };
        self.push(
            link,
            json!({ "t": "hosts", "ver": version, "full": true }),
            json!({ "hosts": hosts }).to_string().as_bytes(),
        );
    }

    fn send_shares(&self, link: &str) {
        let shares = self.state.borrow().shares.clone();
        self.push(
            link,
            json!({ "t": "share_presence" }),
            json!({ "shares": shares }).to_string().as_bytes(),
        );
    }

    pub(crate) fn dial(&self) -> HubDial {
        let hub = self.clone();
        Rc::new(move |url, credential| {
            Rc::new(HubDialer {
                hub: hub.clone(),
                url: url.to_owned(),
                credential: credential.clone(),
            })
        })
    }

    fn accept(&self, url: &str, credential: &str) -> Result<Rc<dyn Socket>, CoreError> {
        if self.state.borrow().refuse_dials {
            return Err(CoreError::offline("refused"));
        }
        self.state
            .borrow_mut()
            .credentials
            .push((url.to_owned(), credential.to_owned()));
        let (client, server) = memory_socket_pair();
        tokio::task::spawn_local(serve(self.clone(), server, credential.to_owned()));
        Ok(client)
    }

    /// Answers `hello`; `None` ends the connection.
    fn hello(&self, socket: &Rc<MemorySocket>, credential: &str, header: &Value) -> Option<String> {
        let ticket = self.tickets.borrow_mut().remove(credential);
        let announced: Vec<String> =
            serde_json::from_value(header["f"].clone()).unwrap_or_default();
        let resume = header["resume"]["link"].as_str().map(str::to_owned);
        let error = |code: &str| {
            let _ = socket.send(Outgoing::Binary(frame(
                &json!({ "t": "error", "code": code }),
                &[],
            )));
        };
        let mut state = self.state.borrow_mut();
        let enabled: Vec<String> = announced
            .iter()
            .filter(|f| state.config.features.contains(f))
            .cloned()
            .collect();
        let grace = state.config.grace_seconds;
        if let Some(id) = resume {
            let Some(link) = state.links.get_mut(&id) else {
                error("resume_expired");
                return None;
            };
            if !ticket && link.token != credential {
                error("unauthorized");
                return None;
            }
            let acked = header["resume"]["recv"].as_u64().unwrap_or(0);
            link.unacked.retain(|(seq, _)| *seq > acked);
            link.socket = Some(socket.clone());
            let welcome = json!({
                "t": "welcome", "v": 1, "link": id, "resumed": true, "recv": link.recv,
                "node_id": "n", "grace_seconds": grace, "ping_seconds": 20,
                "max_payload": 1_048_576, "f": link.features,
                "center_methods": ["share.subscribe"],
            });
            let _ = socket.send(Outgoing::Binary(frame(&welcome, &[])));
            for (_, bytes) in &link.unacked {
                let _ = socket.send(Outgoing::Binary(bytes.clone()));
            }
            return Some(id);
        }
        if !ticket {
            error("unauthorized");
            return None;
        }
        state.next_link += 1;
        let id = format!("link-{}", state.next_link);
        let token = format!("resume-secret-{}", state.next_link);
        let welcome = json!({
            "t": "welcome", "v": 1, "link": id, "resumed": false, "recv": 0,
            "resume_token": token, "node_id": "n", "grace_seconds": grace,
            "ping_seconds": 20, "max_payload": 1_048_576, "f": enabled,
            "center_methods": ["share.subscribe"],
        });
        state.links.insert(
            id.clone(),
            Link {
                token,
                socket: Some(socket.clone()),
                sent: 0,
                recv: 0,
                unacked: VecDeque::new(),
                features: enabled.clone(),
                sessions: HashMap::new(),
            },
        );
        drop(state);
        let _ = socket.send(Outgoing::Binary(frame(&welcome, &[])));
        if enabled.iter().any(|f| f == "hosts") {
            self.send_hosts(&id);
        }
        Some(id)
    }

    async fn receive(&self, socket: &Rc<MemorySocket>, id: &str, header: Value, payload: Vec<u8>) {
        if let Some(seq) = header["seq"].as_u64() {
            let ack = {
                let mut state = self.state.borrow_mut();
                let ack = state.config.ack;
                let Some(link) = state.links.get_mut(id) else {
                    return;
                };
                if seq <= link.recv {
                    return;
                }
                link.recv = seq;
                ack
            };
            if ack {
                let _ = socket.send(Outgoing::Binary(frame(
                    &json!({ "t": "ack", "a": seq }),
                    &[],
                )));
            }
        }
        match header["t"].as_str().unwrap_or_default() {
            "ping" if self.state.borrow().config.pong => {
                let pong = json!({ "t": "pong", "n": header["n"] });
                let _ = socket.send(Outgoing::Binary(frame(&pong, &[])));
            }
            "ack" => {
                let acked = header["a"].as_u64().unwrap_or(0);
                if let Some(link) = self.state.borrow_mut().links.get_mut(id) {
                    link.unacked.retain(|(seq, _)| *seq > acked);
                }
            }
            "call" => {
                let reply = json!({ "t": "reply", "id": header["id"] });
                self.push(id, reply, br#"{"result":{}}"#);
                self.send_shares(id);
            }
            "open" => self.open(id, &header, payload).await,
            "msg" => self.message(socket, id, &header, payload),
            "close" => {
                let s = header["s"].as_str().unwrap_or_default();
                if let Some(link) = self.state.borrow_mut().links.get_mut(id)
                    && let Some(session) = link.sessions.remove(s)
                {
                    let _ = session.daemon.send(Outgoing::Close {
                        code: 1000,
                        reason: String::new(),
                    });
                }
            }
            _ => {}
        }
    }

    async fn open(&self, id: &str, header: &Value, payload: Vec<u8>) {
        let s = header["s"].as_str().unwrap_or_default().to_owned();
        let close = |code: &str| json!({ "t": "close", "s": s, "code": code });
        if self.state.borrow().config.redirect {
            let n = {
                let mut state = self.state.borrow_mut();
                state.redirects += 1;
                state.redirects
            };
            let port = 9000 + n;
            let mut frame = close("redirect");
            frame["redirect"] = json!({
                "node": header["to"]["node"], "epoch": n,
                "center": format!("http://127.0.0.1:{port}/api"),
                "hub_url": format!("ws://127.0.0.1:{port}/v1/hub"),
            });
            self.push(id, frame, &[]);
            return;
        }
        let download = header["k"] == "download";
        if download {
            let token = serde_json::from_slice::<Value>(&payload)
                .ok()
                .and_then(|value| value["token"].as_str().map(str::to_owned))
                .unwrap_or_default();
            self.state.borrow_mut().downloads.push(token);
            self.push(id, json!({ "t": "accept", "s": s, "w": 1024 }), &[]);
            return;
        }
        let node = header["to"]["node"].as_str().unwrap_or_default();
        let daemon = self.state.borrow().daemons.get(node).cloned();
        let Some(daemon) = daemon else {
            self.push(id, close("peer_gone"), &[]);
            return;
        };
        let Ok(socket) = daemon.dialer().dial(&[]).await else {
            self.push(id, close("peer_gone"), &[]);
            return;
        };
        let za = header["za"] == true;
        if let Some(link) = self.state.borrow_mut().links.get_mut(id) {
            link.sessions.insert(
                s.clone(),
                Session {
                    daemon: socket.clone(),
                    accepted: false,
                    za,
                    download,
                    received: 0,
                },
            );
        }
        let _ = socket.send(Outgoing::Text(
            String::from_utf8_lossy(&payload).into_owned(),
        ));
        tokio::task::spawn_local(pipe(self.clone(), id.to_owned(), s, socket));
    }

    fn message(&self, socket: &Rc<MemorySocket>, id: &str, header: &Value, payload: Vec<u8>) {
        let s = header["s"].as_str().unwrap_or_default();
        let grant = self.state.borrow().config.grant;
        let (daemon, received) = {
            let mut state = self.state.borrow_mut();
            let Some(session) = state.links.get_mut(id).and_then(|l| l.sessions.get_mut(s)) else {
                return;
            };
            session.received += payload.len() as u64;
            (session.daemon.clone(), session.received)
        };
        let message = if header["pt"] == "text" {
            Outgoing::Text(String::from_utf8_lossy(&payload).into_owned())
        } else {
            Outgoing::Binary(payload)
        };
        let _ = daemon.send(message);
        if grant {
            let credit = json!({ "t": "credit", "s": s, "c": received });
            let _ = socket.send(Outgoing::Binary(frame(&credit, &[])));
        }
    }

    /// What the daemon of a session says, to the client.
    fn forward(&self, id: &str, s: &str, pt: &str, payload: &[u8]) {
        let (accept, compress, window) = {
            let mut state = self.state.borrow_mut();
            let deflate = state.config.deflate;
            let window = state.config.window;
            let Some(session) = state.links.get_mut(id).and_then(|l| l.sessions.get_mut(s)) else {
                return;
            };
            let accept = !std::mem::replace(&mut session.accepted, true);
            (accept, deflate && session.za && !session.download, window)
        };
        let mut header = if accept {
            json!({ "t": "accept", "s": s })
        } else {
            json!({ "t": "msg", "s": s, "pt": pt })
        };
        if accept && let Some(window) = window {
            header["w"] = json!(window);
        }
        if compress {
            header["z"] = json!(true);
            self.push(id, header, &deflated(payload));
        } else {
            self.push(id, header, payload);
        }
    }
}

async fn pipe(hub: FakeHub, link: String, session: String, daemon: Rc<dyn Socket>) {
    loop {
        match daemon.next().await {
            Incoming::Text(text) => hub.forward(&link, &session, "text", text.as_bytes()),
            Incoming::Binary(bytes) => hub.forward(&link, &session, "binary", &bytes),
            Incoming::Closed { .. } => {
                let open = hub
                    .state
                    .borrow_mut()
                    .links
                    .get_mut(&link)
                    .is_some_and(|l| l.sessions.remove(&session).is_some());
                if open {
                    hub.push(
                        &link,
                        json!({ "t": "close", "s": session, "code": "peer_gone" }),
                        &[],
                    );
                }
                return;
            }
        }
    }
}

async fn serve(hub: FakeHub, socket: Rc<MemorySocket>, credential: String) {
    let mut link = None;
    loop {
        let Incoming::Binary(bytes) = socket.next().await else {
            return;
        };
        let length = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
        let header: Value = serde_json::from_slice(&bytes[2..2 + length]).expect("a JSON header");
        let payload = bytes[2 + length..].to_vec();
        hub.state.borrow_mut().frames.push(ClientFrame {
            header: header.clone(),
            payload: payload.clone(),
        });
        match &link {
            None => {
                if header["t"] == "hello" {
                    link = hub.hello(&socket, &credential, &header);
                }
            }
            Some(id) => hub.receive(&socket, id, header, payload).await,
        }
    }
}

struct HubDialer {
    hub: FakeHub,
    url: String,
    credential: Secret,
}

impl SocketDialer for HubDialer {
    fn dial(&self, _: &[String]) -> LocalFuture<'_, Result<Rc<dyn Socket>, CoreError>> {
        Box::pin(async move { self.hub.accept(&self.url, self.credential.expose()) })
    }
}
