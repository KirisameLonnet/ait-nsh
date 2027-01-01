//! An in-memory account center: the HTTP API the account uses, with real device-proof checks.

use std::cell::RefCell;
use std::collections::{HashSet, VecDeque};
use std::rc::Rc;

use ait_wire::device_proof::{DEVICE_PROOF_HEADER, DeviceProof, ProofPurpose};
use ait_wire::hub::HubLane;
use serde_json::{Value, json};

use crate::bridge::LocalFuture;
use crate::net::http::{HttpClient, HttpFailure, HttpRequest, HttpResponse};
use crate::time::base64url_encode;

/// The clock of the tests at their start, in epoch milliseconds.
pub(crate) const EPOCH_MS: f64 = 1_800_000_000_000.0;

/// One request the center received.
#[derive(Clone)]
pub(crate) struct Recorded {
    pub(crate) method: String,
    pub(crate) url: String,
    pub(crate) authorization: Option<String>,
    pub(crate) proof: Option<String>,
    pub(crate) body: Value,
}

#[derive(Default)]
struct State {
    requests: Vec<Recorded>,
    /// Answers given instead of the usual one, by the path's suffix.
    overrides: VecDeque<(String, u16, Value)>,
    /// Paths that never answer.
    hanging: Vec<String>,
    tokens: HashSet<String>,
    token_lifetime_secs: u64,
    issued: u32,
    node_sessions: u32,
    hub_features: Vec<String>,
    public_keys: Vec<[u8; 65]>,
    registration_ticket: bool,
}

/// A center answering in memory.
#[derive(Clone)]
pub(crate) struct FakeCenter {
    state: Rc<RefCell<State>>,
    /// Tickets issued and not yet used, shared with the Hub.
    pub(crate) tickets: Rc<RefCell<HashSet<String>>>,
}

/// A JWT-shaped bearer of one OIDC login.
pub(crate) fn token(serial: u32, expires_secs: u64) -> String {
    let claims = json!({
        "sub": "user-1", "oidc_session": "oidc-1", "exp": expires_secs, "serial": serial,
    });
    format!("h.{}.sig", base64url_encode(claims.to_string().as_bytes()))
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "test times are positive"
)]
fn now_secs(started: tokio::time::Instant) -> u64 {
    (EPOCH_MS / 1000.0) as u64 + started.elapsed().as_secs()
}

impl FakeCenter {
    pub(crate) fn new() -> Self {
        let center = Self {
            state: Rc::default(),
            tickets: Rc::default(),
        };
        {
            let mut state = center.state.borrow_mut();
            state.token_lifetime_secs = 30 * 24 * 3600;
            state.hub_features = ["lease", "hosts", "state", "credit", "download", "bulk"]
                .map(str::to_owned)
                .to_vec();
            state.registration_ticket = true;
        }
        center
    }

    /// Answers the next request whose path ends with `suffix` with `status` and `body`.
    pub(crate) fn answer(&self, suffix: &str, status: u16, body: Value) {
        self.state
            .borrow_mut()
            .overrides
            .push_back((suffix.to_owned(), status, body));
    }

    pub(crate) fn hang(&self, suffix: &str) {
        self.state.borrow_mut().hanging.push(suffix.to_owned());
    }

    pub(crate) fn set_token_lifetime(&self, secs: u64) {
        self.state.borrow_mut().token_lifetime_secs = secs;
    }

    pub(crate) fn set_hub_features(&self, features: &[&str]) {
        self.state.borrow_mut().hub_features = features.iter().map(|f| (*f).to_owned()).collect();
    }

    pub(crate) fn without_registration_ticket(&self) {
        self.state.borrow_mut().registration_ticket = false;
    }

    pub(crate) fn requests(&self) -> Vec<Recorded> {
        self.state.borrow().requests.clone()
    }

    /// How often `method` was asked of a path ending with `suffix`.
    pub(crate) fn count(&self, method: &str, suffix: &str) -> usize {
        self.state
            .borrow()
            .requests
            .iter()
            .filter(|r| r.method == method && r.url.ends_with(suffix))
            .count()
    }

    fn issue_ticket(&self) -> String {
        let mut state = self.state.borrow_mut();
        state.issued += 1;
        let ticket = format!("{:064x}", u64::from(state.issued) + 0xabc_0000);
        self.tickets.borrow_mut().insert(ticket.clone());
        ticket
    }

    fn login(&self, started: tokio::time::Instant) -> Value {
        let mut state = self.state.borrow_mut();
        state.issued += 1;
        let lifetime = state.token_lifetime_secs;
        let bearer = token(state.issued, now_secs(started) + lifetime);
        state.tokens.insert(bearer.clone());
        json!({
            "access_token": bearer,
            "expires_in": lifetime,
            "user": { "id": "u-1", "display_name": "Ada", "email": "ada@example.com" },
        })
    }

    fn check_proof(&self, request: &Recorded) -> bool {
        let Some(proof) = request.proof.as_deref() else {
            return false;
        };
        let Ok(proof) = DeviceProof::parse(proof) else {
            return false;
        };
        let text = |key: &str| request.body.get(key).and_then(Value::as_str).unwrap_or("");
        let path = request.url.split("/v1/").nth(1).unwrap_or_default();
        let session = path
            .strip_prefix("node-sessions/")
            .and_then(|rest| rest.strip_suffix("/hub-tickets"));
        let purpose = match session {
            Some(node_session_id) => ProofPurpose::Ticket {
                node_session_id,
                lane: if text("lane") == "bulk" {
                    HubLane::Bulk
                } else {
                    HubLane::Main
                },
            },
            None => ProofPurpose::Register {
                installation_id: text("installation_id"),
                registration_id: text("registration_id"),
                device_name: text("display_name"),
            },
        };
        if proof.verify(purpose).is_err() {
            return false;
        }
        if session.is_none() {
            self.state.borrow_mut().public_keys.push(proof.public_key);
        }
        true
    }

    fn route(&self, request: &Recorded, started: tokio::time::Instant) -> (u16, Value) {
        let path = request
            .url
            .split_once("/v1/")
            .map_or("", |(_, path)| path)
            .to_owned();
        let authorized = request
            .authorization
            .as_deref()
            .and_then(|value| value.strip_prefix("Bearer "))
            .is_some_and(|bearer| self.state.borrow().tokens.contains(bearer));
        let public = matches!(
            path.as_str(),
            "client/bootstrap" | "auth/providers" | "auth/client/exchange"
        );
        if !public && !authorized {
            return (
                401,
                json!({ "error": { "code": "unauthorized", "message": "no" } }),
            );
        }
        let features = self.state.borrow().hub_features.clone();
        if (path == "nodes/register" || path.ends_with("/hub-tickets"))
            && !self.check_proof(request)
        {
            return (
                403,
                json!({ "error": { "code": "bad_proof", "message": "bad proof" } }),
            );
        }
        let ticket_grant = |ticket: String| {
            json!({
                "hub_ticket": ticket, "hub_path": "/v1/hub", "protocol": "ait-hub-v1",
                "hub_features": features.clone(),
            })
        };
        match (request.method.as_str(), path.as_str()) {
            ("GET", "client/bootstrap") => (200, json!({ "recommended_region": "cn" })),
            ("GET", "auth/providers") => (
                200,
                json!({
                    "authing_enabled": true, "native_login_enabled": true,
                    "session_refresh_enabled": true,
                }),
            ),
            ("POST", "auth/client/exchange" | "auth/refresh") => (200, self.login(started)),
            ("POST", "nodes/register") => {
                let with_ticket = self.state.borrow().registration_ticket;
                let session = {
                    let mut state = self.state.borrow_mut();
                    state.node_sessions += 1;
                    state.node_sessions
                };
                let mut body = json!({
                    "node_id": "00000000-0000-4000-8000-000000000001",
                    "node_session_id": format!("ns-{session}"),
                    "host_id": null, "control_required": false,
                    "hub_features": features.clone(),
                });
                if with_ticket {
                    body["hub_ticket"] = json!(self.issue_ticket());
                    body["hub_path"] = json!("/v1/hub");
                    body["hub_ep"] = json!("access");
                    body["hub_expires_in_seconds"] = json!(30);
                }
                (200, body)
            }
            ("POST", path) if path.ends_with("/hub-tickets") => {
                (200, ticket_grant(self.issue_ticket()))
            }
            ("POST", path) if path.ends_with("/renew") => (200, json!({})),
            ("DELETE", _) => (204, Value::Null),
            ("GET", "nodes") => (
                200,
                json!([
                    { "id": "00000000-0000-4000-8000-000000000001", "display_name": "This",
                      "platform": "linux", "host_id": null },
                    { "id": "00000000-0000-4000-8000-000000000002", "display_name": "Phone",
                      "platform": "ios", "host_id": null },
                    { "id": "00000000-0000-4000-8000-000000000003", "display_name": "Box",
                      "platform": "linux", "host_id": "h-1" },
                ]),
            ),
            _ => (200, json!({ "ok": true, "path": path })),
        }
    }
}

impl HttpClient for FakeCenter {
    fn send(
        &self,
        request: HttpRequest,
    ) -> LocalFuture<'static, Result<HttpResponse, HttpFailure>> {
        let header = |name: &str| {
            request
                .headers
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.clone())
        };
        let recorded = Recorded {
            method: request.method.clone(),
            url: request.url.clone(),
            authorization: header("Authorization"),
            proof: header(DEVICE_PROOF_HEADER),
            body: request
                .body
                .as_deref()
                .and_then(|body| serde_json::from_slice(body).ok())
                .unwrap_or(Value::Null),
        };
        let center = self.clone();
        let started = *STARTED.with(Clone::clone).borrow();
        Box::pin(async move {
            let (hang, given) = {
                let mut state = center.state.borrow_mut();
                state.requests.push(recorded.clone());
                let hang = state.hanging.iter().any(|s| recorded.url.ends_with(s));
                let given = state
                    .overrides
                    .iter()
                    .position(|(suffix, _, _)| recorded.url.ends_with(suffix))
                    .and_then(|index| state.overrides.remove(index));
                (hang, given)
            };
            if hang {
                std::future::pending::<()>().await;
            }
            // A round trip, so concurrent calls overlap as real ones do.
            tokio::time::sleep(std::time::Duration::from_millis(5)).await; // virtual time
            let (status, body) = match given {
                Some((_, status, body)) => (status, body),
                None => center.route(&recorded, started),
            };
            Ok(HttpResponse {
                status,
                body: if body.is_null() {
                    Vec::new()
                } else {
                    body.to_string().into_bytes()
                },
            })
        })
    }
}

thread_local! {
    static STARTED: Rc<RefCell<tokio::time::Instant>> =
        Rc::new(RefCell::new(tokio::time::Instant::now()));
}

/// Starts the test clock; [`clock`] counts from here.
pub(crate) fn start_clock() {
    STARTED.with(|started| *started.borrow_mut() = tokio::time::Instant::now());
}

/// Epoch milliseconds that the paused clock moves.
pub(crate) fn clock() -> f64 {
    let elapsed = STARTED.with(|started| started.borrow().elapsed());
    EPOCH_MS + elapsed.as_secs_f64() * 1000.0
}
