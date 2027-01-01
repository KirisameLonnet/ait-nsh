//! Scripted fake daemon and test fixtures for headless verification.
//!
//! Available only under `#[cfg(any(test, feature = "testkit"))]`; never enabled in release builds.

#[cfg(test)]
pub(crate) mod fake_center;
pub mod fake_daemon;
#[cfg(test)]
pub(crate) mod fake_hub;
#[cfg(test)]
pub(crate) mod harness;
#[cfg(not(target_arch = "wasm32"))]
mod real;
mod wire_dump;

pub use fake_daemon::{
    FakeDaemon, FakeDaemonConfig, RecordedRequest, ScriptedAction, ScriptedFileDownload,
};
#[cfg(not(target_arch = "wasm32"))]
pub use real::TestCore;
