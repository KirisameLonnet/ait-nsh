//! WebAssembly stub for browser automation: web iframes cannot run the native host bridge.

use std::rc::Rc;

use ait_client_core::CoreError;
use ait_client_core::bridge::LocalFuture;
use nsh_core::prelude::Callback;

use crate::error::{UNSUPPORTED, permanent};
use crate::{AutomationOptions, AutomationTab, TabRequest};

/// Uninhabited automation session on the web.
pub(crate) enum Session {}

impl Session {
    /// Always refuses with `core_unsupported` on the web.
    pub(crate) fn new_live(
        _options: AutomationOptions,
        _perform: Callback<TabRequest, String>,
    ) -> Result<(Rc<Self>, LocalFuture<'static, ()>), CoreError> {
        Err(permanent(
            UNSUPPORTED,
            "browser automation is not supported on the web",
        ))
    }

    /// Never reachable on the web.
    pub(crate) const fn commands() -> Vec<String> {
        Vec::new()
    }

    /// Never reachable on the web.
    pub(crate) fn page_script(&self) -> String {
        match *self {}
    }

    /// Never reachable on the web.
    pub(crate) fn set_tabs(&self, _tabs: Vec<AutomationTab>) {
        match *self {}
    }

    /// Never reachable on the web.
    pub(crate) fn page_message(&self, _browser_id: &str, _data: &str) -> bool {
        match *self {}
    }

    /// Never reachable on the web.
    pub(crate) fn navigated(&self, _browser_id: &str, _url: &str, _loading: bool) {
        match *self {}
    }

    /// Never reachable on the web.
    pub(crate) fn close(&self) {
        match *self {}
    }
}
