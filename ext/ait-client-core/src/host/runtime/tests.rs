use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{Value, json};

use crate::bridge::{LinkEvent, main_link};
use crate::core::runtime::{CoreRuntime, signals};
use crate::host::HostRuntime;
use crate::testkit::harness::{World, input, local, online, until, wire_agent};
use crate::testkit::{FakeDaemon, ScriptedAction};
use crate::{AgentStatus, AttentionReason, HostStatus, Presence, SubscriptionEvent};

const SERVER: &str = "srv_a";

async fn connected(world: &World) -> (FakeDaemon, Rc<CoreRuntime>, Rc<HostRuntime>) {
    let daemon = world.daemon("a:1", SERVER);
    let core = world.start().await;
    core.add_host(input("a", 1, None)).await.expect("added");
    online(&core, SERVER).await;
    let host = core.host(SERVER).expect("known");
    (daemon, core, host)
}

fn params_of(daemon: &FakeDaemon, method: &str) -> Vec<Value> {
    daemon
        .recorded_requests()
        .into_iter()
        .filter(|request| request.method == method)
        .map(|request| request.params)
        .collect()
}

fn listing(projects: Value, generation: &str) -> ScriptedAction {
    ScriptedAction::Respond(json!({
        "projects": projects,
        "sync": {"generation": generation, "headSeq": 1, "mode": "snapshot", "removals": []},
    }))
}

#[tokio::test(start_paused = true)]
async fn online_subscribes_and_reads_the_directories() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        until("agents listed", || {
            daemon.request_count("agent.list.request") == 1
        })
        .await;

        let events = &params_of(&daemon, "session.events.set_subscription.request")[0];
        assert!(events["events"].as_array().is_some_and(|all| all.len() > 3));
        assert_eq!(
            params_of(&daemon, "project.list.request")[0],
            json!({"sync": {}})
        );
        assert_eq!(
            params_of(&daemon, "workspace.list.request")[0],
            json!({"sync": {}, "subscribe": {}})
        );

        let upsert = json!({"kind": "upsert", "generation": "gen_1", "seq": 9,
            "project": {"projectId": "p", "projectDisplayName": "P", "projectRootPath": "/p",
                        "projectKind": "git"}});
        daemon.push_event("project.update", upsert);
        until("the project shows", || core.tree().projects.len() == 1).await;
        daemon.push_event(
            "project.update",
            json!({"kind": "remove", "generation": "gen_1", "seq": 10, "projectId": "p"}),
        );
        until("the project went", || core.tree().projects.is_empty()).await;

        core.set_presence(Presence {
            visible: true,
            server_id: Some(SERVER.to_owned()),
            agent_id: Some("ag1".to_owned()),
            terminal_id: None,
        });
        until("the heartbeat arrives", || {
            daemon.recorded_events().iter().any(|(method, params)| {
                method == "session.heartbeat"
                    && params["focusedAgentId"] == "ag1"
                    && params["appVisible"] == true
            })
        })
        .await;

        host.watch_timeline("ag1");
        until("watched", || {
            params_of(&daemon, "agent.timeline.set_subscription.request")
                .last()
                .is_some_and(|params| params == &json!({"agentIds": ["ag1"]}))
        })
        .await;
        host.unwatch_timeline("ag1");
        until("unwatched", || {
            params_of(&daemon, "agent.timeline.set_subscription.request")
                .last()
                .is_some_and(|params| params == &json!({"agentIds": []}))
        })
        .await;
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_restarted_daemon_is_listed_anew_and_subscriptions_return() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        let project = json!([{"projectId": "old", "projectDisplayName": "Old",
                              "projectRootPath": "/old", "projectKind": "git"}]);
        until("listed", || daemon.request_count("agent.list.request") == 1).await;

        let heard = Rc::new(RefCell::new(Vec::new()));
        let sink = heard.clone();
        daemon.set_default_response(
            "checkout.diff.subscribe.request",
            json!({"subscriptionId": "s1", "cwd": "/w", "files": [], "error": null}),
        );
        let stop = host.subscribe(
            "checkout.diff.subscribe.request".to_owned(),
            json!({"cwd": "/w", "compare": {"mode": "uncommitted"}}),
            Rc::new(move |event| sink.borrow_mut().push(event)),
        );
        until("snapshot", || heard.borrow().len() == 1).await;

        daemon.push_action("project.list.request", listing(project, "gen_2"));
        daemon.set_instance_id("inst_2");
        daemon.drop_all_connections();
        until("a new snapshot", || heard.borrow().len() == 3).await;
        {
            let heard = heard.borrow();
            assert!(matches!(heard[1], SubscriptionEvent::Restoring));
            assert!(matches!(heard[2], SubscriptionEvent::Snapshot { .. }));
        }
        until("relisted", || core.tree().projects.len() == 1).await;
        assert_eq!(
            params_of(&daemon, "project.list.request")[1],
            json!({"sync": {"generation": "gen_1", "afterSeq": 0}})
        );
        assert_eq!(host.view().instance_id.as_deref(), Some("inst_2"));

        stop();
        until("released", || {
            daemon.request_count("subscription.release.request") == 1
        })
        .await;
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_lost_write_is_not_sent_again() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        daemon.push_action("agent.message.send.request", ScriptedAction::DropConnection);
        let params = json!({"agentId": "a", "text": "hi", "messageId": "m"});
        let error = host
            .request("agent.message.send.request", params, None)
            .await
            .expect_err("lost");
        assert_eq!(error.code, "core_connection_lost");
        until("reconnected", || {
            daemon.request_count("agent.list.request") >= 2
        })
        .await;
        online(&core, SERVER).await;
        assert_eq!(daemon.request_count("agent.message.send.request"), 1);
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn updates_that_beat_the_answer_are_kept() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        until("settled", || {
            daemon.request_count("agent.list.request") == 1
        })
        .await;
        daemon.push_action("checkout.diff.subscribe.request", ScriptedAction::Hang);
        let heard = Rc::new(RefCell::new(Vec::new()));
        let sink = heard.clone();
        let _stop = host.subscribe(
            "checkout.diff.subscribe.request".to_owned(),
            json!({"cwd": "/w", "compare": {"mode": "uncommitted"}}),
            Rc::new(move |event| sink.borrow_mut().push(event)),
        );
        until("asked", || {
            daemon.request_count("checkout.diff.subscribe.request") == 1
        })
        .await;
        daemon.push_event("fs.update", json!({"subscriptionId": "s9", "n": 1}));
        let request = daemon
            .recorded_requests()
            .into_iter()
            .find(|request| request.method == "checkout.diff.subscribe.request")
            .expect("recorded");
        daemon.respond(
            &request.request_id,
            json!({"subscriptionId": "s9", "cwd": "/w", "files": [], "error": null}),
        );
        until("both", || heard.borrow().len() == 2).await;
        let heard = heard.borrow();
        assert!(matches!(heard[0], SubscriptionEvent::Snapshot { .. }));
        assert!(matches!(heard[1], SubscriptionEvent::Update { .. }));
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_lost_creation_is_asked_about_and_never_repeated() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        daemon.push_action("agent.create.request", ScriptedAction::DropConnection);
        daemon.push_action(
            "creation.subscribe.request",
            ScriptedAction::Respond(json!({"error": null, "snapshot": {
                "kind": "agent", "idempotencyKey": "k", "revision": 1, "workspaceId": null,
                "phase": "completed", "agentId": "ag",
                "agent": wire_agent(&json!({"id": "ag", "provider": "codex"})), "error": null,
            }})),
        );
        let agent = host
            .create_agent(json!({"config": {"provider": "codex", "cwd": "/w"}}))
            .await
            .expect("found again");
        assert_eq!(agent.agent_id, "ag");
        assert_eq!(daemon.request_count("agent.create.request"), 1);
        let key = params_of(&daemon, "agent.create.request")[0]["idempotencyKey"].clone();
        assert!(key.is_string());
        assert_eq!(
            params_of(&daemon, "creation.subscribe.request")[0],
            json!({"kind": "agent", "idempotencyKey": key, "subscribe": false})
        );
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_answer_to_a_creation_does_not_undo_what_the_updates_told() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        until("agents listed", || {
            daemon.request_count("agent.list.request") == 1
        })
        .await;
        let idle = wire_agent(&json!({"id": "ag", "status": "idle"}));
        daemon.push_event("agent.update", json!({"kind": "upsert", "agent": idle}));
        until("the agent shows", || core.tree().agents.len() == 1).await;
        daemon.push_action(
            "agent.create.request",
            ScriptedAction::Respond(json!({
                "agent": wire_agent(&json!({"id": "ag", "status": "running"})),
                "error": null,
            })),
        );

        let agent = host
            .create_agent(json!({"config": {"provider": "claude", "cwd": "/w"}}))
            .await
            .expect("created");

        assert_eq!(agent.status, AgentStatus::Idle);
        assert_eq!(core.tree().agents[0].status, AgentStatus::Idle);
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_creation_the_host_never_saw_reports_the_loss() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        daemon.push_action("agent.create.request", ScriptedAction::DropConnection);
        daemon.push_action(
            "creation.subscribe.request",
            ScriptedAction::Respond(json!({"snapshot": null, "error": null})),
        );
        let error = host
            .create_agent(json!({"config": {"provider": "codex", "cwd": "/w"}}))
            .await
            .expect_err("nothing was created");
        assert_eq!(error.code, "core_connection_lost");
        assert_eq!(daemon.request_count("agent.create.request"), 1);
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn another_daemon_at_the_address_is_an_error_until_retried() {
    local(async {
        let world = World::new();
        let (daemon, core, host) = connected(&world).await;
        world.daemon("a:1", "srv_other");
        daemon.drop_all_connections();
        until("refused", || host.status() == HostStatus::Error).await;
        assert_eq!(
            host.view().error.map(|error| error.code),
            Some("core_server_mismatch".to_owned())
        );
        tokio::time::advance(Duration::from_secs(600)).await;
        assert_eq!(host.status(), HostStatus::Error);
        world.serve("a:1", daemon);
        host.retry();
        online(&core, SERVER).await;
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn attention_and_the_main_link_hear_their_events() {
    local(async {
        let world = World::new();
        let (daemon, core, _host) = connected(&world).await;
        let notices = Rc::new(RefCell::new(Vec::new()));
        let sink = notices.clone();
        let _remove = signals()
            .attention
            .add(Rc::new(move |notice| sink.borrow_mut().push(notice)));
        let link = main_link(SERVER, &["voice.event"]).expect("known");

        daemon.push_event("other.event", json!({}));
        daemon.push_event("voice.event", json!({"n": 1}));
        daemon.push_event(
            "agent.attention.required",
            json!({"agentId": "a", "reason": "permission", "shouldNotify": true,
                   "timestamp": "1970-01-01T00:00:02Z",
                   "notification": {"title": "T", "body": "B",
                                    "data": {"serverId": SERVER, "agentId": "a",
                                             "reason": "permission", "workspaceId": "w"}}}),
        );
        until("noticed", || notices.borrow().len() == 1).await;
        let notice = notices.borrow()[0].clone();
        assert_eq!(notice.reason, AttentionReason::Permission);
        assert_eq!(notice.workspace_id.as_deref(), Some("w"));
        assert_eq!((notice.title.as_str(), notice.at_ms), ("T", 2000.0));

        assert!(matches!(
            link.next().await,
            LinkEvent::Event { method, .. } if method == "voice.event"
        ));
        daemon.drop_all_connections();
        assert!(matches!(link.next().await, LinkEvent::Closed(_)));
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_directory_is_read_again_on_the_next_demand() {
    local(async {
        let world = World::new();
        let daemon = world.daemon("a:1", SERVER);
        daemon.push_action(
            "project.list.request",
            ScriptedAction::Error {
                code: "internal".to_owned(),
                message: "not yet".to_owned(),
                retryable: true,
            },
        );
        let project = json!([{"projectId": "p", "projectDisplayName": "P",
                              "projectRootPath": "/p", "projectKind": "git"}]);
        daemon.push_action("project.list.request", listing(project, "gen_1"));
        let core = world.start().await;
        core.add_host(input("a", 1, None)).await.expect("added");
        online(&core, SERVER).await;
        // The other lists follow the failed one, so it has been answered by now.
        until("agents listed", || {
            daemon.request_count("agent.list.request") == 1
        })
        .await;
        assert!(core.tree().projects.is_empty());
        until("the host counts as read", || core.tree().listed == [SERVER]).await;

        let looking = |visible| Presence {
            visible,
            server_id: Some(SERVER.to_owned()),
            agent_id: None,
            terminal_id: None,
        };
        // Leaving the app is no demand.
        core.set_presence(looking(false));
        core.set_presence(looking(true));
        until("the project shows", || core.tree().projects.len() == 1).await;
        assert_eq!(daemon.request_count("project.list.request"), 2);
        // What was read is not read again.
        core.set_presence(looking(true));
        until("the heartbeats arrived", || {
            daemon
                .recorded_events()
                .iter()
                .filter(|(method, _)| method == "session.heartbeat")
                .count()
                >= 3
        })
        .await;
        assert_eq!(daemon.request_count("project.list.request"), 2);
        assert_eq!(daemon.request_count("agent.list.request"), 1);
        core.shutdown();
    })
    .await;
}
