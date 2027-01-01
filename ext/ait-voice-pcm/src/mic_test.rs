//! The diagnostics' microphone test: the captured level, and nothing else.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use nsh_core::prelude::{Spawned, spawn, timer};

use crate::MicTestView;
use crate::backend::{AudioBackend, CaptureHandle};
use crate::dsp::LevelSmoother;
use crate::error::VoicePcmError;

const PUMP_INTERVAL: Duration = Duration::from_millis(50);

/// The open microphone of a test.
#[derive(Default)]
pub(crate) struct MicTestEngine {
    capture: Option<Box<dyn CaptureHandle>>,
    smoother: LevelSmoother,
    failure: Option<VoicePcmError>,
    drain: Vec<f32>,
    stopped: bool,
}

impl MicTestEngine {
    /// Takes the opened microphone, or why there is none.
    pub(crate) fn opened(&mut self, capture: Result<Box<dyn CaptureHandle>, VoicePcmError>) {
        match capture {
            Ok(mut capture) if self.stopped => capture.stop(),
            Ok(capture) => self.capture = Some(capture),
            Err(error) => self.failure = Some(error),
        }
    }

    /// Reads what was captured; `false` once there is nothing more to hear.
    pub(crate) fn pump(&mut self) -> bool {
        let Some(capture) = self.capture.as_ref() else {
            return false;
        };
        if let Some(error) = capture.take_error() {
            self.failure = Some(error);
            self.release();
            return false;
        }
        let ring = capture.ring();
        self.smoother.update(ring.input_rms());
        // The samples are thrown away.
        self.drain.clear();
        ring.drain_into(&mut self.drain);
        true
    }

    fn release(&mut self) {
        if let Some(mut capture) = self.capture.take() {
            capture.stop();
        }
        self.smoother.reset();
    }

    pub(crate) fn stop(&mut self) {
        self.stopped = true;
        self.release();
    }

    pub(crate) fn view(&self) -> MicTestView {
        MicTestView {
            level: f64::from(self.smoother.current()),
            failure: self.failure.as_ref().map(VoicePcmError::to_failure),
        }
    }
}

pub(crate) struct MicTestHandle {
    engine: Rc<RefCell<MicTestEngine>>,
    task: Option<Spawned<()>>,
}

impl MicTestHandle {
    pub(crate) fn start(backend: Rc<dyn AudioBackend>) -> Self {
        let engine = Rc::new(RefCell::new(MicTestEngine::default()));
        let shared = Rc::clone(&engine);
        let task = spawn(async move {
            let capture = backend.open_capture().await;
            shared.borrow_mut().opened(capture);
            while shared.borrow_mut().pump() {
                timer(PUMP_INTERVAL).await;
            }
        });
        Self {
            engine,
            task: Some(task),
        }
    }

    pub(crate) fn view(&self) -> MicTestView {
        self.engine.borrow().view()
    }

    pub(crate) fn stop(&mut self) {
        if let Some(task) = self.task.take() {
            task.cancel();
        }
        self.engine.borrow_mut().stop();
    }
}

impl Drop for MicTestHandle {
    fn drop(&mut self) {
        self.stop();
    }
}
