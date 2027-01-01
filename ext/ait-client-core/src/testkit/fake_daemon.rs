//! Scriptable in-memory and local WebSocket [`FakeDaemon`] for end-to-end protocol testing.
//!
//! Supports:
//! - Single-connection and 5-channel split handshakes (including refusing single mode to trigger
//!   automatic split fallback, custom protocol versions, and changing `instance_id`).
//! - Recording every received JSON request to prove zero write replays on disconnect or timeout.
//! - Admission refusals (`resource_exhausted` + `retryable`), silent drops (timeouts), forced
//!   disconnects mid-request.
//! - Large `0x30` chunked incoming/outgoing messages with `connection.chunk.ack`.
//! - Binary file downloads (`0x10..0x12`) and acknowledged uploads (`0x40..0x42` +
//!   `connection.upload.ack`).
//! - Binary terminal streams (`0x01..0x05`).
//! - Outgoing `HostCall` (`browser.automation.execute.request`) injection and answer capture.
//! - Real local `127.0.0.1:0` WebSocket server (on native targets) alongside zero-port in-memory
//!   sockets (on all targets).
#![cfg_attr(
    all(feature = "testkit", not(test)),
    expect(dead_code, reason = "the in-memory side serves the crate's own tests")
)]

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

use ait_wire::capabilities::server as server_caps;
use ait_wire::frames::BinaryFrame;
use ait_wire::frames::chunk::{ChunkAssembler, ChunkSender, needs_chunks};
use ait_wire::frames::file::{
    FileBody, FileEncoding, FileFrame, FileMetadata, MAX_FILE_CHUNK_BYTES,
};
use ait_wire::frames::terminal::TerminalFrame;
use ait_wire::handshake::{ProtocolVersion, ServerInfo};
use ait_wire::methods::single_capabilities;
use serde_json::{Map, Value};

use super::wire_dump::{self, Frame};
use crate::CoreError;
use crate::bridge::LocalFuture;
use crate::net::transport::{
    Incoming, MemorySocket, Outgoing, Socket, SocketDialer, memory_socket_pair,
};

/// Configuration for a [`FakeDaemon`].
#[derive(Debug, Clone)]
pub struct FakeDaemonConfig {
    /// Server identity returned in `server_info.info.server_id`.
    pub server_id: String,
    /// Process identity returned in `server_info.info.instance_id`.
    pub instance_id: String,
    /// Software version string.
    pub version: String,
    /// Protocol version advertised by the daemon.
    pub protocol: ProtocolVersion,
    /// Features advertised in `server_info.info.features`.
    pub features: Vec<String>,
    /// When true, rejects `Hello::single` with `unsupported_capability` to force 5-channel split.
    pub require_split_mode: bool,
    /// Optional auth token required by the native WebSocket server.
    pub expected_token: Option<String>,
    /// Methods of the protocol this daemon does not implement, like an older host.
    pub unimplemented: Vec<String>,
    /// `sharePermission` and `shareCapabilities` of the handshake, for a guest session.
    pub guest: Option<(Value, Option<Value>)>,
}

impl Default for FakeDaemonConfig {
    fn default() -> Self {
        Self {
            server_id: "srv_fake_1".to_owned(),
            instance_id: "inst_1".to_owned(),
            version: "0.4.3-test".to_owned(),
            protocol: ProtocolVersion { major: 1, minor: 0 },
            features: vec![
                server_caps::SINGLE_CONNECTION.to_owned(),
                server_caps::CLIENT_MESSAGE_CHUNKS.to_owned(),
                server_caps::WORKSPACE_BROWSER_TOOLS.to_owned(),
                server_caps::CREATION_LIFECYCLE.to_owned(),
                server_caps::DIRECTORY_SYNC.to_owned(),
                server_caps::DIRECTORY_SUBSCRIPTIONS.to_owned(),
                server_caps::TIMELINE_CACHED_READS.to_owned(),
            ],
            require_split_mode: false,
            expected_token: None,
            unimplemented: Vec::new(),
            guest: None,
        }
    }
}

/// One client request recorded by [`FakeDaemon`].
#[derive(Debug, Clone)]
pub struct RecordedRequest {
    /// Protocol method name.
    pub method: String,
    /// Envelope `request_id`.
    pub request_id: String,
    /// Decoded request parameters.
    pub params: Value,
    /// Zero-based index of the channel that carried this request.
    pub channel_index: usize,
}

/// Scripted binary file download sent in response to `fs.explorer.request`.
#[derive(Debug, Clone)]
pub struct ScriptedFileDownload {
    /// File MIME type.
    pub mime: String,
    /// File encoding (`Utf8` or `Binary`).
    pub encoding: FileEncoding,
    /// Revision string.
    pub revision: Option<String>,
    /// RFC 3339 modification timestamp.
    pub modified_at: String,
    /// Optional file name.
    pub file_name: Option<String>,
    /// Full file contents (automatically chunked into `0x11` frames).
    pub bytes: Vec<u8>,
}

/// What [`FakeDaemon`] does when a matching request arrives.
#[derive(Debug, Clone)]
pub enum ScriptedAction {
    /// Reply with `{"type":"response", ...}`.
    Respond(Value),
    /// Reply with `{"type":"error", ...}`.
    Error {
        /// Wire error code.
        code: String,
        /// Human message.
        message: String,
        /// Whether the error is retryable.
        retryable: bool,
    },
    /// Stream a binary file (`0x10..0x12`) matching the request's `request_id`.
    StreamFile(ScriptedFileDownload),
    /// Do not reply (simulates a stalled daemon to test client timeout handling).
    Hang,
    /// Immediately drop the connection without replying (tests disconnect / `OutcomeUnknown`).
    DropConnection,
}

/// Captured uploaded file assembled from `0x40..0x42` binary frames.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReceivedUpload {
    /// Request id of the upload.
    pub request_id: String,
    /// Metadata from `0x40` / `0x10`.
    pub metadata: FileMetadata,
    /// Reassembled bytes from `0x41` / `0x11`.
    pub bytes: Vec<u8>,
    /// Whether frames requested `connection.upload.ack`.
    pub acknowledged: bool,
}

/// Captured answer to a daemon-initiated [`ait_wire::envelope::HostCall`].
#[derive(Debug, Clone, PartialEq)]
pub struct RecordedHostCallAnswer {
    /// Correlated `request_id`.
    pub request_id: String,
    /// Response method (`browser.automation.execute.response`).
    pub method: String,
    /// Response parameters.
    pub params: Value,
}

struct ActiveUpload {
    metadata: Option<FileMetadata>,
    bytes: Vec<u8>,
    acknowledged: bool,
}

struct FakeDaemonState {
    config: FakeDaemonConfig,
    scripts: HashMap<String, VecDeque<ScriptedAction>>,
    default_responses: HashMap<String, Value>,
    recorded: Vec<RecordedRequest>,
    recorded_events: Vec<(String, Value)>,
    host_call_answers: Vec<RecordedHostCallAnswer>,
    terminal_inputs: Vec<(u8, u8, Vec<u8>)>,
    uploads: Vec<ReceivedUpload>,
    active_uploads: HashMap<String, ActiveUpload>,
    connections: Vec<Rc<MemorySocket>>,
    handshake_count: usize,
    next_chunk_id: u32,
}

/// In-memory and optional local-WS scripted daemon for deterministic C1–C4 tests.
#[derive(Clone)]
pub struct FakeDaemon {
    state: Rc<RefCell<FakeDaemonState>>,
}

impl FakeDaemon {
    /// Creates a new fake daemon with default configuration.
    #[must_use]
    pub fn new(config: FakeDaemonConfig) -> Self {
        Self {
            state: Rc::new(RefCell::new(FakeDaemonState {
                config,
                scripts: HashMap::new(),
                default_responses: HashMap::new(),
                recorded: Vec::new(),
                recorded_events: Vec::new(),
                host_call_answers: Vec::new(),
                terminal_inputs: Vec::new(),
                uploads: Vec::new(),
                active_uploads: HashMap::new(),
                connections: Vec::new(),
                handshake_count: 0,
                next_chunk_id: 1,
            })),
        }
    }

    /// Queues a one-shot scripted action for `method` (consumed in FIFO order).
    pub fn push_action(&self, method: &str, action: ScriptedAction) {
        self.state
            .borrow_mut()
            .scripts
            .entry(method.to_owned())
            .or_default()
            .push_back(action);
    }

    /// Sets a persistent default response for `method` used when its one-shot queue is empty.
    pub fn set_default_response(&self, method: &str, response: Value) {
        self.state
            .borrow_mut()
            .default_responses
            .insert(method.to_owned(), response);
    }

    /// Updates the daemon's `instance_id` (simulates a daemon restart).
    pub fn set_instance_id(&self, instance_id: impl Into<String>) {
        self.state.borrow_mut().config.instance_id = instance_id.into();
    }

    /// Returns all recorded requests so far.
    #[must_use]
    pub fn recorded_requests(&self) -> Vec<RecordedRequest> {
        self.state.borrow().recorded.clone()
    }

    /// Counts how many times `method` was received by the daemon.
    #[must_use]
    pub fn request_count(&self, method: &str) -> usize {
        self.state
            .borrow()
            .recorded
            .iter()
            .filter(|r| r.method == method)
            .count()
    }

    /// Returns all recorded one-way client events `(method, params)`.
    #[must_use]
    pub fn recorded_events(&self) -> Vec<(String, Value)> {
        self.state.borrow().recorded_events.clone()
    }

    /// Returns all recorded `HostCall` answers.
    #[must_use]
    pub fn host_call_answers(&self) -> Vec<RecordedHostCallAnswer> {
        self.state.borrow().host_call_answers.clone()
    }

    /// Returns all received binary terminal frames `(opcode, slot, payload)`.
    #[must_use]
    pub fn terminal_inputs(&self) -> Vec<(u8, u8, Vec<u8>)> {
        self.state.borrow().terminal_inputs.clone()
    }

    /// Returns all completed binary file uploads.
    #[must_use]
    pub fn received_uploads(&self) -> Vec<ReceivedUpload> {
        self.state.borrow().uploads.clone()
    }

    /// Number of handshakes accepted so far.
    #[must_use]
    pub fn handshake_count(&self) -> usize {
        self.state.borrow().handshake_count
    }

    /// Pushes a protocol event (`{"type":"event", ...}`) to the active client connection.
    pub fn push_event(&self, method: &str, params: Value) {
        let text = serde_json::json!({
            "type": "event",
            "method": method,
            "params": params,
        })
        .to_string();
        wire_dump::record(Frame::Push, method, "", &params);
        let sockets: Vec<Rc<MemorySocket>> = self.state.borrow().connections.clone();
        if let Some(sock) = sockets.first() {
            let _ = sock.send(Outgoing::Text(text));
        }
    }

    /// Answers a request that a [`ScriptedAction::Hang`] left open.
    pub fn respond(&self, request_id: &str, result: Value) {
        dump_reply(&self.state, request_id, &result);
        let text = serde_json::json!({
            "type": "response",
            "request_id": request_id,
            "result": result,
        })
        .to_string();
        if let Some(socket) = self.state.borrow().connections.first() {
            // A closed connection has nobody waiting for the answer.
            let _ = socket.send(Outgoing::Text(text));
        }
    }

    /// Pushes a daemon-to-client `HostCall` (`browser.automation.execute.request`).
    pub fn push_host_call(&self, request_id: &str, command: Value) {
        let params = serde_json::json!({
            "requestId": request_id,
            "subscriptionId": "sub_browser_host",
            "command": command,
        });
        self.push_event("browser.automation.execute.request", params);
    }

    /// Pushes a binary terminal frame (`0x01..0x05`) to the client.
    pub fn push_terminal_frame(&self, frame: &TerminalFrame<'_>) {
        let bytes = frame.encode();
        let sockets: Vec<Rc<MemorySocket>> = self.state.borrow().connections.clone();
        // Send on channel 1 (Workspaces) if split, else channel 0.
        let target = sockets.get(1).or_else(|| sockets.first());
        if let Some(sock) = target {
            let _ = sock.send(Outgoing::Binary(bytes));
        }
    }

    /// Forcefully drops all currently open connections (simulates pulling the network cable).
    pub fn drop_all_connections(&self) {
        let sockets = std::mem::take(&mut self.state.borrow_mut().connections);
        for sock in sockets {
            sock.force_close(1006, "simulated network drop");
        }
    }

    /// Returns a [`SocketDialer`] that connects directly to this in-memory daemon and drives the
    /// server side on the caller's task executor.
    #[must_use]
    pub(crate) fn dialer(&self) -> Rc<dyn SocketDialer> {
        Rc::new(FakeDaemonDialer {
            daemon: self.clone(),
        })
    }

    /// Starts serving a newly accepted server-side [`MemorySocket`].
    fn serve_connection(&self, server_sock: Rc<MemorySocket>) -> LocalFuture<'static, ()> {
        let state = self.state.clone();
        Box::pin(async move {
            let Some(channel_index) = perform_fake_handshake(&state, &server_sock).await else {
                return;
            };
            state.borrow_mut().connections.push(server_sock.clone());

            let mut assembler = ChunkAssembler::default();
            loop {
                match server_sock.next().await {
                    Incoming::Text(text) => {
                        if !handle_client_text(&state, &server_sock, channel_index, &text).await {
                            break;
                        }
                    }
                    Incoming::Binary(bytes) => {
                        if !handle_client_binary(
                            &state,
                            &server_sock,
                            channel_index,
                            &mut assembler,
                            &bytes,
                        )
                        .await
                        {
                            break;
                        }
                    }
                    Incoming::Closed { .. } => break,
                }
            }
            state
                .borrow_mut()
                .connections
                .retain(|s| !Rc::ptr_eq(s, &server_sock));
        })
    }
}

struct FakeDaemonDialer {
    daemon: FakeDaemon,
}

impl SocketDialer for FakeDaemonDialer {
    fn dial(&self, _subprotocols: &[String]) -> LocalFuture<'_, Result<Rc<dyn Socket>, CoreError>> {
        let daemon = self.daemon.clone();
        Box::pin(async move {
            let (client_sock, server_sock) = memory_socket_pair();
            let server_task = daemon.serve_connection(server_sock);
            spawn_fake_server(server_task);
            Ok(client_sock as Rc<dyn Socket>)
        })
    }
}

fn spawn_fake_server(fut: LocalFuture<'static, ()>) {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // In native tests running under `LocalSet` (or NSH), `spawn_local` drives the server task.
        tokio::task::spawn_local(fut);
    }
    #[cfg(target_arch = "wasm32")]
    {
        wasm_bindgen_futures::spawn_local(fut);
    }
}

async fn perform_fake_handshake(
    state: &Rc<RefCell<FakeDaemonState>>,
    sock: &Rc<MemorySocket>,
) -> Option<usize> {
    let Incoming::Text(hello_text) = sock.next().await else {
        return None;
    };
    let hello: Value = serde_json::from_str(&hello_text).ok()?;
    if hello.get("type").and_then(Value::as_str) != Some("hello") {
        return None;
    }

    let req_caps: Vec<String> = hello
        .get("required_capabilities")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let offered_caps: Vec<String> = hello
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();

    let (config, channel_index) = {
        let mut guard = state.borrow_mut();
        if guard.config.require_split_mode && req_caps.iter().any(|c| c == "connection.single.v1") {
            let err = serde_json::json!({
                "type": "error",
                "code": "unsupported_capability",
                "message": "Single connection mode not supported; use split channels.",
                "retryable": false,
            });
            let _ = sock.send(Outgoing::Text(err.to_string()));
            sock.force_close(1000, "split required");
            return None;
        }
        let idx = guard.connections.len();
        guard.handshake_count += 1;
        (guard.config.clone(), idx)
    };

    let implemented: Vec<String> = single_capabilities()
        .into_iter()
        .map(str::to_owned)
        .chain([
            "browser.tunnel.open.request".to_owned(),
            "browser.tunnel.read.request".to_owned(),
            "browser.tunnel.write.request".to_owned(),
        ])
        .filter(|method| !config.unimplemented.contains(method))
        .collect();

    let mut extra = Map::new();
    let (permission, capabilities) = config.guest.unzip();
    if let Some(capabilities) = capabilities.flatten() {
        extra.insert("shareCapabilities".to_owned(), capabilities);
    }
    let info = ServerInfo {
        server_id: config.server_id,
        instance_id: Some(config.instance_id),
        version: Some(config.version),
        protocol: Some(config.protocol),
        implemented_capabilities: implemented,
        features: config.features,
        limits: None,
        extra,
    };
    let mut reply = serde_json::json!({
        "type": "server_info",
        "info": info,
        "negotiated_capabilities": offered_caps,
        "connection_id": format!("conn_{channel_index}"),
    });
    if let Some(permission) = permission {
        reply["share_permission"] = permission;
    }
    sock.send(Outgoing::Text(reply.to_string())).ok()?;
    Some(channel_index)
}

#[expect(
    clippy::unused_async,
    reason = "it recurses through a boxed future for chunked messages"
)]
async fn handle_client_text(
    state: &Rc<RefCell<FakeDaemonState>>,
    sock: &Rc<MemorySocket>,
    channel_index: usize,
    text: &str,
) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    let kind = val.get("type").and_then(Value::as_str).unwrap_or_default();
    match kind {
        "request" => {
            let method = val
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let request_id = val
                .get("request_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let params = val.get("params").cloned().unwrap_or(Value::Null);
            wire_dump::record(Frame::Request, &method, &request_id, &params);

            let action = {
                let mut guard = state.borrow_mut();
                guard.recorded.push(RecordedRequest {
                    method: method.clone(),
                    request_id: request_id.clone(),
                    params: params.clone(),
                    channel_index,
                });
                if method == "file.upload.request" {
                    guard.active_uploads.insert(
                        request_id.clone(),
                        ActiveUpload {
                            metadata: None,
                            bytes: Vec::new(),
                            acknowledged: false,
                        },
                    );
                    // Response will be sent after End frame unless a scripted error/drop is queued.
                    let scripted = guard.scripts.get_mut(&method).and_then(VecDeque::pop_front);
                    if let Some(act) = scripted {
                        Some(act)
                    } else {
                        return true;
                    }
                } else {
                    guard
                        .scripts
                        .get_mut(&method)
                        .and_then(VecDeque::pop_front)
                        .or_else(|| {
                            guard
                                .default_responses
                                .get(&method)
                                .cloned()
                                .map(ScriptedAction::Respond)
                        })
                        .or_else(|| Some(default_builtin_response(&method, &params)))
                }
            };

            if let Some(act) = action {
                return apply_scripted_action(state, sock, &request_id, act);
            }
            true
        }
        "event" => {
            let method = val
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let params = val.get("params").cloned().unwrap_or(Value::Null);
            if method != "connection.chunk.ack" {
                wire_dump::record(Frame::Event, &method, "", &params);
                state.borrow_mut().recorded_events.push((method, params));
            }
            true
        }
        "response" => {
            record_answer(state, &val);
            true
        }
        _ => true,
    }
}

/// Keeps the client's answer to a call the daemon made.
fn record_answer(state: &Rc<RefCell<FakeDaemonState>>, frame: &Value) {
    let text = |key: &str| {
        frame
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let (request_id, method) = (text("request_id"), text("method"));
    let params = frame.get("params").cloned().unwrap_or(Value::Null);
    wire_dump::record(Frame::Answer, &method, &request_id, &params);
    state
        .borrow_mut()
        .host_call_answers
        .push(RecordedHostCallAnswer {
            request_id,
            method,
            params,
        });
}

/// Keeps a finished upload and answers its request.
fn finish_upload(state: &Rc<RefCell<FakeDaemonState>>, sock: &Rc<MemorySocket>, req_id: &str) {
    let Some(active) = state.borrow_mut().active_uploads.remove(req_id) else {
        return;
    };
    let size = active.bytes.len();
    let meta = active.metadata.unwrap_or(FileMetadata {
        mime: "application/octet-stream".to_owned(),
        size: u64::try_from(size).unwrap_or(0),
        encoding: FileEncoding::Binary,
        modified_at: String::new(),
        revision: None,
        file_name: None,
    });
    let result = serde_json::json!({
        "file": {
            "type": "uploaded_file",
            "id": format!("file_{req_id}"),
            "fileName": meta.file_name.clone().unwrap_or_default(),
            "mimeType": meta.mime,
            "size": size,
            "path": format!("/uploads/{req_id}"),
        },
        "error": null
    });
    state.borrow_mut().uploads.push(ReceivedUpload {
        request_id: req_id.to_owned(),
        metadata: meta,
        bytes: active.bytes,
        acknowledged: active.acknowledged,
    });
    dump_reply(state, req_id, &result);
    let resp = serde_json::json!({
        "type": "response",
        "request_id": req_id,
        "result": result,
    });
    let _ = sock.send(Outgoing::Text(resp.to_string()));
}

async fn handle_client_binary(
    state: &Rc<RefCell<FakeDaemonState>>,
    sock: &Rc<MemorySocket>,
    channel_index: usize,
    assembler: &mut ChunkAssembler,
    bytes: &[u8],
) -> bool {
    let Ok(frame) = BinaryFrame::decode(bytes) else {
        return false;
    };
    match frame {
        BinaryFrame::Chunk(chunk) => {
            let Ok(piece) = assembler.push(chunk) else {
                return false;
            };
            let ack = serde_json::json!({
                "type": "event",
                "method": "connection.chunk.ack",
                "params": {
                    "id": piece.id,
                    "offset": piece.offset,
                }
            });
            let _ = sock.send(Outgoing::Text(ack.to_string()));
            if let Some(full) = piece.message
                && let Ok(text) = String::from_utf8(full)
            {
                return Box::pin(handle_client_text(state, sock, channel_index, &text)).await;
            }
            true
        }
        BinaryFrame::File(file_frame) => {
            let req_id = file_frame.request_id.to_owned();
            let opcode = file_frame.opcode();
            let acknowledged = file_frame.acknowledged;
            let mut finished = false;
            {
                let mut guard = state.borrow_mut();
                if let Some(active) = guard.active_uploads.get_mut(&req_id) {
                    active.acknowledged = acknowledged;
                    match file_frame.body {
                        FileBody::Begin(meta) => active.metadata = Some(meta),
                        FileBody::Data(data) => active.bytes.extend_from_slice(data),
                        FileBody::End => finished = true,
                    }
                }
            }
            if acknowledged {
                let ack = serde_json::json!({
                    "type": "event",
                    "method": "connection.upload.ack",
                    "params": {
                        "requestId": req_id,
                        "opcode": opcode,
                    }
                });
                let _ = sock.send(Outgoing::Text(ack.to_string()));
            }
            if finished {
                finish_upload(state, sock, &req_id);
            }
            true
        }
        BinaryFrame::Terminal(term) => {
            state.borrow_mut().terminal_inputs.push((
                term.opcode as u8,
                term.slot,
                term.payload.to_vec(),
            ));
            true
        }
    }
}

/// Records an answer for the wire check, under the method it answers.
fn dump_reply(state: &Rc<RefCell<FakeDaemonState>>, request_id: &str, result: &Value) {
    let method = state
        .borrow()
        .recorded
        .iter()
        .rev()
        .find(|request| request.request_id == request_id)
        .map(|request| request.method.clone());
    if let Some(method) = method {
        wire_dump::record(Frame::Response, &method, request_id, result);
    }
}

fn apply_scripted_action(
    state: &Rc<RefCell<FakeDaemonState>>,
    sock: &Rc<MemorySocket>,
    request_id: &str,
    action: ScriptedAction,
) -> bool {
    match action {
        ScriptedAction::Respond(result) => {
            dump_reply(state, request_id, &result);
            let text = serde_json::json!({
                "type": "response",
                "request_id": request_id,
                "result": result,
            })
            .to_string();
            send_maybe_chunked(state, sock, text);
            true
        }
        ScriptedAction::Error {
            code,
            message,
            retryable,
        } => {
            let err = serde_json::json!({
                "type": "error",
                "request_id": request_id,
                "code": code,
                "message": message,
                "retryable": retryable,
            });
            let _ = sock.send(Outgoing::Text(err.to_string()));
            true
        }
        ScriptedAction::StreamFile(dl) => {
            let meta = FileMetadata {
                mime: dl.mime,
                size: u64::try_from(dl.bytes.len()).unwrap_or(0),
                encoding: dl.encoding,
                modified_at: dl.modified_at,
                revision: dl.revision,
                file_name: dl.file_name,
            };
            if let Ok(begin) = (FileFrame {
                request_id,
                acknowledged: false,
                body: FileBody::Begin(meta),
            })
            .encode()
            {
                let _ = sock.send(Outgoing::Binary(begin));
            }
            for chunk in dl.bytes.chunks(MAX_FILE_CHUNK_BYTES) {
                if let Ok(data) = (FileFrame {
                    request_id,
                    acknowledged: false,
                    body: FileBody::Data(chunk),
                })
                .encode()
                {
                    let _ = sock.send(Outgoing::Binary(data));
                }
            }
            if let Ok(end) = (FileFrame {
                request_id,
                acknowledged: false,
                body: FileBody::End,
            })
            .encode()
            {
                let _ = sock.send(Outgoing::Binary(end));
            }
            let resp = serde_json::json!({
                "type": "response",
                "request_id": request_id,
                "result": { "ok": true }
            });
            let _ = sock.send(Outgoing::Text(resp.to_string()));
            true
        }
        ScriptedAction::Hang => true,
        ScriptedAction::DropConnection => {
            sock.force_close(1006, "scripted disconnect");
            false
        }
    }
}

fn send_maybe_chunked(state: &Rc<RefCell<FakeDaemonState>>, sock: &Rc<MemorySocket>, text: String) {
    if !needs_chunks(&text) {
        let _ = sock.send(Outgoing::Text(text));
        return;
    }
    let id = {
        let mut guard = state.borrow_mut();
        let next = guard.next_chunk_id;
        guard.next_chunk_id = guard.next_chunk_id.wrapping_add(1).max(1);
        next
    };
    if let Ok(mut sender) = ChunkSender::new(id, text) {
        // In-memory fake daemon pushes chunks sequentially; client responds with chunk.ack.
        while let Some(frame) = sender.next_frame() {
            let offset = ait_wire::frames::chunk::ChunkFrame::decode(&frame)
                .map_or(0, |c| c.offset + u32::try_from(c.bytes.len()).unwrap_or(0));
            let _ = sock.send(Outgoing::Binary(frame));
            let _ = sender.acknowledge(id, offset);
        }
    }
}

fn default_builtin_response(method: &str, params: &Value) -> ScriptedAction {
    let result = match method {
        "connection.ping" => serde_json::json!({
            "nonce": params.get("nonce").cloned().unwrap_or(Value::Null),
            "ok": true
        }),
        "project.list.request" => serde_json::json!({
            "projects": [],
            "sync": { "generation": "gen_1", "headSeq": 0, "mode": "snapshot", "removals": [] }
        }),
        "workspace.list.request" | "agent.list.request" => serde_json::json!({
            "entries": [],
            "pageInfo": { "hasMore": false, "nextCursor": null, "prevCursor": null },
            "sync": { "generation": "gen_1", "headSeq": 0, "mode": "snapshot", "removals": [] }
        }),
        "subscription.release.request" => serde_json::json!({
            "subscriptionId": params.get("subscriptionId").cloned().unwrap_or(Value::Null)
        }),
        "session.events.set_subscription.request" => serde_json::json!({
            "subscriptionId": format!("sub_{method}")
        }),
        "agent.timeline.set_subscription.request" => serde_json::json!({
            "subscriptionId": format!("sub_{method}"),
            "agentIds": params.get("agentIds").cloned().unwrap_or(Value::Null)
        }),
        "terminal.subscribe.request" => serde_json::json!({
            "terminalId": params.get("terminalId").cloned().unwrap_or(Value::Null),
            "subscriptionId": "sub_term_1",
            "slot": 1
        }),
        "agent.timeline.get.request" => serde_json::json!({
            "agentId": params.get("agentId").cloned().unwrap_or(Value::Null),
            "agent": null,
            "direction": params.get("direction").cloned().unwrap_or(Value::Null),
            "projection": "projected",
            "epoch": "ep_1",
            "entries": [],
            "window": { "minSeq": 0, "maxSeq": 0, "nextSeq": 1 },
            "startCursor": null,
            "endCursor": null,
            "hasOlder": false,
            "hasNewer": false,
            "reset": false,
            "staleCursor": false,
            "gap": false,
            "error": null
        }),
        "agent.cancel.request" => serde_json::json!({
            "agentId": params.get("agentId").cloned().unwrap_or(Value::Null),
            "agent": null,
            "error": null
        }),
        "agent.permission.resolve.request" => serde_json::json!({
            "agentId": params.get("agentId").cloned().unwrap_or(Value::Null),
            "requestId": params.get("requestId").cloned().unwrap_or(Value::Null),
            "resolution": params.get("response").cloned().unwrap_or(Value::Null)
        }),
        "agent.message.send.request" => serde_json::json!({
            "agentId": params.get("agentId").cloned().unwrap_or(Value::Null),
            "accepted": true,
            "error": null,
            "messageId": params.get("messageId").cloned().unwrap_or_else(|| Value::String("msg_1".to_owned())),
            "placement": "started"
        }),
        _ => serde_json::json!({ "ok": true }),
    };
    ScriptedAction::Respond(result)
}

/// Real local TCP WebSocket server wrapping a minimal scripted daemon (native targets only).
#[cfg(not(target_arch = "wasm32"))]
pub struct LocalWsFakeDaemon {
    /// Bound `127.0.0.1:<port>` address.
    pub addr: std::net::SocketAddr,
    shutdown: tokio::sync::oneshot::Sender<()>,
}

#[cfg(not(target_arch = "wasm32"))]
impl LocalWsFakeDaemon {
    /// Spawns a real `tokio-tungstenite` WebSocket server on `127.0.0.1:0`.
    ///
    /// # Errors
    ///
    /// Returns a [`CoreError`] if binding the loopback listener fails.
    #[expect(
        clippy::too_many_lines,
        reason = "one state machine step; split with its protocol fixes"
    )]
    pub async fn start(config: FakeDaemonConfig) -> Result<Self, CoreError> {
        use futures_util::{SinkExt as _, StreamExt as _};
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_hdr_async;
        use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
        use tokio_tungstenite::tungstenite::http::StatusCode;
        use tokio_tungstenite::tungstenite::protocol::Message;

        let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|err| {
            CoreError::offline(format!("Failed to bind local WS fake daemon: {err}"))
        })?;
        let addr = listener
            .local_addr()
            .map_err(|err| CoreError::offline(err.to_string()))?;
        let (shutdown_tx, mut shutdown_rx) = tokio::sync::oneshot::channel();

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => break,
                    accept_res = listener.accept() => {
                        let Ok((stream, _)) = accept_res else { break; };
                        let cfg = config.clone();
                        tokio::spawn(async move {
                            let expected_token = cfg.expected_token.clone();
                            let ws_res = accept_hdr_async(stream, move |req: &Request, resp: Response| {
                                if let Some(ref token) = expected_token {
                                    let expected = format!("Bearer {token}");
                                    let actual = req.headers().get("authorization").and_then(|v| v.to_str().ok());
                                    if actual != Some(expected.as_str()) {
                                        let mut err_resp = ErrorResponse::new(Some("unauthorized".to_owned()));
                                        *err_resp.status_mut() = StatusCode::UNAUTHORIZED;
                                        return Err(err_resp);
                                    }
                                }
                                Ok(resp)
                            }).await;
                            let Ok(mut ws) = ws_res else { return; };

                            // Read hello.
                            let Some(Ok(Message::Text(hello_text))) = ws.next().await else { return; };
                            let Ok(hello) = serde_json::from_str::<Value>(hello_text.as_str()) else { return; };
                            let req_caps: Vec<String> = hello
                                .get("required_capabilities")
                                .and_then(Value::as_array)
                                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                                .unwrap_or_default();
                            let offered_caps: Vec<String> = hello
                                .get("capabilities")
                                .and_then(Value::as_array)
                                .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                                .unwrap_or_default();

                            if cfg.require_split_mode && req_caps.iter().any(|c| c == "connection.single.v1") {
                                let err = serde_json::json!({
                                    "type": "error",
                                    "code": "unsupported_capability",
                                    "message": "Use split channels",
                                    "retryable": false
                                });
                                let _ = ws.send(Message::text(err.to_string())).await;
                                let _ = ws.close(None).await;
                                return;
                            }

                            let info = ServerInfo {
                                server_id: cfg.server_id.clone(),
                                instance_id: Some(cfg.instance_id.clone()),
                                version: Some(cfg.version.clone()),
                                protocol: Some(cfg.protocol),
                                implemented_capabilities: single_capabilities()
                                    .into_iter()
                                    .map(str::to_owned)
                                    .collect(),
                                features: cfg.features.clone(),
                                limits: None,
                                extra: Map::new(),
                            };
                            let reply = serde_json::json!({
                                "type": "server_info",
                                "info": info,
                                "negotiated_capabilities": offered_caps,
                                "connection_id": "ws_conn_1",
                            });
                            if ws.send(Message::text(reply.to_string())).await.is_err() {
                                return;
                            }

                            while let Some(Ok(msg)) = ws.next().await {
                                if let Message::Text(text) = msg {
                                    let Ok(val) = serde_json::from_str::<Value>(text.as_str()) else { continue; };
                                    if val.get("type").and_then(Value::as_str) == Some("request") {
                                        let method = val.get("method").and_then(Value::as_str).unwrap_or_default();
                                        let req_id = val.get("request_id").and_then(Value::as_str).unwrap_or_default();
                                        let params = val.get("params").cloned().unwrap_or(Value::Null);
                                        wire_dump::record(Frame::Request, method, req_id, &params);
                                        if let ScriptedAction::Respond(result) = default_builtin_response(method, &params) {
                                            wire_dump::record(Frame::Response, method, req_id, &result);
                                            let resp = serde_json::json!({
                                                "type": "response",
                                                "request_id": req_id,
                                                "result": result,
                                            });
                                            let _ = ws.send(Message::text(resp.to_string())).await;
                                        }
                                    }
                                }
                            }
                        });
                    }
                }
            }
        });

        Ok(Self {
            addr,
            shutdown: shutdown_tx,
        })
    }

    /// WebSocket URL (`ws://127.0.0.1:<port>/v1/ws`).
    #[must_use]
    pub fn ws_url(&self) -> String {
        format!("ws://{}/v1/ws", self.addr)
    }

    /// Stops the background listener task.
    pub fn stop(self) {
        let _ = self.shutdown.send(());
    }
}
