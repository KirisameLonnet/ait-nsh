//! Talking with an agent: `voice.*`.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::base64_data::Base64Data;

/// The most bytes of one chunk sent or received.
pub const MAX_AUDIO_CHUNK_BYTES: usize = 512 * 1024;
/// Unplayed chunks a host with its own speech engine keeps on their way.
pub const NATIVE_PLAYBACK_WINDOW: usize = 16;
/// Unplayed chunks any other host keeps on their way.
pub const GENERIC_PLAYBACK_WINDOW: usize = 4;
/// The format of the microphone.
pub const CAPTURE_FORMAT: AudioFormat = AudioFormat::Pcm16 { rate: 16_000 };
/// Switches voice mode: [`SetVoiceMode`], answered by [`VoiceModeResult`].
pub const SET_MODE: &str = "voice.mode.set.request";
/// Stops what the agent says. Has no parameters.
pub const ABORT: &str = "voice.abort.request";
/// Sends [`VoiceAudioChunk`].
pub const AUDIO_CHUNK: &str = "voice.audio.chunk";
/// Sends [`AudioPlayed`].
pub const AUDIO_PLAYED: &str = "voice.audio.played";

/// Audio of one chunk.
pub type AudioData = Base64Data<MAX_AUDIO_CHUNK_BYTES>;

/// The format is neither PCM16 nor WAV.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("unsupported audio format `{0}`")]
pub struct UnsupportedFormat(String);

/// A format of audio bytes, as its MIME type on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioFormat {
    /// Mono little-endian 16-bit samples.
    Pcm16 {
        /// Samples a second.
        rate: u32,
    },
    /// A WAV file, whose header tells the rest.
    Wav,
}

impl fmt::Display for AudioFormat {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Pcm16 { rate } => write!(formatter, "audio/pcm;rate={rate};bits=16"),
            Self::Wav => formatter.write_str("audio/wav"),
        }
    }
}

impl FromStr for AudioFormat {
    type Err = UnsupportedFormat;

    fn from_str(value: &str) -> Result<Self, UnsupportedFormat> {
        let unsupported = || UnsupportedFormat(value.to_owned());
        let mut parts = value.split(';').map(str::trim);
        let mime = parts.next().unwrap_or_default();
        if ["audio/wav", "audio/x-wav", "audio/wave"]
            .iter()
            .any(|name| mime.eq_ignore_ascii_case(name))
        {
            return Ok(Self::Wav);
        }
        if !mime.eq_ignore_ascii_case("audio/pcm") {
            return Err(unsupported());
        }
        let mut rate = None;
        for part in parts.filter(|part| !part.is_empty()) {
            match part.split_once('=') {
                Some(("rate", value)) => rate = value.parse().ok().filter(|rate| *rate > 0),
                Some(("bits", "16") | ("channels", "1")) => {}
                _ => return Err(unsupported()),
            }
        }
        rate.map(|rate| Self::Pcm16 { rate })
            .ok_or_else(unsupported)
    }
}

/// Turns voice mode on or off.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetVoiceMode {
    /// On or off.
    pub enabled: bool,
    /// The agent to talk to; needed to turn it on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
}

/// Whether voice mode changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModeResult {
    /// The mode now.
    pub enabled: bool,
    /// The agent now.
    #[serde(default)]
    pub agent_id: Option<String>,
    /// Whether the change was made.
    pub accepted: bool,
    /// Why not.
    #[serde(default)]
    pub error: Option<String>,
    /// Why not, as a stable code.
    #[serde(default)]
    pub reason_code: Option<String>,
    /// Whether it may work later.
    #[serde(default)]
    pub retryable: Option<bool>,
    /// Speech models the host lacks.
    #[serde(default)]
    pub missing_model_ids: Vec<String>,
}

/// Sound of the microphone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceAudioChunk {
    /// The samples.
    pub audio: AudioData,
    /// Their format, usually [`CAPTURE_FORMAT`].
    #[serde(with = "format_text")]
    pub format: AudioFormat,
    /// The user stopped speaking.
    pub is_last: bool,
}

/// A chunk was played to its end. A chunk that was dropped is not acknowledged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioPlayed {
    /// [`AudioOutput::id`].
    pub id: String,
}

/// Sound to play.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutput {
    /// The samples.
    pub audio: AudioData,
    /// Their format, usually PCM16 at 24 kHz.
    #[serde(with = "format_text")]
    pub format: AudioFormat,
    /// Names the chunk in [`AudioPlayed`].
    pub id: String,
    /// Whether voice mode was on when it was made.
    pub is_voice_mode: bool,
    /// The utterance it belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    /// Its place in the utterance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chunk_index: Option<u32>,
    /// Whether the utterance ends with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_last_chunk: Option<bool>,
}

/// What the user said.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionResult {
    /// The text.
    pub text: String,
    /// Its language.
    #[serde(default)]
    pub language: Option<String>,
    /// The length of the sound in seconds.
    #[serde(default)]
    pub duration: Option<f64>,
    /// Whether the host doubts the text.
    #[serde(default)]
    pub is_low_confidence: Option<bool>,
}

/// Voice mode failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceError {
    /// The explanation.
    pub error: String,
    /// The stable code.
    pub reason_code: String,
    /// Whether it may work later.
    pub retryable: bool,
}

/// An event of voice mode.
#[derive(Debug, Clone, PartialEq)]
pub enum VoiceEvent {
    /// `voice.assistant.chunk`: text the agent is saying.
    AssistantText(String),
    /// `voice.audio.output`: sound to play.
    Audio(AudioOutput),
    /// `voice.transcription.result`: what the user said.
    Transcription(TranscriptionResult),
    /// `voice.input.state`: whether the host hears the user speak.
    Speaking(bool),
    /// `voice.error`: something failed.
    Error(VoiceError),
    /// `voice.session.closed`: voice mode ended.
    Closed,
}

impl VoiceEvent {
    /// The methods this type reads.
    pub const METHODS: [&str; 6] = [
        "voice.assistant.chunk",
        "voice.audio.output",
        "voice.transcription.result",
        "voice.input.state",
        "voice.error",
        "voice.session.closed",
    ];

    /// Reads an event, or returns `None` for a method that is not one of [`Self::METHODS`].
    ///
    /// # Errors
    ///
    /// Fails when the parameters do not fit the method.
    pub fn decode(method: &str, params: Value) -> Result<Option<Self>, serde_json::Error> {
        #[derive(Deserialize)]
        struct Text {
            chunk: String,
        }
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct InputState {
            is_speaking: bool,
        }
        Ok(Some(match method {
            "voice.assistant.chunk" => {
                Self::AssistantText(serde_json::from_value::<Text>(params)?.chunk)
            }
            "voice.audio.output" => Self::Audio(serde_json::from_value(params)?),
            "voice.transcription.result" => Self::Transcription(serde_json::from_value(params)?),
            "voice.input.state" => {
                Self::Speaking(serde_json::from_value::<InputState>(params)?.is_speaking)
            }
            "voice.error" => Self::Error(serde_json::from_value(params)?),
            "voice.session.closed" => Self::Closed,
            _ => return Ok(None),
        }))
    }
}

/// Writes an [`AudioFormat`] as its MIME type.
pub(super) mod format_text {
    use serde::de::Error as _;
    use serde::{Deserialize, Deserializer, Serializer};

    use super::AudioFormat;

    #[expect(
        clippy::trivially_copy_pass_by_ref,
        reason = "serde calls the function with a reference"
    )]
    pub(in crate::types) fn serialize<S: Serializer>(
        format: &AudioFormat,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.collect_str(format)
    }

    pub(in crate::types) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<AudioFormat, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map_err(D::Error::custom)
    }
}

#[cfg(test)]
mod tests;
