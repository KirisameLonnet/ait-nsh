//! Execution of individual `browser.automation.execute.request` commands.

use std::rc::Rc;
use std::time::Duration;

use ait_wire::types::browser::command::{
    BrowserCommand, ClickArgs, DragArgs, EvaluateArgs, HoverArgs, KeypressArgs, LogsArgs,
    MouseButton, NavigateArgs, NewTabArgs, ResizeArgs, ScrollArgs, TypeArgs, ValueArgs, WaitArgs,
    WaitCondition,
};
use ait_wire::types::browser::result::{
    BrowserError, BrowserErrorCode, BrowserResult, ConsoleEntry, DialogEvent, ExecuteResponse,
    NetworkEntry, Position, SnapshotFormat, SnapshotStats, WaitMatch,
};
use ait_wire::types::browser::{BrowserId, ExecuteRequest};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep, timeout};

use super::Session;
use super::page::PageReply;
use super::tabs::TabWatch;
use crate::{TabOperation, TabRequest};

/// Hard ceiling for any single automation command (blueprint section 7.3).
const COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
/// Bound for waiting on `onNavigationStateChange(loading: false)` after navigation starts.
const NAVIGATE_TIMEOUT: Duration = Duration::from_secs(30);
/// Bound for waiting on `settle` after trusted input (navigation may unload the page).
const SETTLE_TIMEOUT: Duration = Duration::from_millis(500);
/// Default wait duration when `timeoutMs` is omitted.
const DEFAULT_WAIT_MS: u32 = 10_000;
/// Polling cadence for `wait { text }` and `wait { url }` fallback checks.
const WAIT_POLL_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PagePoint {
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FocusResult {
    x: f64,
    y: f64,
    editable: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DragResult {
    source: PagePoint,
    target: PagePoint,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotPayload {
    url: String,
    title: String,
    snapshot: String,
    truncated: bool,
    stats: SnapshotStats,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LogsPayload {
    console: Vec<ConsoleEntry>,
    network: Vec<NetworkEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EvaluatePayload {
    #[serde(default)]
    needs_inline: bool,
    #[serde(default)]
    result_json: String,
    #[serde(default)]
    truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LookPayload {
    url: String,
    found: bool,
}

/// Runs one validated [`ExecuteRequest`] under timeout, tab-close, and disconnect guards.
pub(super) async fn run_request(
    session: &Rc<Session>,
    request: ExecuteRequest,
    generation: u64,
) -> Option<ExecuteResponse> {
    let tab_watch = request
        .command
        .browser_id()
        .and_then(|id| session.tabs.watch(id.as_str()));
    let is_close_tab = matches!(request.command, BrowserCommand::CloseTab(_));

    let response = tokio::select! {
        biased;
        () = session.until_inactive(generation) => return None,
        () = wait_tab_closed(tab_watch, !is_close_tab) => ExecuteResponse::failure(
            BrowserErrorCode::TabClosed,
            "browser tab was closed while the command was running",
            false,
        ),
        result = timeout(COMMAND_TIMEOUT, dispatch(session, request)) => match result {
            Ok(response) => response,
            Err(_) => ExecuteResponse::failure(
                BrowserErrorCode::Timeout,
                "browser command timed out after 120s",
                true,
            ),
        },
    };
    Some(response)
}

async fn wait_tab_closed(watch: Option<TabWatch>, active: bool) {
    if !active {
        std::future::pending::<()>().await;
        return;
    }
    let Some(mut watch) = watch else {
        std::future::pending::<()>().await;
        return;
    };
    let _ = watch.closed.wait_for(|closed| *closed).await;
}

async fn dispatch(session: &Rc<Session>, request: ExecuteRequest) -> ExecuteResponse {
    let workspace = request.workspace_id.as_deref();
    if let Some(browser_id) = request.command.browser_id()
        && let Err(error) = session.tabs.check_access(browser_id.as_str(), workspace)
    {
        return ExecuteResponse::Failure {
            error,
            dialogs: Vec::new(),
        };
    }

    match request.command {
        BrowserCommand::ListTabs(_) => {
            let tabs = session.tabs.list(workspace, &|url| (session.display)(url));
            ExecuteResponse::Success {
                result: BrowserResult::ListTabs { tabs },
                dialogs: Vec::new(),
            }
        }
        BrowserCommand::NewTab(args) => run_new_tab(session, args, request.workspace_id).await,
        BrowserCommand::CloseTab(args) => run_close_tab(session, args.browser_id).await,
        BrowserCommand::Navigate(args) => run_navigate(session, args).await,
        BrowserCommand::Back(args) => {
            run_history_nav(session, args.browser_id, TabOperation::Back, |id| {
                BrowserResult::Back { browser_id: id }
            })
            .await
        }
        BrowserCommand::Forward(args) => {
            run_history_nav(session, args.browser_id, TabOperation::Forward, |id| {
                BrowserResult::Forward { browser_id: id }
            })
            .await
        }
        BrowserCommand::Reload(args) => {
            run_history_nav(session, args.browser_id, TabOperation::Reload, |id| {
                BrowserResult::Reload { browser_id: id }
            })
            .await
        }
        BrowserCommand::Resize(args) => run_resize(session, args).await,
        BrowserCommand::Snapshot(args) => run_snapshot(session, args.browser_id).await,
        BrowserCommand::Click(args) => run_click(session, args).await,
        BrowserCommand::Fill(args) => run_fill(session, args).await,
        BrowserCommand::Select(args) => run_select(session, args).await,
        BrowserCommand::Hover(args) => run_hover(session, args).await,
        BrowserCommand::Drag(args) => run_drag(session, args).await,
        BrowserCommand::Scroll(args) => run_scroll(session, args).await,
        BrowserCommand::Type(args) => run_type(session, args).await,
        BrowserCommand::Keypress(args) => run_keypress(session, args).await,
        BrowserCommand::Logs(args) => run_logs(session, args).await,
        BrowserCommand::Evaluate(args) => run_evaluate(session, args).await,
        BrowserCommand::Wait(args) => run_wait(session, args).await,
        BrowserCommand::Screenshot(_) => ExecuteResponse::failure(
            BrowserErrorCode::Unsupported,
            "this browser does not support screenshots",
            false,
        ),
        BrowserCommand::Upload(_) => ExecuteResponse::failure(
            BrowserErrorCode::Unsupported,
            "this browser does not support file uploads",
            false,
        ),
    }
}

async fn run_new_tab(
    session: &Rc<Session>,
    args: NewTabArgs,
    workspace_id: Option<String>,
) -> ExecuteResponse {
    let requested_url = args.url.as_ref().map(|u| u.as_str().to_owned());
    let id = match perform(
        session,
        "",
        TabOperation::Open {
            url: requested_url.clone(),
            workspace_id: workspace_id.clone(),
        },
    )
    .await
    {
        Ok(id) => id,
        Err(error) => return fail(error),
    };
    let Ok(browser_id) = BrowserId::try_from(id) else {
        return ExecuteResponse::failure(
            BrowserErrorCode::Unknown,
            "browser returned an invalid tab identifier",
            false,
        );
    };
    let tab = session.tabs.get(browser_id.as_str());
    let resolved_ws = tab
        .as_ref()
        .and_then(|t| t.workspace_id.clone())
        .or(workspace_id)
        .unwrap_or_default();
    let url = tab
        .as_ref()
        .filter(|t| !t.url.is_empty())
        .map(|t| (session.display)(&t.url))
        .or(requested_url)
        .unwrap_or_else(|| "about:blank".to_owned());
    ExecuteResponse::Success {
        result: BrowserResult::NewTab {
            browser_id,
            workspace_id: resolved_ws,
            url,
        },
        dialogs: Vec::new(),
    }
}

async fn run_close_tab(session: &Rc<Session>, browser_id: BrowserId) -> ExecuteResponse {
    match perform(session, browser_id.as_str(), TabOperation::Close).await {
        Ok(_) => ExecuteResponse::Success {
            result: BrowserResult::CloseTab { browser_id },
            dialogs: Vec::new(),
        },
        Err(error) => fail(error),
    }
}

async fn run_navigate(session: &Rc<Session>, args: NavigateArgs) -> ExecuteResponse {
    let bridged = match (session.resolver)(args.url.as_str().to_owned()).await {
        Ok(bridged) => bridged,
        Err(error) => {
            return ExecuteResponse::failure(
                BrowserErrorCode::Unknown,
                &error.message,
                error.retryable,
            );
        }
    };
    if let Err(error) = perform(
        session,
        args.browser_id.as_str(),
        TabOperation::Navigate {
            src: bridged.src,
            allow_origin: bridged.allow_origin,
        },
    )
    .await
    {
        return fail(error);
    }
    wait_if_loading(session, args.browser_id.as_str()).await;
    let url = session
        .tabs
        .current_nav(args.browser_id.as_str())
        .filter(|(url, _)| !url.is_empty())
        .map_or(bridged.display, |(url, _)| (session.display)(&url));
    ExecuteResponse::Success {
        result: BrowserResult::Navigate {
            browser_id: args.browser_id,
            url,
        },
        dialogs: Vec::new(),
    }
}

async fn run_history_nav(
    session: &Rc<Session>,
    browser_id: BrowserId,
    operation: TabOperation,
    build: impl FnOnce(BrowserId) -> BrowserResult,
) -> ExecuteResponse {
    if let Err(error) = perform(session, browser_id.as_str(), operation).await {
        return fail(error);
    }
    wait_if_loading(session, browser_id.as_str()).await;
    ExecuteResponse::Success {
        result: build(browser_id),
        dialogs: Vec::new(),
    }
}

async fn run_resize(session: &Rc<Session>, args: ResizeArgs) -> ExecuteResponse {
    if let Err(error) = perform(
        session,
        args.browser_id.as_str(),
        TabOperation::Resize {
            width: args.width.get(),
            height: args.height.get(),
        },
    )
    .await
    {
        return fail(error);
    }
    ExecuteResponse::Success {
        result: BrowserResult::Resize {
            browser_id: args.browser_id,
            width: args.width,
            height: args.height,
        },
        dialogs: Vec::new(),
    }
}

async fn run_snapshot(session: &Rc<Session>, browser_id: BrowserId) -> ExecuteResponse {
    let reply = match page_call(session, browser_id.as_str(), "snapshot", &Value::Null).await {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (payload, dialogs) = match decode_reply::<SnapshotPayload>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    let workspace_id = session
        .tabs
        .get(browser_id.as_str())
        .and_then(|tab| tab.workspace_id);
    ExecuteResponse::Success {
        result: BrowserResult::Snapshot {
            browser_id,
            workspace_id,
            url: (session.display)(&payload.url),
            title: payload.title,
            format: SnapshotFormat::AriaYaml,
            snapshot: payload.snapshot,
            truncated: payload.truncated,
            stats: payload.stats,
        },
        dialogs,
    }
}

async fn run_click(session: &Rc<Session>, args: ClickArgs) -> ExecuteResponse {
    let can_trust = session.input_available()
        && args.button == MouseButton::Left
        && !args.double_click
        && args.modifiers.is_empty();
    if can_trust {
        return run_trusted_click(session, args).await;
    }
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "click",
        &json!({
            "ref": args.element,
            "button": args.button,
            "doubleClick": args.double_click,
            "modifiers": args.modifiers,
        }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (point, dialogs) = match decode_reply::<PagePoint>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    show_click_cursor(session, args.browser_id.as_str(), &point).await;
    ExecuteResponse::Success {
        result: BrowserResult::Click {
            browser_id: args.browser_id,
            element: args.element,
            position: Position {
                x: Some(point.x),
                y: Some(point.y),
            },
        },
        dialogs,
    }
}

async fn run_trusted_click(session: &Rc<Session>, args: ClickArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "locate",
        &json!({ "ref": args.element, "editable": false }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (point, mut dialogs) = match decode_reply::<PagePoint>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    cursor_hint(session, args.browser_id.as_str(), point.x, point.y, true).await;
    let clicked = perform(
        session,
        args.browser_id.as_str(),
        TabOperation::Click {
            x: point.x,
            y: point.y,
        },
    )
    .await;
    cursor_hint(session, args.browser_id.as_str(), point.x, point.y, false).await;
    if let Err(error) = clicked {
        return ExecuteResponse::Failure { error, dialogs };
    }
    dialogs.extend(settle(session, args.browser_id.as_str()).await);
    ExecuteResponse::Success {
        result: BrowserResult::Click {
            browser_id: args.browser_id,
            element: args.element,
            position: Position {
                x: Some(point.x),
                y: Some(point.y),
            },
        },
        dialogs,
    }
}

async fn run_fill(session: &Rc<Session>, args: ValueArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "fill",
        &json!({ "ref": args.element, "value": args.value }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (_, dialogs) = match decode_reply::<Value>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    ExecuteResponse::Success {
        result: BrowserResult::Fill {
            browser_id: args.browser_id,
            element: args.element,
        },
        dialogs,
    }
}

async fn run_select(session: &Rc<Session>, args: ValueArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "select",
        &json!({ "ref": args.element, "value": args.value }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (_, dialogs) = match decode_reply::<Value>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    ExecuteResponse::Success {
        result: BrowserResult::Select {
            browser_id: args.browser_id,
            element: args.element,
            value: args.value,
        },
        dialogs,
    }
}

async fn run_hover(session: &Rc<Session>, args: HoverArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "hover",
        &json!({ "ref": args.element }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (point, dialogs) = match decode_reply::<PagePoint>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    cursor_hint(session, args.browser_id.as_str(), point.x, point.y, false).await;
    ExecuteResponse::Success {
        result: BrowserResult::Hover {
            browser_id: args.browser_id,
            element: args.element,
            position: Position {
                x: Some(point.x),
                y: Some(point.y),
            },
        },
        dialogs,
    }
}

async fn run_drag(session: &Rc<Session>, args: DragArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "drag",
        &json!({ "sourceRef": args.source_ref, "targetRef": args.target_ref }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (drag, dialogs) = match decode_reply::<DragResult>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    cursor_hint(
        session,
        args.browser_id.as_str(),
        drag.source.x,
        drag.source.y,
        true,
    )
    .await;
    cursor_hint(
        session,
        args.browser_id.as_str(),
        drag.target.x,
        drag.target.y,
        false,
    )
    .await;
    ExecuteResponse::Success {
        result: BrowserResult::Drag {
            browser_id: args.browser_id,
            source_ref: args.source_ref,
            target_ref: args.target_ref,
            source_x: Some(drag.source.x),
            source_y: Some(drag.source.y),
            target_x: Some(drag.target.x),
            target_y: Some(drag.target.y),
        },
        dialogs,
    }
}

async fn run_scroll(session: &Rc<Session>, args: ScrollArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "scroll",
        &json!({ "ref": args.element, "deltaX": args.delta_x, "deltaY": args.delta_y }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (point, dialogs) = match decode_reply::<PagePoint>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    cursor_hint(session, args.browser_id.as_str(), point.x, point.y, false).await;
    ExecuteResponse::Success {
        result: BrowserResult::Scroll {
            browser_id: args.browser_id,
            element: args.element,
            delta_x: args.delta_x,
            delta_y: args.delta_y,
            position: Position {
                x: Some(point.x),
                y: Some(point.y),
            },
        },
        dialogs,
    }
}

async fn run_type(session: &Rc<Session>, args: TypeArgs) -> ExecuteResponse {
    if session.input_available() {
        return run_trusted_type(session, args).await;
    }
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "type",
        &json!({ "ref": args.element, "text": args.text }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (point, dialogs) = match decode_reply::<Option<PagePoint>>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    ExecuteResponse::Success {
        result: BrowserResult::Type {
            browser_id: args.browser_id,
            element: args.element,
            position: point_to_position(point),
        },
        dialogs,
    }
}

async fn run_trusted_type(session: &Rc<Session>, args: TypeArgs) -> ExecuteResponse {
    let mut dialogs = Vec::new();
    let mut position = Position::default();
    if let Some(ref element) = args.element {
        let reply = match page_call(
            session,
            args.browser_id.as_str(),
            "locate",
            &json!({ "ref": element, "editable": true }),
        )
        .await
        {
            Ok(reply) => reply,
            Err(error) => return fail(error),
        };
        let (point, locate_dialogs) = match decode_reply::<PagePoint>(reply) {
            Ok(parts) => parts,
            Err(response) => return *response,
        };
        dialogs.extend(locate_dialogs);
        position = Position {
            x: Some(point.x),
            y: Some(point.y),
        };
        cursor_hint(session, args.browser_id.as_str(), point.x, point.y, true).await;
        let clicked = perform(
            session,
            args.browser_id.as_str(),
            TabOperation::Click {
                x: point.x,
                y: point.y,
            },
        )
        .await;
        cursor_hint(session, args.browser_id.as_str(), point.x, point.y, false).await;
        if let Err(error) = clicked {
            return ExecuteResponse::Failure { error, dialogs };
        }
        dialogs.extend(settle(session, args.browser_id.as_str()).await);
    }
    if let Err(error) = perform(
        session,
        args.browser_id.as_str(),
        TabOperation::Text { text: args.text },
    )
    .await
    {
        return ExecuteResponse::Failure { error, dialogs };
    }
    dialogs.extend(settle(session, args.browser_id.as_str()).await);
    ExecuteResponse::Success {
        result: BrowserResult::Type {
            browser_id: args.browser_id,
            element: args.element,
            position,
        },
        dialogs,
    }
}

async fn run_keypress(session: &Rc<Session>, args: KeypressArgs) -> ExecuteResponse {
    if session.input_available() {
        return run_trusted_keypress(session, args).await;
    }
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "keypress",
        &json!({ "ref": args.element, "key": args.key }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (point, dialogs) = match decode_reply::<Option<PagePoint>>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    ExecuteResponse::Success {
        result: BrowserResult::Keypress {
            browser_id: args.browser_id,
            key: args.key,
            element: args.element,
            position: point_to_position(point),
        },
        dialogs,
    }
}

async fn run_trusted_keypress(session: &Rc<Session>, args: KeypressArgs) -> ExecuteResponse {
    let mut dialogs = Vec::new();
    let mut position = Position::default();
    if let Some(ref element) = args.element {
        let reply = match page_call(
            session,
            args.browser_id.as_str(),
            "focus",
            &json!({ "ref": element }),
        )
        .await
        {
            Ok(reply) => reply,
            Err(error) => return fail(error),
        };
        let (focus, focus_dialogs) = match decode_reply::<FocusResult>(reply) {
            Ok(parts) => parts,
            Err(response) => return *response,
        };
        dialogs.extend(focus_dialogs);
        position = Position {
            x: Some(focus.x),
            y: Some(focus.y),
        };
        if focus.editable {
            cursor_hint(session, args.browser_id.as_str(), focus.x, focus.y, true).await;
            let clicked = perform(
                session,
                args.browser_id.as_str(),
                TabOperation::Click {
                    x: focus.x,
                    y: focus.y,
                },
            )
            .await;
            cursor_hint(session, args.browser_id.as_str(), focus.x, focus.y, false).await;
            if let Err(error) = clicked {
                return ExecuteResponse::Failure { error, dialogs };
            }
            dialogs.extend(settle(session, args.browser_id.as_str()).await);
        }
    }
    if let Err(error) = perform(
        session,
        args.browser_id.as_str(),
        TabOperation::Key {
            key: args.key.clone(),
        },
    )
    .await
    {
        return ExecuteResponse::Failure { error, dialogs };
    }
    dialogs.extend(settle(session, args.browser_id.as_str()).await);
    ExecuteResponse::Success {
        result: BrowserResult::Keypress {
            browser_id: args.browser_id,
            key: args.key,
            element: args.element,
            position,
        },
        dialogs,
    }
}

async fn run_logs(session: &Rc<Session>, args: LogsArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "logs",
        &json!({ "maxEntries": args.max_entries }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (mut payload, dialogs) = match decode_reply::<LogsPayload>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    for entry in &mut payload.network {
        entry.url = (session.display)(&entry.url);
    }
    ExecuteResponse::Success {
        result: BrowserResult::Logs {
            browser_id: args.browser_id,
            console: payload.console,
            network: payload.network,
        },
        dialogs,
    }
}

async fn run_evaluate(session: &Rc<Session>, args: EvaluateArgs) -> ExecuteResponse {
    let reply = match page_call(
        session,
        args.browser_id.as_str(),
        "evaluate",
        &json!({ "ref": args.element, "source": args.function }),
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => return fail(error),
    };
    let (payload, mut dialogs) = match decode_reply::<EvaluatePayload>(reply) {
        Ok(parts) => parts,
        Err(response) => return *response,
    };
    let payload = if payload.needs_inline {
        let inline_reply = match page_inline_eval(
            session,
            args.browser_id.as_str(),
            args.element.as_ref(),
            &args.function,
        )
        .await
        {
            Ok(reply) => reply,
            Err(error) => return ExecuteResponse::Failure { error, dialogs },
        };
        let (inline_payload, inline_dialogs) = match decode_reply::<EvaluatePayload>(inline_reply) {
            Ok(parts) => parts,
            Err(response) => return *response,
        };
        dialogs.extend(inline_dialogs);
        inline_payload
    } else {
        payload
    };
    ExecuteResponse::Success {
        result: BrowserResult::Evaluate {
            browser_id: args.browser_id,
            result_json: payload.result_json,
            truncated: payload.truncated,
        },
        dialogs,
    }
}

async fn run_wait(session: &Rc<Session>, args: WaitArgs) -> ExecuteResponse {
    let limit = Duration::from_millis(u64::from(args.timeout_ms.unwrap_or(DEFAULT_WAIT_MS)));
    let deadline = Instant::now() + limit;
    match args.condition {
        WaitCondition::Url(needle) => {
            wait_for_url(session, args.browser_id, &needle, deadline).await
        }
        WaitCondition::Text(needle) => {
            wait_for_text(session, args.browser_id, &needle, deadline).await
        }
    }
}

async fn wait_for_url(
    session: &Rc<Session>,
    browser_id: BrowserId,
    needle: &str,
    deadline: Instant,
) -> ExecuteResponse {
    let mut watch = session.tabs.watch(browser_id.as_str());
    loop {
        if let Some((url, _)) = session.tabs.current_nav(browser_id.as_str())
            && (session.display)(&url).contains(needle)
        {
            return ExecuteResponse::Success {
                result: BrowserResult::Wait {
                    browser_id,
                    matched: WaitMatch::Url,
                },
                dialogs: Vec::new(),
            };
        }
        let now = Instant::now();
        if now >= deadline {
            return ExecuteResponse::failure(
                BrowserErrorCode::Timeout,
                &format!("timed out waiting for URL containing {needle}"),
                true,
            );
        }
        let pause = (deadline - now).min(WAIT_POLL_INTERVAL);
        tokio::select! {
            biased;
            () = async {
                if let Some(ref mut w) = watch {
                    let _ = w.nav.changed().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {}
            () = sleep(pause) => {
                if let Ok(reply) = page_call(
                    session,
                    browser_id.as_str(),
                    "look",
                    &json!({ "text": "" }),
                )
                .await
                    && let Ok((look, _)) = decode_reply::<LookPayload>(reply)
                    && (session.display)(&look.url).contains(needle)
                {
                    return ExecuteResponse::Success {
                        result: BrowserResult::Wait {
                            browser_id,
                            matched: WaitMatch::Url,
                        },
                        dialogs: Vec::new(),
                    };
                }
            }
        }
    }
}

async fn wait_for_text(
    session: &Rc<Session>,
    browser_id: BrowserId,
    needle: &str,
    deadline: Instant,
) -> ExecuteResponse {
    loop {
        if let Ok(reply) = page_call(
            session,
            browser_id.as_str(),
            "look",
            &json!({ "text": needle }),
        )
        .await
            && let Ok((look, dialogs)) = decode_reply::<LookPayload>(reply)
            && look.found
        {
            return ExecuteResponse::Success {
                result: BrowserResult::Wait {
                    browser_id,
                    matched: WaitMatch::Text,
                },
                dialogs,
            };
        }
        let now = Instant::now();
        if now >= deadline {
            return ExecuteResponse::failure(
                BrowserErrorCode::Timeout,
                &format!("timed out waiting for text {needle}"),
                true,
            );
        }
        sleep((deadline - now).min(WAIT_POLL_INTERVAL)).await;
    }
}

async fn wait_if_loading(session: &Rc<Session>, browser_id: &str) {
    let Some((_, true)) = session.tabs.current_nav(browser_id) else {
        return;
    };
    let Some(mut watch) = session.tabs.watch(browser_id) else {
        return;
    };
    let _ = timeout(NAVIGATE_TIMEOUT, async {
        loop {
            if !session
                .tabs
                .current_nav(browser_id)
                .is_some_and(|(_, loading)| loading)
            {
                return;
            }
            if watch.nav.changed().await.is_err() {
                return;
            }
        }
    })
    .await;
}

async fn page_call(
    session: &Rc<Session>,
    browser_id: &str,
    command: &str,
    args: &impl Serialize,
) -> Result<PageReply, BrowserError> {
    let prepared = session.page.prepare_call(browser_id, command, args)?;
    let _guard = prepared.guard;
    perform(
        session,
        browser_id,
        TabOperation::Run {
            script: prepared.script,
        },
    )
    .await?;
    prepared.rx.await.map_err(|_| BrowserError {
        code: BrowserErrorCode::Unknown,
        message: "page command channel closed before answering".to_owned(),
        retryable: true,
    })
}

async fn page_inline_eval(
    session: &Rc<Session>,
    browser_id: &str,
    element: Option<&ait_wire::types::browser::ElementRef>,
    source: &str,
) -> Result<PageReply, BrowserError> {
    let prepared = session
        .page
        .prepare_inline_eval(browser_id, element, source)?;
    let _guard = prepared.guard;
    perform(
        session,
        browser_id,
        TabOperation::Run {
            script: prepared.run_script,
        },
    )
    .await?;
    perform(
        session,
        browser_id,
        TabOperation::Run {
            script: prepared.expect_started_script,
        },
    )
    .await?;
    prepared.rx.await.map_err(|_| BrowserError {
        code: BrowserErrorCode::Unknown,
        message: "inline evaluate channel closed before answering".to_owned(),
        retryable: true,
    })
}

async fn settle(session: &Rc<Session>, browser_id: &str) -> Vec<DialogEvent> {
    match timeout(
        SETTLE_TIMEOUT,
        page_call(session, browser_id, "settle", &Value::Null),
    )
    .await
    {
        Ok(Ok(reply)) => reply.dialogs,
        Ok(Err(_)) | Err(_) => Vec::new(),
    }
}

async fn perform(
    session: &Rc<Session>,
    browser_id: &str,
    operation: TabOperation,
) -> Result<String, BrowserError> {
    session
        .perform(TabRequest {
            browser_id: browser_id.to_owned(),
            operation,
        })
        .await
        .map_err(|message| BrowserError {
            code: BrowserErrorCode::Unknown,
            message: if message.trim().is_empty() {
                "tab operation failed".to_owned()
            } else {
                message
            },
            retryable: false,
        })
}

async fn cursor_hint(session: &Rc<Session>, browser_id: &str, x: f64, y: f64, pressed: bool) {
    let _ = session
        .perform(TabRequest {
            browser_id: browser_id.to_owned(),
            operation: TabOperation::Cursor { x, y, pressed },
        })
        .await;
}

async fn show_click_cursor(session: &Rc<Session>, browser_id: &str, point: &PagePoint) {
    cursor_hint(session, browser_id, point.x, point.y, true).await;
    cursor_hint(session, browser_id, point.x, point.y, false).await;
}

fn decode_reply<T: serde::de::DeserializeOwned>(
    reply: PageReply,
) -> Result<(T, Vec<DialogEvent>), Box<ExecuteResponse>> {
    match reply.outcome {
        Ok(value) => serde_json::from_value(value)
            .map(|decoded| (decoded, reply.dialogs))
            .map_err(|error| {
                Box::new(ExecuteResponse::Failure {
                    error: BrowserError {
                        code: BrowserErrorCode::Unknown,
                        message: format!("invalid page response: {error}"),
                        retryable: false,
                    },
                    dialogs: Vec::new(),
                })
            }),
        Err(error) => Err(Box::new(ExecuteResponse::Failure {
            error,
            dialogs: reply.dialogs,
        })),
    }
}

fn point_to_position(point: Option<PagePoint>) -> Position {
    match point {
        Some(point) => Position {
            x: Some(point.x),
            y: Some(point.y),
        },
        None => Position::default(),
    }
}

fn fail(error: BrowserError) -> ExecuteResponse {
    ExecuteResponse::Failure {
        error,
        dialogs: Vec::new(),
    }
}
