//! WebAssembly stub for localhost forwarding: browsers cannot listen on `127.0.0.1`.

use std::rc::Rc;

use ait_client_core::CoreError;
use nsh_core::prelude::Instance;

use crate::error::{UNSUPPORTED, permanent};
use crate::{ForwardView, PortForward};

/// Web targets cannot listen on `127.0.0.1`.
pub(crate) const SUPPORTED: bool = false;

/// Uninhabited forward handle on platforms that cannot listen locally.
pub(crate) enum Forward {}

/// Always refuses with `core_unsupported` on the web.
pub(crate) async fn forward(
    _server_id: &str,
    _host: &str,
    _port: u16,
) -> Result<Rc<Forward>, CoreError> {
    Err(permanent(
        UNSUPPORTED,
        "localhost forwarding is not supported on the web",
    ))
}

/// No local forward ports exist on the web.
pub(crate) const fn target_of(_local_port: u16) -> Option<(String, u16)> {
    None
}

impl Forward {
    /// Never reachable: no forward can be constructed on the web.
    pub(crate) const fn local_port(&self) -> u16 {
        match *self {}
    }

    /// Never reachable: no forward can be constructed on the web.
    pub(crate) fn view(&self) -> ForwardView {
        match *self {}
    }

    /// Never reachable: no forward can be constructed on the web.
    pub(crate) fn object(self: &Rc<Self>) -> Instance<PortForward> {
        match **self {}
    }

    /// Never reachable: no forward can be constructed on the web.
    pub(crate) fn listen_changes(&self, _listener: Rc<dyn Fn(ForwardView)>) -> u64 {
        match *self {}
    }

    /// Never reachable: no forward can be constructed on the web.
    pub(crate) fn unlisten(&self, _id: u64) {
        match *self {}
    }

    /// Never reachable: no forward can be constructed on the web.
    pub(crate) fn close(&self) {
        match *self {}
    }
}
