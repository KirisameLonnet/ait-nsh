use std::fmt::Write as _;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{Value, json};

use crate::account::center::{self, CN_CENTER};
use crate::account::runtime::{AccountRuntime, INSTALLATION_KEY, SESSION_ACCOUNT};
use crate::account::service::checked_path;
use crate::core::runtime::CoreRuntime;
use crate::store::kv::KvBackend;
use crate::store::secrets::{DEVICE_KEY_ACCOUNT, SecretBackend};
use crate::testkit::fake_center::EPOCH_MS;
use crate::testkit::harness::{World, local, until};
use crate::{AccountPhase, CenterChoice};

const REDIRECT: &str = "aitapp://login";
const CODE: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

fn callback(url: &str) -> String {
    let state = url::Url::parse(url)
        .expect("a URL")
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.into_owned())
        .expect("a state");
    format!("{REDIRECT}?code={CODE}&state={state}")
}

async fn sign_in(core: &Rc<CoreRuntime>) -> Rc<AccountRuntime> {
    let account = core.account().clone();
    let login = account.begin_login(REDIRECT).await.expect("started");
    account
        .complete_login(&callback(&login.url))
        .await
        .expect("signed in");
    account
}

async fn online(account: &Rc<AccountRuntime>) {
    until("the account is online", || {
        account.view().phase == AccountPhase::Online
    })
    .await;
}

fn stored(world: &World, name: &str) -> Option<String> {
    world
        .secrets
        .get_secret(name)
        .expect("readable")
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

async fn pause(seconds: u64) {
    tokio::time::sleep(Duration::from_secs(seconds)).await; // virtual time
}

#[tokio::test(start_paused = true)]
async fn a_sign_in_registers_the_device_and_keeps_its_secrets_out_of_sight() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = core.account().clone();
        assert_eq!(account.view().phase, AccountPhase::SignedOut);
        let login = account.begin_login(REDIRECT).await.expect("started");
        assert_eq!(account.view().phase, AccountPhase::SigningIn);
        assert!(
            login
                .url
                .starts_with("https://aitapp.cn/api/v1/auth/authorize?")
        );
        assert!(login.expires_at_ms > EPOCH_MS);
        account
            .complete_login(&callback(&login.url))
            .await
            .expect("signed in");
        online(&account).await;
        let view = account.view();
        assert_eq!(view.user_name.as_deref(), Some("Ada"));
        assert_eq!(view.center_url.as_deref(), Some(CN_CENTER));
        assert!(view.device_verified);
        assert_eq!(world.center.count("POST", "/v1/nodes/register"), 1);
        // The registration's ticket opened the link: none was asked for.
        assert_eq!(world.center.count("POST", "/hub-tickets"), 0);

        // The verifier matches the challenge of the address.
        let exchange = world
            .center
            .requests()
            .into_iter()
            .find(|r| r.url.ends_with("/client/exchange"))
            .expect("exchanged");
        let verifier = exchange.body["code_verifier"].as_str().expect("sent");
        assert!(login.url.contains(&super::login::challenge(verifier)));
        assert!(!login.url.contains(verifier));
        // Both take the form the original client sends: 64 lowercase hex digits.
        for secret in [verifier, query(&login.url, "state").as_str()] {
            assert_eq!(secret.len(), 64);
            assert!(
                secret
                    .bytes()
                    .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            );
        }

        let session: Value =
            serde_json::from_str(&stored(&world, SESSION_ACCOUNT).expect("kept")).expect("JSON");
        let token = session["token"].as_str().expect("a token").to_owned();
        assert_eq!(session["nodeSessionId"], "ns-1");
        let key = world
            .secrets
            .get_secret(DEVICE_KEY_ACCOUNT)
            .expect("readable")
            .expect("a key");
        let key_hex = key.iter().fold(String::new(), |mut hex, byte| {
            write!(hex, "{byte:02x}").expect("written to memory");
            hex
        });
        let secrets = [
            token.as_str(),
            verifier,
            "resume-secret-1",
            &key_hex,
            "000000000000000000000000000000000000000000000000000000000abc",
        ];
        let shown = format!("{:?}{:?}", account.view(), core.hosts());
        let kv: String = [
            "ait.core.account.center",
            INSTALLATION_KEY,
            "ait.core.hosts",
            "ait.core.client_id",
            "ait.core.preferences",
        ]
        .into_iter()
        .filter_map(|key| world.kv.get(key))
        .collect();
        for secret in secrets {
            assert!(!shown.contains(secret), "shown: {secret}");
            assert!(!kv.contains(secret), "saved: {secret}");
        }
        // An echoing center does not put the bearer into an error.
        world.center.answer(
            "/v1/shares",
            400,
            json!({ "error": { "code": "bad", "message": format!("you sent {token}") } }),
        );
        let error = account
            .request("get", "/v1/shares", None)
            .await
            .expect_err("refused");
        assert_eq!(error.code, "bad");
        assert!(!format!("{error:?}").contains(&token));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_callback_is_checked_and_used_once() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = core.account().clone();
        assert!(account.begin_login("javascript:alert(1)").await.is_err());
        assert!(account.begin_login("http://example.com/cb").await.is_err());
        let login = account.begin_login(REDIRECT).await.expect("started");
        let good = callback(&login.url);
        for forged in [
            format!("{REDIRECT}?code={CODE}&state=forged"),
            good.replace("aitapp://login", "aitapp://other"),
            good.replace("code=", "code=zz"),
            format!("{good}&state=twice"),
        ] {
            let error = account.complete_login(&forged).await.expect_err("refused");
            assert_eq!(error.code, "core_login_invalid", "{forged}");
        }
        assert_eq!(world.center.count("POST", "/client/exchange"), 0);
        account.complete_login(&good).await.expect("signed in");
        let replay = account.complete_login(&good).await.expect_err("used");
        assert_eq!(replay.code, "core_login_not_pending");
        assert_eq!(world.center.count("POST", "/client/exchange"), 1);
    })
    .await;
}

/// What the browser gets back for `target` on the listener of `redirect`.
async fn visit(redirect: &url::Url, target: &str) -> String {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let address = ("127.0.0.1", redirect.port().expect("a port"));
    let mut stream = tokio::net::TcpStream::connect(address)
        .await
        .expect("listening");
    let request = format!("GET {target} HTTP/1.1\r\nHost: x\r\n\r\n");
    stream.write_all(request.as_bytes()).await.expect("sent");
    let mut answer = String::new();
    stream.read_to_string(&mut answer).await.expect("answered");
    answer
}

fn query(url: &str, name: &str) -> String {
    url::Url::parse(url)
        .expect("a URL")
        .query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
        .expect("a parameter")
}

#[tokio::test]
async fn a_loopback_sign_in_takes_only_its_own_callback_and_closes() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = core.account().clone();
        let login = account.begin_loopback_login().await.expect("listening");
        let redirect = url::Url::parse(&query(&login.url, "redirect_uri")).expect("a URL");
        assert_eq!(redirect.host_str(), Some("127.0.0.1"));
        let state = query(&login.url, "state");
        let forged = format!("/auth/callback?code={CODE}&state=other");
        assert!(visit(&redirect, &forged).await.starts_with("HTTP/1.1 400"));
        assert_eq!(account.view().phase, AccountPhase::SigningIn);
        let real = format!("/auth/callback?code={CODE}&state={state}");
        assert!(visit(&redirect, &real).await.starts_with("HTTP/1.1 200"));
        until("signed in", || account.view().user_name.is_some()).await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_sign_in_expires_and_can_be_given_up() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = core.account().clone();
        let login = account.begin_login(REDIRECT).await.expect("started");
        pause(11 * 60).await;
        assert_eq!(account.view().phase, AccountPhase::SignedOut);
        assert!(account.complete_login(&callback(&login.url)).await.is_err());

        let login = account.begin_login(REDIRECT).await.expect("started");
        account.cancel_login();
        assert!(account.complete_login(&callback(&login.url)).await.is_err());

        // Given up while the code is exchanged.
        let login = account.begin_login(REDIRECT).await.expect("started");
        world.center.hang("/client/exchange");
        let other = account.clone();
        let address = callback(&login.url);
        let pending = tokio::task::spawn_local(async move { other.complete_login(&address).await });
        pause(1).await;
        account.cancel_login();
        let error = pending.await.expect("joined").expect_err("cancelled");
        assert_eq!(error.code, "core_cancelled");
        assert_eq!(account.view().phase, AccountPhase::SignedOut);
        assert_eq!(stored(&world, SESSION_ACCOUNT), None);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn concurrent_calls_share_one_renewal() {
    local(async {
        let world = World::new();
        // Inside the renewal window from the start.
        world.center.set_token_lifetime(24 * 3600);
        let core = world.start().await;
        let account = sign_in(&core).await;
        let (first, second) = tokio::join!(account.nodes(), account.nodes());
        assert!(first.is_ok() && second.is_ok());
        online(&account).await;
        assert_eq!(world.center.count("POST", "/v1/auth/refresh"), 1);
        let session: Value =
            serde_json::from_str(&stored(&world, SESSION_ACCOUNT).expect("kept")).expect("JSON");
        let used = world
            .center
            .requests()
            .into_iter()
            .rev()
            .find_map(|r| r.authorization)
            .expect("authorized");
        assert_eq!(
            used,
            format!("Bearer {}", session["token"].as_str().unwrap_or_default())
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_rejected_login_signs_the_device_out() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = sign_in(&core).await;
        online(&account).await;
        world.center.answer(
            "/v1/nodes",
            401,
            json!({ "error": { "code": "unauthorized", "message": "revoked" } }),
        );
        assert!(account.nodes().await.is_err());
        let view = account.view();
        assert_eq!(view.phase, AccountPhase::SignedOut);
        assert_eq!(view.error.expect("told").code, "unauthorized");
        assert_eq!(stored(&world, SESSION_ACCOUNT), None);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_expired_lease_registers_again() {
    local(async {
        let world = World::new();
        // Without a link nothing renews the lease but the account.
        world.hub.refuse_dials(true);
        world.center.answer(
            "/renew",
            403,
            json!({ "error": { "code": "node_session_expired", "message": "gone" } }),
        );
        let core = world.start().await;
        let account = sign_in(&core).await;
        until("registered again", || {
            world.center.count("POST", "/v1/nodes/register") == 2
        })
        .await;
        let ids: Vec<Value> = world
            .center
            .requests()
            .iter()
            .filter(|r| r.url.ends_with("/register"))
            .map(|r| r.body["registration_id"].clone())
            .collect();
        assert_ne!(ids[0], ids[1]);
        assert_ne!(account.view().phase, AccountPhase::SignedOut);
        pause(45).await;
        assert!(world.center.count("POST", "/ns-2/renew") >= 2);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_skewed_clock_signs_again_once_and_a_wrong_key_is_replaced_once() {
    local(async {
        let world = World::new();
        world.center.answer(
            "/register",
            403,
            json!({ "error": {
                "code": "device_proof_clock_skew", "message": "skew",
                "details": { "server_time": 1_900_000_000 },
            } }),
        );
        world.center.answer(
            "/register",
            403,
            json!({ "error": { "code": "device_key_mismatch", "message": "other key" } }),
        );
        let core = world.start().await;
        let account = sign_in(&core).await;
        online(&account).await;
        let registrations: Vec<_> = world
            .center
            .requests()
            .into_iter()
            .filter(|r| r.url.ends_with("/register"))
            .collect();
        assert_eq!(registrations.len(), 3);
        let at = |index: usize| {
            let proof = registrations[index].proof.clone().expect("signed");
            proof
                .split('.')
                .nth(2)
                .expect("a time")
                .parse::<u64>()
                .expect("a number")
        };
        assert!(at(1) >= 1_900_000_000 && at(0) < 1_900_000_000);
        // The mismatch brought a new installation and key.
        assert_ne!(
            registrations[1].body["installation_id"],
            registrations[2].body["installation_id"]
        );
        let key = |index: usize| {
            let proof = registrations[index].proof.clone().expect("signed");
            proof.split('.').nth(1).expect("a key").to_owned()
        };
        assert_ne!(key(1), key(2));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_registration_without_a_ticket_asks_for_one() {
    local(async {
        let world = World::new();
        world.center.without_registration_ticket();
        let core = world.start().await;
        let account = sign_in(&core).await;
        online(&account).await;
        assert_eq!(world.center.count("POST", "/hub-tickets"), 1);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_center_without_the_required_features_is_refused() {
    local(async {
        let world = World::new();
        world
            .center
            .set_hub_features(&["lease", "hosts", "state", "credit", "download"]);
        let core = world.start().await;
        let account = sign_in(&core).await;
        until("given up", || account.view().phase == AccountPhase::Failed).await;
        let error = account.view().error.expect("told");
        assert_eq!(error.code, "core_account_unsupported");
        assert!(error.message.contains("bulk"));
        pause(120).await;
        assert_eq!(world.center.count("POST", "/v1/nodes/register"), 1);
        assert!(world.hub.credentials().is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn signing_out_clears_the_device_even_when_the_center_fails() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = sign_in(&core).await;
        online(&account).await;
        world.center.answer("/node-sessions/ns-1", 500, json!({}));
        account.logout().await;
        assert_eq!(account.view().phase, AccountPhase::SignedOut);
        assert_eq!(stored(&world, SESSION_ACCOUNT), None);
        assert_eq!(world.center.count("DELETE", "/node-sessions/ns-1"), 1);
        assert_eq!(
            account.nodes().await.expect_err("out").code,
            "core_signed_out"
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_restart_takes_the_session_up_and_releases_the_old_lease() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        online(&sign_in(&core).await).await;
        core.shutdown();
        let core = world.start().await;
        let account = core.account().clone();
        online(&account).await;
        assert_eq!(world.center.count("DELETE", "/node-sessions/ns-1"), 1);
        assert_eq!(world.center.count("POST", "/v1/nodes/register"), 2);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn another_center_signs_out_first() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = sign_in(&core).await;
        online(&account).await;
        account
            .set_center(CenterChoice::Cn)
            .await
            .expect("same account");
        assert_eq!(account.view().phase, AccountPhase::Online);
        let custom = |url: &str| CenterChoice::Custom {
            url: url.to_owned(),
        };
        for bad in [
            "http://example.com",
            "https://a@b.example",
            "ftp://x",
            "https://x/?q=1",
        ] {
            assert!(account.set_center(custom(bad)).await.is_err(), "{bad}");
        }
        account
            .set_center(custom("http://127.0.0.1:8080/api/"))
            .await
            .expect("this machine");
        let view = account.view();
        assert_eq!(view.phase, AccountPhase::SignedOut);
        assert_eq!(view.center, custom("http://127.0.0.1:8080/api"));
        assert_eq!(stored(&world, SESSION_ACCOUNT), None);
        let login = account.begin_login(REDIRECT).await.expect("started");
        assert!(
            login
                .url
                .starts_with("http://127.0.0.1:8080/api/v1/auth/authorize?")
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn devices_are_listed_without_hosts_and_the_current_one_stays() {
    local(async {
        let world = World::new();
        let core = world.start().await;
        let account = sign_in(&core).await;
        online(&account).await;
        let nodes = account.nodes().await.expect("listed");
        let names: Vec<_> = nodes.iter().map(|n| (n.name.as_str(), n.current)).collect();
        assert_eq!(names, [("This", true), ("Phone", false)]);
        assert!(account.remove_node(&nodes[0].node_id).await.is_err());
        assert!(account.remove_node("../../v1/me").await.is_err());
        account
            .remove_node(&nodes[1].node_id)
            .await
            .expect("removed");
        assert_eq!(world.center.count("DELETE", &nodes[1].node_id), 1);
    })
    .await;
}

#[test]
fn only_public_paths_of_the_api_can_be_called() {
    for path in [
        "/v1/shares",
        "/v1/shares/x/invitations?a=1",
        "/v1/auth/device/approve",
    ] {
        assert!(checked_path("POST", path).is_ok(), "{path}");
    }
    for path in [
        "v1/me",
        "/v2/me",
        "https://evil.example/v1/me",
        "//evil.example/v1/me",
        "/v1/../admin",
        "/v1//me",
        "/v1/%2e%2e/admin",
        "/v1/me#x",
        "/v1/a b",
        "/v1/a\\b",
        "/v1/auth/refresh",
        "/v1/auth/client/exchange",
        "/v1/nodes/register",
        "/v1/node-sessions/a/hub-tickets",
    ] {
        assert!(checked_path("POST", path).is_err(), "{path}");
    }
    assert!(checked_path("TRACE", "/v1/me").is_err());
}

#[test]
fn official_addresses_are_recognised() {
    assert_eq!(
        center::normalize("https://dash.ait-app.com:8443/api/").expect("moved"),
        CN_CENTER
    );
    let custom = CenterChoice::Custom {
        url: "https://hub.ait-app.com/api".to_owned(),
    };
    assert_eq!(
        center::checked(custom).expect("official"),
        CenterChoice::Global
    );
}
