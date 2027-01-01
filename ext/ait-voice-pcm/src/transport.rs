//! Transport abstraction over `ait_client_core::bridge::HostLink` plus local async primitives.

use std::cell::RefCell;
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::rc::Rc;
use std::task::{Context, Poll, Waker};
use std::time::Duration;

use ait_client_core::bridge::{self, HostLink, LinkEvent, LocalFuture};
use ait_wire::types::dictation::DictationEvent;
use ait_wire::types::voice::VoiceEvent;
use nsh_core::JsonValue;

use crate::error::VoicePcmError;

/// Events subscribed by a realtime voice session on the host main link.
pub(crate) const VOICE_EVENT_METHODS: &[&str] = &VoiceEvent::METHODS;

/// Events subscribed by a streaming dictation session on the host main link.
pub(crate) const DICTATION_EVENT_METHODS: &[&str] = &DictationEvent::METHODS;

/// Inbound transport event delivered from the daemon link.
#[derive(Debug, Clone)]
pub(crate) enum TransportEvent {
    /// A protocol event pushed by the host.
    Event {
        /// Method name (e.g. `voice.audio.output`, `dictation.stream.ack`).
        method: String,
        /// JSON event parameters.
        params: JsonValue,
    },
    /// The underlying connection dropped.
    Closed(VoicePcmError),
}

/// Abstract wire transport used by [`crate::voice_session::VoiceSessionEngine`] and
/// [`crate::dictation::DictationEngine`].
///
/// Production uses [`BridgeVoiceTransport`] backed by `ait_client_core::bridge::main_link`;
/// deterministic unit tests supply an in-memory mock implementation.
pub(crate) trait VoiceTransport {
    /// Sends a request and awaits its response payload.
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, VoicePcmError>>;

    /// Sends a fire-and-forget protocol event.
    fn event(&self, method: &str, params: JsonValue) -> Result<(), VoicePcmError>;

    /// Awaits the next inbound event or connection-closed notification in order.
    fn next(&self) -> LocalFuture<'_, TransportEvent>;
}

/// Production transport backed by `ait_client_core::bridge::HostLink`.
pub(crate) struct BridgeVoiceTransport {
    link: Rc<dyn HostLink>,
}

impl BridgeVoiceTransport {
    /// Opens a main-link subscription for `server_id` listening to `events`.
    pub(crate) fn connect(
        server_id: &str,
        events: &'static [&'static str],
    ) -> Result<Self, VoicePcmError> {
        let link = bridge::main_link(server_id, events)?;
        Ok(Self { link })
    }
}

impl VoiceTransport for BridgeVoiceTransport {
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, VoicePcmError>> {
        let fut = self.link.request(method, params, timeout);
        Box::pin(async move { fut.await.map_err(VoicePcmError::from) })
    }

    fn event(&self, method: &str, params: JsonValue) -> Result<(), VoicePcmError> {
        self.link.event(method, params).map_err(VoicePcmError::from)
    }

    fn next(&self) -> LocalFuture<'_, TransportEvent> {
        Box::pin(async move {
            loop {
                match self.link.next().await {
                    LinkEvent::Event { method, params } => {
                        return TransportEvent::Event { method, params };
                    }
                    LinkEvent::Callback { .. } => {
                        // Voice and dictation do not handle server callbacks.
                    }
                    LinkEvent::Closed(err) => {
                        return TransportEvent::Closed(VoicePcmError::from(err));
                    }
                }
            }
        })
    }
}

/// Outcome of racing two local futures with [`select2`].
pub(crate) enum Either<A, B> {
    /// The left future resolved first.
    Left(A),
    /// The right future resolved first.
    Right(B),
}

/// Polls two pinned futures and resolves as soon as either completes.
pub(crate) async fn select2<A, B, FA, FB>(
    mut left: Pin<&mut FA>,
    mut right: Pin<&mut FB>,
) -> Either<A, B>
where
    FA: Future<Output = A>,
    FB: Future<Output = B>,
{
    poll_fn(|cx| {
        if let Poll::Ready(value) = left.as_mut().poll(cx) {
            return Poll::Ready(Either::Left(value));
        }
        if let Poll::Ready(value) = right.as_mut().poll(cx) {
            return Poll::Ready(Either::Right(value));
        }
        Poll::Pending
    })
    .await
}

/// Single-threaded one-shot completion slot for resolving async class methods (`stop`, `finish`,
/// `retry`) without extra runtime dependencies.
pub(crate) struct LocalSignal<T> {
    state: Rc<RefCell<SignalState<T>>>,
}

struct SignalState<T> {
    value: Option<T>,
    waker: Option<Waker>,
}

impl<T> Clone for LocalSignal<T> {
    fn clone(&self) -> Self {
        Self {
            state: Rc::clone(&self.state),
        }
    }
}

impl<T> LocalSignal<T> {
    /// Creates an unresolved signal.
    pub(crate) fn new() -> Self {
        Self {
            state: Rc::new(RefCell::new(SignalState {
                value: None,
                waker: None,
            })),
        }
    }

    /// Resolves the signal if not already resolved and wakes any waiter.
    pub(crate) fn resolve(&self, value: T) {
        let waker = {
            let mut state = self.state.borrow_mut();
            if state.value.is_some() {
                return;
            }
            state.value = Some(value);
            state.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    /// Returns a future that resolves once [`Self::resolve`] is called.
    pub(crate) fn wait(&self) -> LocalSignalFuture<T> {
        LocalSignalFuture {
            state: Rc::clone(&self.state),
        }
    }
}

/// Future returned by [`LocalSignal::wait`].
pub(crate) struct LocalSignalFuture<T> {
    state: Rc<RefCell<SignalState<T>>>,
}

impl<T> Future for LocalSignalFuture<T> {
    type Output = T;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = self.state.borrow_mut();
        if let Some(value) = state.value.take() {
            return Poll::Ready(value);
        }
        state.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

/// Current UNIX epoch timestamp in milliseconds, safe on both native and `wasm32`.
pub(crate) fn now_epoch_ms() -> f64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0.0, |dur| dur.as_secs_f64() * 1000.0)
    }
    #[cfg(target_arch = "wasm32")]
    {
        js_sys::Date::now()
    }
}
