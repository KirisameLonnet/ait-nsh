//! Writes the frames a [`FakeDaemon`](super::FakeDaemon) sees and sends to `AIT_WIRE_DUMP`, for
//! `scripts/check-wire.mjs` to hold them to the protocol's schemas.

use std::io::Write as _;
use std::sync::{Mutex, PoisonError};

use serde_json::{Value, json};

/// What a recorded frame is.
#[derive(Debug, Clone, Copy)]
pub(super) enum Frame {
    /// A request from the client.
    Request,
    /// A one-way event from the client.
    Event,
    /// The client's answer to a call the daemon made.
    Answer,
    /// The daemon's answer to a request.
    Response,
    /// An event the daemon sent.
    Push,
}

impl Frame {
    const fn name(self) -> &'static str {
        match self {
            Self::Request => "request",
            Self::Event => "event",
            Self::Answer => "answer",
            Self::Response => "response",
            Self::Push => "push",
        }
    }
}

/// One file per test process; its threads take turns, so lines stay whole.
static FILE: Mutex<()> = Mutex::new(());

/// Appends one frame, when `AIT_WIRE_DUMP` names a directory.
///
/// # Panics
///
/// When the directory is named but cannot be written: a check over a partial dump would pass for
/// the wrong reason.
pub(super) fn record(frame: Frame, method: &str, request_id: &str, params: &Value) {
    let Some(directory) = std::env::var_os("AIT_WIRE_DUMP") else {
        return;
    };
    let mut line = json!({
        "kind": frame.name(), "method": method, "requestId": request_id, "params": params,
    })
    .to_string();
    line.push('\n');
    let _turn = FILE.lock().unwrap_or_else(PoisonError::into_inner);
    let path = std::path::Path::new(&directory).join(format!("{}.jsonl", std::process::id()));
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| file.write_all(line.as_bytes()))
        .expect("AIT_WIRE_DUMP can be written");
}
