//! Negotiated host browser automation coordinator (ADR-335 / ADR-005).
//!
//! Registers this client window on the host's main connection, re-registers after reconnects,
//! enforces workspace scoping and per-tab serial queues (capped at [`MAX_PENDING_CALLS`]), and
//! drives the injected page script and trusted platform input through TSX's `perform` callback.

mod execute;
mod page;
mod tabs;

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use ait_client_core::CoreError;
use ait_client_core::bridge::{self, HostLink, LinkEvent, LocalFuture};
use ait_wire::methods::RELEASE;
use ait_wire::types::browser::command::CommandName;
use ait_wire::types::browser::result::{BrowserError, BrowserErrorCode, ExecuteResponse};
use ait_wire::types::browser::{
    EXECUTE, EXECUTE_RESPONSE, ExecuteRequest, MAX_PENDING_CALLS, REGISTER, RegisterBrowserHost,
};
use nsh_core::JsonValue;
use nsh_core::prelude::{Callback, web_input_available};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::{mpsc, watch};
use tokio::task::LocalSet;

use self::page::PageBridge;
use self::tabs::TabRegistry;
use crate::error::{INVALID_INPUT, UNKNOWN_HOST, permanent};
use crate::resolve::{display_url, resolve_url};
use crate::retry::{Backoff, is_transient};
use crate::{AutomationOptions, AutomationTab, BridgedUrl, TabRequest};

/// Maximum UTF-8 byte length allowed for `host_kind` by the daemon broker.
const MAX_HOST_KIND_BYTES: usize = 128;
/// Timeout for `browser.host.register.request`.
const REGISTER_TIMEOUT: Duration = Duration::from_secs(15);
/// Timeout for best-effort `subscription.release.request` on close.
const RELEASE_TIMEOUT: Duration = Duration::from_secs(5);

/// All 20 commands implemented on native platforms (`screenshot` and `upload` are omitted).
const SUPPORTED_COMMANDS: [CommandName; 20] = [
    CommandName::ListTabs,
    CommandName::NewTab,
    CommandName::Snapshot,
    CommandName::Click,
    CommandName::Fill,
    CommandName::Wait,
    CommandName::Type,
    CommandName::Keypress,
    CommandName::Navigate,
    CommandName::Back,
    CommandName::Forward,
    CommandName::Reload,
    CommandName::Select,
    CommandName::Hover,
    CommandName::Drag,
    CommandName::Logs,
    CommandName::Evaluate,
    CommandName::Scroll,
    CommandName::Resize,
    CommandName::CloseTab,
];

/// Wire names of [`SUPPORTED_COMMANDS`] returned by `BrowserAutomation.commands`.
const SUPPORTED_COMMAND_NAMES: [&str; 20] = [
    "list_tabs",
    "new_tab",
    "snapshot",
    "click",
    "fill",
    "wait",
    "type",
    "keypress",
    "navigate",
    "back",
    "forward",
    "reload",
    "select",
    "hover",
    "drag",
    "logs",
    "evaluate",
    "scroll",
    "resize",
    "close_tab",
];

/// Executes a single tab operation in the UI layer.
type Performer = Rc<dyn Fn(TabRequest) -> LocalFuture<'static, Result<String, String>>>;
/// Resolves a host URL into a web-view-safe address (forwarding remote loopback).
type UrlResolver = Rc<dyn Fn(String) -> LocalFuture<'static, Result<BridgedUrl, CoreError>>>;
/// Rewrites a forwarded `127.0.0.1:<port>` address back into the host's logical URL.
type DisplayRewriter = Rc<dyn Fn(&str) -> String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterResponse {
    subscription_id: String,
}

struct QueuedCommand {
    envelope_request_id: String,
    request: ExecuteRequest,
    generation: u64,
    _permit: PendingPermit,
}

struct PendingPermit {
    in_flight: Rc<Cell<usize>>,
}

impl Drop for PendingPermit {
    fn drop(&mut self) {
        self.in_flight.set(self.in_flight.get().saturating_sub(1));
    }
}

/// Shared state of a single [`crate::BrowserAutomation`] instance.
pub(crate) struct Session {
    host_kind: String,
    link: Rc<dyn HostLink>,
    perform: RefCell<Option<Performer>>,
    resolver: UrlResolver,
    display: DisplayRewriter,
    input_available: Cell<bool>,
    page: Rc<PageBridge>,
    tabs: TabRegistry,
    tasks: Rc<LocalSet>,
    tab_queues: RefCell<HashMap<String, mpsc::UnboundedSender<QueuedCommand>>>,
    in_flight: Rc<Cell<usize>>,
    subscription_id: RefCell<Option<String>>,
    generation: watch::Sender<u64>,
    closed: watch::Sender<bool>,
}

impl Session {
    /// Constructs a live automation session backed by `ait_client_core::bridge::main_link`.
    ///
    /// # Errors
    ///
    /// Returns `core_invalid_input` for empty/overlong options or `core_unknown_host` when the
    /// host is not registered in `ait-client-core`.
    pub(crate) fn new_live(
        options: AutomationOptions,
        perform: Callback<TabRequest, String>,
    ) -> Result<(Rc<Self>, LocalFuture<'static, ()>), CoreError> {
        validate_options(&options)?;
        let link = bridge::main_link(&options.server_id, &[EXECUTE])?;
        let server_id = options.server_id;
        let performer: Performer = Rc::new(move |request| {
            let answer = perform.call_async(request);
            Box::pin(answer)
        });
        let resolver: UrlResolver = Rc::new(move |url| {
            let server_id = server_id.clone();
            Box::pin(async move { resolve_url(&server_id, &url).await })
        });
        let display: DisplayRewriter = Rc::new(display_url);
        let session = Self::build(options.host_kind, link, performer, resolver, display, false);
        let runner = session.clone();
        let driver: LocalFuture<'static, ()> = Box::pin(async move {
            let trusted = web_input_available().await;
            runner.input_available.set(trusted);
            runner.drive().await;
        });
        Ok((session, driver))
    }

    #[cfg(test)]
    pub(super) fn new_for_test(
        host_kind: String,
        link: Rc<dyn HostLink>,
        perform: Performer,
        resolver: UrlResolver,
        display: DisplayRewriter,
        input_available: bool,
    ) -> (Rc<Self>, LocalFuture<'static, ()>) {
        let session = Self::build(host_kind, link, perform, resolver, display, input_available);
        let runner = session.clone();
        let driver: LocalFuture<'static, ()> = Box::pin(async move {
            runner.drive().await;
        });
        (session, driver)
    }

    fn build(
        host_kind: String,
        link: Rc<dyn HostLink>,
        perform: Performer,
        resolver: UrlResolver,
        display: DisplayRewriter,
        input_available: bool,
    ) -> Rc<Self> {
        Rc::new(Self {
            host_kind,
            link,
            perform: RefCell::new(Some(perform)),
            resolver,
            display,
            input_available: Cell::new(input_available),
            page: PageBridge::new(),
            tabs: TabRegistry::default(),
            tasks: Rc::new(LocalSet::new()),
            tab_queues: RefCell::default(),
            in_flight: Rc::new(Cell::new(0)),
            subscription_id: RefCell::default(),
            generation: watch::Sender::new(0),
            closed: watch::Sender::new(false),
        })
    }

    /// Returns the list of command names declared to the daemon.
    pub(crate) fn commands() -> Vec<String> {
        SUPPORTED_COMMAND_NAMES
            .iter()
            .map(|name| (*name).to_owned())
            .collect()
    }

    /// Returns the script injected before content loads in every tab.
    pub(crate) fn page_script(&self) -> String {
        self.page.script()
    }

    /// Updates the set of open tabs, failing commands targeting tabs that closed.
    pub(crate) fn set_tabs(&self, tabs: Vec<AutomationTab>) {
        let removed = self.tabs.set_tabs(tabs);
        if removed.is_empty() {
            return;
        }
        let closed_error = BrowserError {
            code: BrowserErrorCode::TabClosed,
            message: "browser tab was closed".to_owned(),
            retryable: false,
        };
        let mut queues = self.tab_queues.borrow_mut();
        for id in removed {
            queues.remove(&id);
            self.page.abort_tab(&id, &closed_error);
        }
    }

    /// Routes an incoming `WebView.onMessage` payload; returns `true` when consumed.
    pub(crate) fn page_message(&self, browser_id: &str, data: &str) -> bool {
        self.page.deliver(browser_id, data)
    }

    /// Records a tab navigation start/finish event.
    pub(crate) fn navigated(&self, browser_id: &str, url: &str, loading: bool) {
        self.tabs.navigated(browser_id, url, loading);
    }

    /// Unregisters and cancels every pending and running command.
    pub(crate) fn close(&self) {
        if self.closed.send_replace(true) {
            return;
        }
        self.bump_generation();
        self.tab_queues.borrow_mut().clear();
        self.tabs.close_all();
        self.page.abort_all(&BrowserError {
            code: BrowserErrorCode::NoHost,
            message: "browser automation session closed".to_owned(),
            retryable: false,
        });
        self.perform.borrow_mut().take();
    }

    pub(super) fn input_available(&self) -> bool {
        self.input_available.get()
    }

    pub(super) async fn perform(&self, request: TabRequest) -> Result<String, String> {
        let performer = self.perform.borrow().clone();
        let Some(performer) = performer else {
            return Err("browser automation session closed".to_owned());
        };
        performer(request).await
    }

    pub(super) async fn until_inactive(&self, generation: u64) {
        let mut closed = self.closed.subscribe();
        let mut gen_rx = self.generation.subscribe();
        tokio::select! {
            _ = closed.wait_for(|is_closed| *is_closed) => {}
            _ = gen_rx.wait_for(|current| *current != generation) => {}
        }
    }

    async fn drive(self: Rc<Self>) {
        let tasks = self.tasks.clone();
        tasks.run_until(self.run_link()).await;
    }

    async fn run_link(self: &Rc<Self>) {
        let mut backoff = Backoff::new();
        loop {
            if *self.closed.borrow() {
                break;
            }
            match self.register().await {
                Ok(sub_id) => {
                    backoff = Backoff::new();
                    self.subscription_id.replace(Some(sub_id));
                    let generation = self.bump_generation();
                    self.serve_registered(generation).await;
                    if *self.closed.borrow() {
                        break;
                    }
                    self.on_disconnect();
                }
                Err(error) if error.code == UNKNOWN_HOST => break,
                Err(error) if is_transient(&error) => {
                    tokio::select! {
                        biased;
                        () = self.until_closed() => break,
                        () = backoff.wait() => {}
                    }
                }
                Err(_) => {
                    // Refused on this connection (e.g. feature disabled); wait for a reconnect.
                    if !self.wait_for_reconnect().await {
                        break;
                    }
                    backoff = Backoff::new();
                }
            }
        }
        self.release_registration().await;
    }

    async fn register(&self) -> Result<String, CoreError> {
        let payload = RegisterBrowserHost::new(&self.host_kind, true, SUPPORTED_COMMANDS.to_vec())
            .map_err(|error| permanent(INVALID_INPUT, error.to_string()))?;
        let params = serde_json::to_value(&payload)
            .map_err(|error| permanent(INVALID_INPUT, error.to_string()))?;
        let answer = tokio::select! {
            biased;
            () = self.until_closed() => {
                return Err(permanent("core_closed", "browser automation closed"));
            }
            result = self.link.request(REGISTER, params, REGISTER_TIMEOUT) => result?,
        };
        let response: RegisterResponse = serde_json::from_value(answer)
            .map_err(|error| permanent("core_invalid_response", error.to_string()))?;
        Ok(response.subscription_id)
    }

    async fn serve_registered(self: &Rc<Self>, generation: u64) {
        loop {
            let event = tokio::select! {
                biased;
                () = self.until_closed() => return,
                event = self.link.next() => event,
            };
            match event {
                LinkEvent::Callback {
                    request_id,
                    method,
                    params,
                } if method == EXECUTE => {
                    self.handle_execute(request_id, params, generation);
                }
                LinkEvent::Callback { .. } | LinkEvent::Event { .. } => {}
                LinkEvent::Closed(_) => return,
            }
        }
    }

    async fn wait_for_reconnect(&self) -> bool {
        loop {
            let event = tokio::select! {
                biased;
                () = self.until_closed() => return false,
                event = self.link.next() => event,
            };
            if matches!(event, LinkEvent::Closed(_)) {
                return true;
            }
        }
    }

    async fn release_registration(&self) {
        let Some(sub_id) = self.subscription_id.borrow_mut().take() else {
            return;
        };
        let _ = self
            .link
            .request(
                RELEASE,
                json!({ "subscriptionId": sub_id }),
                RELEASE_TIMEOUT,
            )
            .await;
    }

    fn on_disconnect(&self) {
        self.subscription_id.replace(None);
        self.bump_generation();
        self.tab_queues.borrow_mut().clear();
        self.page.abort_all(&BrowserError {
            code: BrowserErrorCode::NoHost,
            message: "connection to the host was lost".to_owned(),
            retryable: true,
        });
    }

    fn handle_execute(
        self: &Rc<Self>,
        envelope_request_id: String,
        params: JsonValue,
        generation: u64,
    ) {
        let request: ExecuteRequest = match serde_json::from_value(params) {
            Ok(request) => request,
            Err(error) => {
                self.send_response(
                    &envelope_request_id,
                    &ExecuteResponse::failure(
                        BrowserErrorCode::Unknown,
                        &format!("invalid browser execute request: {error}"),
                        false,
                    ),
                );
                return;
            }
        };
        if let Some(ref req_sub) = request.subscription_id
            && self.subscription_id.borrow().as_deref() != Some(req_sub.as_str())
        {
            self.send_response(
                &envelope_request_id,
                &ExecuteResponse::failure(
                    BrowserErrorCode::NoHost,
                    "browser host registration is no longer active",
                    true,
                ),
            );
            return;
        }
        let Some(permit) = self.try_acquire_permit() else {
            self.send_response(
                &envelope_request_id,
                &ExecuteResponse::failure(
                    BrowserErrorCode::Timeout,
                    "too many pending browser commands",
                    true,
                ),
            );
            return;
        };

        if let Some(browser_id) = request
            .command
            .browser_id()
            .map(|id| id.as_str().to_owned())
        {
            if let Err(error) = self
                .tabs
                .check_access(&browser_id, request.workspace_id.as_deref())
            {
                self.send_response(
                    &envelope_request_id,
                    &ExecuteResponse::Failure {
                        error,
                        dialogs: Vec::new(),
                    },
                );
                return;
            }
            self.enqueue_for_tab(
                &browser_id,
                QueuedCommand {
                    envelope_request_id,
                    request,
                    generation,
                    _permit: permit,
                },
            );
        } else {
            let session = self.clone();
            self.tasks.spawn_local(async move {
                let _permit = permit;
                if let Some(response) = execute::run_request(&session, request, generation).await {
                    session.send_response(&envelope_request_id, &response);
                }
            });
        }
    }

    fn enqueue_for_tab(self: &Rc<Self>, browser_id: &str, command: QueuedCommand) {
        let mut queues = self.tab_queues.borrow_mut();
        let command = match queues.get(browser_id) {
            Some(tx) => match tx.send(command) {
                Ok(()) => return,
                Err(closed) => closed.0,
            },
            None => command,
        };
        let (tx, mut rx) = mpsc::unbounded_channel::<QueuedCommand>();
        let _ = tx.send(command);
        queues.insert(browser_id.to_owned(), tx);
        drop(queues);

        let session = self.clone();
        let tab_id = browser_id.to_owned();
        self.tasks.spawn_local(async move {
            while let Some(item) = rx.recv().await {
                if *session.closed.borrow() || *session.generation.borrow() != item.generation {
                    break;
                }
                if let Some(response) =
                    execute::run_request(&session, item.request, item.generation).await
                {
                    session.send_response(&item.envelope_request_id, &response);
                }
            }
            let mut queues = session.tab_queues.borrow_mut();
            if queues
                .get(&tab_id)
                .is_some_and(mpsc::UnboundedSender::is_closed)
            {
                queues.remove(&tab_id);
            }
        });
    }

    fn try_acquire_permit(&self) -> Option<PendingPermit> {
        let count = self.in_flight.get();
        if count >= MAX_PENDING_CALLS {
            return None;
        }
        self.in_flight.set(count + 1);
        Some(PendingPermit {
            in_flight: self.in_flight.clone(),
        })
    }

    fn send_response(&self, request_id: &str, response: &ExecuteResponse) {
        if let Ok(value) = serde_json::to_value(response) {
            let _ = self.link.answer(request_id, EXECUTE_RESPONSE, value);
        }
    }

    fn bump_generation(&self) -> u64 {
        let next = *self.generation.borrow() + 1;
        self.generation.send_replace(next);
        next
    }

    async fn until_closed(&self) {
        let mut closed = self.closed.subscribe();
        let _ = closed.wait_for(|is_closed| *is_closed).await;
    }
}

fn validate_options(options: &AutomationOptions) -> Result<(), CoreError> {
    if options.server_id.trim().is_empty() {
        return Err(permanent(INVALID_INPUT, "serverId must not be empty"));
    }
    if options.host_kind.trim().is_empty() || options.host_kind.len() > MAX_HOST_KIND_BYTES {
        return Err(permanent(
            INVALID_INPUT,
            "hostKind must be 1 to 128 bytes and not blank",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
