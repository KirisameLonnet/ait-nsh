//! Injected page script management and token-authenticated message correlation.
//!
//! Each automation session generates a fresh random token and substitutes it into `page.js`.
//! Messages arriving through `WebView.onMessage` are accepted only when both the token and the
//! originating `browser_id` match a pending call, preventing untrusted page content from spoofing
//! results or interfering across tabs.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use ait_wire::id::new_id;
use ait_wire::types::browser::ElementRef;
use ait_wire::types::browser::result::{BrowserError, BrowserErrorCode, DialogEvent};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::oneshot;

/// Source of the script injected before content loads in every automated tab.
const PAGE_SOURCE: &str = include_str!("page.js");
/// Placeholder replaced with each session's random authentication token.
const TOKEN_PLACEHOLDER: &str = "@TOKEN@";

/// A parsed response from the injected page script.
#[derive(Debug)]
pub(super) struct PageReply {
    /// Whether the page command succeeded.
    pub(super) outcome: Result<Value, BrowserError>,
    /// Any `alert` / `confirm` / `prompt` dialogs handled while the command ran.
    pub(super) dialogs: Vec<DialogEvent>,
}

/// Prepared invocation ready to be injected into a tab.
pub(super) struct PreparedCall {
    pub(super) script: String,
    pub(super) rx: oneshot::Receiver<PageReply>,
    pub(super) guard: PendingGuard,
}

/// Prepared CSP-fallback inline `evaluate` invocation and its syntax-error detector.
pub(super) struct PreparedInlineEval {
    pub(super) run_script: String,
    pub(super) expect_started_script: String,
    pub(super) rx: oneshot::Receiver<PageReply>,
    pub(super) guard: PendingGuard,
}

/// Removes an unfinished call from [`PageBridge::pending`] if its future is cancelled.
pub(super) struct PendingGuard {
    bridge: Rc<PageBridge>,
    call_id: String,
}

struct PendingCall {
    browser_id: String,
    reply: oneshot::Sender<PageReply>,
}

/// Tracks the session's secret page token and all outstanding script calls.
pub(super) struct PageBridge {
    token: String,
    next_id: Cell<u64>,
    pending: RefCell<HashMap<String, PendingCall>>,
}

#[derive(Deserialize)]
struct RawPageMessage {
    #[serde(rename = "aitAutomation")]
    token: String,
    id: String,
    ok: bool,
    #[serde(default)]
    value: Value,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    retryable: bool,
    #[serde(default)]
    dialogs: Vec<DialogEvent>,
}

impl PageBridge {
    /// Creates a bridge with a fresh random token.
    pub(super) fn new() -> Rc<Self> {
        Rc::new(Self {
            token: new_id(),
            next_id: Cell::new(0),
            pending: RefCell::default(),
        })
    }

    /// Returns the script each tab must inject before content loads.
    pub(super) fn script(&self) -> String {
        PAGE_SOURCE.replace(TOKEN_PLACEHOLDER, &self.token)
    }

    /// Prepares a call to one of `page.js`'s named commands.
    pub(super) fn prepare_call(
        self: &Rc<Self>,
        browser_id: &str,
        command: &str,
        args: &impl Serialize,
    ) -> Result<PreparedCall, BrowserError> {
        let (call_id, rx) = self.register_pending(browser_id);
        let token = js_literal(&self.token)?;
        let id = js_literal(&call_id)?;
        let name = js_literal(command)?;
        let args = js_literal(args)?;
        let script = format!(
            "(() => {{ const a = window.__aitBrowserAutomation__; \
             if (a) a.run({token}, {id}, {name}, {args}); \
             else window.nsh?.postMessage(JSON.stringify({{ \
               aitAutomation: {token}, id: {id}, ok: false, \
               code: \"browser_unknown_error\", \
               message: \"Browser automation script is not loaded in this tab.\", \
               retryable: true, dialogs: [] }})); }})();"
        );
        Ok(PreparedCall {
            script,
            rx,
            guard: PendingGuard {
                bridge: self.clone(),
                call_id,
            },
        })
    }

    /// Prepares an inline `evaluate` fallback when the page's CSP forbids `eval`.
    pub(super) fn prepare_inline_eval(
        self: &Rc<Self>,
        browser_id: &str,
        element: Option<&ElementRef>,
        source: &str,
    ) -> Result<PreparedInlineEval, BrowserError> {
        let (call_id, rx) = self.register_pending(browser_id);
        let token = js_literal(&self.token)?;
        let id = js_literal(&call_id)?;
        let args = js_literal(&json!({ "ref": element }))?;
        let run_script = format!(
            "window.__aitBrowserAutomation__?.run({token}, {id}, \"evaluate\", {args}, () => (\n\
             {source}\n\
             ));"
        );
        let expect_started_script =
            format!("window.__aitBrowserAutomation__?.expectStarted({token}, {id});");
        Ok(PreparedInlineEval {
            run_script,
            expect_started_script,
            rx,
            guard: PendingGuard {
                bridge: self.clone(),
                call_id,
            },
        })
    }

    /// Handles a raw `WebView.onMessage` payload; returns `true` when it carried this session's
    /// automation token.
    pub(super) fn deliver(&self, browser_id: &str, data: &str) -> bool {
        let Ok(raw) = serde_json::from_str::<RawPageMessage>(data) else {
            return false;
        };
        if raw.token != self.token {
            return false;
        }
        let matching = self
            .pending
            .borrow()
            .get(&raw.id)
            .is_some_and(|pending| pending.browser_id == browser_id);
        if !matching {
            return true;
        }
        let Some(pending) = self.pending.borrow_mut().remove(&raw.id) else {
            return true;
        };
        let reply = parse_reply(raw);
        let _ = pending.reply.send(reply);
        true
    }

    /// Fails every pending call for `browser_id` and delivers `error` to its waiter.
    pub(super) fn abort_tab(&self, browser_id: &str, error: &BrowserError) {
        let keys: Vec<String> = self
            .pending
            .borrow()
            .iter()
            .filter(|(_, pending)| pending.browser_id == browser_id)
            .map(|(id, _)| id.clone())
            .collect();
        let mut pending = self.pending.borrow_mut();
        for key in keys {
            if let Some(call) = pending.remove(&key) {
                let _ = call.reply.send(PageReply {
                    outcome: Err(error.clone()),
                    dialogs: Vec::new(),
                });
            }
        }
    }

    /// Fails every pending call across all tabs.
    pub(super) fn abort_all(&self, error: &BrowserError) {
        let calls: Vec<PendingCall> = self.pending.borrow_mut().drain().map(|(_, v)| v).collect();
        for call in calls {
            let _ = call.reply.send(PageReply {
                outcome: Err(error.clone()),
                dialogs: Vec::new(),
            });
        }
    }

    fn register_pending(&self, browser_id: &str) -> (String, oneshot::Receiver<PageReply>) {
        let seq = self.next_id.get() + 1;
        self.next_id.set(seq);
        let call_id = format!("c{seq}");
        let (tx, rx) = oneshot::channel();
        self.pending.borrow_mut().insert(
            call_id.clone(),
            PendingCall {
                browser_id: browser_id.to_owned(),
                reply: tx,
            },
        );
        (call_id, rx)
    }

    #[cfg(test)]
    pub(super) fn token(&self) -> &str {
        &self.token
    }
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        self.bridge.pending.borrow_mut().remove(&self.call_id);
    }
}

fn parse_reply(raw: RawPageMessage) -> PageReply {
    let outcome = if raw.ok {
        Ok(raw.value)
    } else {
        let code = raw
            .code
            .and_then(|c| serde_json::from_value::<BrowserErrorCode>(Value::String(c)).ok())
            .unwrap_or(BrowserErrorCode::Unknown);
        let message = raw
            .message
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| "browser page command failed".to_owned());
        Err(BrowserError {
            code,
            message,
            retryable: raw.retryable,
        })
    };
    PageReply {
        outcome,
        dialogs: raw.dialogs,
    }
}

fn js_literal(value: &(impl Serialize + ?Sized)) -> Result<String, BrowserError> {
    serde_json::to_string(value)
        .map(|text| {
            text.replace('\u{2028}', "\\u2028")
                .replace('\u{2029}', "\\u2029")
        })
        .map_err(|error| BrowserError {
            code: BrowserErrorCode::Unknown,
            message: format!("failed to encode script argument: {error}"),
            retryable: false,
        })
}
