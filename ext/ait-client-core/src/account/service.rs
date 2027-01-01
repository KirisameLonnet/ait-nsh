//! The center's API with the account's credentials: device proofs, the node lease, session
//! renewal and Hub tickets. Behaviour and numbers follow `account-session.ts`.

use std::rc::Weak;
use std::time::Duration;

use ait_wire::device_proof::{DEVICE_PROOF_HEADER, DeviceKind, ProofPurpose, ProofStatement};
use ait_wire::hub::{BULK_FEATURE, HUB_PATH, HUB_PROTOCOL, HubLane, REQUIRED_FEATURES};
use serde_json::{Value, json};

use super::center;
use super::login::oidc;
use super::runtime::{
    AccountRuntime, INSTALLATION_KEY, Node, RegisteredTicket, Replacement, signed_out,
};
use crate::bridge::{LocalFuture, Secret};
use crate::core::runtime::blocking;
use crate::hub::{Deadline, Ticket, TicketError, Tickets};
use crate::net::http::{HttpRequest, HttpResponse};
use crate::{AccountNode, CoreError, time};

/// How often the lease and the session are looked at.
const TICK: Duration = Duration::from_secs(2);
const HTTP_TIMEOUT: Duration = Duration::from_secs(5);
/// A ticket asked for during startup waits this long for the registration.
const NODE_WAIT: Duration = Duration::from_secs(10);
/// Use a registration's ticket only while comfortably inside its lifetime.
const TICKET_MARGIN_SECS: u64 = 5;
const LEASE_PERIOD: Duration = Duration::from_secs(20);
/// The console's renewal window; the center coalesces exchanges for one minute.
const LOGIN_RENEW_WINDOW_MS: f64 = 7.0 * 24.0 * 60.0 * 60_000.0;
const LOGIN_RENEW_COOLDOWN_MS: f64 = 60_000.0;
const MAX_MESSAGE: usize = 500;

/// An answer that is not a success. `status` is 0 when none came.
#[derive(Debug, Clone)]
pub(crate) struct ApiError {
    pub(crate) status: u16,
    pub(crate) code: String,
    pub(crate) message: String,
    server_time: Option<i64>,
}

impl ApiError {
    fn local(error: CoreError) -> Self {
        Self {
            status: 0,
            code: error.code,
            message: error.message,
            server_time: None,
        }
    }

    fn node_expired(&self) -> bool {
        matches!(
            self.code.as_str(),
            "node_session_expired" | "registration_expired"
        )
    }
}

impl From<ApiError> for CoreError {
    fn from(error: ApiError) -> Self {
        let retryable = error.status == 0 || error.status == 429 || error.status >= 500;
        Self::new(error.code, error.message, retryable)
    }
}

fn retry_delay(failures: u32) -> Duration {
    let ms = 30_000_u32.min(1_000 << failures.min(5));
    let jitter = f64::from(uuid::Uuid::new_v4().as_bytes()[0]) / 255.0;
    Duration::from_millis(u64::from(ms)).mul_f64(0.8 + jitter * 0.4)
}

const fn device_kind() -> DeviceKind {
    if cfg!(target_arch = "wasm32") {
        DeviceKind::Web
    } else if cfg!(any(target_os = "ios", target_os = "android")) {
        DeviceKind::Mobile
    } else {
        DeviceKind::Desktop
    }
}

fn platform_name() -> &'static str {
    if cfg!(target_arch = "wasm32") {
        "web"
    } else {
        match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            other => other,
        }
    }
}

fn signed_path(path: &str) -> bool {
    path == "/v1/nodes/register" || path.ends_with("/hub-tickets")
}

/// Refuses a center that lacks a feature this client requires.
fn required_features(answer: &Value) -> Result<Vec<String>, ApiError> {
    let advertised: Vec<String> = answer
        .get("hub_features")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    let missing: Vec<&str> = REQUIRED_FEATURES
        .iter()
        .chain([&BULK_FEATURE])
        .copied()
        .filter(|feature| !advertised.iter().any(|name| name == feature))
        .collect();
    if missing.is_empty() {
        return Ok(advertised);
    }
    Err(ApiError::local(CoreError::new(
        "core_account_unsupported",
        format!(
            "The account service is too old for this app (missing Hub features: {}). Update the service.",
            missing.join(", ")
        ),
        false,
    )))
}

fn ticket_of(answer: &Value) -> Option<Secret> {
    answer
        .get("hub_ticket")
        .and_then(Value::as_str)
        .filter(|ticket| ticket.len() == 64 && ticket.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(Secret::new)
}

/// Whether TSX may call `path`: the center's API, but nothing that answers with a credential.
pub(crate) fn checked_path(method: &str, path: &str) -> Result<(), CoreError> {
    let lower = path.to_ascii_lowercase();
    let route = lower.split('?').next().unwrap_or_default();
    let allowed = matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE")
        && path.starts_with("/v1/")
        && !path
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\' || c == '#')
        && !route.contains("..")
        && !route.contains("//")
        && !route.contains('%')
        && !route.contains("://")
        && !route.starts_with("/v1/auth/client")
        && !route.starts_with("/v1/auth/refresh")
        && !route.starts_with("/v1/auth/device/token")
        && !route.starts_with("/v1/nodes/register")
        && !route.ends_with("/hub-tickets")
        && !route.ends_with("/hub-tickets/");
    if allowed {
        Ok(())
    } else {
        Err(CoreError::invalid_input(
            "`path` must be a `/v1/` path of the service's public API.",
        ))
    }
}

impl AccountRuntime {
    /// One request to `center`; the answer's JSON, or why it failed.
    pub(crate) async fn send(
        &self,
        center: &str,
        token: Option<&Secret>,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, ApiError> {
        self.send_within(center, token, method, path, body, HTTP_TIMEOUT)
            .await
    }

    pub(crate) async fn send_within(
        &self,
        center: &str,
        token: Option<&Secret>,
        method: &str,
        path: &str,
        body: Option<&Value>,
        timeout: Duration,
    ) -> Result<Value, ApiError> {
        let url = format!("{center}{path}");
        // The credential must not leave the center: the joined address is checked again.
        let same = url::Url::parse(&url)
            .ok()
            .zip(url::Url::parse(center).ok())
            .is_some_and(|(url, center)| {
                url.origin() == center.origin() && url.path().starts_with(center.path())
            });
        if !same {
            return Err(ApiError::local(CoreError::invalid_input(
                "The request would leave the service.",
            )));
        }
        let mut headers = vec![("Content-Type", "application/json".to_owned())];
        if signed_path(path)
            && let Some(proof) = self.device_proof(path, body).await
        {
            headers.push((DEVICE_PROOF_HEADER, proof));
        }
        if let Some(token) = token {
            headers.push(("Authorization", format!("Bearer {}", token.expose())));
        }
        let request = HttpRequest {
            method: method.to_owned(),
            url,
            headers,
            body: body.map(|body| body.to_string().into_bytes()),
            timeout,
        };
        // The client has its own timeout; this one also holds for a client that hangs.
        let response = time::timeout(timeout, self.env.http.send(request))
            .await
            .map_err(|()| {
                ApiError::local(CoreError::timeout("The service did not answer in time."))
            })?
            .map_err(|failure| ApiError::local(CoreError::offline(failure.to_string())))?;
        answer(&response, token)
    }

    async fn device_key(&self) -> ait_wire::device_proof::DeviceKey {
        let known = self.state.borrow().key.clone();
        if let Some((key, _)) = known {
            return key;
        }
        let secrets = self.secrets.clone();
        let loaded = blocking(move || secrets.load_or_create_device_key())
            .await
            .unwrap_or_else(|| (ait_wire::device_proof::DeviceKey::generate(), false));
        let mut state = self.state.borrow_mut();
        state.key.get_or_insert(loaded).0.clone()
    }

    fn installation_id(&self) -> String {
        self.kv
            .get_json::<String>(INSTALLATION_KEY)
            .unwrap_or_else(|| {
                let id = uuid::Uuid::new_v4().to_string();
                self.kv.set_json(INSTALLATION_KEY, &id);
                id
            })
    }

    fn device_name(&self) -> String {
        let name = self
            .options
            .device_name
            .as_deref()
            .unwrap_or_default()
            .replace(['\n', '\r'], " ");
        let name: String = name.trim().chars().take(120).collect();
        if name.is_empty() {
            format!("Ait on {}", platform_name())
        } else {
            name
        }
    }

    async fn device_proof(&self, path: &str, body: Option<&Value>) -> Option<String> {
        let key = self.device_key().await;
        let text = |name: &str| body.and_then(|body| body.get(name)).and_then(Value::as_str);
        let installation = self.installation_id();
        let device_name = self.device_name();
        let session = path
            .strip_prefix("/v1/node-sessions/")
            .and_then(|rest| rest.strip_suffix("/hub-tickets"));
        let purpose = match session {
            Some(node_session_id) => ProofPurpose::Ticket {
                node_session_id,
                lane: if text("lane") == Some("bulk") {
                    HubLane::Bulk
                } else {
                    HubLane::Main
                },
            },
            None => ProofPurpose::Register {
                installation_id: &installation,
                registration_id: text("registration_id")?,
                device_name: &device_name,
            },
        };
        let offset = self.state.borrow().proof_offset;
        #[expect(
            clippy::cast_possible_truncation,
            reason = "Unix seconds are far inside the range"
        )]
        let at = (self.now_ms() / 1000.0) as i64 + offset;
        let nonce = uuid::Uuid::new_v4().to_string();
        let proof = key
            .prove(&ProofStatement {
                purpose,
                kind: device_kind(),
                at: u64::try_from(at).ok()?,
                nonce: &nonce,
            })
            .ok()?;
        Some(proof.header_value())
    }

    fn current_login(&self) -> Result<(String, Secret), ApiError> {
        self.state
            .borrow()
            .session
            .as_ref()
            .map(|session| (session.center.clone(), Secret::new(&session.token)))
            .ok_or_else(|| ApiError::local(signed_out()))
    }

    /// A call with the account's credentials. A rejected login signs this device out.
    pub(crate) async fn api(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, ApiError> {
        let generation = self.generation();
        self.ensure_fresh().await;
        let (center, token) = self.current_login()?;
        let mut result = self.send(&center, Some(&token), method, path, body).await;
        if let Err(error) = &result
            && generation == self.generation()
        {
            let (_, latest) = self.current_login()?;
            // A request can outlive the bearer it used.
            let renewed = error.status == 401 && latest.expose() != token.expose();
            let skewed =
                error.status == 403 && error.code == "device_proof_clock_skew" && signed_path(path);
            if skewed && let Some(server_time) = error.server_time.filter(|time| *time >= 0) {
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "Unix seconds are far inside the range"
                )]
                let now = (self.now_ms() / 1000.0) as i64;
                // Signed again once; neither the system clock nor expiries use the offset.
                self.state.borrow_mut().proof_offset = server_time - now;
                result = self.send(&center, Some(&latest), method, path, body).await;
            } else if renewed {
                result = self.send(&center, Some(&latest), method, path, body).await;
            }
        }
        match result {
            Ok(value) if generation == self.generation() => Ok(value),
            Ok(_) => Err(ApiError::local(CoreError::new(
                "core_cancelled",
                "The account changed. Try again.",
                false,
            ))),
            Err(error) => {
                if error.status == 401 && generation == self.generation() {
                    self.expire(error.clone().into()).await;
                }
                Err(error)
            }
        }
    }

    /// Renews an OIDC login that is near its end; concurrent callers share one renewal.
    async fn ensure_fresh(&self) {
        loop {
            let version = self.changed.version();
            let due = {
                let state = self.state.borrow();
                let now = self.now_ms();
                state.session.as_ref().is_some_and(|session| {
                    now >= state.next_login_renew_ms
                        && session.expires_ms > now
                        && session.expires_ms - now <= LOGIN_RENEW_WINDOW_MS
                        && oidc(&session.token).is_some()
                })
            };
            if self.state.borrow().refreshing {
                self.changed.after(version).await;
                continue;
            }
            if !due {
                return;
            }
            self.state.borrow_mut().refreshing = true;
            self.renew_login().await;
            self.state.borrow_mut().refreshing = false;
            self.publish();
            return;
        }
    }

    async fn renew_login(&self) {
        let generation = self.generation();
        let Ok((center, token)) = self.current_login() else {
            return;
        };
        let providers = self
            .send(&center, None, "GET", "/v1/auth/providers", None)
            .await;
        let mut sent_bearer = false;
        let outcome = match providers {
            Ok(providers)
                if providers
                    .get("session_refresh_enabled")
                    .and_then(Value::as_bool)
                    != Some(true) =>
            {
                self.state.borrow_mut().next_login_renew_ms = f64::INFINITY;
                return;
            }
            Ok(_) => {
                sent_bearer = true;
                self.send(&center, Some(&token), "POST", "/v1/auth/refresh", None)
                    .await
            }
            Err(error) => Err(error),
        };
        if generation != self.generation() {
            return;
        }
        match outcome {
            Ok(answer) if self.replace_login(&answer) => self.save_session().await,
            Err(error) if error.status == 404 || error.code == "session_refresh_unavailable" => {
                self.state.borrow_mut().next_login_renew_ms = f64::INFINITY;
            }
            Err(error)
                if sent_bearer
                    && error.status == 401
                    && error.code != "authing_invalid_response" =>
            {
                self.expire(error.into()).await;
            }
            // A transient failure must not interrupt a login that still holds.
            _ => {
                let now = self.now_ms();
                let mut state = self.state.borrow_mut();
                let left = state
                    .session
                    .as_ref()
                    .map_or(0.0, |session| session.expires_ms - now);
                let delay = retry_delay(state.login_failures).as_secs_f64() * 1000.0;
                state.login_failures += 1;
                state.next_login_renew_ms = now + delay.min(left / 2.0);
            }
        }
    }

    /// Takes a renewed bearer of the same login.
    fn replace_login(&self, answer: &Value) -> bool {
        let Some(next_token) = answer.get("access_token").and_then(Value::as_str) else {
            return false;
        };
        let user = answer
            .get("user")
            .and_then(|user| user.get("id"))
            .and_then(Value::as_str);
        let now = self.now_ms();
        let mut state = self.state.borrow_mut();
        let Some(session) = state.session.as_mut() else {
            return false;
        };
        let (Some(current), Some(next)) = (oidc(&session.token), oidc(next_token)) else {
            return false;
        };
        #[expect(
            clippy::cast_precision_loss,
            reason = "expiries are far inside exact range"
        )]
        let expires = next.expires_ms as f64;
        if next.subject != current.subject
            || next.session != current.session
            || next.expires_ms < current.expires_ms
            || expires <= now
            || session
                .user_id
                .as_deref()
                .is_some_and(|id| user != Some(id))
        {
            return false;
        }
        next_token.clone_into(&mut session.token);
        session.expires_ms = expires;
        let remaining = expires - now;
        state.login_failures = 0;
        // A reissue without an extension needs another chance before the deadline.
        state.next_login_renew_ms = now + (remaining / 2.0).max(5_000.0);
        if next.expires_ms > current.expires_ms {
            // A Hub lease alone cannot advance the node's bearer expiry.
            state.renew_auth = true;
            state.next_renew = None;
            state.next_login_renew_ms = now + LOGIN_RENEW_COOLDOWN_MS;
        }
        true
    }

    /// The center renews the node session while the link is attached or in grace (`lease`).
    fn leased_by_hub(&self) -> bool {
        let center = self
            .state
            .borrow()
            .session
            .as_ref()
            .map(|session| session.center.clone());
        center.is_some() && self.link().and_then(|link| link.center_url()) == center
    }

    async fn register(&self) -> Result<(), ApiError> {
        let generation = self.generation();
        if self.state.borrow().replacement == Replacement::Pending {
            let secrets = self.secrets.clone();
            let key = blocking(move || secrets.rotate_device_key())
                .await
                .unwrap_or_else(|| (ait_wire::device_proof::DeviceKey::generate(), false));
            self.kv
                .set_json(INSTALLATION_KEY, &uuid::Uuid::new_v4().to_string());
            let mut state = self.state.borrow_mut();
            state.key = Some(key);
            state.registration_id = uuid::Uuid::new_v4().to_string();
            state.replacement = Replacement::Replaced;
        }
        let token_before = self.current_login()?.1;
        let registration_id = self.state.borrow().registration_id.clone();
        let body = json!({
            "registration_id": registration_id,
            "installation_id": self.installation_id(),
            "display_name": self.device_name(),
            "platform": platform_name(),
            "app_version": self.options.client_version,
            "runtime": null,
        });
        let answer = self.api("POST", "/v1/nodes/register", Some(&body)).await?;
        let features = required_features(&answer)?;
        let text = |key: &str| answer.get(key).and_then(Value::as_str).map(str::to_owned);
        let (Some(node_id), Some(node_session_id)) = (text("node_id"), text("node_session_id"))
        else {
            return Err(ApiError::local(CoreError::new(
                "core_account_invalid_answer",
                "The service returned an invalid registration.",
                false,
            )));
        };
        let ticket = (answer.get("hub_ep").and_then(Value::as_str) == Some("access")
            && answer.get("hub_path").and_then(Value::as_str) == Some(HUB_PATH))
        .then(|| ticket_of(&answer))
        .flatten()
        .map(|ticket| {
            let lifetime = answer
                .get("hub_expires_in_seconds")
                .and_then(Value::as_u64)
                .unwrap_or(30);
            RegisteredTicket {
                node_session_id: node_session_id.clone(),
                ticket,
                features,
                expires: Deadline::after(Duration::from_secs(
                    lifetime.saturating_sub(TICKET_MARGIN_SECS),
                )),
            }
        });
        let renewed = self.current_login()?.1.expose() != token_before.expose();
        if generation != self.generation() {
            return Ok(());
        }
        {
            let mut state = self.state.borrow_mut();
            if let Some(session) = state.session.as_mut() {
                session.node_session_id = Some(node_session_id.clone());
            }
            state.node = Some(Node {
                node_id,
                node_session_id,
                host_id: text("host_id"),
            });
            state.ticket = ticket;
            state.accepted = true;
            state.registration_failures = 0;
            state.next_registration = None;
            state.renew_auth = renewed;
            state.next_renew = (!renewed).then(|| Deadline::after(LEASE_PERIOD));
            state.error = None;
        }
        self.publish();
        self.save_session().await;
        Ok(())
    }

    async fn renew_lease(&self) -> Result<(), ApiError> {
        let Some(node) = self.state.borrow().node.clone() else {
            return Ok(());
        };
        let path = format!("/v1/node-sessions/{}/renew", node.node_session_id);
        self.api("POST", &path, None).await?;
        let mut state = self.state.borrow_mut();
        state.renew_auth = false;
        state.lease_retried = false;
        state.next_renew = Some(Deadline::after(LEASE_PERIOD));
        Ok(())
    }

    /// Recovers from a rejected registration or node session.
    fn node_failed(&self, error: ApiError) {
        let replace = {
            let state = self.state.borrow();
            error.status == 403
                && error.code == "device_key_mismatch"
                && state.replacement == Replacement::None
        };
        {
            let mut state = self.state.borrow_mut();
            if replace {
                // One replacement only: a second mismatch must not create more devices.
                state.replacement = Replacement::Pending;
                state.node = None;
                state.ticket = None;
                state.next_registration = None;
                state.registration_failures = 0;
            } else if error.node_expired() {
                // An expired lease is expected after a suspension: register once at once.
                let at_once = state.node.is_some() && !state.lease_retried;
                state.lease_retried = true;
                state.node = None;
                state.ticket = None;
                state.registration_id = uuid::Uuid::new_v4().to_string();
                state.next_registration =
                    (!at_once).then(|| Deadline::after(retry_delay(state.registration_failures)));
            } else if state.node.is_none() {
                if matches!(
                    error.code.as_str(),
                    "node_limit" | "core_account_unsupported" | "device_key_mismatch"
                ) {
                    state.parked = true;
                } else {
                    state.next_registration =
                        Some(Deadline::after(retry_delay(state.registration_failures)));
                    state.registration_failures += 1;
                }
            }
            if !replace {
                state.error = Some(error.into());
            }
        }
        self.wake.notify();
        self.publish();
    }

    /// One look at the login and the lease.
    async fn tick(&self) {
        let generation = self.generation();
        if self.suspended() {
            return;
        }
        let now = self.now_ms();
        let (expired, save, leftover) = {
            let mut state = self.state.borrow_mut();
            (
                state.session.as_ref().is_some_and(|s| s.expires_ms <= now),
                state.retry_save.is_some_and(Deadline::passed),
                state.stale_node_session.take(),
            )
        };
        if expired {
            self.expire(CoreError::new(
                "unauthorized",
                "Your session has expired. Sign in again.",
                false,
            ))
            .await;
            return;
        }
        if let Some(leftover) = leftover {
            // A previous process's lease; when the center cannot be told it expires.
            let path = format!("/v1/node-sessions/{leftover}");
            let _ = self.api("DELETE", &path, None).await;
        }
        self.ensure_fresh().await;
        if save {
            self.save_session().await;
        }
        if generation != self.generation() {
            return;
        }
        let due = |deadline: Option<Deadline>| deadline.is_none_or(Deadline::passed);
        let register = {
            let state = self.state.borrow();
            state.node.is_none() && !state.parked && due(state.next_registration)
        };
        if register && let Err(error) = self.register().await {
            if generation == self.generation() {
                self.node_failed(error);
            }
            return;
        }
        let renew = {
            let leased = self.leased_by_hub();
            let state = self.state.borrow();
            state.node.is_some() && due(state.next_renew) && (state.renew_auth || !leased)
        };
        if renew
            && let Err(error) = self.renew_lease().await
            && generation == self.generation()
        {
            self.node_failed(error);
        }
    }

    /// A one-use ticket for this device's Hub link; waits briefly for the registration.
    async fn open_ticket(&self, lane: HubLane) -> Result<Ticket, TicketError> {
        let failed = |status: u16, error: CoreError| TicketError {
            status: (status != 0).then_some(status),
            error,
        };
        let since = Deadline::after(NODE_WAIT);
        loop {
            let version = self.changed.version();
            let waiting = {
                let state = self.state.borrow();
                state.session.is_some() && state.node.is_none()
            };
            if !waiting || self.suspended() || since.passed() {
                break;
            }
            // Either way the loop looks again.
            let _ = time::timeout(since.left(), self.changed.after(version)).await;
        }
        let generation = self.generation();
        let (center, node, registered) = {
            let mut state = self.state.borrow_mut();
            let center = state.session.as_ref().map(|s| s.center.clone());
            let node = state.node.clone();
            let registered = if lane == HubLane::Main {
                state.ticket.take()
            } else {
                None
            };
            (center, node, registered)
        };
        let (Some(center), Some(node)) = (center, node) else {
            return Err(failed(
                0,
                CoreError::offline("Sign in and wait for this device to register."),
            ));
        };
        if let Some(registered) = registered
            && registered.node_session_id == node.node_session_id
            && !registered.expires.passed()
        {
            return Ok(Ticket {
                center_url: center,
                ticket: registered.ticket,
                features: registered.features,
            });
        }
        let path = format!("/v1/node-sessions/{}/hub-tickets", node.node_session_id);
        let body = if lane == HubLane::Bulk {
            json!({ "ep": "access", "lane": "bulk" })
        } else {
            json!({ "ep": "access" })
        };
        let grant = match self.api("POST", &path, Some(&body)).await {
            Ok(grant) => grant,
            Err(error) => {
                let status = error.status;
                // With `lease` nothing else renews the node session; its expiry surfaces here.
                if generation == self.generation()
                    && (error.node_expired() || error.code == "device_key_mismatch")
                {
                    self.node_failed(error.clone());
                }
                return Err(failed(status, error.into()));
            }
        };
        let features =
            required_features(&grant).map_err(|error| failed(0, CoreError::from(error)))?;
        let valid = grant.get("protocol").and_then(Value::as_str) == Some(HUB_PROTOCOL)
            && grant.get("hub_path").and_then(Value::as_str) == Some(HUB_PATH);
        let ticket = ticket_of(&grant).filter(|_| valid).ok_or_else(|| {
            failed(
                0,
                CoreError::new(
                    "core_account_invalid_answer",
                    "The service returned an invalid hub ticket.",
                    false,
                ),
            )
        })?;
        Ok(Ticket {
            center_url: center,
            ticket,
            features,
        })
    }

    /// The account's devices, hosts left out.
    pub(crate) async fn nodes(&self) -> Result<Vec<AccountNode>, CoreError> {
        let answer = self.api("GET", "/v1/nodes", None).await?;
        let current = self.state.borrow().node.as_ref().map(|n| n.node_id.clone());
        let hosts = self
            .link()
            .and_then(|link| link.hosts())
            .unwrap_or_default();
        let rows = answer.as_array().ok_or_else(|| {
            CoreError::new(
                "core_account_invalid_answer",
                "The service returned an invalid device list.",
                false,
            )
        })?;
        Ok(rows
            .iter()
            .filter(|row| row.get("host_id").is_none_or(Value::is_null))
            .filter_map(|row| {
                let text = |key: &str| row.get(key).and_then(Value::as_str);
                let node_id = text("id")?.to_owned();
                let current = current.as_deref() == Some(node_id.as_str());
                let online = row
                    .get("online")
                    .and_then(Value::as_bool)
                    .unwrap_or_else(|| {
                        hosts.iter().any(|host| {
                            host.node_id.as_deref() == Some(node_id.as_str())
                                && host.state != ait_wire::hub::directory::HostState::Offline
                        })
                    });
                Some(AccountNode {
                    name: text("display_name").unwrap_or_default().to_owned(),
                    platform: text("platform").unwrap_or_default().to_owned(),
                    online: online || current,
                    current,
                    node_id,
                })
            })
            .collect())
    }

    pub(crate) async fn remove_node(&self, node_id: &str) -> Result<(), CoreError> {
        let current = self.state.borrow().node.as_ref().map(|n| n.node_id.clone());
        if current.as_deref() == Some(node_id) || uuid::Uuid::parse_str(node_id).is_err() {
            return Err(CoreError::invalid_input(
                "`nodeId` must be another device of the account.",
            ));
        }
        self.api("DELETE", &format!("/v1/nodes/{node_id}"), None)
            .await?;
        // A free slot lets a parked registration go on.
        self.state.borrow_mut().parked = false;
        self.wake.notify();
        Ok(())
    }

    /// The center's API for TSX.
    pub(crate) async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, CoreError> {
        let method = method.to_ascii_uppercase();
        checked_path(&method, path)?;
        // Only an address the sign-in accepts is used.
        if let Ok((center, _)) = self.current_login() {
            center::normalize(&center)?;
        }
        Ok(self.api(&method, path, body.as_ref()).await?)
    }
}

fn answer(response: &HttpResponse, token: Option<&Secret>) -> Result<Value, ApiError> {
    if response.status == 204 {
        return Ok(Value::Null);
    }
    // A gateway may answer with HTML or nothing; the status still tells.
    let mut value: Value = serde_json::from_slice(&response.body).unwrap_or_else(|_| json!({}));
    if (200..300).contains(&response.status) {
        return Ok(value);
    }
    let error = value.get_mut("error").map(Value::take).unwrap_or_default();
    let text = |key: &str| error.get(key).and_then(Value::as_str);
    let mut message: String = text("message")
        .unwrap_or("Account service request failed.")
        .chars()
        .take(MAX_MESSAGE)
        .collect();
    if let Some(token) = token {
        message = message.replace(token.expose(), "[redacted]");
    }
    Err(ApiError {
        status: response.status,
        code: text("code").unwrap_or("request_failed").to_owned(),
        message,
        server_time: error
            .get("details")
            .and_then(|details| details.get("server_time"))
            .and_then(Value::as_i64),
    })
}

/// The tickets of the account's links.
pub(crate) struct AccountTickets(pub(crate) Weak<AccountRuntime>);

impl Tickets for AccountTickets {
    fn ticket(&self, lane: HubLane) -> LocalFuture<'static, Result<Ticket, TicketError>> {
        let account = self.0.upgrade();
        Box::pin(async move {
            let Some(account) = account else {
                return Err(TicketError {
                    status: None,
                    error: signed_out(),
                });
            };
            account.open_ticket(lane).await
        })
    }
}

/// Looks after the login and the lease of one session.
pub(crate) async fn maintain(account: Weak<AccountRuntime>, generation: u64) {
    loop {
        let Some(account) = account.upgrade() else {
            return;
        };
        if account.generation() != generation {
            return;
        }
        let version = account.wake.version();
        account.tick().await;
        if account.generation() != generation {
            return;
        }
        // Either way the loop looks again.
        let _ = time::timeout(TICK, account.wake.after(version)).await;
    }
}
