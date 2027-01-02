//! The account of one core: its sign-in, its stored session and its view.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::{Rc, Weak};
use std::time::Duration;

use ait_wire::device_proof::DeviceKey;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::center::{self, Region, SavedCenter};
use super::login::{self, Callback};
use crate::bridge::{LocalFuture, Secret};
use crate::core::runtime::{CoreRuntime, blocking};
use crate::hub::{Deadline, HubDial, HubPresence, HubShare, Link, LinkOptions, LinkPhase};
use crate::listeners::{Changes, Listeners};
use crate::net::http::HttpClient;
use crate::store::kv::KvStore;
use crate::store::secrets::SecretStore;
use crate::{
    AccountPhase, AccountView, CenterChoice, CoreError, CoreOptions, LoginRequest, Presence, time,
};

/// The key-store entry of the signed-in session.
pub(crate) const SESSION_ACCOUNT: &str = "account-session-v1";
const CENTER_KEY: &str = "ait.core.account.center";
pub(crate) const INSTALLATION_KEY: &str = "ait.core.account.installation";
/// How long a started sign-in can be finished.
const LOGIN_TIMEOUT: Duration = Duration::from_mins(10);

/// What the account needs of its platform.
pub(crate) struct AccountEnvironment {
    pub(crate) http: Rc<dyn HttpClient>,
    pub(crate) hub: HubDial,
    /// Epoch milliseconds.
    pub(crate) clock: Rc<dyn Fn() -> f64>,
    /// Let the link go while the app is in the background (phones).
    pub(crate) suspend_in_background: bool,
}

impl AccountEnvironment {
    pub(crate) fn platform() -> Self {
        Self {
            http: crate::net::http::platform(),
            hub: crate::hub::platform_dial(),
            clock: Rc::new(time::now_ms),
            suspend_in_background: cfg!(any(target_os = "ios", target_os = "android")),
        }
    }
}

/// The session as the key store keeps it. It holds the bearer, so it has no `Debug`.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedSession {
    pub(crate) center: String,
    pub(crate) token: String,
    pub(crate) expires_ms: f64,
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) user_id: Option<String>,
    /// Released when the next process starts.
    #[serde(default)]
    pub(crate) node_session_id: Option<String>,
}

#[derive(Clone)]
#[expect(
    clippy::struct_field_names,
    reason = "the names the center gives these identifiers"
)]
pub(crate) struct Node {
    pub(crate) node_id: String,
    pub(crate) node_session_id: String,
    pub(crate) host_id: Option<String>,
}

/// The access ticket the registration issued for the first connection.
pub(crate) struct RegisteredTicket {
    pub(crate) node_session_id: String,
    pub(crate) ticket: Secret,
    pub(crate) features: Vec<String>,
    pub(crate) expires: Deadline,
}

/// A started sign-in. The verifier never leaves memory.
struct PendingLogin {
    state: String,
    verifier: Secret,
    redirect: url::Url,
    center: String,
    expires: Deadline,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Replacement {
    #[default]
    None,
    Pending,
    Replaced,
}

#[derive(Default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts of one account, not one state"
)]
pub(crate) struct State {
    pub(crate) last_region: Option<Region>,
    choice: Option<CenterChoice>,
    login: Option<PendingLogin>,
    /// Changes with every new or given-up sign-in.
    attempt: u64,
    signing_in: bool,
    pub(crate) session: Option<SavedSession>,
    /// Changes with every session: work of an older one is thrown away.
    pub(crate) generation: u64,
    pub(crate) node: Option<Node>,
    pub(crate) registration_id: String,
    pub(crate) key: Option<(DeviceKey, bool)>,
    /// The center accepted a registration signed with the key.
    pub(crate) accepted: bool,
    pub(crate) replacement: Replacement,
    pub(crate) proof_offset: i64,
    pub(crate) ticket: Option<RegisteredTicket>,
    pub(crate) next_renew: Option<Deadline>,
    /// The node session still holds the bearer from before a renewal.
    pub(crate) renew_auth: bool,
    pub(crate) next_registration: Option<Deadline>,
    /// No further registration until something changes.
    pub(crate) parked: bool,
    pub(crate) registration_failures: u32,
    pub(crate) lease_retried: bool,
    pub(crate) next_login_renew_ms: f64,
    pub(crate) login_failures: u32,
    pub(crate) refreshing: bool,
    pub(crate) retry_save: Option<Deadline>,
    /// The node session a previous process left.
    pub(crate) stale_node_session: Option<String>,
    pub(crate) error: Option<CoreError>,
    suspended: bool,
    pub(crate) link: Option<Link>,
    pub(crate) bulk: Option<Link>,
    pub(crate) bulk_retry: Option<Deadline>,
    was_online: bool,
    presence: Option<Presence>,
    /// `server_id` to `host_id` of the hosts the Hub reaches.
    pub(crate) relay_hosts: HashMap<String, String>,
    /// The identity behind each share, learnt at its handshake.
    pub(crate) share_servers: HashMap<String, String>,
    pub(crate) probing: HashSet<String>,
    pub(crate) shares: Vec<HubShare>,
    pub(crate) link_ready: bool,
    last_view: Option<AccountView>,
}

/// The account of one core.
pub(crate) struct AccountRuntime {
    pub(crate) core: Weak<CoreRuntime>,
    pub(crate) options: CoreOptions,
    pub(crate) env: AccountEnvironment,
    pub(crate) kv: KvStore,
    pub(crate) secrets: SecretStore,
    pub(crate) listeners: Listeners<AccountView>,
    pub(crate) state: RefCell<State>,
    /// Told on every change of the state.
    pub(crate) changed: Rc<Changes>,
    /// Told by the links when their phase, hosts or shares change.
    pub(crate) link_changed: Rc<Changes>,
    /// Wakes the maintenance task.
    pub(crate) wake: Changes,
}

pub(crate) fn signed_out() -> CoreError {
    CoreError::new("core_signed_out", "Sign in first.", false)
}

fn login_expired() -> CoreError {
    CoreError::new("core_login_expired", "Sign-in timed out. Try again.", false)
}

fn superseded() -> CoreError {
    CoreError::new("core_cancelled", "Sign-in cancelled.", false)
}

impl AccountRuntime {
    pub(crate) fn new(
        core: Weak<CoreRuntime>,
        options: CoreOptions,
        env: AccountEnvironment,
        kv: KvStore,
        secrets: SecretStore,
        listeners: Listeners<AccountView>,
    ) -> Rc<Self> {
        let saved: SavedCenter = kv.get_json(CENTER_KEY).unwrap_or_default();
        let state = State {
            last_region: saved.last_region,
            choice: Some(saved.choice()),
            ..State::default()
        };
        Rc::new(Self {
            core,
            options,
            env,
            kv,
            secrets,
            listeners,
            state: RefCell::new(state),
            changed: Rc::default(),
            link_changed: Rc::default(),
            wake: Changes::default(),
        })
    }

    pub(crate) fn now_ms(&self) -> f64 {
        (self.env.clock)()
    }

    pub(crate) fn generation(&self) -> u64 {
        self.state.borrow().generation
    }

    pub(crate) fn link(&self) -> Option<Link> {
        self.state.borrow().link.clone()
    }

    fn choice(&self) -> CenterChoice {
        self.state
            .borrow()
            .choice
            .clone()
            .unwrap_or(CenterChoice::Auto)
    }

    /// The account now.
    pub(crate) fn view(&self) -> AccountView {
        let state = self.state.borrow();
        let link = state.link.as_ref();
        let ready = link.is_some_and(Link::ready);
        let link_error = link.and_then(Link::last_error);
        let stopped_trying = state.parked
            || link_error
                .as_ref()
                .is_some_and(|error| error.code == "core_hub_unsupported");
        let phase = if state.login.is_some() || state.signing_in {
            AccountPhase::SigningIn
        } else if state.session.is_none() {
            AccountPhase::SignedOut
        } else if state.suspended {
            AccountPhase::Suspended
        } else if ready {
            AccountPhase::Online
        } else if stopped_trying {
            AccountPhase::Failed
        } else if state.was_online
            || link.is_some_and(|link| link.phase() == LinkPhase::Reconnecting)
        {
            AccountPhase::Reconnecting
        } else {
            AccountPhase::Connecting
        };
        AccountView {
            phase,
            center: state.choice.clone().unwrap_or(CenterChoice::Auto),
            center_url: state
                .session
                .as_ref()
                .map(|session| session.center.clone())
                .or_else(|| state.login.as_ref().map(|login| login.center.clone())),
            user_name: state.session.as_ref().map(|session| session.name.clone()),
            device_verified: state.accepted && state.key.as_ref().is_some_and(|(_, kept)| *kept),
            credential_persistence_unavailable: !self.secrets.is_persistent(),
            error: if ready {
                None
            } else {
                state.error.clone().or(link_error)
            },
        }
    }

    /// Wakes who waits for a change, and tells the listeners when the view differs.
    pub(crate) fn publish(&self) {
        {
            let ready = self.link().is_some_and(|link| link.ready());
            if ready {
                self.state.borrow_mut().was_online = true;
            }
        }
        self.changed.notify();
        let view = self.view();
        let differs = {
            let mut state = self.state.borrow_mut();
            let differs = state.last_view.as_ref() != Some(&view);
            state.last_view = Some(view.clone());
            differs
        };
        if differs {
            self.listeners.emit(&view);
        }
    }

    pub(crate) fn set_error(&self, error: CoreError) {
        self.state.borrow_mut().error = Some(error);
        self.publish();
    }

    /// Takes up the session the key store kept.
    pub(crate) async fn restore(self: &Rc<Self>) {
        let secrets = self.secrets.clone();
        let stored = blocking(move || secrets.get_string(SESSION_ACCOUNT).ok().flatten())
            .await
            .flatten();
        let saved = stored.and_then(|text| serde_json::from_str::<SavedSession>(&text).ok());
        let Some(saved) = saved else { return };
        if self.state.borrow().session.is_some() {
            return;
        }
        if saved.expires_ms <= self.now_ms() || center::normalize(&saved.center).is_err() {
            self.delete_session().await;
            return;
        }
        self.start_session(saved);
    }

    async fn delete_session(&self) {
        let secrets = self.secrets.clone();
        // A key store that cannot delete keeps an entry that expires.
        blocking(move || secrets.delete(SESSION_ACCOUNT)).await;
    }

    /// Keeps the session; a refused write is tried again.
    pub(crate) async fn save_session(&self) {
        let (generation, text) = {
            let mut state = self.state.borrow_mut();
            state.retry_save = None;
            let text = state
                .session
                .as_ref()
                .and_then(|session| serde_json::to_string(session).ok());
            (state.generation, text)
        };
        let Some(text) = text else { return };
        let secrets = self.secrets.clone();
        let saved = blocking(move || secrets.set_string(SESSION_ACCOUNT, &text).is_ok())
            .await
            .unwrap_or(false);
        if generation != self.generation() {
            // Signed out meanwhile: the write must not outlive it.
            if self.state.borrow().session.is_none() {
                self.delete_session().await;
            }
        } else if !saved {
            self.state.borrow_mut().retry_save = Some(Deadline::after(Duration::from_secs(5)));
        }
    }

    fn start_session(self: &Rc<Self>, mut saved: SavedSession) {
        let leftover = saved.node_session_id.take();
        let tickets = Rc::new(super::service::AccountTickets(Rc::downgrade(self)));
        let link = Link::new(
            LinkOptions {
                tickets,
                dial: self.env.hub.clone(),
                lane: ait_wire::hub::HubLane::Main,
                hub_url: None,
                idle: None,
            },
            self.link_changed.clone(),
        );
        let (generation, presence) = {
            let mut state = self.state.borrow_mut();
            state.generation += 1;
            state.session = Some(saved);
            state.stale_node_session = leftover;
            state.registration_id = uuid::Uuid::new_v4().to_string();
            state.link = Some(link.clone());
            state.error = None;
            (state.generation, state.presence.clone())
        };
        link.start();
        if let Some(presence) = presence {
            self.set_presence(presence);
        }
        time::spawn_local(super::service::maintain(Rc::downgrade(self), generation));
        time::spawn_local(super::relay::watch(Rc::downgrade(self), generation));
        self.publish();
    }

    /// Forgets the session and everything bound to it, without asking the center.
    fn drop_session(&self) -> (Option<SavedSession>, Option<Node>) {
        let (session, node, links) = {
            let mut state = self.state.borrow_mut();
            state.generation += 1;
            let links = [state.link.take(), state.bulk.take()];
            let session = state.session.take();
            let node = state.node.take();
            *state = State {
                last_region: state.last_region,
                choice: state.choice.take(),
                attempt: state.attempt,
                generation: state.generation,
                presence: state.presence.take(),
                last_view: state.last_view.take(),
                ..State::default()
            };
            (session, node, links)
        };
        for link in links.into_iter().flatten() {
            link.stop();
        }
        if let Some(core) = self.core.upgrade() {
            core.apply_relays(Vec::new(), Vec::new());
        }
        self.wake.notify();
        self.link_changed.notify();
        (session, node)
    }

    /// The center rejected the login, or it expired: only this device is cleared.
    pub(crate) async fn expire(&self, error: CoreError) {
        if self.state.borrow().session.is_none() {
            return;
        }
        self.drop_session();
        self.set_error(error);
        self.delete_session().await;
    }

    /// Ends the account's work with the app; the session stays for the next start.
    pub(crate) fn shutdown(&self) {
        let links = {
            let mut state = self.state.borrow_mut();
            state.generation += 1;
            state.attempt += 1;
            state.login = None;
            state.session = None;
            [state.link.take(), state.bulk.take()]
        };
        for link in links.into_iter().flatten() {
            link.stop();
        }
        self.wake.notify();
        self.link_changed.notify();
        self.changed.notify();
    }

    /// Signs out: clears this device first, then releases it at the center.
    pub(crate) async fn logout(self: &Rc<Self>) {
        self.cancel_login();
        let (session, node) = self.drop_session();
        self.publish();
        self.delete_session().await;
        let (Some(session), Some(node)) = (session, node) else {
            return;
        };
        let path = format!("/v1/node-sessions/{}", node.node_session_id);
        let token = Secret::new(&session.token);
        // The lease ends on its own when the center cannot be told.
        let _ = self
            .send(&session.center, Some(&token), "DELETE", &path, None)
            .await;
    }

    /// Chooses the center; an account of another one is signed out first.
    pub(crate) async fn set_center(self: &Rc<Self>, choice: CenterChoice) -> Result<(), CoreError> {
        let choice = center::checked(choice)?;
        self.cancel_login();
        let other = self
            .state
            .borrow()
            .session
            .as_ref()
            .is_some_and(|session| !center::allows(&choice, &session.center));
        if other {
            self.logout().await;
        }
        let last_region = {
            let mut state = self.state.borrow_mut();
            state.choice = Some(choice.clone());
            state.last_region
        };
        self.kv
            .set_json(CENTER_KEY, &SavedCenter::of(&choice, last_region));
        self.publish();
        Ok(())
    }

    /// The region the official centers recommend for this device.
    async fn recommended_region(&self) -> Option<Region> {
        let ask = |center: &'static str| -> LocalFuture<'_, Option<Region>> {
            Box::pin(async move {
                let answer = self
                    .send_within(
                        center,
                        None,
                        "GET",
                        "/v1/client/bootstrap",
                        None,
                        Duration::from_millis(1500),
                    )
                    .await
                    .ok()?;
                serde_json::from_value(answer.get("recommended_region")?.clone()).ok()
            })
        };
        let mut cn = ask(center::CN_CENTER);
        let mut global = ask(center::GLOBAL_CENTER);
        let (mut cn_done, mut global_done) = (false, false);
        std::future::poll_fn(move |cx| {
            for (future, done) in [(&mut cn, &mut cn_done), (&mut global, &mut global_done)] {
                if !*done && let std::task::Poll::Ready(region) = future.as_mut().poll(cx) {
                    *done = true;
                    if region.is_some() {
                        return std::task::Poll::Ready(region);
                    }
                }
            }
            if cn_done && global_done {
                std::task::Poll::Ready(None)
            } else {
                std::task::Poll::Pending
            }
        })
        .await
    }

    async fn supports_login(&self, center: &str) -> Result<bool, CoreError> {
        match self
            .send(center, None, "GET", "/v1/auth/providers", None)
            .await
        {
            Ok(options) => {
                let on = |key: &str| options.get(key).and_then(Value::as_bool) == Some(true);
                Ok(on("authing_enabled") && on("native_login_enabled"))
            }
            Err(error) if error.status == 404 => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    async fn login_center(&self) -> Result<String, CoreError> {
        let choice = self.choice();
        let candidates = match choice {
            CenterChoice::Auto => {
                let last = self.state.borrow().last_region;
                let region = self
                    .recommended_region()
                    .await
                    .or(last)
                    .unwrap_or(Region::Cn);
                vec![
                    region.center().to_owned(),
                    region.other().center().to_owned(),
                ]
            }
            CenterChoice::Cn => vec![center::CN_CENTER.to_owned()],
            CenterChoice::Global => vec![center::GLOBAL_CENTER.to_owned()],
            CenterChoice::Custom { url } => vec![url],
        };
        let mut failure = None;
        for center in candidates {
            match self.supports_login(&center).await {
                Ok(true) => return Ok(center),
                Ok(false) => {}
                Err(error) => failure = Some(error),
            }
        }
        Err(failure.unwrap_or_else(|| {
            CoreError::new(
                "core_account_unsupported",
                "This service does not support client browser sign-in.",
                false,
            )
        }))
    }

    /// Starts a sign-in (PKCE).
    pub(crate) async fn begin_login(
        self: &Rc<Self>,
        redirect_uri: &str,
    ) -> Result<LoginRequest, CoreError> {
        let redirect = login::checked_redirect(redirect_uri)?;
        self.logout().await;
        let attempt = {
            let mut state = self.state.borrow_mut();
            state.attempt += 1;
            state.signing_in = true;
            state.error = None;
            state.attempt
        };
        self.publish();
        let found = self.login_center().await;
        if self.state.borrow().attempt != attempt {
            return Err(superseded());
        }
        self.state.borrow_mut().signing_in = false;
        let center = match found {
            Ok(center) => center,
            Err(error) => {
                self.set_error(error.clone());
                return Err(error);
            }
        };
        let (state_secret, verifier) = (time::random_secret(), time::random_secret());
        let mut url = url::Url::parse(&format!("{center}/v1/auth/authorize"))
            .map_err(|_| CoreError::invalid_input("The service URL is invalid."))?;
        url.query_pairs_mut()
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("state", &state_secret)
            .append_pair("code_challenge", &login::challenge(&verifier));
        let expires_at_ms = self.now_ms() + LOGIN_TIMEOUT.as_secs_f64() * 1000.0;
        self.state.borrow_mut().login = Some(PendingLogin {
            state: state_secret,
            verifier: Secret::new(&verifier),
            redirect,
            center,
            expires: Deadline::after(LOGIN_TIMEOUT),
        });
        let account = Rc::downgrade(self);
        time::spawn_local(async move {
            time::sleep(LOGIN_TIMEOUT).await;
            if let Some(account) = account.upgrade()
                && account.state.borrow().attempt == attempt
                && account.state.borrow().login.is_some()
            {
                account.cancel_login();
                account.set_error(login_expired());
            }
        });
        self.publish();
        Ok(LoginRequest {
            url: url.into(),
            expires_at_ms,
        })
    }

    /// Gives a started sign-in up.
    pub(crate) fn cancel_login(&self) {
        {
            let mut state = self.state.borrow_mut();
            state.attempt += 1;
            state.login = None;
            state.signing_in = false;
        }
        self.publish();
    }

    /// The number of the current sign-in, and whether it still waits for the browser.
    pub(crate) fn waiting_login(&self) -> (u64, bool) {
        let state = self.state.borrow();
        (state.attempt, state.login.is_some())
    }

    /// Ends a sign-in with the address the browser came back to; each can be used once.
    pub(crate) async fn complete_login(
        self: &Rc<Self>,
        callback_url: &str,
    ) -> Result<(), CoreError> {
        let (attempt, callback, pending) = {
            let mut state = self.state.borrow_mut();
            let Some(pending) = state.login.as_ref() else {
                return Err(CoreError::new(
                    "core_login_not_pending",
                    "No sign-in is waiting. Start sign-in again.",
                    false,
                ));
            };
            if pending.expires.passed() {
                state.login = None;
                drop(state);
                self.publish();
                return Err(login_expired());
            }
            // A forged or foreign address leaves the attempt waiting for the real one.
            let callback = login::parse_callback(callback_url, &pending.redirect, &pending.state)
                .ok_or_else(|| {
                CoreError::new(
                    "core_login_invalid",
                    "The sign-in callback is invalid. Start sign-in again.",
                    false,
                )
            })?;
            let pending = state.login.take().ok_or_else(superseded)?;
            state.signing_in = true;
            (state.attempt, callback, pending)
        };
        let outcome = self.exchange(attempt, callback, &pending).await;
        if self.state.borrow().attempt != attempt {
            return Err(superseded());
        }
        self.state.borrow_mut().signing_in = false;
        match outcome {
            Ok(saved) => {
                if let Some(region) = Region::of(&saved.center) {
                    self.state.borrow_mut().last_region = Some(region);
                    self.kv
                        .set_json(CENTER_KEY, &SavedCenter::of(&self.choice(), Some(region)));
                }
                self.start_session(saved);
                self.save_session().await;
                Ok(())
            }
            Err(error) => {
                self.set_error(error.clone());
                Err(error)
            }
        }
    }

    async fn exchange(
        &self,
        attempt: u64,
        callback: Callback,
        pending: &PendingLogin,
    ) -> Result<SavedSession, CoreError> {
        let code = match callback {
            Callback::Code(code) => code,
            Callback::Refused(code) => return Err(login::refusal(&code)),
        };
        self.publish();
        let body = json!({ "code": code, "code_verifier": pending.verifier.expose() });
        let answer = self
            .send(
                &pending.center,
                None,
                "POST",
                "/v1/auth/client/exchange",
                Some(&body),
            )
            .await?;
        if self.state.borrow().attempt != attempt {
            return Err(superseded());
        }
        session_of(&pending.center, &answer, self.now_ms())
    }

    /// Records what the user looks at; phones let the link go in the background.
    pub(crate) fn set_presence(&self, presence: Presence) {
        let (link, bulk, was_suspended, suspended, host) = {
            let mut state = self.state.borrow_mut();
            let was = state.suspended;
            state.suspended = self.env.suspend_in_background && !presence.visible;
            let host = presence
                .server_id
                .as_ref()
                .and_then(|server| state.relay_hosts.get(server))
                .cloned();
            state.presence = Some(presence.clone());
            let bulk = (state.suspended && !was)
                .then(|| state.bulk.take())
                .flatten();
            (state.link.clone(), bulk, was, state.suspended, host)
        };
        if let Some(bulk) = bulk {
            bulk.stop();
        }
        let Some(link) = link else { return };
        link.set_presence(HubPresence {
            visible: presence.visible,
            host,
            agent: presence.agent_id,
            terminal: presence.terminal_id,
        });
        if suspended {
            link.pause();
        } else if presence.visible {
            if was_suspended {
                link.start();
                let mut state = self.state.borrow_mut();
                state.next_renew = None;
                state.next_registration = None;
                state.parked = false;
            }
            link.verify();
            self.wake.notify();
        }
        self.publish();
    }

    pub(crate) fn suspended(&self) -> bool {
        self.state.borrow().suspended
    }
}

/// The session an exchange or a renewal answered.
fn session_of(center: &str, answer: &Value, now_ms: f64) -> Result<SavedSession, CoreError> {
    let invalid = || {
        CoreError::new(
            "core_account_invalid_answer",
            "The service returned an invalid login session.",
            false,
        )
    };
    let user = answer.get("user").ok_or_else(invalid)?;
    let text = |key: &str| {
        user.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
    };
    let contact = text("email")
        .or_else(|| text("phone_number"))
        .ok_or_else(invalid)?;
    let token = answer
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|token| !token.is_empty())
        .ok_or_else(invalid)?;
    let expires_in = answer
        .get("expires_in")
        .and_then(Value::as_f64)
        .filter(|seconds| seconds.is_finite() && *seconds > 0.0)
        .ok_or_else(invalid)?;
    Ok(SavedSession {
        center: center.to_owned(),
        token: token.to_owned(),
        expires_ms: now_ms + expires_in * 1000.0,
        name: text("display_name").unwrap_or(contact).to_owned(),
        user_id: user.get("id").and_then(Value::as_str).map(str::to_owned),
        node_session_id: None,
    })
}
