//! Real-time microphone capture, speaker playback, and streaming dictation as PCM.

#![allow(
    clippy::missing_errors_doc,
    clippy::must_use_candidate,
    clippy::needless_pass_by_value,
    reason = "TSX calls these functions: arguments arrive owned, and errors are codes of the contract"
)]

mod backend;
mod dictation;
mod dsp;
mod error;
mod mic_test;
#[cfg(not(target_arch = "wasm32"))]
mod native_audio;
mod playback;
mod ring;
mod transport;
mod voice_session;
#[cfg(target_arch = "wasm32")]
mod web_audio;

use nsh_core::prelude::*;

use crate::backend::platform_backend;
use crate::dictation::DictationHandle;
use crate::mic_test::MicTestHandle;
use crate::voice_session::{VoiceSessionHandle, send_voice_disable};

/// What `ait-voice-pcm` exports to TSX.
#[native_module("ait-voice-pcm")]
fn native(registry: &mut Registry) {
    registry
        .module::<Voice>()
        .class::<VoiceSession>()
        .class::<Dictation>()
        .class::<MicTest>();
}

/// The microphone's permission.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum MicrophonePermission {
    /// The user was not asked yet.
    Undetermined,
    /// The app may record.
    Granted,
    /// The user or the system said no.
    Denied,
    /// No microphone, or none the platform gives.
    Unavailable,
}

/// The state of a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum VoicePhase {
    /// The host turns voice on.
    Starting,
    /// The microphone is open and nobody speaks.
    Listening,
    /// The user speaks.
    Hearing,
    /// The agent's voice plays.
    Speaking,
    /// The connection went and is being made again.
    Reconnecting,
    /// It was ended.
    Ended,
    /// It broke; `failure` says why.
    Failed,
}

/// Why voice failed.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct VoiceFailure {
    /// The host's `reasonCode`, or `microphone_denied`, `device_lost`, `connection_lost`.
    pub code: String,
    /// The same for people.
    pub message: String,
    /// Trying again may help.
    pub retryable: bool,
}

/// A conversation.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct VoiceView {
    /// How far it is.
    pub phase: VoicePhase,
    /// The microphone is not sent.
    pub muted: bool,
    /// When it began, in epoch milliseconds.
    pub started_at_ms: f64,
    /// Why it failed.
    #[prop(nullable)]
    pub failure: Option<VoiceFailure>,
}

/// The state of a dictation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum DictationPhase {
    /// The microphone is being opened.
    Starting,
    /// The microphone is recorded.
    Recording,
    /// Recorded; the host transcribes.
    Finishing,
    /// `text` is final.
    Done,
    /// It broke; `retry` sends the recording again.
    Failed,
    /// The recording was thrown away.
    Canceled,
}

/// A dictation.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DictationView {
    /// How far it is.
    pub phase: DictationPhase,
    /// When it began, in epoch milliseconds.
    pub started_at_ms: f64,
    /// What was heard so far, or all of it once `done`.
    pub text: String,
    /// Why it failed.
    #[prop(nullable)]
    pub failure: Option<VoiceFailure>,
}

/// The microphone.
#[module]
pub struct Voice;

#[module]
impl Voice {
    /// Whether this platform captures and plays PCM.
    pub fn is_supported() -> bool {
        platform_backend().is_supported()
    }

    /// The microphone's permission now.
    pub async fn permission() -> MicrophonePermission {
        platform_backend().permission().await
    }

    /// Asks for it.
    pub async fn request_permission() -> MicrophonePermission {
        platform_backend().request_permission().await
    }
}

/// A conversation in voice with an agent.
#[class]
pub struct VoiceSession {
    handle: VoiceSessionHandle,
}

#[class]
impl VoiceSession {
    /// Starts one; the state says how far it is.
    pub fn new(server_id: String, agent_id: String) -> Self {
        Self {
            handle: VoiceSessionHandle::start(server_id, agent_id, platform_backend()),
        }
    }

    /// The conversation now.
    pub fn view(&self) -> VoiceView {
        self.handle.view()
    }

    /// Hears its changes.
    pub fn on_change(&mut self, #[args(view)] listener: Callback<VoiceView>) -> Stop {
        self.handle.on_change(listener)
    }

    /// Drives two animated values, 0 to 1, with the levels of the microphone and the speaker.
    pub fn bind_levels(&mut self, input: AnimatedRef, output: AnimatedRef) {
        self.handle.bind_levels(input, output);
    }

    /// The microphone's level now, 0 to 1.
    pub fn input_level(&self) -> f64 {
        f64::from(self.handle.levels().0)
    }

    /// The speaker's level now, 0 to 1.
    pub fn output_level(&self) -> f64 {
        f64::from(self.handle.levels().1)
    }

    /// Stops or takes up sending the microphone.
    pub fn set_muted(&mut self, muted: bool) {
        self.handle.set_muted(muted);
    }

    /// Ends it.
    pub async fn stop(this: Instance<VoiceSession>) {
        let transport = this.with_mut(|session| session.handle.begin_stop());
        if let Some(transport) = transport {
            send_voice_disable(transport).await;
        }
    }
}

/// Speech to text for the composer.
#[class]
pub struct Dictation {
    handle: DictationHandle,
}

#[class]
impl Dictation {
    /// Starts recording.
    pub fn new(server_id: String) -> Self {
        Self {
            handle: DictationHandle::start(server_id, platform_backend()),
        }
    }

    /// The dictation now.
    pub fn view(&self) -> DictationView {
        self.handle.view()
    }

    /// Hears its changes.
    pub fn on_change(&mut self, #[args(view)] listener: Callback<DictationView>) -> Stop {
        self.handle.on_change(listener)
    }

    /// The microphone's level now, 0 to 1.
    pub fn level(&self) -> f64 {
        f64::from(self.handle.level())
    }

    /// Drives an animated value, 0 to 1, with the microphone's level.
    pub fn bind_level(&mut self, input: AnimatedRef) {
        self.handle.bind_level(input);
    }

    /// Ends the recording; resolves with the text.
    pub async fn finish(this: Instance<Dictation>) -> Result<String, JsError> {
        let future = this.with_mut(|dictation| dictation.handle.begin_finish());
        future.await.map_err(|err| err.to_js_error())
    }

    /// Sends the recording that failed again.
    pub async fn retry(this: Instance<Dictation>) -> Result<String, JsError> {
        let future = this.with_mut(|dictation| dictation.handle.begin_retry(platform_backend()));
        future.await.map_err(|err| err.to_js_error())
    }

    /// Throws the recording away.
    pub fn cancel(&mut self) {
        self.handle.cancel();
    }
}

/// What a microphone test hears.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MicTestView {
    /// The level now, 0 to 1.
    pub level: f64,
    /// Why the microphone cannot be heard.
    #[prop(nullable)]
    pub failure: Option<VoiceFailure>,
}

/// Listens to the microphone for its level only: nothing is kept or sent.
#[class]
pub struct MicTest {
    handle: MicTestHandle,
}

impl Default for MicTest {
    fn default() -> Self {
        Self::new()
    }
}

#[class]
impl MicTest {
    /// Opens the microphone.
    pub fn new() -> Self {
        Self {
            handle: MicTestHandle::start(platform_backend()),
        }
    }

    /// What is heard now.
    pub fn view(&self) -> MicTestView {
        self.handle.view()
    }

    /// Releases the microphone.
    pub fn stop(&mut self) {
        self.handle.stop();
    }
}

#[cfg(test)]
mod tests;
