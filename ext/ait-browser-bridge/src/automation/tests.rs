//! Tests for host browser automation registration, tab scoping, and command execution.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::time::Duration;

use ait_client_core::CoreError;
use ait_client_core::bridge::{HostLink, LinkEvent, LocalFuture};
use ait_wire::methods::RELEASE;
use ait_wire::types::browser::{BrowserId, EXECUTE, EXECUTE_RESPONSE, REGISTER};
use nsh_core::JsonValue;
use serde_json::json;
use tokio::sync::{Mutex as AsyncMutex, mpsc};

use super::{DisplayRewriter, Performer, Session, UrlResolver, validate_options};
use crate::error::INVALID_INPUT;
use crate::{AutomationOptions, AutomationTab, BridgedUrl, TabOperation, TabRequest};

struct RecordedAnswer {
    request_id: String,
    method: String,
    params: JsonValue,
}

struct FakeMainLink {
    events_tx: mpsc::UnboundedSender<LinkEvent>,
    events_rx: AsyncMutex<mpsc::UnboundedReceiver<LinkEvent>>,
    requests_tx: mpsc::UnboundedSender<(String, JsonValue)>,
    answers_tx: mpsc::UnboundedSender<RecordedAnswer>,
    registrations: Cell<u32>,
}

impl FakeMainLink {
    fn new() -> (
        Rc<Self>,
        mpsc::UnboundedReceiver<(String, JsonValue)>,
        mpsc::UnboundedReceiver<RecordedAnswer>,
    ) {
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        let (requests_tx, requests_rx) = mpsc::unbounded_channel();
        let (answers_tx, answers_rx) = mpsc::unbounded_channel();
        let link = Rc::new(Self {
            events_tx,
            events_rx: AsyncMutex::new(events_rx),
            requests_tx,
            answers_tx,
            registrations: Cell::new(0),
        });
        (link, requests_rx, answers_rx)
    }

    fn push_execute(&self, envelope_id: &str, params: JsonValue) {
        let _ = self.events_tx.send(LinkEvent::Callback {
            request_id: envelope_id.to_owned(),
            method: EXECUTE.to_owned(),
            params,
        });
    }

    fn push_disconnect(&self) {
        let _ = self.events_tx.send(LinkEvent::Closed(CoreError {
            code: "core_connection_lost".to_owned(),
            message: "disconnected".to_owned(),
            retryable: true,
        }));
    }
}

impl HostLink for FakeMainLink {
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        _timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, CoreError>> {
        let _ = self.requests_tx.send((method.to_owned(), params));
        let answer = if method == REGISTER {
            let index = self.registrations.get() + 1;
            self.registrations.set(index);
            Ok(json!({ "subscriptionId": format!("sub-{index}") }))
        } else {
            Ok(json!({}))
        };
        Box::pin(async move { answer })
    }

    fn event(&self, _method: &str, _params: JsonValue) -> Result<(), CoreError> {
        Ok(())
    }

    fn answer(&self, request_id: &str, method: &str, params: JsonValue) -> Result<(), CoreError> {
        let _ = self.answers_tx.send(RecordedAnswer {
            request_id: request_id.to_owned(),
            method: method.to_owned(),
            params,
        });
        Ok(())
    }

    fn next(&self) -> LocalFuture<'_, LinkEvent> {
        Box::pin(async move {
            let mut rx = self.events_rx.lock().await;
            if let Some(event) = rx.recv().await {
                event
            } else {
                std::future::pending().await
            }
        })
    }
}

fn sample_tab(browser_id: &str, workspace_id: Option<&str>, url: &str) -> AutomationTab {
    AutomationTab {
        browser_id: browser_id.to_owned(),
        workspace_id: workspace_id.map(str::to_owned),
        url: url.to_owned(),
        title: "Demo".to_owned(),
        active: true,
        loading: false,
        can_go_back: false,
        can_go_forward: false,
    }
}

fn extract_call_id(script: &str) -> Option<String> {
    for part in script.split('"') {
        if let Some(digits) = part.strip_prefix('c')
            && !digits.is_empty()
            && digits.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Some(part.to_owned());
        }
    }
    None
}

#[test]
fn validates_options_and_declares_supported_native_commands() {
    let valid = AutomationOptions {
        server_id: "srv-1".to_owned(),
        host_kind: "ait-nsh-desktop".to_owned(),
    };
    validate_options(&valid).expect("valid options");

    let empty_server = AutomationOptions {
        server_id: "   ".to_owned(),
        host_kind: "ait-nsh-desktop".to_owned(),
    };
    assert_eq!(
        validate_options(&empty_server)
            .expect_err("blank server rejected")
            .code,
        INVALID_INPUT
    );

    let blank_kind = AutomationOptions {
        server_id: "srv-1".to_owned(),
        host_kind: " ".to_owned(),
    };
    assert_eq!(
        validate_options(&blank_kind)
            .expect_err("blank hostKind rejected")
            .code,
        INVALID_INPUT
    );

    let overlong_kind = AutomationOptions {
        server_id: "srv-1".to_owned(),
        host_kind: "x".repeat(129),
    };
    assert_eq!(
        validate_options(&overlong_kind)
            .expect_err("overlong hostKind rejected")
            .code,
        INVALID_INPUT
    );

    let commands = Session::commands();
    assert_eq!(commands.len(), 20);
    assert!(commands.iter().any(|name| name == "snapshot"));
    assert!(commands.iter().any(|name| name == "evaluate"));
    assert!(!commands.iter().any(|name| name == "screenshot"));
    assert!(!commands.iter().any(|name| name == "upload"));
}

#[expect(
    clippy::too_many_lines,
    reason = "one session from registration to release"
)]
#[tokio::test]
async fn registers_enforces_workspace_scope_and_releases_on_close() {
    let (link, mut requests_rx, mut answers_rx) = FakeMainLink::new();
    let performer: Performer = Rc::new(|_| Box::pin(async { Ok(String::new()) }));
    let resolver: UrlResolver = Rc::new(|url| {
        Box::pin(async move {
            Ok(BridgedUrl {
                src: url.clone(),
                allow_origin: None,
                display: url,
                forwarded: false,
            })
        })
    });
    let display: DisplayRewriter =
        Rc::new(|url| url.replace("http://127.0.0.1:41000", "http://localhost:5173"));

    let (session, driver) = Session::new_for_test(
        "ait-nsh-desktop".to_owned(),
        link.clone(),
        performer,
        resolver,
        display,
        false,
    );

    let tab_alpha = BrowserId::generate().as_str().to_owned();
    let tab_beta = BrowserId::generate().as_str().to_owned();
    let missing_tab = BrowserId::generate().as_str().to_owned();

    tokio::join!(driver, async {
        let (method, reg_params) = requests_rx.recv().await.expect("register request");
        assert_eq!(method, REGISTER);
        assert_eq!(reg_params["hostKind"], "ait-nsh-desktop");
        assert_eq!(reg_params["workspaceScoped"], true);

        session.set_tabs(vec![
            sample_tab(
                &tab_alpha,
                Some("wks-1"),
                "http://127.0.0.1:41000/dashboard",
            ),
            sample_tab(&tab_beta, Some("wks-2"), "https://example.com/other"),
        ]);

        link.push_execute(
            "env-list",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-list",
                "workspaceId": "wks-1",
                "command": { "command": "list_tabs" }
            }),
        );
        let listed = answers_rx.recv().await.expect("list_tabs answer");
        assert_eq!(listed.request_id, "env-list");
        assert_eq!(listed.method, EXECUTE_RESPONSE);
        assert_eq!(listed.params["ok"], true);
        let tabs = listed.params["result"]["tabs"]
            .as_array()
            .expect("tabs array");
        assert_eq!(tabs.len(), 1);
        assert_eq!(tabs[0]["browserId"], tab_alpha);
        assert_eq!(tabs[0]["url"], "http://localhost:5173/dashboard");

        link.push_execute(
            "env-denied",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-denied",
                "workspaceId": "wks-1",
                "command": { "command": "snapshot", "args": { "browserId": tab_beta } }
            }),
        );
        let denied = answers_rx.recv().await.expect("denied answer");
        assert_eq!(denied.params["ok"], false);
        assert_eq!(denied.params["error"]["code"], "browser_denied");

        link.push_execute(
            "env-missing",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-missing",
                "workspaceId": "wks-1",
                "command": { "command": "snapshot", "args": { "browserId": missing_tab } }
            }),
        );
        let missing = answers_rx.recv().await.expect("missing tab answer");
        assert_eq!(missing.params["error"]["code"], "browser_tab_not_found");

        link.push_execute(
            "env-stale-sub",
            json!({
                "subscriptionId": "sub-old",
                "requestId": "req-stale",
                "workspaceId": "wks-1",
                "command": { "command": "list_tabs" }
            }),
        );
        let stale = answers_rx.recv().await.expect("stale sub answer");
        assert_eq!(stale.params["error"]["code"], "browser_no_host");

        link.push_execute(
            "env-unsupported",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-shot",
                "workspaceId": "wks-1",
                "command": { "command": "screenshot", "args": { "browserId": tab_alpha } }
            }),
        );
        let unsupported = answers_rx.recv().await.expect("unsupported answer");
        assert_eq!(unsupported.params["error"]["code"], "browser_unsupported");

        session.close();
        let (released_method, released_params) = requests_rx.recv().await.expect("release request");
        assert_eq!(released_method, RELEASE);
        assert_eq!(released_params["subscriptionId"], "sub-1");
    });
}

#[expect(
    clippy::too_many_lines,
    reason = "one session from registration to release"
)]
#[tokio::test]
async fn authenticates_page_messages_runs_trusted_click_handles_tab_close_and_reconnects() {
    let (link, mut requests_rx, mut answers_rx) = FakeMainLink::new();
    let created_tab_id = BrowserId::generate().as_str().to_owned();
    let created_for_perform = created_tab_id.clone();
    let session_slot: Rc<RefCell<Weak<Session>>> = Rc::new(RefCell::new(Weak::new()));
    let session_in_perform = session_slot.clone();
    let hang_next_run = Rc::new(Cell::new(false));
    let hang_in_perform = hang_next_run.clone();
    let (hung_tx, mut hung_rx) = mpsc::unbounded_channel();
    let recorded_ops: Rc<RefCell<Vec<TabRequest>>> = Rc::new(RefCell::default());
    let ops_in_perform = recorded_ops.clone();

    let performer: Performer = Rc::new(move |request| {
        ops_in_perform.borrow_mut().push(request.clone());
        let weak = session_in_perform.borrow().clone();
        let created_id = created_for_perform.clone();
        let should_hang = hang_in_perform.get();
        let hung_notify = hung_tx.clone();
        Box::pin(async move {
            match request.operation {
                TabOperation::Open {
                    ref url,
                    ref workspace_id,
                } => {
                    if let Some(active) = weak.upgrade() {
                        active.set_tabs(vec![sample_tab(
                            &created_id,
                            workspace_id.as_deref(),
                            url.as_deref().unwrap_or("about:blank"),
                        )]);
                    }
                    Ok(created_id)
                }
                TabOperation::Navigate { ref src, .. } => {
                    if let Some(active) = weak.upgrade() {
                        active.navigated(&request.browser_id, src, false);
                    }
                    Ok(String::new())
                }
                TabOperation::Run { ref script } => {
                    if should_hang {
                        let _ = hung_notify.send(());
                        return Ok(String::new());
                    }
                    if let Some(active) = weak.upgrade()
                        && let Some(call_id) = extract_call_id(script)
                    {
                        let token = active.page.token().to_owned();
                        let value = if script.contains("\"locate\"") {
                            json!({ "x": 42.0, "y": 84.0 })
                        } else if script.contains("\"snapshot\"") {
                            json!({
                                "url": "http://127.0.0.1:45000/home",
                                "title": "Home",
                                "snapshot": "- button \"Save\" [ref=e1]",
                                "truncated": false,
                                "stats": {
                                    "nodeCount": 3,
                                    "refCount": 1,
                                    "textLength": 4
                                }
                            })
                        } else {
                            json!(null)
                        };
                        let payload = json!({
                            "aitAutomation": token,
                            "id": call_id,
                            "ok": true,
                            "value": value,
                            "dialogs": []
                        });
                        assert!(active.page_message(&request.browser_id, &payload.to_string()));
                    }
                    Ok(String::new())
                }
                _ => Ok(String::new()),
            }
        })
    });

    let resolver: UrlResolver = Rc::new(|url| {
        Box::pin(async move {
            let src = url.replace("http://localhost:3000", "http://127.0.0.1:45000");
            Ok(BridgedUrl {
                src,
                allow_origin: Some("http://127.0.0.1:45000".to_owned()),
                display: url,
                forwarded: true,
            })
        })
    });
    let display: DisplayRewriter =
        Rc::new(|url| url.replace("http://127.0.0.1:45000", "http://localhost:3000"));

    let (session, driver) = Session::new_for_test(
        "ait-nsh-desktop".to_owned(),
        link.clone(),
        performer,
        resolver,
        display,
        true,
    );
    *session_slot.borrow_mut() = Rc::downgrade(&session);

    assert!(session.page_script().contains(session.page.token()));
    assert!(!session.page_script().contains("@TOKEN@"));
    assert!(!session.page_message(&created_tab_id, "not-json"));
    assert!(!session.page_message(
        &created_tab_id,
        &json!({ "aitAutomation": "forged-token", "id": "c1", "ok": true }).to_string()
    ));

    tokio::join!(driver, async {
        let (first_method, _) = requests_rx.recv().await.expect("initial register");
        assert_eq!(first_method, REGISTER);

        link.push_execute(
            "env-open",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-open",
                "workspaceId": "wks-live",
                "command": { "command": "new_tab", "args": { "url": "http://localhost:3000/start" } }
            }),
        );
        let opened = answers_rx.recv().await.expect("new_tab answer");
        assert_eq!(opened.params["ok"], true);
        assert_eq!(opened.params["result"]["browserId"], created_tab_id);

        link.push_execute(
            "env-nav",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-nav",
                "workspaceId": "wks-live",
                "command": { "command": "navigate", "args": {
                    "browserId": created_tab_id,
                    "url": "http://localhost:3000/home"
                } }
            }),
        );
        let navigated = answers_rx.recv().await.expect("navigate answer");
        assert_eq!(navigated.params["ok"], true);
        assert_eq!(
            navigated.params["result"]["url"],
            "http://localhost:3000/home"
        );

        link.push_execute(
            "env-snap",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-snap",
                "workspaceId": "wks-live",
                "command": { "command": "snapshot", "args": { "browserId": created_tab_id } }
            }),
        );
        let snap = answers_rx.recv().await.expect("snapshot answer");
        assert_eq!(snap.params["ok"], true);
        assert_eq!(snap.params["result"]["url"], "http://localhost:3000/home");

        link.push_execute(
            "env-click",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-click",
                "workspaceId": "wks-live",
                "command": { "command": "click", "args": { "browserId": created_tab_id, "ref": "@e1" } }
            }),
        );
        let clicked = answers_rx.recv().await.expect("click answer");
        assert_eq!(clicked.params["ok"], true);
        assert_eq!(clicked.params["result"]["x"], 42.0);
        assert!(
            recorded_ops
                .borrow()
                .iter()
                .any(|req| matches!(req.operation, TabOperation::Click { x, y } if (x - 42.0).abs() < f64::EPSILON && (y - 84.0).abs() < f64::EPSILON))
        );

        hang_next_run.set(true);
        link.push_execute(
            "env-closing",
            json!({
                "subscriptionId": "sub-1",
                "requestId": "req-closing",
                "workspaceId": "wks-live",
                "command": { "command": "snapshot", "args": { "browserId": created_tab_id } }
            }),
        );
        hung_rx.recv().await.expect("command entered page_call");
        session.set_tabs(Vec::new());
        let closed = answers_rx.recv().await.expect("tab closed answer");
        assert_eq!(closed.params["ok"], false);
        assert_eq!(closed.params["error"]["code"], "browser_tab_closed");

        link.push_disconnect();
        let (re_reg_method, _) = requests_rx
            .recv()
            .await
            .expect("re-register after disconnect");
        assert_eq!(re_reg_method, REGISTER);

        session.close();
        let (released_method, released_params) = requests_rx.recv().await.expect("release sub-2");
        assert_eq!(released_method, RELEASE);
        assert_eq!(released_params["subscriptionId"], "sub-2");
    });
}
