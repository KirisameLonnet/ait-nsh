use std::collections::BTreeSet;

use serde_json::json;

use super::*;
use crate::test_support::vector;

fn names(pointer: &str) -> BTreeSet<&'static str> {
    vector(pointer)
        .as_array()
        .expect("a list of capabilities")
        .iter()
        .map(|name| name.as_str().expect("a name"))
        .collect()
}

#[test]
fn the_table_is_sorted_and_complete() {
    assert!(METHODS.windows(2).all(|pair| pair[0].name < pair[1].name));
    assert_eq!(METHODS.len(), 273);
    for spec in METHODS {
        assert_eq!(lookup(spec.name), Some(spec));
        assert!(spec.channel.is_some(), "{} has no channel", spec.name);
    }
    assert_eq!(lookup("no.such.method"), None);
}

#[test]
fn capabilities_equal_those_of_the_upstream_client() {
    let single: BTreeSet<_> = single_capabilities().into_iter().collect();
    assert_eq!(single, names("/hellos/single/capabilities"));
    for channel in Channel::ALL {
        let capabilities = channel.capabilities();
        let pointer = format!("/hellos/split/{}/capabilities", channel.index());
        assert!(capabilities.len() <= MAX_CHANNEL_CAPABILITIES);
        assert_eq!(
            capabilities.into_iter().collect::<BTreeSet<_>>(),
            names(&pointer)
        );
    }
}

#[test]
fn channels_overlap_only_in_releasing_subscriptions() {
    let total: usize = Channel::ALL
        .iter()
        .map(|channel| channel.capabilities().len())
        .sum();
    assert_eq!(total, METHODS.len() + Channel::ALL.len() - 1);
    let reset = lookup("checkout.reset_workspace.request").expect("known");
    assert_eq!(reset.channel(), Some(Channel::Files));
}

#[test]
fn answers_with_other_names_are_kept() {
    let cases = [
        (
            "agent.resume.request",
            ResponseName::Status("agent_resumed"),
        ),
        (
            "agent.import.request",
            ResponseName::Status("agent_resumed"),
        ),
        (
            "agent.refresh.request",
            ResponseName::Status("agent_refreshed"),
        ),
        (
            "server.restart.request",
            ResponseName::Status("restart_requested"),
        ),
        (
            "server.shutdown.request",
            ResponseName::Status("shutdown_requested"),
        ),
        (
            "agent.attention.clear.request",
            ResponseName::Message("clear_agent_attention_response"),
        ),
        ("terminal.unsubscribe.request", ResponseName::Unnamed),
        (
            "agent.list.request",
            ResponseName::Message("agent.list.response"),
        ),
    ];
    for (name, response) in cases {
        assert_eq!(lookup(name).expect("known").response(), response, "{name}");
    }
}

#[test]
fn tunnels_are_known_but_not_declared_by_the_main_connection() {
    let spec = lookup("browser.tunnel.write.request").expect("known");
    assert_eq!(spec.channel(), None);
    assert!(!spec.retries_admission() && !spec.replay_safe());
    assert!(!single_capabilities().contains(&spec.name()));
}

/// What a request that may be repeated does, as the last word of its name. A new word here must be
/// looked at by a person: repeating a request with an effect applies it twice.
const HARMLESS: &[&str] = &[
    "capture",
    "context",
    "describe",
    "diagnostics",
    "doctor",
    "explorer",
    "file_diff",
    "get",
    "get_check_details",
    "get_status",
    "history",
    "host_stats",
    "inspect",
    "ledger",
    "list",
    "list_prompts",
    "logs",
    "ping",
    "read",
    "search",
    "search_repositories",
    "set_subscription",
    "status",
    "subscribe",
    "suggestions",
    "summary",
    "timeline",
    "types",
    "v2",
    "validate",
    "wait",
];

#[test]
fn only_requests_without_effects_are_replayed() {
    for spec in METHODS.iter().filter(|spec| spec.replay_safe()) {
        assert_eq!(spec.kind(), MethodKind::Request);
        let name = spec.name().trim_end_matches(".request");
        let action = name.rsplit('.').next().expect("a last word");
        assert!(HARMLESS.contains(&action), "{name} may change something");
    }
}

#[test]
fn the_wait_for_an_answer_fits_the_method() {
    let timeout = |name: &str, params: Value| {
        let params = params.as_object().expect("an object");
        lookup(name).expect("known").timeout(params)
    };
    let minutes = |minutes| Some(Duration::from_mins(minutes));
    assert_eq!(timeout("file.upload.request", json!({})), minutes(30));
    assert_eq!(timeout("agent.list.request", json!({})), minutes(1));
    let wait = "agent.finish.wait.request";
    assert_eq!(
        timeout(wait, json!({"timeoutMs": 300_000})),
        Some(Duration::from_secs(305))
    );
    assert_eq!(timeout(wait, json!({})), None);
    assert!(timeout(wait, json!({"timeoutMs": u64::MAX})).is_some());
}

#[test]
fn binary_frames_pick_their_channel() {
    for opcode in 0..=u8::MAX {
        let channel = match opcode {
            0x01..=0x05 => Some(Channel::Workspaces),
            0x10..=0x12 | 0x40..=0x42 => Some(Channel::Files),
            _ => None,
        };
        assert_eq!(Channel::of_binary(opcode), channel, "{opcode:#04x}");
    }
}
