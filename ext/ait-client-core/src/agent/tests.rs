use std::rc::Rc;

use serde_json::{Value, json};

use super::wire::{Projection, apply_item, diff, parse_entry, project, take_echo};
use super::*;
use crate::composer::Outgoing;
use crate::core::runtime::CoreRuntime;
use crate::testkit::harness::{World, input, local, online, until, wire_agent};
use crate::testkit::{FakeDaemon, FakeDaemonConfig, ScriptedAction};
use crate::{
    CompactionStatus, DeliveryState, SendBehavior, TimelineBody, TimelinePhase, TimelineRow,
    TurnOutcome,
};

const GET: &str = "agent.timeline.get.request";
const WATCH: &str = "agent.timeline.set_subscription.request";
const RESOLVE: &str = "agent.permission.resolve.request";
const SEND: &str = "agent.message.send.request";
const QUEUE: &str = "agent.queue.update.request";

pub(crate) struct Rig {
    pub(crate) world: World,
    pub(crate) core: Rc<CoreRuntime>,
    pub(crate) daemon: FakeDaemon,
    pub(crate) host: Rc<HostRuntime>,
    pub(crate) agent: Rc<AgentRuntime>,
}

pub(crate) async fn rig(unimplemented: &[&str]) -> Rig {
    let world = World::new();
    let config = FakeDaemonConfig {
        server_id: "srv".to_owned(),
        unimplemented: unimplemented
            .iter()
            .map(|name| (*name).to_owned())
            .collect(),
        ..FakeDaemonConfig::default()
    };
    let daemon = FakeDaemon::new(config);
    world.serve("127.0.0.1:7000", daemon.clone());
    let core = world.start().await;
    core.add_host(input("127.0.0.1", 7000, None))
        .await
        .expect("added");
    online(&core, "srv").await;
    let host = core.host("srv").expect("host");
    let agent = host.agent_runtime("a1", || {
        AgentRuntime::new(host.clone(), "a1".to_owned(), None, false, None)
    });
    Rig {
        world,
        core,
        daemon,
        host,
        agent,
    }
}

pub(crate) fn sent(daemon: &FakeDaemon, method: &str) -> Vec<Value> {
    daemon
        .recorded_requests()
        .into_iter()
        .filter(|request| request.method == method)
        .map(|request| request.params)
        .collect()
}

pub(crate) fn snapshot(fields: &Value) -> AgentView {
    parse_agent_view("srv", &wire_agent(fields)).expect("a view")
}

fn assistant(start: u64, end: u64, text: &str) -> Value {
    json!({
        "provider": "claude", "seqStart": start, "seqEnd": end,
        "timestamp": "2026-01-01T00:00:00Z", "sourceSeqRanges": [], "collapsed": [],
        "item": { "type": "assistant_message", "text": text, "messageId": "m" }
    })
}

fn user(seq: u64, text: &str, message_id: &str) -> Value {
    json!({
        "provider": "claude", "seqStart": seq, "seqEnd": seq,
        "timestamp": "2026-01-01T00:00:00Z", "sourceSeqRanges": [], "collapsed": [],
        "item": { "type": "user_message", "text": text, "messageId": message_id }
    })
}

fn page(epoch: &str, entries: &[Value], has_older: bool, has_newer: bool) -> Value {
    let start = entries.first().map(|entry| entry["seqStart"].clone());
    let end = entries.last().map(|entry| entry["seqEnd"].clone());
    let cursor =
        |seq: Option<Value>| seq.map_or(Value::Null, |seq| json!({ "epoch": epoch, "seq": seq }));
    json!({
        "agentId": "a1", "agent": null, "direction": "tail", "projection": "projected",
        "epoch": epoch, "entries": entries,
        "startCursor": cursor(start), "endCursor": cursor(end),
        "window": { "minSeq": 0, "maxSeq": 0, "nextSeq": 1 },
        "hasOlder": has_older, "hasNewer": has_newer,
        "reset": false, "staleCursor": false, "gap": false, "error": null
    })
}

fn stream(epoch: &str, seq: u64, item: &Value) -> Value {
    json!({
        "agentId": "a1", "epoch": epoch, "seq": seq, "timestamp": "2026-01-01T00:00:00Z",
        "event": { "type": "timeline", "provider": "claude", "item": item }
    })
}

fn chunk(text: &str) -> Value {
    json!({ "type": "assistant_message", "text": text, "messageId": "m" })
}

fn texts(rows: &[TimelineRow]) -> Vec<String> {
    rows.iter()
        .filter(|row| !matches!(row.body, TimelineBody::TurnFooter { .. }))
        .map(|row| match &row.body {
            TimelineBody::UserMessage { text, .. }
            | TimelineBody::AssistantMessage { text, .. } => text.clone(),
            _ => row.id.clone(),
        })
        .collect()
}

fn rows(agent: &AgentRuntime) -> Vec<String> {
    agent.flush_timeline_now();
    texts(&agent.timeline().rows)
}

async fn follow(rig: &Rig, first: Value) {
    rig.daemon.push_action(GET, ScriptedAction::Respond(first));
    rig.agent.start_sync();
    until("the history is live", || {
        rig.agent.inner.borrow().timeline.state == SyncState::Live
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn events_during_the_snapshot_wait_and_join_by_seq() {
    local(async {
        let rig = rig(&[]).await;
        rig.daemon.push_action(GET, ScriptedAction::Hang);
        rig.agent.start_sync();
        until("the snapshot is asked", || {
            rig.daemon.request_count(GET) == 1
        })
        .await;
        let order: Vec<String> = rig
            .daemon
            .recorded_requests()
            .into_iter()
            .map(|request| request.method)
            .filter(|method| method == WATCH || method == GET)
            .collect();
        assert_eq!(order, [WATCH, GET]);
        assert_eq!(sent(&rig.daemon, WATCH), [json!({ "agentIds": ["a1"] })]);
        assert_eq!(
            sent(&rig.daemon, GET),
            [json!({
                "agentId": "a1", "direction": "tail", "limit": 40,
                "projection": "projected", "allowCached": true
            })]
        );

        rig.daemon
            .push_event("agent.stream", stream("e1", 2, &chunk("again")));
        rig.daemon
            .push_event("agent.stream", stream("e1", 3, &chunk(" more")));
        let request = rig
            .daemon
            .recorded_requests()
            .into_iter()
            .find(|request| request.method == GET)
            .expect("asked");
        rig.daemon.respond(
            &request.request_id,
            page("e1", &[assistant(1, 2, "hello")], false, false),
        );
        until("the event after the snapshot applies", || {
            rows(&rig.agent) == ["hello more"]
        })
        .await;

        // A repeat changes nothing, the next one extends.
        rig.daemon
            .push_event("agent.stream", stream("e1", 3, &chunk(" more")));
        rig.daemon
            .push_event("agent.stream", stream("e1", 4, &chunk("!")));
        until("the next applies once", || {
            rows(&rig.agent) == ["hello more!"]
        })
        .await;
        assert_eq!(rig.daemon.request_count(GET), 1);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_gap_is_filled_with_after_pages_until_none_is_newer() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "one", "u1")], false, false)).await;
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &[user(2, "two", "u2")], false, true)),
        );
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &[user(3, "three", "u3")], false, false)),
        );
        rig.daemon.push_event(
            "agent.stream",
            stream("e1", 4, &json!({ "type": "user_message", "text": "four" })),
        );
        until("the gap closes", || {
            rows(&rig.agent) == ["one", "two", "three", "four"]
        })
        .await;
        let after = |seq: u64| {
            json!({
                "agentId": "a1", "direction": "after", "limit": 40, "projection": "projected",
                "cursor": { "epoch": "e1", "seq": seq }
            })
        };
        assert_eq!(sent(&rig.daemon, GET)[1..], [after(1), after(2)]);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_new_epoch_starts_over_or_reads_the_tail_again() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(5, "old", "u1")], false, false)).await;
        rig.daemon
            .push_event("agent.stream", stream("e2", 1, &chunk("fresh")));
        until("it starts over", || rows(&rig.agent) == ["fresh"]).await;
        assert_eq!(rig.daemon.request_count(GET), 1);

        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e3", &[user(7, "tail", "u7")], false, false)),
        );
        rig.daemon
            .push_event("agent.stream", stream("e3", 7, &chunk("tail")));
        until("the tail replaces", || rows(&rig.agent) == ["tail"]).await;
        assert_eq!(sent(&rig.daemon, GET)[1]["direction"], "tail");

        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e4", &[user(1, "rewound", "u1")], false, false)),
        );
        rig.daemon.push_event(
            "agent.timeline.replacement",
            json!({ "agentId": "a1", "epoch": "e4" }),
        );
        until("the replacement is read", || {
            rows(&rig.agent) == ["rewound"]
        })
        .await;
        assert!(sent(&rig.daemon, GET)[2].get("cursor").is_none());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn older_pages_search_and_reveal_use_cursors() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(50, "new", "u")], true, false)).await;
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &[user(49, "old", "o")], false, true)),
        );
        rig.agent.load_older();
        until("the older row comes first", || {
            rows(&rig.agent) == ["old", "new"]
        })
        .await;
        assert!(!rig.agent.timeline().has_older);
        assert_eq!(
            sent(&rig.daemon, GET)[1],
            json!({
                "agentId": "a1", "direction": "before", "limit": 40,
                "projection": "projected", "cursor": { "epoch": "e1", "seq": 50 }
            })
        );

        rig.daemon.push_action(
            "agent.timeline.search.request",
            ScriptedAction::Respond(json!({
                "agentId": "a1", "epoch": "e1", "nextCursor": 9, "error": null,
                "locations": [{ "seq": 3, "role": "user" }]
            })),
        );
        let hits = rig
            .agent
            .search("needle".to_owned(), Some("12".to_owned()))
            .await
            .expect("hits");
        assert_eq!(hits.next_cursor.as_deref(), Some("9"));
        assert_eq!((hits.hits[0].seq, hits.hits[0].count), (3.0, 1));
        assert_eq!(
            sent(&rig.daemon, "agent.timeline.search.request"),
            [json!({ "agentId": "a1", "query": "needle", "cursor": 12 })]
        );

        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &[user(3, "found", "f")], true, true)),
        );
        let id = rig.agent.reveal(3.0).await.expect("revealed");
        assert_eq!(id, "msg:f");
        assert_eq!(sent(&rig.daemon, GET)[2]["cursor"]["seq"], 2);
        assert_eq!(rows(&rig.agent), ["found"]);
        assert!(rig.agent.timeline().has_newer);

        rig.agent.load_latest().await.expect("latest");
        assert_eq!(sent(&rig.daemon, GET)[3]["direction"], "tail");
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_reconnect_watches_again_and_continues_from_the_cursor() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "one", "u1")], false, false)).await;
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &[user(2, "two", "u2")], false, false)),
        );
        rig.daemon.drop_all_connections();
        until("the missed row comes once", || {
            rows(&rig.agent) == ["one", "two"]
        })
        .await;
        assert_eq!(
            sent(&rig.daemon, WATCH).last(),
            Some(&json!({ "agentIds": ["a1"] }))
        );
        assert_eq!(
            sent(&rig.daemon, GET)[1]["cursor"],
            json!({ "epoch": "e1", "seq": 1 })
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_watch_ends_a_minute_after_the_last_listener() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[], false, false)).await;
        rig.agent.inner.borrow_mut().timeline.release += 1;
        let release = rig.agent.inner.borrow().timeline.release;
        rig.agent.schedule_release(release);
        until("the watch ends", || {
            sent(&rig.daemon, WATCH).last() == Some(&json!({ "agentIds": [] }))
        })
        .await;
        assert_eq!(rig.agent.timeline().phase, TimelinePhase::Ready);
    })
    .await;
}

fn request(id: &str, kind: &str, extra: &Value) -> Value {
    let mut request = json!({ "id": id, "provider": "claude", "name": "Bash", "kind": kind });
    for (key, value) in extra.as_object().expect("an object") {
        request[key] = value.clone();
    }
    request
}

fn ask(rig: &Rig, request: &Value) {
    rig.daemon.push_event(
        "agent.permission.request",
        json!({ "agentId": "a1", "request": request }),
    );
}

fn phases(agent: &AgentRuntime) -> Vec<AnswerPhase> {
    agent
        .screen()
        .permissions
        .iter()
        .map(|permission| permission.phase)
        .collect()
}

#[tokio::test(start_paused = true)]
async fn answers_carry_the_protocol_response_and_the_requesting_agent() {
    local(async {
        let rig = rig(&[]).await;
        ask(&rig, &request("p1", "tool", &json!({})));
        ask(
            &rig,
            &request(
                "p2",
                "tool",
                &json!({ "ownerAgentId": "root", "requestingAgentId": "kid" }),
            ),
        );
        ask(
            &rig,
            &request("p3", "plan", &json!({ "ownerAgentId": "root" })),
        );
        until("the cards show", || phases(&rig.agent).len() == 3).await;
        rig.agent
            .answer_permission("p1".to_owned(), "accept".to_owned(), None)
            .await
            .expect("allowed");
        rig.agent
            .answer_permission("p2".to_owned(), "reject".to_owned(), Some("no".to_owned()))
            .await
            .expect("denied");
        rig.agent
            .answer_permission("p3".to_owned(), "accept".to_owned(), None)
            .await
            .expect("allowed");
        let allow = json!({ "behavior": "allow", "selectedActionId": "accept" });
        assert_eq!(
            sent(&rig.daemon, RESOLVE),
            [
                json!({ "agentId": "a1", "requestId": "p1", "response": allow }),
                json!({
                    "agentId": "root", "requestId": "p2", "requestingAgentId": "kid",
                    "response": {
                        "behavior": "deny", "selectedActionId": "reject", "message": "no"
                    }
                }),
                json!({
                    "agentId": "root", "requestId": "p3", "requestingAgentId": "a1",
                    "response": allow
                }),
            ]
        );
        assert!(phases(&rig.agent).is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_answer_cut_off_is_uncertain_and_never_sent_again() {
    local(async {
        let rig = rig(&[]).await;
        ask(&rig, &request("p1", "tool", &json!({})));
        until("the card shows", || phases(&rig.agent).len() == 1).await;
        rig.daemon
            .push_action(RESOLVE, ScriptedAction::DropConnection);
        let answered = rig
            .agent
            .answer_permission("p1".to_owned(), "accept".to_owned(), None)
            .await;
        assert_eq!(answered.expect_err("cut off").code, "core_connection_lost");
        assert_eq!(phases(&rig.agent), [AnswerPhase::Uncertain]);
        until("online again", || {
            rig.daemon.handshake_count() > 1 && rig.host.status() == crate::HostStatus::Online
        })
        .await;
        rig.agent
            .answer_permission("p1".to_owned(), "accept".to_owned(), None)
            .await
            .expect_err("not while unknown");
        assert_eq!(rig.daemon.request_count(RESOLVE), 1);

        rig.daemon.push_action(
            "agent.get.request",
            ScriptedAction::Respond(json!({
                "agent": wire_agent(&json!({
                    "pendingPermissions": [request("p1", "tool", &json!({}))]
                })),
                "error": null
            })),
        );
        rig.agent
            .check_permission("p1".to_owned())
            .await
            .expect("checked");
        assert_eq!(phases(&rig.agent), [AnswerPhase::Open]);
        assert_eq!(
            sent(&rig.daemon, "agent.get.request"),
            [json!({ "agentId": "a1" })]
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_silent_host_turns_slow_then_uncertain() {
    local(async {
        let rig = rig(&[]).await;
        ask(&rig, &request("p1", "tool", &json!({})));
        until("the card shows", || phases(&rig.agent).len() == 1).await;
        rig.daemon.push_action(RESOLVE, ScriptedAction::Hang);
        let agent = rig.agent.clone();
        let task = tokio::task::spawn_local(async move {
            agent
                .answer_permission("p1".to_owned(), "accept".to_owned(), None)
                .await
        });
        until("slow", || phases(&rig.agent) == [AnswerPhase::Slow]).await;
        task.await.expect("ran").expect_err("timed out");
        assert_eq!(phases(&rig.agent), [AnswerPhase::Uncertain]);
        assert_eq!(rig.daemon.request_count(RESOLVE), 1);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_snapshot_seeds_and_clears_cards_and_queue() {
    local(async {
        let rig = rig(&[]).await;
        let queued = json!({
            "messageId": "q1", "text": "next", "imageCount": 1, "attachmentCount": 0,
            "createdAt": null, "startRetry": { "attempt": 1, "maxAttempts": 3 }
        });
        rig.agent.update_agent_view(snapshot(&json!({
            "pendingPermissions": [request("p1", "tool", &json!({}))],
            "inputQueue": { "nextTurn": [queued], "nextStep": [] }
        })));
        let screen = rig.agent.screen();
        assert_eq!(screen.permissions[0].request_id, "p1");
        assert_eq!(screen.queue.items[0].retry.as_deref(), Some("1/3"));
        rig.agent.update_agent_view(snapshot(&json!({})));
        let screen = rig.agent.screen();
        assert!(screen.permissions.is_empty() && screen.queue.items.is_empty());
    })
    .await;
}

fn message(text: &str) -> Outgoing {
    Outgoing {
        text: text.to_owned(),
        images: Vec::new(),
        attachments: Vec::new(),
        records: Vec::new(),
    }
}

fn answer(accepted: bool, placement: &str) -> ScriptedAction {
    ScriptedAction::Respond(json!({
        "agentId": "a1", "accepted": accepted, "error": null, "placement": placement
    }))
}

fn deliveries(agent: &AgentRuntime) -> Vec<DeliveryState> {
    agent.flush_timeline_now();
    agent
        .timeline()
        .rows
        .iter()
        .filter_map(|row| match row.body {
            TimelineBody::UserMessage { delivery, .. } => Some(delivery),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn a_message_keeps_one_row_from_sending_to_echo() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[], false, false)).await;
        rig.daemon.push_action(SEND, answer(true, "started"));
        let outgoing = Outgoing {
            images: vec![json!({ "data": "aGk=", "mimeType": "image/png" })],
            attachments: vec![json!({ "type": "text", "mimeType": "text/plain", "text": "t" })],
            ..message("hi")
        };
        let receipt = rig
            .agent
            .send_message(outgoing, SendBehavior::Steer)
            .await
            .expect("sent");
        assert_eq!(
            sent(&rig.daemon, SEND),
            [json!({
                "agentId": "a1", "messageId": receipt.message_id, "text": "hi",
                "activeTurnBehavior": "steer",
                "images": [{ "data": "aGk=", "mimeType": "image/png" }],
                "attachments": [{ "type": "text", "mimeType": "text/plain", "text": "t" }]
            })]
        );
        assert_eq!(deliveries(&rig.agent), [DeliveryState::Delivered]);
        let id = rig.agent.timeline().rows[0].id.clone();
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                1,
                &json!({
                    "type": "user_message", "text": "hi", "messageId": "native",
                    "clientMessageId": receipt.message_id
                }),
            ),
        );
        until("the echo takes the row", || {
            rig.agent.inner.borrow().timeline.outbox.is_empty()
        })
        .await;
        assert_eq!(rows(&rig.agent), ["hi"]);
        assert_eq!(rig.agent.timeline().rows[0].id, id);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn what_surely_failed_is_removed_and_what_is_unknown_stays_uncertain() {
    local(async {
        let rig = rig(&[QUEUE]).await;
        rig.daemon.push_action(SEND, answer(false, "started"));
        let refused = rig
            .agent
            .send_message(message("no"), SendBehavior::Steer)
            .await;
        assert_eq!(refused.expect_err("refused").code, "message_rejected");
        assert!(deliveries(&rig.agent).is_empty());

        rig.daemon.push_action(SEND, answer(true, "queued"));
        rig.agent
            .send_message(message("later"), SendBehavior::Queue)
            .await
            .expect("queued");
        assert!(deliveries(&rig.agent).is_empty());
        assert_eq!(
            sent(&rig.daemon, SEND)[1]["activeTurnBehavior"],
            "interrupt"
        );

        rig.daemon.push_action(SEND, ScriptedAction::DropConnection);
        let lost = rig
            .agent
            .send_message(message("maybe"), SendBehavior::Steer)
            .await;
        assert_eq!(lost.expect_err("lost").code, "core_connection_lost");
        assert_eq!(deliveries(&rig.agent), [DeliveryState::Uncertain]);
        until("online again", || rig.daemon.handshake_count() > 1).await;
        assert_eq!(rig.daemon.request_count(SEND), 3);
    })
    .await;
}

fn queue_of(ids: &[&str]) -> Value {
    let items: Vec<Value> = ids
        .iter()
        .map(|id| {
            json!({
                "messageId": id, "text": format!("t-{id}"), "imageCount": 0,
                "attachmentCount": 0, "createdAt": null
            })
        })
        .collect();
    json!({ "nextTurn": items, "nextStep": [] })
}

fn queue_answer(code: Option<&str>, queue: &Value) -> ScriptedAction {
    let mut answer = json!({
        "agentId": "a1", "accepted": code.is_none(), "error": code, "queue": queue
    });
    if let Some(code) = code {
        answer["code"] = json!(code);
    }
    ScriptedAction::Respond(answer)
}

fn queued(agent: &AgentRuntime) -> Vec<String> {
    let screen = agent.screen();
    screen
        .queue
        .items
        .into_iter()
        .map(|item| item.message_id)
        .collect()
}

#[tokio::test(start_paused = true)]
async fn the_hosts_queue_is_edited_and_replaced_by_its_answers() {
    local(async {
        let rig = rig(&[]).await;
        rig.daemon.push_event(
            "agent.stream",
            json!({
                "agentId": "a1", "timestamp": "2026-01-01T00:00:00Z",
                "event": {
                    "type": "queue_updated", "provider": "claude",
                    "queue": queue_of(&["a", "b", "c"])
                }
            }),
        );
        until("the queue shows", || queued(&rig.agent).len() == 3).await;

        rig.daemon
            .push_action(QUEUE, queue_answer(None, &queue_of(&["a", "b", "c"])));
        rig.agent.begin_queue_edit("a");
        rig.agent.set_queue_edit("a", "edited");
        rig.agent
            .end_queue_edit("a".to_owned(), true)
            .await
            .expect("saved");

        rig.daemon
            .push_action(QUEUE, queue_answer(None, &queue_of(&["b", "c"])));
        let withdrawn = rig
            .agent
            .withdraw_queued("a".to_owned())
            .await
            .expect("out");
        assert_eq!(withdrawn.text, "t-a");

        // Already sent: the host's queue and reason are shown, and no text comes back.
        rig.daemon.push_action(
            QUEUE,
            queue_answer(Some("queue-item-not-found"), &queue_of(&["b", "c"])),
        );
        let gone = rig
            .agent
            .withdraw_queued("b".to_owned())
            .await
            .expect("no error");
        assert!(gone.text.is_empty() && gone.attachments.is_empty());
        let shown = rig.agent.screen().queue.error.expect("said so");
        assert_eq!(shown.code, "queue-item-not-found");

        rig.daemon.push_action(
            QUEUE,
            queue_answer(Some("queue-item-not-found"), &queue_of(&["c"])),
        );
        rig.daemon
            .push_action(QUEUE, queue_answer(None, &queue_of(&[])));
        rig.agent
            .steer_queued(None)
            .await
            .expect("gone is no error");
        assert!(queued(&rig.agent).is_empty());
        assert!(rig.agent.screen().queue.error.is_none());
        let update =
            |id: &str, action: &str| json!({ "agentId": "a1", "messageId": id, "action": action });
        let mut edit = update("a", "edit");
        edit["text"] = json!("edited");
        assert_eq!(
            sent(&rig.daemon, QUEUE),
            [
                edit,
                update("a", "remove"),
                update("b", "remove"),
                update("b", "steer"),
                update("c", "steer")
            ]
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_host_without_a_queue_keeps_messages_until_the_turn_ends() {
    local(async {
        let rig = rig(&[QUEUE]).await;
        rig.agent
            .update_agent_view(snapshot(&json!({ "status": "running" })));
        let receipt = rig
            .agent
            .send_message(message("later"), SendBehavior::Queue)
            .await
            .expect("kept");
        assert_eq!(queued(&rig.agent), [receipt.message_id.as_str()]);
        assert_eq!(rig.daemon.request_count(SEND), 0);
        rig.daemon.push_action(SEND, answer(true, "started"));
        rig.agent
            .update_agent_view(snapshot(&json!({ "status": "idle" })));
        until("it goes out", || rig.daemon.request_count(SEND) == 1).await;
        assert_eq!(sent(&rig.daemon, SEND)[0]["messageId"], receipt.message_id);
        assert!(queued(&rig.agent).is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn stop_and_rewind_report_the_hosts_refusal() {
    local(async {
        let rig = rig(&[]).await;
        rig.agent.stop(None).await.expect("stopped");
        assert_eq!(
            sent(&rig.daemon, "agent.cancel.request"),
            [json!({ "agentId": "a1", "keepQueue": false })]
        );
        rig.daemon.push_action(
            "agent.rewind.request",
            ScriptedAction::Respond(json!({ "agentId": "a1", "ok": false, "error": "busy" })),
        );
        let refused = rig
            .agent
            .rewind("u1".to_owned(), crate::RewindMode::Both)
            .await;
        assert_eq!(refused.expect_err("refused").code, "rewind_failed");
        assert_eq!(
            sent(&rig.daemon, "agent.rewind.request"),
            [json!({ "agentId": "a1", "messageId": "u1", "mode": "both" })]
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_providers_sub_agent_shows_its_history_and_updates() {
    local(async {
        let rig = rig(&[]).await;
        let descriptor = json!({
            "id": "s1", "parentAgentId": "a1", "provider": "claude", "title": "Search",
            "description": null, "status": "running", "createdAt": "2026-01-01T00:00:00Z",
            "updatedAt": "2026-01-01T00:00:00Z", "toolCallId": null, "cwd": "/w"
        });
        rig.daemon.push_action(
            "agent.provider_subagents.list.request",
            ScriptedAction::Respond(json!({
                "parentAgentId": "a1", "subagents": [descriptor], "error": null
            })),
        );
        rig.daemon.push_action(
            "agent.provider_subagents.timeline.get.request",
            ScriptedAction::Respond(json!({
                "parentAgentId": "a1", "subagentId": "s1", "epoch": "e1",
                "provider": "claude", "direction": "tail",
                "window": { "minSeq": 1, "maxSeq": 1, "nextSeq": 2 },
                "rows": [{
                    "seq": 1, "timestamp": "2026-01-01T00:00:00Z",
                    "item": { "type": "assistant_message", "text": "looking" }
                }],
                "hasOlder": false, "hasNewer": false, "reset": false, "staleCursor": false,
                "gap": false, "error": null
            })),
        );
        let child = rig.host.agent_runtime("a1/s1", || {
            AgentRuntime::new(
                rig.host.clone(),
                "s1".to_owned(),
                Some("a1".to_owned()),
                true,
                None,
            )
        });
        child.start_sync();
        until("the history shows", || rows(&child) == ["looking"]).await;
        until("the descriptor shows", || child.screen().agent.is_some()).await;
        assert!(child.is_read_only());
        assert_eq!(
            sent(&rig.daemon, WATCH).last(),
            Some(&json!({ "agentIds": ["a1"] }))
        );
        assert_eq!(
            sent(&rig.daemon, "agent.provider_subagents.list.request"),
            [json!({ "parentAgentId": "a1" })]
        );
        assert_eq!(
            sent(&rig.daemon, "agent.provider_subagents.timeline.get.request"),
            [json!({
                "parentAgentId": "a1", "subagentId": "s1", "direction": "tail", "limit": 40
            })]
        );
        rig.daemon.push_event(
            "agent.provider_subagents.update",
            json!({
                "kind": "timeline", "parentAgentId": "a1", "subagentId": "s1",
                "provider": "claude", "seq": 2, "epoch": "e1",
                "timestamp": "2026-01-01T00:00:00Z",
                "item": { "type": "reasoning", "text": "hm" }
            }),
        );
        until("the update shows", || rows(&child).len() == 2).await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_removed_host_is_not_kept_alive_by_its_sessions() {
    local(async {
        let Rig {
            world,
            core,
            daemon,
            host,
            agent,
        } = rig(&[]).await;
        daemon.push_action(GET, ScriptedAction::Hang);
        agent.start_sync();
        let composer = crate::composer::ComposerRuntime::for_agent(host.clone(), &agent);
        ask_of(&daemon);
        until("the card shows", || agent.screen().permissions.len() == 1).await;
        let flow = agent.question("q1").expect("a flow");
        let (host_left, agent_left) = (Rc::downgrade(&host), Rc::downgrade(&agent));
        core.remove_host("srv", None).await.expect("removed");
        drop((host, agent, composer, flow));
        until("the sessions end", || {
            agent_left.upgrade().is_none() && host_left.upgrade().is_none()
        })
        .await;
        drop(world);
    })
    .await;
}

fn ask_of(daemon: &FakeDaemon) {
    let question = json!({ "header": "H", "question": "Q?", "options": [] });
    daemon.push_event(
        "agent.permission.request",
        json!({
            "agentId": "a1",
            "request": request("q1", "question", &json!({ "input": { "questions": [question] } }))
        }),
    );
}

#[test]
fn unknown_items_keep_their_place_and_tools_group() {
    let entry = |seq: u64, item: Value| {
        parse_entry(
            &json!({ "seqStart": seq, "seqEnd": seq, "item": item }),
            &[],
        )
        .expect("an entry")
    };
    let call = |seq: u64, id: &str| {
        entry(
            seq,
            json!({
                "type": "tool_call", "callId": id, "name": "Bash", "status": "failed",
                "error": "x", "detail": { "type": "shell", "command": "ls\nmore" }
            }),
        )
    };
    let mut items = Vec::new();
    for item in [
        entry(1, json!({ "type": "from_the_future" })),
        call(2, "c1"),
        call(3, "c2"),
        entry(
            4,
            json!({ "type": "todo", "items": [{ "text": "a", "completed": true }] }),
        ),
    ] {
        apply_item(&mut items, item, false);
    }
    let preferences = crate::core::runtime::CoreRuntime::current()
        .map_or_else(crate::Core::preferences, |core| core.preferences());
    let project_with = |expanded: &std::collections::HashMap<String, bool>| {
        project(
            &items,
            &[],
            &Projection {
                preferences: &preferences,
                expanded,
                running: false,
                started_at_ms: None,
                started_after_seq: None,
                outcomes: &std::collections::HashMap::new(),
            },
        )
    };
    let closed = project_with(&std::collections::HashMap::new());
    assert!(matches!(closed[0].body, TimelineBody::Plugin { .. }));
    let TimelineBody::ToolGroup { summary, calls, .. } = &closed[1].body else {
        panic!("a group");
    };
    assert_eq!((summary.commands, summary.failed, calls.len()), (2, 2, 0));
    assert_eq!(closed.len(), 3);
    let open = project_with(&std::iter::once(("tg:c1".to_owned(), true)).collect());
    let TimelineBody::ToolGroup { calls, .. } = &open[1].body else {
        panic!("a group");
    };
    assert_eq!(calls[0].summary, "ls");
    assert!(matches!(
        diff(&closed, &open)[..],
        [crate::TimelineOp::Update { index: 1, .. }]
    ));
    assert!(matches!(
        diff(&closed, &closed[..2])[..],
        [crate::TimelineOp::Splice {
            index: 2,
            remove: 1,
            ..
        }]
    ));
}

#[test]
fn an_echo_matches_by_client_id_then_message_id_then_text() {
    let sent = |id: &str| super::wire::Optimistic {
        message_id: id.to_owned(),
        text: "same".to_owned(),
        image_count: 0,
        image_sources: Vec::new(),
        at_ms: 0.0,
        delivery: DeliveryState::Sending,
    };
    let echo =
        |item: Value| parse_entry(&json!({ "seq": 1, "item": item }), &[]).expect("an entry");
    let mut outbox = vec![sent("a"), sent("b"), sent("c")];
    let matched = |outbox: &mut Vec<_>, item: Value, live| {
        take_echo(outbox, &echo(item), live).map(|sent| sent.message_id)
    };
    let user = |extra: Value| {
        let mut item = json!({ "type": "user_message", "text": "same" });
        for (key, value) in extra.as_object().expect("an object") {
            item[key] = value.clone();
        }
        item
    };
    let by_client = user(json!({ "clientMessageId": "c", "messageId": "a" }));
    assert_eq!(matched(&mut outbox, by_client, true).as_deref(), Some("c"));
    assert_eq!(
        matched(&mut outbox, user(json!({ "messageId": "b" })), true).as_deref(),
        Some("b")
    );
    assert_eq!(matched(&mut outbox, user(json!({})), false), None);
    assert_eq!(
        matched(&mut outbox, user(json!({})), true).as_deref(),
        Some("a")
    );
}

fn footers(agent: &AgentRuntime) -> Vec<(String, bool, Option<TurnOutcome>)> {
    agent.flush_timeline_now();
    agent
        .timeline()
        .rows
        .iter()
        .filter_map(|row| match &row.body {
            TimelineBody::TurnFooter {
                running, outcome, ..
            } => Some((row.id.clone(), *running, *outcome)),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn turn_footers_run_and_survive_reading_the_tail_again() {
    local(async {
        let rig = rig(&[]).await;
        let history = [user(1, "one", "a"), assistant(2, 2, "first")];
        follow(&rig, page("e1", &history, false, false)).await;
        let first = ("turn:msg:a".to_owned(), false, Some(TurnOutcome::Completed));
        assert_eq!(footers(&rig.agent), std::slice::from_ref(&first));

        rig.agent
            .update_agent_view(snapshot(&json!({ "status": "running" })));
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                3,
                &json!({ "type": "user_message", "text": "two", "messageId": "b" }),
            ),
        );
        until("the second turn begins", || {
            rows(&rig.agent).contains(&"two".to_owned())
        })
        .await;
        let second = ("turn:msg:b".to_owned(), true, None);
        assert_eq!(footers(&rig.agent), [first.clone(), second]);

        rig.agent
            .update_agent_view(snapshot(&json!({ "status": "idle" })));
        assert_eq!(footers(&rig.agent), std::slice::from_ref(&first));

        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &history, false, false)),
        );
        rig.agent.load_latest().await.expect("latest");
        assert_eq!(footers(&rig.agent), [first]);
    })
    .await;
}

/// A message steered into the turn closes the response before it, not the turn.
#[tokio::test(start_paused = true)]
async fn a_steered_message_does_not_end_the_steps_before_it() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "one", "a")], false, false)).await;
        rig.agent.update_agent_view(snapshot(&json!({
            "status": "running", "activeTurn": { "startedAt": "2026-01-01T00:00:00Z" }
        })));
        let items = [
            json!({ "type": "user_message", "text": "two", "messageId": "b" }),
            chunk("working"),
            json!({ "type": "user_message", "text": "also", "messageId": "c" }),
        ];
        for (seq, item) in (2..).zip(&items) {
            rig.daemon
                .push_event("agent.stream", stream("e1", seq, item));
        }
        until("the steered message shows", || {
            rows(&rig.agent).contains(&"also".to_owned())
        })
        .await;
        let steered = |agent: &AgentRuntime| {
            footers(agent)
                .into_iter()
                .filter(|(id, ..)| id != "turn:msg:a")
                .map(|(_, running, outcome)| (running, outcome))
                .collect::<Vec<_>>()
        };
        assert_eq!(steered(&rig.agent), [(true, None), (true, None)]);

        rig.agent
            .update_agent_view(snapshot(&json!({ "status": "idle" })));
        assert!(steered(&rig.agent).iter().all(|(running, _)| !running));
    })
    .await;
}

/// Even when live stream items omit `timestamp`, a steered response stays running while older
/// historical turns remain completed.
#[tokio::test(start_paused = true)]
async fn a_steered_message_without_timestamps_still_stays_running() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "old", "a")], false, false)).await;
        rig.daemon.push_event(
            "agent.stream",
            json!({
                "agentId": "a1",
                "event": {
                    "type": "timeline",
                    "epoch": "e1",
                    "seq": 2,
                    "item": { "type": "assistant_message", "text": "done", "messageId": "m1" }
                }
            }),
        );
        until("old turn ready", || {
            rows(&rig.agent).contains(&"done".to_owned())
        })
        .await;
        rig.daemon.push_event(
            "agent.stream",
            json!({ "agentId": "a1", "event": { "type": "turn_started" } }),
        );
        for (seq, item) in (3..).zip([
            json!({ "type": "user_message", "text": "two", "messageId": "b" }),
            chunk("working"),
            json!({ "type": "user_message", "text": "also", "messageId": "c" }),
        ]) {
            rig.daemon.push_event(
                "agent.stream",
                json!({
                    "agentId": "a1",
                    "event": { "type": "timeline", "epoch": "e1", "seq": seq, "item": item }
                }),
            );
        }
        until("steered without timestamps shows", || {
            rows(&rig.agent).contains(&"also".to_owned())
        })
        .await;
        let by_id = footers(&rig.agent);
        assert_eq!(
            by_id,
            vec![
                ("turn:msg:a".to_owned(), false, Some(TurnOutcome::Completed)),
                ("turn:msg:b".to_owned(), true, None),
                ("turn:msg:c".to_owned(), true, None),
            ]
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_compaction_without_an_id_is_one_row_from_start_to_end() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "one", "a")], false, false)).await;
        let statuses = |agent: &AgentRuntime| {
            agent.flush_timeline_now();
            agent
                .timeline()
                .rows
                .iter()
                .filter_map(|row| match &row.body {
                    TimelineBody::Compaction { status, .. } => Some(*status),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let steps = [
            ("loading", vec![CompactionStatus::Loading]),
            ("completed", vec![CompactionStatus::Completed]),
            (
                "loading",
                vec![CompactionStatus::Completed, CompactionStatus::Loading],
            ),
            (
                "failed",
                vec![CompactionStatus::Completed, CompactionStatus::Failed],
            ),
        ];
        for (seq, (status, shown)) in (2..).zip(steps) {
            rig.daemon.push_event(
                "agent.stream",
                stream(
                    "e1",
                    seq,
                    &json!({ "type": "compaction", "status": status }),
                ),
            );
            until("the row follows", || statuses(&rig.agent) == shown).await;
        }
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn compaction_merges_unkeyed_loading_into_keyed_end_but_not_across_turns() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "one", "a")], false, false)).await;
        let compactions = |agent: &AgentRuntime| {
            agent.flush_timeline_now();
            agent
                .timeline()
                .rows
                .iter()
                .filter_map(|row| match &row.body {
                    TimelineBody::Compaction { status, .. } => Some(*status),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        // Turn 1: loading without compactionId, completed WITH compactionId -> merges into 1 row.
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                2,
                &json!({ "type": "compaction", "status": "loading" }),
            ),
        );
        until("loading shows", || {
            compactions(&rig.agent) == vec![CompactionStatus::Loading]
        })
        .await;
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                3,
                &json!({
                    "type": "compaction",
                    "compactionId": "c1",
                    "status": "completed",
                    "trigger": "auto"
                }),
            ),
        );
        until("merged into completed", || {
            compactions(&rig.agent) == vec![CompactionStatus::Completed]
        })
        .await;
        // Orphaned loading in Turn 1 must NOT be overwritten by an unkeyed completed in Turn 2.
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                4,
                &json!({ "type": "compaction", "status": "loading" }),
            ),
        );
        until("orphan loading shows", || {
            compactions(&rig.agent) == vec![CompactionStatus::Completed, CompactionStatus::Loading]
        })
        .await;
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                5,
                &json!({ "type": "user_message", "text": "two", "messageId": "b" }),
            ),
        );
        rig.daemon.push_event(
            "agent.stream",
            stream(
                "e1",
                6,
                &json!({ "type": "compaction", "status": "completed" }),
            ),
        );
        until("new turn compaction is separate", || {
            compactions(&rig.agent)
                == vec![
                    CompactionStatus::Completed,
                    CompactionStatus::Loading,
                    CompactionStatus::Completed,
                ]
        })
        .await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_listener_may_call_the_session_while_an_event_is_routed() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[user(1, "one", "a")], false, false)).await;
        let calls = Rc::new(std::cell::Cell::new(0));
        let (agent, host, seen) = (rig.agent.clone(), rig.host.clone(), calls.clone());
        rig.host.on_event_now(
            "agent.stream",
            Rc::new(move |_| {
                seen.set(seen.get() + 1);
                agent.flush_timeline_now();
                agent.flush_screen_now();
                let _ = (agent.timeline(), agent.screen());
                agent.update_agent_view(snapshot(&json!({ "status": "running" })));
                agent.load_older();
                host.on_event_now("agent.stream", Rc::new(|_| {}));
            }),
        );
        rig.daemon
            .push_event("agent.stream", stream("e1", 2, &chunk("hi")));
        until("the event arrives", || {
            rows(&rig.agent).contains(&"hi".to_owned())
        })
        .await;
        assert_eq!(calls.get(), 1);
    })
    .await;
}

#[test]
fn user_message_extracts_image_sources_voice_transcript_and_author() {
    let entry = parse_entry(
        &json!({
            "seqStart": 1,
            "seqEnd": 1,
            "timestamp": "2026-01-01T00:00:00Z",
            "item": {
                "type": "user_message",
                "text": "check these",
                "messageId": "m-img",
                "imageSources": [" /host/a.png ", "", "https://example.com/b.png"],
                "voiceTranscript": [
                    { "role": "user", "text": "hello" },
                    { "role": "assistant", "text": "hi there" },
                    { "role": "other", "text": "note" }
                ],
                "author": {
                    "kind": "guest",
                    "userId": "u1",
                    "shareId": "sh1",
                    "displayName": "Alice"
                }
            }
        }),
        &[],
    )
    .expect("parsed");

    let TimelineBody::UserMessage {
        image_count,
        image_sources,
        voice_transcript,
        author,
        ..
    } = entry.body
    else {
        panic!("expected user message");
    };
    assert_eq!(image_count, 2);
    assert_eq!(
        image_sources
            .iter()
            .map(crate::ImageSource::as_str)
            .collect::<Vec<_>>(),
        ["/host/a.png", "https://example.com/b.png"]
    );
    assert_eq!(voice_transcript.len(), 3);
    assert_eq!(
        (
            voice_transcript[0].role.as_str(),
            voice_transcript[0].text.as_str()
        ),
        ("user", "hello")
    );
    assert_eq!(voice_transcript[1].role, "assistant");
    assert_eq!(voice_transcript[2].role, "unknown");
    assert_eq!(
        author,
        Some(json!({
            "kind": "guest",
            "userId": "u1",
            "shareId": "sh1",
            "displayName": "Alice"
        }))
    );
}

#[tokio::test(start_paused = true)]
async fn optimistic_message_keeps_local_images_across_echo_and_resync() {
    local(async {
        let rig = rig(&[]).await;
        follow(&rig, page("e1", &[], false, false)).await;
        rig.daemon.push_action(SEND, answer(true, "started"));
        let outgoing = Outgoing {
            images: vec![
                json!({ "data": "aGk=", "mimeType": "image/png" }),
                json!({ "data": "Ynll", "mimeType": "image/jpeg" }),
            ],
            ..message("with pics")
        };
        let receipt = rig
            .agent
            .send_message(outgoing, SendBehavior::Steer)
            .await
            .expect("sent");
        rig.agent.flush_timeline_now();
        let before = rig.agent.timeline().rows;
        assert_eq!(before.len(), 1);
        let row_id = before[0].id.clone();
        let expected_local: Vec<crate::ImageSource> = vec![
            "data:image/png;base64,aGk=".into(),
            "data:image/jpeg;base64,Ynll".into(),
        ];
        let TimelineBody::UserMessage {
            image_count,
            image_sources,
            ..
        } = &before[0].body
        else {
            panic!("expected optimistic user message");
        };
        assert_eq!(*image_count, 2);
        assert_eq!(*image_sources, expected_local);

        // Live server echo arrives with host paths: row id and local data URIs stay intact.
        let echoed_item = json!({
            "type": "user_message",
            "text": "with pics",
            "messageId": "native-1",
            "clientMessageId": receipt.message_id,
            "imageSources": ["/host/provider-images/1.png", "/host/provider-images/2.jpg"]
        });
        rig.daemon
            .push_event("agent.stream", stream("e1", 1, &echoed_item));
        until("echo settles outbox", || {
            rig.agent.inner.borrow().timeline.outbox.is_empty()
        })
        .await;
        rig.agent.flush_timeline_now();
        let after_echo = rig.agent.timeline().rows;
        assert_eq!(after_echo.len(), 1);
        assert_eq!(after_echo[0].id, row_id);
        let TimelineBody::UserMessage {
            delivery,
            image_sources,
            ..
        } = &after_echo[0].body
        else {
            panic!("expected echoed user message");
        };
        assert_eq!(*delivery, DeliveryState::Delivered);
        assert_eq!(*image_sources, expected_local);

        // Reloading the tail still preserves local previews for this sent message.
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page(
                "e1",
                &[json!({
                    "provider": "claude",
                    "seqStart": 1,
                    "seqEnd": 1,
                    "timestamp": "2026-01-01T00:00:00Z",
                    "sourceSeqRanges": [],
                    "collapsed": [],
                    "item": echoed_item
                })],
                false,
                false,
            )),
        );
        rig.agent.load_latest().await.expect("reloaded");
        rig.agent.flush_timeline_now();
        let after_reload = rig.agent.timeline().rows;
        assert_eq!(after_reload.len(), 1);
        let TimelineBody::UserMessage { image_sources, .. } = &after_reload[0].body else {
            panic!("expected reloaded user message");
        };
        assert_eq!(*image_sources, expected_local);
    })
    .await;
}

#[test]
fn image_only_echo_without_ids_matches_by_image_count() {
    let mut outbox = vec![
        super::wire::Optimistic {
            message_id: "one".to_owned(),
            text: String::new(),
            image_count: 1,
            image_sources: vec!["data:image/png;base64,MQ==".into()],
            at_ms: 0.0,
            delivery: DeliveryState::Sending,
        },
        super::wire::Optimistic {
            message_id: "two".to_owned(),
            text: String::new(),
            image_count: 2,
            image_sources: vec![
                "data:image/png;base64,MQ==".into(),
                "data:image/png;base64,Mg==".into(),
            ],
            at_ms: 1.0,
            delivery: DeliveryState::Sending,
        },
    ];
    let echo = parse_entry(
        &json!({
            "seq": 1,
            "item": {
                "type": "user_message",
                "text": "",
                "imageSources": ["/host/1.png", "/host/2.png"]
            }
        }),
        &[],
    )
    .expect("parsed");
    let matched = take_echo(&mut outbox, &echo, true).expect("matched");
    assert_eq!(matched.message_id, "two");
    assert_eq!(outbox.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn reveal_prompt_fetches_centered_window_and_exposes_epoch() {
    local(async {
        let rig = rig(&[]).await;
        follow(
            &rig,
            page("e1", &[user(100, "latest", "u100")], true, false),
        )
        .await;
        rig.agent.flush_timeline_now();
        assert_eq!(rig.agent.timeline().epoch.as_deref(), Some("e1"));

        // Non-overlapping jump detaches into Revealed with a centered before-window.
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page(
                "e1",
                &[user(10, "early", "u10"), user(20, "target", "u20")],
                true,
                true,
            )),
        );
        let id = rig
            .agent
            .reveal_prompt("e1".to_owned(), 20.0)
            .await
            .expect("revealed prompt");
        assert_eq!(id, "msg:u20");
        assert_eq!(
            sent(&rig.daemon, GET)[1],
            json!({
                "agentId": "a1",
                "direction": "before",
                "cursor": { "epoch": "e1", "seq": 41 },
                "limit": 40,
                "projection": "projected",
                "mergeWindow": true
            })
        );
        assert_eq!(rows(&rig.agent), ["early", "target"]);
        assert!(rig.agent.timeline().has_newer);
        assert!(rig.agent.timeline().has_older);

        // Load latest restores the live tail.
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page(
                "e1",
                &[user(100, "tail-start", "u100"), user(120, "latest", "u120")],
                true,
                false,
            )),
        );
        rig.agent.load_latest().await.expect("latest");
        rig.agent.flush_timeline_now();
        assert!(!rig.agent.timeline().has_newer);

        // Contiguous overlapping jump merges without losing the live tail.
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page(
                "e1",
                &[user(95, "near", "u95"), user(100, "tail-start", "u100")],
                true,
                true,
            )),
        );
        let near_id = rig
            .agent
            .reveal_prompt("e1".to_owned(), 95.0)
            .await
            .expect("merged prompt");
        assert_eq!(near_id, "msg:u95");
        assert_eq!(rows(&rig.agent), ["near", "tail-start", "latest"]);
        assert!(!rig.agent.timeline().has_newer);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn reveal_prompt_drops_stale_request_when_superseded() {
    local(async {
        let rig = rig(&[]).await;
        follow(
            &rig,
            page("e1", &[user(100, "latest", "u100")], true, false),
        )
        .await;
        rig.daemon.push_action(GET, ScriptedAction::Hang);
        rig.daemon.push_action(
            GET,
            ScriptedAction::Respond(page("e1", &[user(50, "second", "u50")], true, true)),
        );

        let agent_a = Rc::clone(&rig.agent);
        let first =
            tokio::task::spawn_local(
                async move { agent_a.reveal_prompt("e1".to_owned(), 10.0).await },
            );
        until("first request sent", || rig.daemon.request_count(GET) == 2).await;

        let second_id = rig
            .agent
            .reveal_prompt("e1".to_owned(), 50.0)
            .await
            .expect("second wins");
        assert_eq!(second_id, "msg:u50");

        let first_req = rig
            .daemon
            .recorded_requests()
            .into_iter()
            .filter(|request| request.method == GET)
            .nth(1)
            .expect("first jump request");
        rig.daemon.respond(
            &first_req.request_id,
            page("e1", &[user(10, "first", "u10")], true, true),
        );
        assert!(first.await.expect("join").is_err());
        assert_eq!(rows(&rig.agent), ["second"]);
    })
    .await;
}
