//! Browser WebSocket transport powered by `web-sys::WebSocket`.
//!
//! Because browser WebSockets cannot attach `Authorization` headers, authenticated daemon
//! connections first exchange their bearer token via `POST /v1/auth/ws-ticket` for a 30-second
//! one-use ticket sent in the `ait.ticket.<ticket>` subprotocol.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::future::poll_fn;
use std::rc::Rc;
use std::task::{Poll, Waker};

use ait_wire::handshake::TICKET_SUBPROTOCOL_PREFIX;
use js_sys::{Array, ArrayBuffer, Uint8Array};
use wasm_bindgen::JsCast as _;
use wasm_bindgen::JsValue;
use wasm_bindgen::closure::Closure;
use wasm_bindgen_futures::JsFuture;
use web_sys::{
    BinaryType, CloseEvent, ErrorEvent, Headers, MessageEvent, Request, RequestInit, Response,
    WebSocket,
};

use crate::CoreError;
use crate::bridge::{LocalFuture, Secret};
use crate::net::transport::{DialConfig, Incoming, Outgoing, Socket, SocketClosed};

/// Dials a browser WebSocket according to `config`.
pub(crate) async fn dial(
    config: DialConfig,
    extra_subprotocols: &[String],
) -> Result<Rc<dyn Socket>, CoreError> {
    match config {
        DialConfig::Tcp {
            url,
            token,
            mut subprotocols,
        } => {
            subprotocols.extend(extra_subprotocols.iter().cloned());
            if let Some(secret) = token.as_ref().filter(|s| !s.expose().is_empty()) {
                let ticket = fetch_ws_ticket(&url, secret).await?;
                subprotocols.push(format!("{TICKET_SUBPROTOCOL_PREFIX}{ticket}"));
            }
            dial_web_socket(&url, &subprotocols).await
        }
        DialConfig::UnixSocket { .. } => Err(CoreError::unsupported_transport(
            "Unix domain sockets are not supported on Web.",
        )),
        DialConfig::NamedPipe { .. } => Err(CoreError::unsupported_transport(
            "Named pipes are not supported on Web.",
        )),
        DialConfig::Ssh { .. } => Err(CoreError::unsupported_transport(
            "SSH transport is not supported on Web.",
        )),
        DialConfig::Custom(dialer) => dialer.dial(extra_subprotocols).await,
    }
}

/// Exchanges a daemon bearer token for a one-use browser WebSocket ticket.
async fn fetch_ws_ticket(ws_url: &str, token: &Secret) -> Result<String, CoreError> {
    let http_url = ws_to_ticket_url(ws_url)?;
    let window = web_sys::window()
        .ok_or_else(|| CoreError::offline("Browser window is unavailable for ws-ticket fetch."))?;

    let headers = Headers::new()
        .map_err(|_| CoreError::offline("Failed to construct HTTP headers for ws-ticket."))?;
    let _ = headers.set("Authorization", &format!("Bearer {}", token.expose()));
    let _ = headers.set("Content-Type", "application/json");

    let init = RequestInit::new();
    init.set_method("POST");
    init.set_headers(&headers);

    let request = Request::new_with_str_and_init(&http_url, &init)
        .map_err(|_| CoreError::invalid_input(format!("Invalid ws-ticket URL `{http_url}`.")))?;

    let response_val = JsFuture::from(window.fetch_with_request(&request))
        .await
        .map_err(|_| CoreError::offline("Failed to reach host ws-ticket endpoint."))?;
    let response: Response = response_val
        .dyn_into()
        .map_err(|_| CoreError::offline("Invalid HTTP response from ws-ticket endpoint."))?;

    let status = response.status();
    if status == 401 {
        return Err(CoreError::new(
            "unauthorized",
            "Host rejected authentication token (HTTP 401).",
            false,
        ));
    }
    if !response.ok() {
        return Err(CoreError::offline(format!(
            "ws-ticket request failed with HTTP {status}."
        )));
    }
    let text_promise = response
        .text()
        .map_err(|_| CoreError::offline("Failed to read ws-ticket response body."))?;
    let text_val = JsFuture::from(text_promise)
        .await
        .map_err(|_| CoreError::offline("Failed to decode ws-ticket response body."))?;
    let body = text_val.as_string().unwrap_or_default();
    let json: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| CoreError::offline("ws-ticket response was not valid JSON."))?;
    json.get("ticket")
        .and_then(serde_json::Value::as_str)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| CoreError::offline("ws-ticket response did not include a ticket."))
}

fn ws_to_ticket_url(ws_url: &str) -> Result<String, CoreError> {
    let base = if let Some(rest) = ws_url.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = ws_url.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        return Err(CoreError::invalid_input(format!(
            "Unsupported WebSocket URL scheme: `{ws_url}`"
        )));
    };
    let trimmed = base
        .strip_suffix("/v1/ws")
        .unwrap_or(&base)
        .trim_end_matches('/');
    Ok(format!("{trimmed}/v1/auth/ws-ticket"))
}

#[derive(Default)]
struct WebInbox {
    items: VecDeque<Incoming>,
    closed: Option<(u16, String)>,
    opened: bool,
    waker: Option<Waker>,
    open_waker: Option<Waker>,
}

impl WebInbox {
    fn push(&mut self, item: Incoming) {
        if self.closed.is_some() {
            return;
        }
        if let Incoming::Closed { code, ref reason } = item {
            self.closed = Some((code, reason.clone()));
            if let Some(waker) = self.open_waker.take() {
                waker.wake();
            }
        }
        self.items.push_back(item);
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }
}

struct WebSocketAdapter {
    ws: WebSocket,
    inbox: Rc<RefCell<WebInbox>>,
    closed: Cell<bool>,
    _on_open: Closure<dyn FnMut()>,
    _on_message: Closure<dyn FnMut(MessageEvent)>,
    _on_error: Closure<dyn FnMut(ErrorEvent)>,
    _on_close: Closure<dyn FnMut(CloseEvent)>,
}

impl Drop for WebSocketAdapter {
    fn drop(&mut self) {
        self.ws.set_onopen(None);
        self.ws.set_onmessage(None);
        self.ws.set_onerror(None);
        self.ws.set_onclose(None);
        let _ = self.ws.close();
    }
}

async fn dial_web_socket(url: &str, subprotocols: &[String]) -> Result<Rc<dyn Socket>, CoreError> {
    let ws = if subprotocols.is_empty() {
        WebSocket::new(url)
    } else {
        let arr = Array::new();
        for p in subprotocols {
            arr.push(&JsValue::from_str(p));
        }
        WebSocket::new_with_str_sequence(url, &arr)
    }
    .map_err(|_| CoreError::offline(format!("Failed to open browser WebSocket to `{url}`.")))?;
    ws.set_binary_type(BinaryType::Arraybuffer);

    let inbox = Rc::new(RefCell::new(WebInbox::default()));

    let open_inbox = inbox.clone();
    let on_open = Closure::wrap(Box::new(move || {
        let mut guard = open_inbox.borrow_mut();
        guard.opened = true;
        if let Some(waker) = guard.open_waker.take() {
            waker.wake();
        }
    }) as Box<dyn FnMut()>);

    let msg_inbox = inbox.clone();
    let on_message = Closure::wrap(Box::new(move |event: MessageEvent| {
        let data = event.data();
        if let Some(text) = data.as_string() {
            msg_inbox.borrow_mut().push(Incoming::Text(text));
        } else if let Ok(buf) = data.dyn_into::<ArrayBuffer>() {
            let bytes = Uint8Array::new(&buf).to_vec();
            msg_inbox.borrow_mut().push(Incoming::Binary(bytes));
        }
    }) as Box<dyn FnMut(MessageEvent)>);

    let err_inbox = inbox.clone();
    let on_error = Closure::wrap(Box::new(move |_event: ErrorEvent| {
        let mut guard = err_inbox.borrow_mut();
        if !guard.opened {
            guard.push(Incoming::Closed {
                code: 1006,
                reason: "WebSocket connection error".to_owned(),
            });
        }
    }) as Box<dyn FnMut(ErrorEvent)>);

    let close_inbox = inbox.clone();
    let on_close = Closure::wrap(Box::new(move |event: CloseEvent| {
        close_inbox.borrow_mut().push(Incoming::Closed {
            code: event.code(),
            reason: event.reason(),
        });
    }) as Box<dyn FnMut(CloseEvent)>);

    ws.set_onopen(Some(on_open.as_ref().unchecked_ref()));
    ws.set_onmessage(Some(on_message.as_ref().unchecked_ref()));
    ws.set_onerror(Some(on_error.as_ref().unchecked_ref()));
    ws.set_onclose(Some(on_close.as_ref().unchecked_ref()));

    let adapter = Rc::new(WebSocketAdapter {
        ws,
        inbox: inbox.clone(),
        closed: Cell::new(false),
        _on_open: on_open,
        _on_message: on_message,
        _on_error: on_error,
        _on_close: on_close,
    });

    // Wait for `onopen` or an early close/error.
    let opened = poll_fn(|cx| {
        let mut guard = inbox.borrow_mut();
        if guard.opened {
            return Poll::Ready(Ok(()));
        }
        if let Some((code, ref reason)) = guard.closed {
            return Poll::Ready(Err(CoreError::offline(format!(
                "WebSocket closed before opening ({code}): {reason}"
            ))));
        }
        guard.open_waker = Some(cx.waker().clone());
        Poll::Pending
    })
    .await;

    opened?;
    Ok(adapter)
}

impl Socket for WebSocketAdapter {
    fn send(&self, message: Outgoing) -> Result<(), SocketClosed> {
        if self.closed.get() || self.ws.ready_state() != WebSocket::OPEN {
            return Err(SocketClosed);
        }
        match message {
            Outgoing::Text(text) => self.ws.send_with_str(&text).map_err(|_| SocketClosed),
            Outgoing::Binary(bytes) => self.ws.send_with_u8_array(&bytes).map_err(|_| SocketClosed),
            Outgoing::Close { code, reason } => {
                self.closed.set(true);
                let _ = self.ws.close_with_code_and_reason(code, &reason);
                Ok(())
            }
        }
    }

    fn next(&self) -> LocalFuture<'_, Incoming> {
        let inbox = self.inbox.clone();
        Box::pin(poll_fn(move |cx| {
            let mut guard = inbox.borrow_mut();
            if let Some(item) = guard.items.pop_front() {
                return Poll::Ready(item);
            }
            if let Some((code, ref reason)) = guard.closed {
                return Poll::Ready(Incoming::Closed {
                    code,
                    reason: reason.clone(),
                });
            }
            guard.waker = Some(cx.waker().clone());
            Poll::Pending
        }))
    }

    fn buffered(&self) -> usize {
        usize::try_from(self.ws.buffered_amount()).unwrap_or(usize::MAX)
    }
}
