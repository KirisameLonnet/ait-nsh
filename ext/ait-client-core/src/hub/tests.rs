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
use crate::{AccountPhase, HostStatus, HostTransport, Presence, SharePermission};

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

        // Offline, it stays listed without a way to it, and comes back over the same entry.
        world
            .hub
            .set_hosts(vec![host("h-2", "node-2", "srv_2", "offline")]);
        until("the host is offline", || {
            core.hosts().iter().any(|view| {
                view.status == HostStatus::Offline
                    && view.connections.is_empty()
                    && view.next_retry_at_ms.is_none()
            })
        })
        .await;
        assert_eq!(core.hosts().len(), 1);
        world
            .hub
            .set_hosts(vec![host("h-2", "node-2", "srv_2", "online")]);
        online(&core, "srv_2").await;
        // Only a host the account no longer lists is removed.
        world.hub.set_hosts(Vec::new());
        until("the host is gone", || core.hosts().is_empty()).await;
        account.logout().await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_host_of_the_account_that_is_offline_at_start_is_listed() {
    local(async {
        let world = World::new();
        let (core, account) = signed_in(&world).await;
        world
            .hub
            .set_hosts(vec![host("h-2", "node-2", "srv_2", "offline")]);
        until("listed", || {
            core.hosts()
                .iter()
                .any(|view| view.server_id == "srv_2" && view.status == HostStatus::Offline)
        })
        .await;
        account.logout().await;
        until("gone with the account", || core.hosts().is_empty()).await;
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

/// The writes a guest's UI offers, one method per entry.
const WRITES: &[&str] = &[
    "agent.message.send.request",
    "agent.cancel.request",
    "agent.rewind.request",
    "agent.permission.resolve.request",
    "agent.queue.update.request",
    "agent.create.request",
    "agent.archive.request",
    "fs.file.write.request",
    "fs.entry.create.request",
    "fs.entry.rename.request",
    "fs.entry.delete.request",
    "checkout.commit.request",
    "checkout.push.request",
    "checkout.discard_changes.request",
    "checkout.branch.switch.request",
    "terminal.create.request",
    "terminal.input",
    "terminal.kill.request",
    "workspace.title.set.request",
    "workspace.archive.request",
];

/// What aitd leaves a custom grant that only drives its own agents.
const OWN_AGENTS: &[&str] = &[
    "agent.message.send.request",
    "agent.cancel.request",
    "agent.rewind.request",
    "agent.queue.update.request",
    "agent.archive.request",
];

/// aitd's cedar policy keeps approval, push and remote mutations from a collaborator.
fn collaborator() -> Vec<&'static str> {
    WRITES
        .iter()
        .copied()
        .filter(|method| {
            !["agent.permission.resolve.request", "checkout.push.request"].contains(method)
        })
        .collect()
}

/// Connects a guest holding `grant`, then tries every write.
async fn writes_of_a_guest(role: &str, grant: Value, advertised: &[&str], expected: &[&str]) {
    local(async {
        let world = World::new();
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            server_id: "srv_shared".to_owned(),
            guest: Some((grant, advertised.iter().map(|&m| m.to_owned()).collect())),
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
        let view = online(&core, "srv_shared").await;
        let share = view.share.expect("the grant");
        assert_eq!(share.role.as_deref(), Some(role));
        assert_eq!(share.resource_key, "agent-7");
        assert_eq!(
            share.can_send_message,
            expected.contains(&WRITES[0]),
            "{role}"
        );
        let level = if role == "collaborator" {
            SharePermission::Edit
        } else {
            SharePermission::View
        };
        assert_eq!(view.share_permission, Some(level), "{role}");
        let host = core.host("srv_shared").expect("the host");
        for &method in WRITES {
            let allowed = expected.contains(&method);
            assert_eq!(host.may(method), allowed, "{role} {method}");
            // A refused request never reaches the Host; an allowed one would need real
            // parameters. Events are not requests: their senders ask `may`.
            if !allowed && method != "terminal.input" {
                let error = host
                    .request(method, json!({}), Some(Duration::from_secs(1)))
                    .await
                    .expect_err("refused");
                assert_eq!(error.code, "core_read_only", "{role} {method}");
            }
        }
    })
    .await;
}

// One test a row: a second World in one runtime keeps the first one's daemon.
#[tokio::test(start_paused = true)]
async fn a_viewer_may_write_nothing() {
    writes_of_a_guest("viewer", json!("viewer"), &[], &[]).await;
}

#[tokio::test(start_paused = true)]
async fn a_collaborator_may_write_what_the_host_advertises() {
    let allowed = collaborator();
    writes_of_a_guest("collaborator", json!("collaborator"), &allowed, &allowed).await;
}

#[tokio::test(start_paused = true)]
async fn a_custom_grant_for_its_own_agents_opens_no_files_git_or_terminal() {
    writes_of_a_guest("custom", json!({ "custom": {} }), OWN_AGENTS, OWN_AGENTS).await;
}

#[tokio::test(start_paused = true)]
async fn an_unknown_role_may_write_nothing_whatever_it_advertises() {
    writes_of_a_guest("superuser", json!("superuser"), WRITES, &[]).await;
}

#[tokio::test(start_paused = true)]
async fn a_guest_lists_directories_without_subscribe_or_sync() {
    local(async {
        let world = World::new();
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            server_id: "srv_shared".to_owned(),
            guest: Some((
                json!("collaborator"),
                vec![
                    "workspace.list.request".to_owned(),
                    "agent.list.request".to_owned(),
                ],
            )),
            ..FakeDaemonConfig::default()
        });
        world.serve("unused:1", daemon.clone());
        world.hub.serve("node-9", &daemon);
        let (core, _account) = signed_in(&world).await;
        world.hub.set_shares(vec![json!({
            "shareId": "share-1", "hostId": "h-9", "nodeId": "node-9",
            "hostName": "Their box", "resourceKind": "workspace", "resourceKey": "ws-1",
            "displayName": "Shared space",
        })]);
        online(&core, "srv_shared").await;
        until("workspace and agent lists ran", || {
            daemon.request_count("workspace.list.request") >= 1
                && daemon.request_count("agent.list.request") >= 1
        })
        .await;
        for method in ["workspace.list.request", "agent.list.request"] {
            let params = daemon
                .recorded_requests()
                .into_iter()
                .find(|req| req.method == method)
                .expect("recorded")
                .params;
            assert!(params.get("subscribe").is_none(), "{method}: {params}");
            assert!(params.get("sync").is_none(), "{method}: {params}");
        }
    })
    .await;
}

#[expect(clippy::too_many_lines, reason = "one scenario, told in order")]
#[tokio::test(start_paused = true)]
async fn a_guest_agent_updates_status_from_turn_stream_events() {
    local(async {
        let world = World::new();
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            server_id: "srv_shared".to_owned(),
            guest: Some((
                json!("collaborator"),
                vec![
                    "workspace.list.request".to_owned(),
                    "agent.list.request".to_owned(),
                    "agent.timeline.get.request".to_owned(),
                    "agent.timeline.set_subscription.request".to_owned(),
                    "agent.queue.update.request".to_owned(),
                ],
            )),
            ..FakeDaemonConfig::default()
        });
        daemon.set_default_response(
            "agent.list.request",
            json!({
                "entries": [{
                    "agent": crate::testkit::harness::wire_agent(&json!({
                        "workspaceId": "ws-1", "status": "running",
                        "activeTurn": { "turnId": "t1", "startedAt": "2027-01-01T00:00:00Z" },
                        "inputQueue": { "nextTurn": [], "nextStep": [] }
                    })),
                    "project": {
                        "projectKey": "p", "projectName": "P",
                        "checkout": {
                            "cwd": "/w", "isGit": false, "currentBranch": null, "remoteUrl": null,
                            "worktreeRoot": null, "isManagedWorktree": false, "mainRepoRoot": null
                        }
                    }
                }],
                "pageInfo": { "hasMore": false, "nextCursor": null, "prevCursor": null }
            }),
        );
        daemon.set_default_response(
            "agent.timeline.get.request",
            json!({ "epoch": "e1", "entries": [], "hasOlder": false, "hasNewer": false }),
        );
        world.serve("unused:1", daemon.clone());
        world.hub.serve("node-9", &daemon);
        let (core, _account) = signed_in(&world).await;
        world.hub.set_shares(vec![json!({
            "shareId": "share-1", "hostId": "h-9", "nodeId": "node-9",
            "hostName": "Their box", "resourceKind": "workspace", "resourceKey": "ws-1",
            "displayName": "Shared space",
        })]);
        online(&core, "srv_shared").await;
        until("agent listed as running", || {
            core.tree_agent("srv_shared", "a1")
                .is_some_and(|a| a.status == crate::AgentStatus::Running)
        })
        .await;
        let host = core.host("srv_shared").expect("host");
        let _agent = host.agent("a1");
        let runtime = host.agent_runtime("a1", || unreachable!("the session holds it"));
        daemon.push_event(
            "agent.stream",
            json!({
                "agentId": "a1", "timestamp": "2027-01-01T00:00:01Z",
                "event": {
                    "type": "queue_updated", "provider": "claude",
                    "queue": {
                        "nextTurn": [{
                            "messageId": "m1", "text": "next", "imageCount": 0,
                            "attachmentCount": 0, "createdAt": null
                        }],
                        "nextStep": []
                    }
                }
            }),
        );
        until("the queue shows", || {
            runtime.screen().queue.items.len() == 1
        })
        .await;
        daemon.push_event(
            "agent.stream",
            json!({
                "agentId": "a1",
                "timestamp": "2027-01-01T00:00:02Z",
                "event": { "type": "turn_completed", "turnId": "t1", "provider": "claude" }
            }),
        );
        until("turn_completed marks guest agent idle", || {
            core.tree_agent("srv_shared", "a1")
                .is_some_and(|a| a.status == crate::AgentStatus::Idle)
        })
        .await;
        let turn = |kind: &str, id: &str, at: &str| {
            let mut event = json!({ "type": kind, "turnId": id, "provider": "claude" });
            if kind == "turn_canceled" {
                event["reason"] = json!("stop");
            }
            daemon.push_event(
                "agent.stream",
                json!({ "agentId": "a1", "timestamp": at, "event": event }),
            );
        };
        let status = || core.tree_agent("srv_shared", "a1").map(|a| a.status);
        turn("turn_started", "t2", "2027-01-01T00:00:05Z");
        until("the next turn runs", || {
            status() == Some(crate::AgentStatus::Running)
        })
        .await;
        assert_eq!(
            runtime.screen().queue.items.len(),
            1,
            "a turn event says nothing of the queue"
        );
        turn("turn_completed", "t1", "2027-01-01T00:00:02Z");
        tokio::time::sleep(std::time::Duration::from_secs(1)).await; // virtual time
        assert_eq!(
            status(),
            Some(crate::AgentStatus::Running),
            "a late end of the first turn"
        );
        turn("turn_canceled", "t2", "2027-01-01T00:00:06Z");
        until("canceling ends it", || {
            status() == Some(crate::AgentStatus::Idle)
        })
        .await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_guest_timeline_subscription_narrows_around_a_forbidden_agent() {
    local(async {
        let world = World::new();
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            server_id: "srv_shared".to_owned(),
            guest: Some((
                json!({ "custom": {} }),
                vec![
                    "agent.timeline.set_subscription.request".to_owned(),
                    "agent.timeline.get.request".to_owned(),
                ],
            )),
            ..FakeDaemonConfig::default()
        });
        world.serve("unused:1", daemon.clone());
        world.hub.serve("node-9", &daemon);
        let (core, _account) = signed_in(&world).await;
        world.hub.set_shares(vec![json!({
            "shareId": "share-1", "hostId": "h-9", "nodeId": "node-9",
            "hostName": "Their box", "resourceKind": "workspace", "resourceKey": "ws-1",
            "displayName": "Shared space",
        })]);
        online(&core, "srv_shared").await;
        let host = core.host("srv_shared").expect("host");
        host.watch_timeline("a-owner");
        until("first watch sent", || {
            daemon.request_count("agent.timeline.set_subscription.request") >= 1
        })
        .await;
        let forbidden = crate::testkit::ScriptedAction::Error {
            code: "forbidden".to_owned(),
            message: "Forbidden".to_owned(),
            retryable: false,
        };
        // Adding a second agent sends [a-guest, a-owner] -> forbidden; probe [a-guest] -> ok,
        // probe [a-owner] -> forbidden; final subscription -> [a-guest].
        daemon.push_action("agent.timeline.set_subscription.request", forbidden.clone());
        daemon.push_action(
            "agent.timeline.set_subscription.request",
            crate::testkit::ScriptedAction::Respond(json!({ "agentIds": ["a-guest"] })),
        );
        daemon.push_action("agent.timeline.set_subscription.request", forbidden);
        daemon.push_action(
            "agent.timeline.set_subscription.request",
            crate::testkit::ScriptedAction::Respond(json!({ "agentIds": ["a-guest"] })),
        );
        host.watch_timeline("a-guest");
        until("narrowed subscription sent", || {
            daemon.request_count("agent.timeline.set_subscription.request") >= 5
        })
        .await;
        let last = daemon
            .recorded_requests()
            .into_iter()
            .rfind(|req| req.method == "agent.timeline.set_subscription.request")
            .expect("last subscription");
        assert_eq!(last.params, json!({ "agentIds": ["a-guest"] }));
    })
    .await;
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
