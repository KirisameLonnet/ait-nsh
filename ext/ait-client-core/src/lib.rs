//! Ait's headless client core: hosts, sync, interaction state and themes.

#![allow(
    clippy::missing_errors_doc,
    clippy::must_use_candidate,
    clippy::needless_pass_by_value,
    reason = "TSX calls these functions: arguments arrive owned, and errors are codes of the contract"
)]

mod account;
mod agent;
pub mod bridge;
mod composer;
mod core;
mod error;
mod files;
mod follow;
mod host;
mod hub;
mod listeners;
mod net;
mod question;
mod store;
mod tasks;
mod terminal;
#[cfg(any(test, feature = "testkit"))]
pub mod testkit;
mod theme;
mod time;
mod timeline;
mod tree;

use nsh_core::prelude::*;

pub use crate::{
    account::*, agent::*, composer::*, core::*, follow::*, host::*, question::*, terminal::*,
    theme::*, timeline::*, tree::*,
};
pub use files::FileTarget;

/// What `ait-client-core` exports to TSX.
#[native_module("ait-client-core")]
fn native(registry: &mut Registry) {
    registry
        .module::<Core>()
        .module::<Account>()
        .module::<AitTheme>()
        .class::<HostSession>()
        .class::<AgentSession>()
        .class::<ComposerModel>()
        .class::<QuestionFlow>()
        .class::<FollowController>()
        .class::<TerminalSession>();
}
