//! Tests for localhost tunnel forwarding, connection pooling, and stream framing.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::rc::Rc;
use std::time::Duration;

use ait_client_core::CoreError;
use ait_client_core::bridge::{HostLink, LinkEvent, LocalFuture};
use ait_wire::base64_data::Base64Data;
use ait_wire::envelope::ErrorCode;
use ait_wire::methods::RELEASE;
use ait_wire::types::tunnel::{
    MAX_TUNNEL_BYTES, OPEN, READ, StreamId, TunnelData, TunnelWrite, WRITE,
};
use nsh_core::JsonValue;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{Mutex as AsyncMutex, mpsc};

use super::{Opener, SUPPORTED, Tunnels};
use crate::error::{INVALID_INPUT, UNKNOWN_HOST, permanent};
use crate::{ForwardState, ForwardView};

type Outcomes = Rc<RefCell<VecDeque<Result<Rc<dyn HostLink>, CoreError>>>>;
type RequestHandler = Box<dyn FnMut(&str, JsonValue) -> Result<JsonValue, CoreError>>;

struct FakeTunnelLink {
    events_tx: mpsc::UnboundedSender<LinkEvent>,
    events_rx: AsyncMutex<mpsc::UnboundedReceiver<LinkEvent>>,
    handler: RefCell<RequestHandler>,
    calls: RefCell<Vec<(String, JsonValue)>>,
}

impl FakeTunnelLink {
    fn new(
        handler: impl FnMut(&str, JsonValue) -> Result<JsonValue, CoreError> + 'static,
    ) -> Rc<Self> {
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        Rc::new(Self {
            events_tx,
            events_rx: AsyncMutex::new(events_rx),
            handler: RefCell::new(Box::new(handler)),
            calls: RefCell::default(),
        })
    }

    fn close_with(&self, error: CoreError) {
        let _ = self.events_tx.send(LinkEvent::Closed(error));
    }

    fn calls(&self) -> Vec<(String, JsonValue)> {
        self.calls.borrow().clone()
    }
}

impl HostLink for FakeTunnelLink {
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        _timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, CoreError>> {
        self.calls
            .borrow_mut()
            .push((method.to_owned(), params.clone()));
        let result = (self.handler.borrow_mut())(method, params);
        Box::pin(async move { result })
    }

    fn event(&self, _method: &str, _params: JsonValue) -> Result<(), CoreError> {
        Ok(())
    }

    fn answer(
        &self,
        _request_id: &str,
        _method: &str,
        _params: JsonValue,
    ) -> Result<(), CoreError> {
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

fn transient(code: &str, message: &str) -> CoreError {
    CoreError {
        code: code.to_owned(),
        message: message.to_owned(),
        retryable: true,
    }
}

#[tokio::test]
async fn shares_forward_per_target_rejects_bad_targets_and_keeps_display_mapping() {
    const { assert!(SUPPORTED) };

    let opens = Rc::new(Cell::new(0_u32));
    let opens_in_opener = opens.clone();
    let opener: Opener = Rc::new(move |server_id| {
        assert_eq!(server_id, "srv-alpha");
        opens_in_opener.set(opens_in_opener.get() + 1);
        let link: Rc<dyn HostLink> = FakeTunnelLink::new(|_, _| Ok(json!({})));
        Box::pin(async move { Ok(link) })
    });

    let tunnels = Tunnels::new(opener);
    assert!(!tunnels.is_driven());
    let driving = tunnels.drive();
    assert!(tunnels.is_driven());
    drop(driving);
    assert!(!tunnels.is_driven());

    let local_set = tunnels.tasks.clone();
    local_set
        .run_until(async {
            let bad_port = tunnels.forward("srv-alpha", "localhost", 0).await;
            assert_eq!(bad_port.err().expect("port 0 rejected").code, INVALID_INPUT);

            let first = tunnels
                .forward("srv-alpha", "localhost", 5173)
                .await
                .expect("forward opened");
            let second = tunnels
                .forward("srv-alpha", "localhost", 5173)
                .await
                .expect("same forward reused");
            assert!(Rc::ptr_eq(&first, &second));
            assert_eq!(opens.get(), 1);

            let port = first.local_port();
            assert_ne!(port, 0);
            assert_eq!(
                tunnels.target_of(port),
                Some(("localhost".to_owned(), 5173))
            );
            assert_eq!(
                first.view(),
                ForwardView {
                    origin: format!("http://127.0.0.1:{port}"),
                    local_port: port,
                    remote_host: "localhost".to_owned(),
                    remote_port: 5173,
                    state: ForwardState::Open,
                    streams: 0,
                    error: None,
                }
            );

            let (changes_tx, mut changes_rx) = mpsc::unbounded_channel();
            let ignored_id = first.listen_changes(Rc::new(|_| {
                panic!("unregistered listener must not fire");
            }));
            first.unlisten(ignored_id);
            first.listen_changes(Rc::new(move |view| {
                let _ = changes_tx.send(view);
            }));

            first.close();
            first.close();
            let closed_view = changes_rx.recv().await.expect("closed notification");
            assert_eq!(closed_view.state, ForwardState::Closed);
            assert_eq!(
                tunnels.target_of(port),
                Some(("localhost".to_owned(), 5173)),
                "closed ports stay mapped so existing history and tabs keep logical display URLs"
            );

            let reopened = tunnels
                .forward("srv-alpha", "localhost", 5173)
                .await
                .expect("reopened after close");
            assert!(!Rc::ptr_eq(&first, &reopened));
            reopened.close();
        })
        .await;
}

#[tokio::test]
async fn streams_carry_bidirectional_bytes_and_fallback_from_localhost_to_ipv6() {
    let uploaded = Rc::new(RefCell::new(Vec::<u8>::new()));
    let uploaded_sink = uploaded.clone();
    let saw_eof = Rc::new(Cell::new(false));
    let saw_eof_flag = saw_eof.clone();
    let read_chunks = Rc::new(RefCell::new(VecDeque::from([
        (b"HTTP/1.1 200 OK\r\n\r\n".to_vec(), false),
        (b"pong".to_vec(), true),
    ])));
    let read_source = read_chunks.clone();

    let link = FakeTunnelLink::new(move |method, params| match method {
        OPEN => {
            let host = params
                .get("host")
                .and_then(JsonValue::as_str)
                .unwrap_or_default();
            if host == "localhost" {
                return Err(permanent("daemon_io", "connection refused on 127.0.0.1"));
            }
            assert_eq!(host, "::1");
            serde_json::to_value(StreamId {
                subscription_id: "stream-1".to_owned(),
            })
            .map_err(|err| permanent("encode", err.to_string()))
        }
        WRITE => {
            let write: TunnelWrite = serde_json::from_value(params)
                .map_err(|err| permanent("decode", err.to_string()))?;
            assert_eq!(write.subscription_id, "stream-1");
            uploaded_sink
                .borrow_mut()
                .extend_from_slice(write.data.as_bytes());
            if write.eof {
                saw_eof_flag.set(true);
            }
            Ok(json!({}))
        }
        READ => {
            let (bytes, eof) = read_source
                .borrow_mut()
                .pop_front()
                .unwrap_or_else(|| (Vec::new(), true));
            let chunk = TunnelData {
                data: Base64Data::<MAX_TUNNEL_BYTES>::new(bytes)
                    .map_err(|err| permanent("b64", err.to_string()))?,
                eof,
            };
            serde_json::to_value(chunk).map_err(|err| permanent("encode", err.to_string()))
        }
        RELEASE => Ok(json!({})),
        other => Err(permanent(ErrorCode::INVALID_MESSAGE, other)),
    });

    let link_for_opener: Rc<dyn HostLink> = link.clone();
    let tunnels = Tunnels::new(Rc::new(move |_| {
        let link = link_for_opener.clone();
        Box::pin(async move { Ok(link) })
    }));

    let (released_tx, mut released_rx) = mpsc::unbounded_channel();
    let local_set = tunnels.tasks.clone();
    local_set
        .run_until(async {
            let forward = tunnels
                .forward("srv-stream", "localhost", 3000)
                .await
                .expect("forward listening");
            forward.listen_changes(Rc::new(move |view| {
                if view.streams == 0 {
                    let _ = released_tx.send(());
                }
            }));

            let mut client = TcpStream::connect(("127.0.0.1", forward.local_port()))
                .await
                .expect("connected to local forward");
            client
                .write_all(b"GET /ping HTTP/1.1\r\n\r\n")
                .await
                .expect("wrote request");
            client.shutdown().await.expect("half-closed client");

            let mut response = Vec::new();
            client
                .read_to_end(&mut response)
                .await
                .expect("read response");
            assert_eq!(response, b"HTTP/1.1 200 OK\r\n\r\npong");
            drop(client);

            released_rx
                .recv()
                .await
                .expect("stream count returned to zero");
            assert_eq!(&*uploaded.borrow(), b"GET /ping HTTP/1.1\r\n\r\n");
            assert!(saw_eof.get());
            assert!(link.calls().iter().any(|(method, params)| method == RELEASE
                && params.get("subscriptionId") == Some(&json!("stream-1"))));
            forward.close();
        })
        .await;
}

#[tokio::test(start_paused = true)]
async fn pool_transitions_through_reconnecting_recovery_and_unknown_host_shutdown() {
    let first_link = FakeTunnelLink::new(|_, _| Ok(json!({})));
    let recovered_link = FakeTunnelLink::new(|_, _| Ok(json!({})));
    let outcomes: Outcomes = Rc::new(RefCell::new(VecDeque::from([
        Ok(first_link.clone() as Rc<dyn HostLink>),
        Err(transient("core_offline", "host temporarily unreachable")),
        Ok(recovered_link.clone() as Rc<dyn HostLink>),
    ])));
    let outcomes_in_opener = outcomes.clone();
    let tunnels = Tunnels::new(Rc::new(move |_| {
        let next = outcomes_in_opener
            .borrow_mut()
            .pop_front()
            .unwrap_or_else(|| Err(permanent("exhausted", "no more links")));
        Box::pin(async move { next })
    }));

    let local_set = tunnels.tasks.clone();
    local_set
        .run_until(async {
            let forward = tunnels
                .forward("srv-recover", "0.0.0.0", 8080)
                .await
                .expect("forward opened");
            assert_eq!(forward.view().state, ForwardState::Open);

            let (states_tx, mut states_rx) = mpsc::unbounded_channel();
            forward.listen_changes(Rc::new(move |view| {
                let _ = states_tx.send(view.state);
            }));

            first_link.close_with(transient("core_connection_lost", "socket reset"));
            let state = states_rx.recv().await.expect("reconnecting state");
            assert_eq!(state, ForwardState::Reconnecting);

            let reopened = loop {
                let next_state = states_rx.recv().await.expect("recovery transition");
                if next_state == ForwardState::Open {
                    break next_state;
                }
            };
            assert_eq!(reopened, ForwardState::Open);

            recovered_link.close_with(permanent(UNKNOWN_HOST, "host removed"));
            let final_state = loop {
                let next_state = states_rx.recv().await.expect("closed transition");
                if next_state == ForwardState::Closed {
                    break next_state;
                }
            };
            assert_eq!(final_state, ForwardState::Closed);
        })
        .await;
}

mod real;
