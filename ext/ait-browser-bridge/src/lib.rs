//! Remote `localhost` in a web view, and negotiated host browser automation.

#![allow(
    clippy::missing_errors_doc,
    clippy::must_use_candidate,
    clippy::needless_pass_by_value,
    reason = "TSX calls these functions: arguments arrive owned, and errors are codes of the contract"
)]

mod address;
#[cfg(not(target_arch = "wasm32"))]
mod automation;
#[cfg(target_arch = "wasm32")]
#[path = "automation/wasm.rs"]
mod automation;
mod error;
mod resolve;
#[cfg(not(target_arch = "wasm32"))]
mod retry;
#[cfg(not(target_arch = "wasm32"))]
mod tunnel;
#[cfg(target_arch = "wasm32")]
#[path = "tunnel/wasm.rs"]
mod tunnel;

use std::rc::Rc;

use nsh_core::prelude::*;

/// What `ait-browser-bridge` exports to TSX.
#[native_module("ait-browser-bridge")]
fn native(registry: &mut Registry) {
    registry
        .module::<BrowserBridge>()
        .class::<PortForward>()
        .class::<BrowserAutomation>();
}

/// How a forward is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ForwardState {
    /// It takes connections.
    Open,
    /// The host is away; the port stays.
    Reconnecting,
    /// It cannot work; `error` says why.
    Failed,
    /// The port is closed.
    Closed,
}

/// A forward.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ForwardView {
    /// `http://127.0.0.1:<port>`.
    pub origin: String,
    /// The port on this device.
    pub local_port: u16,
    /// The target's name at the host's side.
    pub remote_host: String,
    /// The target's port at the host's side.
    pub remote_port: u16,
    /// How it is.
    pub state: ForwardState,
    /// How many connections are open.
    pub streams: u32,
    /// What went wrong.
    #[prop(nullable)]
    pub error: Option<String>,
}

/// An address the web view can open.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct BridgedUrl {
    /// What `WebView`'s `src` takes.
    pub src: String,
    /// What `WebView`'s `allowOrigin` takes, when it is forwarded.
    #[prop(nullable)]
    pub allow_origin: Option<String>,
    /// What the address bar shows.
    pub display: String,
    /// A forward of this device serves it.
    pub forwarded: bool,
}

/// Ways from this device to a host's own servers.
#[module]
pub struct BrowserBridge;

#[module]
impl BrowserBridge {
    /// Whether this platform can listen on `127.0.0.1`: all but the web.
    pub fn is_supported() -> bool {
        tunnel::SUPPORTED
    }

    /// The forward to `host:port` as the daemon sees it; the same object for the same target.
    pub async fn forward(
        server_id: String,
        host: String,
        port: u16,
    ) -> Result<Instance<PortForward>, JsError> {
        let forward = tunnel::forward(&server_id, &host, port)
            .await
            .map_err(error::to_js)?;
        Ok(forward.object())
    }

    /// Makes an address of the host's machine one the web view can open: forwards a local
    /// address of a remote host, leaves any other as it is.
    pub async fn resolve(server_id: String, url: String) -> Result<BridgedUrl, JsError> {
        resolve::resolve_url(&server_id, &url)
            .await
            .map_err(error::to_js)
    }

    /// The host's address behind one of a forward, for the address bar and history.
    pub fn display_url(url: String) -> String {
        resolve::display_url(&url)
    }
}

/// A forward: a port of this device that reaches one address of the host's machine.
#[class]
pub struct PortForward {
    forward: Rc<tunnel::Forward>,
}

#[class]
impl PortForward {
    fn new(forward: Rc<tunnel::Forward>) -> Self {
        Self { forward }
    }

    /// The forward now.
    pub fn view(&self) -> ForwardView {
        self.forward.view()
    }

    /// Hears its changes.
    pub fn on_change(&mut self, #[args(view)] listener: Callback<ForwardView>) -> Stop {
        let id = self
            .forward
            .listen_changes(Rc::new(move |view| listener.post(view)));
        let forward = Rc::downgrade(&self.forward);
        Stop::new(move || {
            if let Some(forward) = forward.upgrade() {
                forward.unlisten(id);
            }
        })
    }

    /// Closes the port and its streams.
    pub fn close(&mut self) {
        self.forward.close();
    }
}

/// How the app takes part in automation.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(exact)]
pub struct AutomationOptions {
    /// The host whose agents may use the tabs.
    pub server_id: String,
    /// Names this window to the host's agents (`ait-nsh-desktop`), up to 128 bytes.
    pub host_kind: String,
}

/// A tab as agents see it.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each is an independent field of the contract"
)]
pub struct AutomationTab {
    /// A UUID (v4) the app makes.
    pub browser_id: String,
    /// The workspace it was opened in.
    #[prop(nullable)]
    pub workspace_id: Option<String>,
    /// The address it shows, as the host names it.
    pub url: String,
    /// The page's title.
    pub title: String,
    /// It is the tab in front.
    pub active: bool,
    /// A page is being loaded.
    pub loading: bool,
    /// Its history has a page before.
    pub can_go_back: bool,
    /// Its history has a page after.
    pub can_go_forward: bool,
}

/// What the app does with a tab for the coordinator. `Run` answers through `pageMessage`.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "type")]
pub enum TabOperation {
    /// Open a tab, answer with its id.
    Open {
        /// The page to open; an empty one when null.
        #[prop(nullable)]
        url: Option<String>,
        /// The workspace to open it in.
        #[prop(nullable)]
        workspace_id: Option<String>,
    },
    /// Close the tab.
    Close,
    /// `load` this address (already bridged).
    Navigate {
        /// What `WebView`'s `src` takes.
        src: String,
        /// What `WebView`'s `allowOrigin` takes, when it is forwarded.
        #[prop(nullable)]
        allow_origin: Option<String>,
    },
    /// Go back in its history.
    Back,
    /// Go forward in its history.
    Forward,
    /// Load the page again.
    Reload,
    /// `injectJavaScript(script)`.
    Run {
        /// The script.
        script: String,
    },
    /// `sendInput`: only asked when `inputAvailable` was `true`.
    Click {
        /// Points from the page's left edge.
        x: f64,
        /// Points from the page's top edge.
        y: f64,
    },
    /// Type text where the focus is.
    Text {
        /// The text.
        text: String,
    },
    /// Press a key where the focus is.
    Key {
        /// The key's name, with its modifiers.
        key: String,
    },
    /// Show the page at this size.
    Resize {
        /// Points across.
        width: u32,
        /// Points down.
        height: u32,
    },
    /// Draw the agent's cursor there.
    Cursor {
        /// Points from the page's left edge.
        x: f64,
        /// Points from the page's top edge.
        y: f64,
        /// Its button is down.
        pressed: bool,
    },
}

/// A tab operation and the tab it is for.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TabRequest {
    /// Empty for `open`.
    pub browser_id: String,
    /// What to do.
    pub operation: TabOperation,
}

/// The automation of one host: registers this app, runs its agents' commands.
#[class]
pub struct BrowserAutomation {
    session: Rc<automation::Session>,
    /// Retained directly on the class struct so `QuickJS`'s collector traces cycles.
    perform: Option<Callback<TabRequest, String>>,
}

#[class]
impl BrowserAutomation {
    /// Registers at the host and again after every reconnect. `perform` does what a command
    /// needs of a tab and resolves when done (`open`: with the tab's id).
    pub fn new(
        options: AutomationOptions,
        #[args(request)] perform: Callback<TabRequest, String>,
        cx: CallCx<'_>,
    ) -> Result<Self, JsError> {
        let (session, driver) =
            automation::Session::new_live(options, perform.clone()).map_err(error::to_js)?;
        cx.start(driver);
        Ok(Self {
            session,
            perform: Some(perform),
        })
    }

    /// The commands this platform offers (`supportedCommands`).
    #[getter]
    #[allow(
        clippy::unused_self,
        reason = "NSH class getters require an instance receiver"
    )]
    pub fn commands(&self) -> Vec<String> {
        automation::Session::commands()
    }

    /// The tabs agents may use: all of them, at every change.
    pub fn set_tabs(&mut self, tabs: Vec<AutomationTab>) {
        self.session.set_tabs(tabs);
    }

    /// The script each tab's `injectedJavaScriptBeforeContentLoaded` needs.
    #[getter]
    pub fn page_script(&self) -> String {
        self.session.page_script()
    }

    /// Every `onMessage` of a tab: `true` when it was the coordinator's.
    pub fn page_message(&mut self, browser_id: String, data: String) -> bool {
        self.session.page_message(&browser_id, &data)
    }

    /// A tab began or ended loading (`onNavigationStateChange`).
    pub fn navigated(&mut self, browser_id: String, url: String, loading: bool) {
        self.session.navigated(&browser_id, &url, loading);
    }

    /// Unregisters and fails what runs.
    pub fn close(&mut self) {
        self.session.close();
        self.perform = None;
    }
}

impl Drop for BrowserAutomation {
    fn drop(&mut self) {
        self.session.close();
    }
}
