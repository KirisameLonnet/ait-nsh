//! Kept subscriptions, event listeners and the links other crates use.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet, VecDeque};
use std::future::poll_fn;
use std::rc::{Rc, Weak};
use std::task::{Poll, Waker};
use std::time::Duration;

use ait_wire::envelope::HostCall;
use ait_wire::methods::RELEASE;
use nsh_core::JsonValue;
use nsh_core::prelude::{Callback, Stop};
use serde_json::{Value, json};

use super::{CONNECT_TIMEOUT, HostRuntime, start_driving};
use crate::bridge::{HostBridgeTarget, HostLink, LinkEvent, LocalFuture};
use crate::net::{ConnectMode, DaemonConnection, DaemonEvent};
use crate::time;
use crate::{CoreError, SubscriptionEvent};

/// Events kept while a subscription's answer is on its way.
const EARLY_EVENTS: usize = 256;

struct Subscription {
    method: String,
    params: Value,
    listener: Rc<dyn Fn(SubscriptionEvent)>,
    /// The host's id of it on the connection in use.
    id: RefCell<Option<String>>,
    /// The connection it was last asked for on.
    epoch: Cell<u64>,
    /// The listener has a snapshot that a `restoring` would outdate.
    live: Cell<bool>,
}

/// The subscriptions of a host.
#[derive(Default)]
pub(super) struct Subscriptions {
    next: u64,
    items: HashMap<u64, Rc<Subscription>>,
    /// Requests without an answer yet.
    opening: u32,
    early: VecDeque<(String, Value)>,
}

impl Subscriptions {
    pub(super) fn clear(&mut self) {
        self.items.clear();
        self.early.clear();
    }

    fn all(&self) -> Vec<(u64, Rc<Subscription>)> {
        let mut all: Vec<_> = self
            .items
            .iter()
            .map(|(key, subscription)| (*key, subscription.clone()))
            .collect();
        all.sort_by_key(|(key, _)| *key);
        all
    }
}

fn subscription_id(value: &Value) -> Option<&str> {
    value.get("subscriptionId").and_then(Value::as_str)
}

fn release(conn: DaemonConnection, id: String) {
    time::spawn_local(async move {
        // The subscription ends with the connection anyway.
        let _ = conn
            .request(RELEASE, json!({ "subscriptionId": id }), None)
            .await;
    });
}

impl HostRuntime {
    /// Keeps a subscription over reconnects until the returned function runs.
    pub(crate) fn subscribe(
        self: &Rc<Self>,
        method: String,
        params: Value,
        listener: Rc<dyn Fn(SubscriptionEvent)>,
    ) -> impl FnOnce() + use<> {
        let subscription = Rc::new(Subscription {
            method,
            params,
            listener,
            id: RefCell::new(None),
            epoch: Cell::new(0),
            live: Cell::new(false),
        });
        let key = {
            let mut all = self.subscriptions.borrow_mut();
            let key = all.next;
            all.next += 1;
            all.items.insert(key, subscription);
            key
        };
        self.open(key);
        let host = Rc::downgrade(self);
        move || {
            if let Some(host) = host.upgrade() {
                host.unsubscribe(key);
            }
        }
    }

    fn unsubscribe(&self, key: u64) {
        let removed = self.subscriptions.borrow_mut().items.remove(&key);
        let id = removed.and_then(|subscription| subscription.id.take());
        if let (Some(id), Ok(conn)) = (id, self.connection()) {
            release(conn, id);
        }
    }

    fn open(self: &Rc<Self>, key: u64) {
        let Some(subscription) = self.subscriptions.borrow().items.get(&key).cloned() else {
            return;
        };
        let Some(active) = self.state.borrow().active.clone() else {
            return;
        };
        if subscription.epoch.replace(active.epoch) == active.epoch {
            return;
        }
        self.subscriptions.borrow_mut().opening += 1;
        let host = self.clone();
        time::spawn_local(async move {
            let answer = active
                .conn
                .request(&subscription.method, subscription.params.clone(), None)
                .await;
            host.opened(key, &subscription, &active.conn, active.epoch, answer);
        });
    }

    fn opened(
        &self,
        key: u64,
        subscription: &Rc<Subscription>,
        conn: &DaemonConnection,
        epoch: u64,
        answer: Result<Value, CoreError>,
    ) {
        let early: Vec<(String, Value)> = {
            let mut all = self.subscriptions.borrow_mut();
            all.opening -= 1;
            let id = answer.as_ref().ok().and_then(subscription_id);
            let early = id.map_or_else(Vec::new, |id| {
                let (mine, others) = std::mem::take(&mut all.early)
                    .into_iter()
                    .partition::<Vec<_>, _>(|(_, params)| subscription_id(params) == Some(id));
                all.early = others.into();
                mine
            });
            if all.opening == 0 {
                all.early.clear();
            }
            early
        };
        let wanted = self.subscriptions.borrow().items.contains_key(&key);
        let current = self.is_current(epoch);
        match answer {
            Ok(result) => {
                let id = subscription_id(&result).map(str::to_owned);
                if !wanted || !current {
                    if let Some(id) = id {
                        release(conn.clone(), id);
                    }
                    return;
                }
                *subscription.id.borrow_mut() = id;
                subscription.live.set(true);
                (subscription.listener)(SubscriptionEvent::Snapshot { result });
                for (method, params) in early {
                    (subscription.listener)(SubscriptionEvent::Update { method, params });
                }
            }
            Err(error) => {
                let lost = matches!(error.code.as_str(), "core_offline" | "core_connection_lost");
                if wanted && current && !lost {
                    self.subscriptions.borrow_mut().items.remove(&key);
                    (subscription.listener)(SubscriptionEvent::Failed { error });
                }
            }
        }
    }

    /// Gives an event to the subscription it belongs to.
    pub(super) fn subscription_event(&self, method: &str, params: &Value) {
        let Some(id) = subscription_id(params) else {
            return;
        };
        let owner = self
            .subscriptions
            .borrow()
            .items
            .values()
            .find(|subscription| subscription.id.borrow().as_deref() == Some(id))
            .cloned();
        if let Some(owner) = owner {
            (owner.listener)(SubscriptionEvent::Update {
                method: method.to_owned(),
                params: params.clone(),
            });
            return;
        }
        let mut all = self.subscriptions.borrow_mut();
        if all.opening > 0 {
            if all.early.len() == EARLY_EVENTS {
                all.early.pop_front();
            }
            all.early.push_back((method.to_owned(), params.clone()));
        }
    }

    pub(super) fn reopen_subscriptions(self: &Rc<Self>) {
        let keys: Vec<u64> = self
            .subscriptions
            .borrow()
            .all()
            .into_iter()
            .map(|(key, _)| key)
            .collect();
        for key in keys {
            self.open(key);
        }
    }

    pub(super) fn restoring_subscriptions(&self) {
        let all = {
            let mut subscriptions = self.subscriptions.borrow_mut();
            subscriptions.early.clear();
            subscriptions.all()
        };
        for (_, subscription) in all {
            subscription.id.take();
            if subscription.live.replace(false) {
                (subscription.listener)(SubscriptionEvent::Restoring);
            }
        }
    }

    /// Hears an event of the protocol the core does not model.
    pub(crate) fn on_event(&self, method: String, listener: Callback<JsonValue>) -> Stop {
        self.event_listeners
            .borrow_mut()
            .entry(method)
            .or_default()
            .add_callback(listener)
    }

    /// [`HostRuntime::on_event`] with a listener that runs at once, to prove it may call back.
    #[cfg(test)]
    pub(crate) fn on_event_now(&self, method: &str, listener: Rc<dyn Fn(JsonValue)>) {
        let _stop = self
            .event_listeners
            .borrow_mut()
            .entry(method.to_owned())
            .or_default()
            .add(listener);
    }

    fn links(&self) -> Vec<Rc<MainLink>> {
        let mut links = self.links.borrow_mut();
        links.retain(|link| link.strong_count() > 0);
        links.iter().filter_map(Weak::upgrade).collect()
    }

    pub(super) fn link_event(&self, method: &str, params: &Value) {
        for link in self.links() {
            if link.events.contains(&method) {
                link.push(LinkEvent::Event {
                    method: method.to_owned(),
                    params: params.clone(),
                });
            }
        }
    }

    pub(super) fn link_host_call(&self, call: &HostCall) {
        for link in self.links() {
            if link.events.contains(&call.method.as_str()) {
                link.requests.borrow_mut().insert(call.request_id.clone());
                link.push(LinkEvent::Callback {
                    request_id: call.request_id.clone(),
                    method: call.method.clone(),
                    params: call.params.clone(),
                });
            }
        }
    }

    pub(super) fn close_links(&self, error: &CoreError) {
        for link in self.links() {
            // Their requests die with the connection they came by.
            link.requests.borrow_mut().clear();
            link.push(LinkEvent::Closed(error.clone()));
        }
    }
}

/// A filtered view of the host's main connection; it follows reconnects.
pub(super) struct MainLink {
    host: Weak<HostRuntime>,
    events: &'static [&'static str],
    queue: RefCell<VecDeque<LinkEvent>>,
    waker: RefCell<Option<Waker>>,
    /// Server requests of the connection in use that wait for an answer.
    requests: RefCell<HashSet<String>>,
}

impl MainLink {
    fn push(&self, event: LinkEvent) {
        self.queue.borrow_mut().push_back(event);
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }

    fn host(&self) -> Result<Rc<HostRuntime>, CoreError> {
        self.host
            .upgrade()
            .filter(|host| !host.stopped())
            .ok_or_else(|| CoreError::offline("The host was closed."))
    }
}

struct MainHandle(Rc<MainLink>);

impl HostLink for MainHandle {
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, CoreError>> {
        let conn = self.0.host().and_then(|host| host.connection());
        let method = method.to_owned();
        Box::pin(async move { conn?.request(&method, params, Some(timeout)).await })
    }

    fn event(&self, method: &str, params: JsonValue) -> Result<(), CoreError> {
        self.0.host()?.send_event(method, params)
    }

    fn answer(&self, request_id: &str, method: &str, params: JsonValue) -> Result<(), CoreError> {
        if !self.0.requests.borrow_mut().remove(request_id) {
            return Err(CoreError::offline(
                "The connection the request came by is gone.",
            ));
        }
        self.0
            .host()?
            .connection()?
            .answer_host_call(request_id, method, params)
    }

    fn next(&self) -> LocalFuture<'_, LinkEvent> {
        Box::pin(poll_fn(|cx| {
            if let Some(event) = self.0.queue.borrow_mut().pop_front() {
                return Poll::Ready(event);
            }
            *self.0.waker.borrow_mut() = Some(cx.waker().clone());
            Poll::Pending
        }))
    }
}

/// A connection of its own.
struct DedicatedLink(DaemonConnection);

impl Drop for DedicatedLink {
    fn drop(&mut self) {
        self.0.close("The link was dropped.");
    }
}

impl HostLink for DedicatedLink {
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, CoreError>> {
        let conn = self.0.clone();
        let method = method.to_owned();
        Box::pin(async move { conn.request(&method, params, Some(timeout)).await })
    }

    fn event(&self, method: &str, params: JsonValue) -> Result<(), CoreError> {
        self.0.send_event(method, params)
    }

    fn answer(&self, request_id: &str, method: &str, params: JsonValue) -> Result<(), CoreError> {
        self.0.answer_host_call(request_id, method, params)
    }

    fn next(&self) -> LocalFuture<'_, LinkEvent> {
        Box::pin(async move {
            loop {
                match self.0.next_event().await {
                    DaemonEvent::Event { method, params } => {
                        return LinkEvent::Event { method, params };
                    }
                    DaemonEvent::HostCall(call) => {
                        return LinkEvent::Callback {
                            request_id: call.request_id,
                            method: call.method,
                            params: call.params,
                        };
                    }
                    DaemonEvent::Terminal(_) => {}
                    DaemonEvent::Closed(error) => return LinkEvent::Closed(error),
                }
            }
        })
    }
}

/// What the bridge registry holds of a host; it does not keep the host alive.
pub(super) struct BridgeHandle(pub(super) Weak<HostRuntime>);

impl HostBridgeTarget for BridgeHandle {
    fn open_dedicated(
        &self,
        capabilities: &'static [&'static str],
        required: &'static [&'static str],
    ) -> LocalFuture<'static, Result<Rc<dyn HostLink>, CoreError>> {
        let host = self.0.upgrade();
        Box::pin(async move {
            let host = host.ok_or_else(|| CoreError::offline("The host was closed."))?;
            let active = host.state.borrow().active.as_ref().map(|a| a.id.clone());
            let candidates = host.candidates();
            let (spec, _) = candidates
                .iter()
                .find(|(spec, _)| Some(spec.route.connection_id()) == active)
                .or_else(|| candidates.first())
                .ok_or_else(|| CoreError::offline("The host has no connection."))?;
            let core = host.core.upgrade().ok_or_else(CoreError::not_started)?;
            let dialer = core.dialer(&spec.route, spec.token.clone());
            let conn = time::timeout(
                CONNECT_TIMEOUT,
                DaemonConnection::connect(
                    dialer.as_ref(),
                    core.client_id(),
                    ConnectMode::Dedicated {
                        capabilities: capabilities.to_vec(),
                        required: required.to_vec(),
                    },
                ),
            )
            .await
            .map_err(|()| CoreError::offline("Connecting to the host took too long."))??;
            if conn.server_info().server_id != host.server_id {
                conn.close("another host answered");
                return Err(CoreError::new(
                    "core_server_mismatch",
                    "Another host answers at this address.",
                    false,
                ));
            }
            start_driving(&conn);
            Ok(Rc::new(DedicatedLink(conn)) as Rc<dyn HostLink>)
        })
    }

    fn attach_main_link(&self, events: &'static [&'static str]) -> Rc<dyn HostLink> {
        let link = Rc::new(MainLink {
            host: self.0.clone(),
            events,
            queue: RefCell::default(),
            waker: RefCell::default(),
            requests: RefCell::default(),
        });
        if let Some(host) = self.0.upgrade() {
            host.links.borrow_mut().push(Rc::downgrade(&link));
        }
        Rc::new(MainHandle(link))
    }
}
