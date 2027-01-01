//! Speech to text without an agent: `dictation.stream.*`.
//!
//! Chunks are numbered from 0 and acknowledged. A dictation belongs to its connection: on a new
//! one, start again with a new id and send the recording from chunk 0.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::voice::{AudioData, AudioFormat, format_text};

/// The most chunks that may wait for an acknowledgement.
pub const MAX_UNACKNOWLEDGED_CHUNKS: u32 = 128;
/// The most bytes of one recording.
pub const MAX_DICTATION_BYTES: usize = 16 * 1024 * 1024;
/// A host drops a dictation that receives nothing for this long.
pub const IDLE_TIMEOUT: Duration = Duration::from_mins(1);
/// Sends [`DictationStart`].
pub const START: &str = "dictation.stream.start";
/// Sends [`DictationChunk`].
pub const CHUNK: &str = "dictation.stream.chunk";
/// Sends [`DictationFinish`].
pub const FINISH: &str = "dictation.stream.finish";
/// Sends [`DictationCancel`].
pub const CANCEL: &str = "dictation.stream.cancel";

/// Starts a dictation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationStart {
    /// A new id.
    pub dictation_id: String,
    /// The format of every chunk.
    #[serde(with = "format_text")]
    pub format: AudioFormat,
}

/// Part of a recording.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationChunk {
    /// The dictation.
    pub dictation_id: String,
    /// The number of the chunk, from 0.
    pub seq: u32,
    /// The samples.
    pub audio: AudioData,
    /// The format given at the start.
    #[serde(with = "format_text")]
    pub format: AudioFormat,
}

/// Ends a recording.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationFinish {
    /// The dictation.
    pub dictation_id: String,
    /// The number of the last chunk.
    pub final_seq: u32,
}

/// Throws a recording away.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationCancel {
    /// The dictation.
    pub dictation_id: String,
}

/// What happened to a dictation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DictationEvent {
    /// The dictation.
    pub dictation_id: String,
    /// What happened.
    pub update: DictationUpdate,
}

/// A step of a dictation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DictationUpdate {
    /// `ack`: every chunk up to this number arrived; -1 before the first.
    Acknowledged(i64),
    /// `finish.accepted`: the text comes within this time.
    FinishAccepted(Duration),
    /// `partial`: the text so far.
    Partial(String),
    /// `final`: the text.
    Final(String),
    /// `error`: there will be no text.
    Failed {
        /// The explanation.
        error: String,
        /// Whether sending the recording again may work.
        retryable: bool,
        /// The stable code.
        reason_code: Option<String>,
        /// Speech models the host lacks.
        missing_model_ids: Vec<String>,
    },
}

/// The fields of all events; each method requires its own.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawUpdate<T> {
    dictation_id: String,
    #[serde(flatten)]
    rest: T,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAck {
    ack_seq: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAccepted {
    timeout_ms: u64,
}

#[derive(Deserialize)]
struct RawText {
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawFailure {
    error: String,
    retryable: bool,
    #[serde(default)]
    reason_code: Option<String>,
    #[serde(default)]
    missing_model_ids: Vec<String>,
}

impl DictationEvent {
    /// The methods this type reads.
    pub const METHODS: [&str; 5] = [
        "dictation.stream.ack",
        "dictation.stream.finish.accepted",
        "dictation.stream.partial",
        "dictation.stream.final",
        "dictation.stream.error",
    ];

    /// Reads an event, or returns `None` for a method that is not one of [`Self::METHODS`].
    ///
    /// # Errors
    ///
    /// Fails when the parameters do not fit the method.
    pub fn decode(method: &str, params: Value) -> Result<Option<Self>, serde_json::Error> {
        let event = match method {
            "dictation.stream.ack" => read(params, |raw: RawAck| {
                DictationUpdate::Acknowledged(raw.ack_seq)
            }),
            "dictation.stream.finish.accepted" => read(params, |raw: RawAccepted| {
                DictationUpdate::FinishAccepted(Duration::from_millis(raw.timeout_ms))
            }),
            "dictation.stream.partial" => {
                read(params, |raw: RawText| DictationUpdate::Partial(raw.text))
            }
            "dictation.stream.final" => {
                read(params, |raw: RawText| DictationUpdate::Final(raw.text))
            }
            "dictation.stream.error" => read(params, |raw: RawFailure| DictationUpdate::Failed {
                error: raw.error,
                retryable: raw.retryable,
                reason_code: raw.reason_code,
                missing_model_ids: raw.missing_model_ids,
            }),
            _ => return Ok(None),
        };
        event.map(Some)
    }
}

fn read<T: serde::de::DeserializeOwned>(
    params: Value,
    update: impl FnOnce(T) -> DictationUpdate,
) -> Result<DictationEvent, serde_json::Error> {
    let raw: RawUpdate<T> = serde_json::from_value(params)?;
    Ok(DictationEvent {
        dictation_id: raw.dictation_id,
        update: update(raw.rest),
    })
}

#[cfg(test)]
mod tests;
