use std::rc::Rc;
use std::time::Duration;

use ait_wire::hub::SessionKind;
use serde_json::{Value, json};

use crate::account::AccountRuntime;
use crate::bridge::open_link;
use crate::core::runtime::CoreRuntime;
use crate::hub::{HubSocket, LinkPhase};
use crate::net::transport::{Incoming, Outgoing, Socket};
use crate::testkit::fake_hub::{deflated, host};
use crate::testkit::harness::{World, input, local, online, until};
use crate::testkit::{FakeDaemon, FakeDaemonConfig};
use crate::{AccountPhase, HostStatus, HostTransport, HostView, Presence, SharePermission};

const CODE: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async fn pause_ms(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await; // virtual time
}

async fn signed_in(world: &World) -> (Rc<CoreRuntime>, Rc<AccountRuntime>) {
    let core = world.start().await;
    let account = core.account().clone();
    let login = account
        .begin_login("aitapp://login")
        .await
        .expect("started");
    let state = url::Url::parse(&login.url)
        .expect("a URL")
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.into_owned())
        .expect("a state");
    account
        .complete_login(&format!("aitapp://login?code={CODE}&state={state}"))
        .await
        .expect("signed in");
    until("the account is online", || {
        account.view().phase == AccountPhase::Online
    })
    .await;
    (core, account)
}

/// A daemon behind `node-2` that only the test opens sessions to.
fn served(world: &World) -> FakeDaemon {
    let daemon = world.daemon("unused:1", "srv_2");
    world.hub.serve("node-2", &daemon);
    daemon
}

/// A daemon of the account behind `node-2`, which the core connects to.
fn remote(world: &World) -> FakeDaemon {
    let daemon = served(world);
    world
        .hub
        .set_hosts(vec![host("h-2", "node-2", "srv_2", "online")]);
    daemon
}

fn hello() -> String {
    ait_wire::handshake::Hello::single("client-1")
        .encode()
        .expect("encoded")
}

/// A message of exactly `len` bytes that a daemon takes and ignores.
fn padded(len: usize) -> String {
    format!("{{\"p\":\"{}\"}}", "a".repeat(len - 8))
}

fn send(socket: &HubSocket, text: &str) {
    socket.send(Outgoing::Text(text.to_owned())).expect("open");
}

async fn text(socket: &HubSocket) -> String {
    let incoming = tokio::time::timeout(Duration::from_secs(120), socket.next())
        .await
        .expect("something arrives");
    match incoming {
        Incoming::Text(text) => text,
        other => panic!("not text: {other:?}"),
    }
}

async fn closed(socket: &HubSocket) {
    loop {
        let incoming = tokio::time::timeout(Duration::from_secs(300), socket.next())
            .await
            .expect("it closes");
        if matches!(incoming, Incoming::Closed { .. }) {
            return;
        }
    }
}

/// A session whose daemon answered the hello.
async fn session(account: &Rc<AccountRuntime>) -> HubSocket {
    let link = account.link().expect("a link");
    let socket = link
        .open_session("node-2", None, SessionKind::Rpc)
        .expect("opened");
    send(&socket, &hello());
    assert!(text(&socket).await.contains("srv_2"));
    socket
}

/// A push the daemon can send, telling `name` apart.
const EVENT: &str = "terminal.list.changed";

fn event(name: &str) -> Value {
    json!({ "cwd": name, "terminals": [] })
}

#[tokio::test(start_paused = true)]
async fn a_host_of_the_account_is_connected_through_the_hub() {
    local(async {
        let world = World::new();
        let (core, account) = signed_in(&world).await;
        remote(&world);
        let view = online(&core, "srv_2").await;
        assert_eq!(view.label, "Host h-2");
        assert_eq!(view.connections.len(), 1);
        assert_eq!(view.connections[0].transport, HostTransport::AccountRelay);
        assert!(!view.is_local);
        assert_eq!(view.share_permission, None);
        let answer = core
            .host("srv_2")
            .expect("known")
            .request("agent.list.request", json!({}), None)
            .await
            .expect("answered");
        assert_eq!(answer["entries"], json!([]));
        // Credentials: a ticket first; nothing secret is saved for the host.
        assert_eq!(world.hub.credentials()[0].0, "wss://aitapp.cn/api/v1/hub");
        assert!(
            world
                .kv_hosts()
                .is_none_or(|saved| !saved.contains("srv_2"))
        );

        // A dedicated connection goes through the Hub too.
        let dedicated = open_link("srv_2", &[], &[]).await;
        assert!(dedicated.is_ok(), "{:?}", dedicated.err());

        world
            .hub
            .set_hosts(vec![host("h-2", "node-2", "srv_2", "offline")]);
        until("the host is gone", || core.hosts().is_empty()).await;
        account.logout().await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_hub_joins_a_direct_connection_and_leaves_it_on_sign_out() {
    local(async {
        let world = World::new();
        let daemon = world.daemon("direct:1", "srv_2");
        world.hub.serve("node-2", &daemon);
        let (core, account) = signed_in(&world).await;
        core.add_host(input("direct", 1, None))
            .await
            .expect("added");
        online(&core, "srv_2").await;
        world
            .hub
            .set_hosts(vec![host("h-2", "node-2", "srv_2", "online")]);
        until("both ways", || core.hosts()[0].connections.len() == 2).await;
        assert_eq!(core.hosts().len(), 1);
        let view = &core.hosts()[0];
        // The direct one stays in use.
        assert!(
            view.connections
                .iter()
                .any(|c| { c.active && c.transport == HostTransport::DirectTcp })
        );
        account.logout().await;
        until("only direct", || core.hosts()[0].connections.len() == 1).await;
        assert_eq!(core.hosts()[0].status, HostStatus::Online);
        assert_eq!(account.view().phase, AccountPhase::SignedOut);
        assert!(!world.hub.frames_of("hello").is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_shared_host_appears_with_its_permission() {
    local(async {
        let world = World::new();
        let daemon = world.daemon("unused:1", "srv_shared");
        world.hub.serve("node-9", &daemon);
        let (core, _account) = signed_in(&world).await;
        world.hub.set_shares(vec![json!({
            "shareId": "share-1", "groupId": null, "groupName": null, "hostId": "h-9",
            "nodeId": "node-9", "hostName": "Their box", "owner": { "userId": "u" },
            "resourceKind": "node", "resourceKey": "", "displayName": "Their box",
            "projectName": null, "permission": "operate", "state": "online",
        })]);
        let view = online(&core, "srv_shared").await;
        assert_eq!(view.label, "Their box");
        assert_eq!(view.share_permission, Some(SharePermission::View));
        let share = view.share.expect("the grant");
        assert_eq!(share.resource_kind, "node");
        assert_eq!(share.display_name, "Their box");
        assert_eq!(view.connections[0].connection_id, "hub://share/share-1");
        let open = world.hub.frames_of("open");
        assert!(open.iter().all(|f| f.header["share"] == "share-1"));
        world.hub.set_shares(Vec::new());
        until("revoked", || core.hosts().is_empty()).await;
    })
    .await;
}

/// The view of an agent share whose handshake grants a custom role with `capabilities`.
async fn custom_guest(capabilities: Option<Value>) -> HostView {
    local(async move {
        let world = World::new();
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            server_id: "srv_shared".to_owned(),
            guest: Some((json!({ "custom": {} }), capabilities)),
            ..FakeDaemonConfig::default()
        });
        world.serve("unused:1", daemon.clone());
        world.hub.serve("node-9", &daemon);
        let (core, _account) = signed_in(&world).await;
        world.hub.set_shares(vec![json!({
            "shareId": "share-1", "hostId": "h-9", "nodeId": "node-9",
            "hostName": "Their box", "resourceKind": "agent", "resourceKey": "agent-7",
            "displayName": "Fix the build",
        })]);
        online(&core, "srv_shared").await
    })
    .await
}

#[tokio::test(start_paused = true)]
async fn a_custom_grant_is_named_custom_and_may_send_when_its_capabilities_say_so() {
    let view = custom_guest(Some(json!({ "sendMessage": true }))).await;
    assert_eq!(view.share_permission, Some(SharePermission::Edit));
    let share = view.share.expect("the grant");
    assert_eq!(share.resource_key, "agent-7");
    assert_eq!(share.display_name, "Fix the build");
    assert_eq!(share.role.as_deref(), Some("custom"));
    assert!(share.can_send_message);
}

#[tokio::test(start_paused = true)]
async fn a_custom_grant_without_capabilities_is_read_only_and_not_called_viewer() {
    let view = custom_guest(None).await;
    assert_eq!(view.share_permission, Some(SharePermission::View));
    let share = view.share.expect("the grant");
    assert_eq!(share.role.as_deref(), Some("custom"));
    assert!(!share.can_send_message);
}

#[tokio::test(start_paused = true)]
async fn a_resumed_link_loses_and_repeats_nothing() {
    local(async {
        let world = World::new();
        let (_core, account) = signed_in(&world).await;
        let daemon = served(&world);
        let socket = session(&account).await;
        daemon.push_event(EVENT, event("0"));
        assert!(text(&socket).await.contains("\"cwd\":\"0\""));
        world.hub.cut();
        // Both directions speak while there is no connection.
        for n in 1..4 {
            daemon.push_event(EVENT, event(&n.to_string()));
        }
        send(
            &socket,
            &json!({ "type": "request", "request_id": "r1", "method": "agent.list.request", "params": {} })
                .to_string(),
        );
        let mut seen = Vec::new();
        let mut answered = false;
        while seen.len() < 3 || !answered {
            let message: Value = serde_json::from_str(&text(&socket).await).expect("JSON");
            if message["type"] == "event" {
                seen.push(message["params"]["cwd"].as_str().expect("named").to_owned());
            } else {
                answered = true;
            }
        }
        assert_eq!(seen, ["1", "2", "3"]);
        assert_eq!(daemon.request_count("agent.list.request"), 1);
        assert_eq!(world.hub.link_count(), 1);
        let hellos = world.hub.frames_of("hello");
        assert_eq!(hellos.len(), 2);
        assert_eq!(hellos[1].header["resume"]["link"], "link-1");
        assert_eq!(world.hub.credentials()[1].1, "resume-secret-1");
        assert!(!format!("{:?}", account.view()).contains("resume-secret"));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_link_the_center_forgot_is_replaced() {
    local(async {
        let world = World::new();
        let (core, account) = signed_in(&world).await;
        remote(&world);
        online(&core, "srv_2").await;
        let socket = session(&account).await;
        world.hub.forget();
        closed(&socket).await;
        until("online again", || {
            account.view().phase == AccountPhase::Online && world.hub.link_count() == 1
        })
        .await;
        assert!(world.center.count("POST", "/hub-tickets") >= 1);
        until("the host is back", || {
            core.host("srv_2")
                .is_ok_and(|host| host.status() == HostStatus::Online)
        })
        .await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_silent_link_is_dropped_and_resumed() {
    local(async {
        let world = World::new();
        let (_core, account) = signed_in(&world).await;
        world.hub.config(|c| c.pong = false);
        pause_ms(36_000).await;
        assert!(!world.hub.frames_of("ping").is_empty());
        assert!(world.hub.frames_of("hello").len() >= 2);
        assert_eq!(account.link().expect("a link").phase(), LinkPhase::Online);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_unacknowledged_buffer_holds_messages_and_then_gives_up() {
    local(async {
        let world = World::new();
        let (_core, account) = signed_in(&world).await;
        served(&world);
        let socket = session(&account).await;
        world.hub.config(|c| c.ack = false);
        let big = padded(1024 * 1024 - 100);
        for _ in 0..8 {
            send(&socket, &big);
        }
        pause_ms(100).await;
        // Eight frames fit in 8 MiB; the next one waits.
        send(&socket, &big);
        assert_eq!(socket.buffered(), big.len());
        let mut sent = 0;
        while socket.send(Outgoing::Text(big.clone())).is_ok() {
            sent += 1;
            assert!(sent < 32, "the queue has a limit");
        }
        closed(&socket).await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn credit_holds_sending_and_is_granted_for_what_was_read() {
    local(async {
        let world = World::new();
        let (_core, account) = signed_in(&world).await;
        let daemon = served(&world);
        world.hub.config(|c| {
            c.window = Some(10);
            c.grant = false;
        });
        let socket = session(&account).await;
        // The newest session is this one; the core has its own.
        let id = world.hub.frames_of("open").pop().expect("opened").header["s"].clone();
        let mine = |kind| {
            let frames = world.hub.frames_of(kind);
            frames
                .into_iter()
                .filter(|f| f.header["s"] == id)
                .collect::<Vec<_>>()
        };
        let msgs = || mine("msg").len();
        send(&socket, &padded(9));
        send(&socket, &padded(9));
        pause_ms(100).await;
        assert_eq!(msgs(), 1);
        assert_eq!(socket.buffered(), 9);
        world
            .hub
            .raw(&json!({ "t": "credit", "s": id, "c": 9 }), &[]);
        pause_ms(100).await;
        assert_eq!(msgs(), 2);

        daemon.push_event(EVENT, event("1"));
        let read = text(&socket).await;
        pause_ms(100).await;
        let credits = mine("credit");
        let granted = credits.last().expect("granted").header["c"].as_u64();
        // The accept's payload counts for nothing: it came with the open.
        assert_eq!(granted, Some(read.len() as u64));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn compressed_payloads_are_inflated_within_the_limit() {
    local(async {
        let world = World::new();
        world.center.set_hub_features(&[
            "lease", "hosts", "state", "credit", "download", "bulk", "deflate",
        ]);
        world.hub.config(|c| {
            c.features.push("deflate".to_owned());
            c.deflate = true;
        });
        let (_core, account) = signed_in(&world).await;
        let daemon = served(&world);
        let first = session(&account).await;
        let second = session(&account).await;
        assert!(
            world
                .hub
                .frames_of("open")
                .iter()
                .all(|f| f.header["za"] == true)
        );
        daemon.push_event(EVENT, event(&"z".repeat(10_000)));
        assert!(text(&first).await.contains(&"z".repeat(10_000)));
        // The two newest sessions are these; the core has its own.
        let ids: Vec<Value> = world
            .hub
            .frames_of("open")
            .iter()
            .rev()
            .take(2)
            .rev()
            .map(|f| f.header["s"].clone())
            .collect();
        // A bomb and a broken stream end only their sessions.
        let bomb = deflated(&vec![b'a'; 2 * 1024 * 1024]);
        world.hub.push(
            "link-1",
            json!({ "t": "msg", "s": ids[0], "pt": "text", "z": true }),
            &bomb,
        );
        closed(&first).await;
        daemon.push_event(EVENT, event("7"));
        world.hub.push(
            "link-1",
            json!({ "t": "msg", "s": ids[1], "pt": "text", "z": true }),
            b"\xff\xff\xff",
        );
        closed(&second).await;
        assert_eq!(account.link().expect("a link").phase(), LinkPhase::Online);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn redirects_are_followed_three_times() {
    local(async {
        let world = World::new();
        world.center.set_hub_features(&[
            "lease", "hosts", "state", "credit", "download", "bulk", "redirect",
        ]);
        world.hub.config(|c| c.features.push("redirect".to_owned()));
        let (_core, account) = signed_in(&world).await;
        world.hub.config(|c| c.redirect = true);
        let link = account.link().expect("a link");
        let socket = link
            .open_session("node-2", None, SessionKind::Rpc)
            .expect("opened");
        send(&socket, &hello());
        closed(&socket).await;
        assert_eq!(socket.close_code().as_deref(), Some("redirect"));
        let opens = world.hub.frames_of("open");
        assert_eq!(opens.len(), 4);
        assert!(opens.iter().all(|f| f.payload == opens[0].payload));
        assert!(
            world
                .hub
                .credentials()
                .iter()
                .any(|(url, _)| url == "ws://127.0.0.1:9003/v1/hub")
        );
        // Links to other data planes close when idle.
        pause_ms(70_000).await;
        assert_eq!(link.phase(), LinkPhase::Online);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_hub_without_a_required_feature_is_not_used() {
    local(async {
        let world = World::new();
        world.hub.config(|c| c.features.retain(|f| f != "lease"));
        let core = world.start().await;
        let account = core.account().clone();
        let login = account
            .begin_login("aitapp://login")
            .await
            .expect("started");
        let state = url::Url::parse(&login.url)
            .expect("a URL")
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, value)| value.into_owned())
            .expect("a state");
        account
            .complete_login(&format!("aitapp://login?code={CODE}&state={state}"))
            .await
            .expect("signed in");
        until("refused", || account.view().phase == AccountPhase::Failed).await;
        assert_eq!(
            account.view().error.expect("told").code,
            "core_hub_unsupported"
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn presence_is_told_and_a_phone_lets_the_link_go() {
    local(async {
        let world = World::new();
        world.suspend_in_background.set(true);
        let (core, account) = signed_in(&world).await;
        remote(&world);
        online(&core, "srv_2").await;
        let presence = |visible| Presence {
            visible,
            server_id: Some("srv_2".to_owned()),
            agent_id: Some("a1".to_owned()),
            terminal_id: None,
        };
        core.set_presence(presence(true));
        pause_ms(50).await;
        let state = world.hub.frames_of("state").pop().expect("told");
        assert_eq!(
            state.header["focus"],
            json!({ "host": "h-2", "agent": "a1" })
        );

        core.set_presence(presence(false));
        assert_eq!(account.view().phase, AccountPhase::Suspended);
        let connections = world.hub.credentials().len();
        pause_ms(10_000).await;
        assert_eq!(world.hub.credentials().len(), connections);

        core.set_presence(presence(true));
        until("back", || account.view().phase == AccountPhase::Online).await;
        assert_eq!(world.hub.link_count(), 1, "resumed within the grace period");
        until("the host answers", || {
            core.host("srv_2")
                .is_ok_and(|host| host.status() == HostStatus::Online)
        })
        .await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn downloads_use_a_bulk_link_and_fall_back_to_the_main_one() {
    local(async {
        let world = World::new();
        let (_core, account) = signed_in(&world).await;
        remote(&world);
        pause_ms(100).await;
        let first = account
            .open_download("h-2", "token-a")
            .await
            .expect("opened");
        pause_ms(100).await;
        assert_eq!(world.hub.link_count(), 2);
        let bulk = world
            .center
            .requests()
            .into_iter()
            .find(|r| r.body["lane"] == "bulk")
            .expect("a bulk ticket");
        assert!(bulk.proof.is_some());
        assert_eq!(world.hub.downloads(), ["token-a"]);
        first.consumed(10);
        drop(first);

        // Idle for a minute, the bulk link closes; the next one cannot connect.
        pause_ms(70_000).await;
        world.center.answer("/hub-tickets", 503, json!({}));
        world.center.answer("/hub-tickets", 503, json!({}));
        world.center.answer("/hub-tickets", 503, json!({}));
        world.center.answer("/hub-tickets", 503, json!({}));
        world.center.answer("/hub-tickets", 503, json!({}));
        let second = account
            .open_download("h-2", "token-b")
            .await
            .expect("opened");
        pause_ms(100).await;
        assert_eq!(world.hub.downloads(), ["token-a", "token-b"]);
        drop(second);
        assert!(account.open_download("h-none", "t").await.is_err());
    })
    .await;
}

mod vectors;
