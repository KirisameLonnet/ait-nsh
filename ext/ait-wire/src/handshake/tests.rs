use std::collections::BTreeSet;

use serde_json::json;

use super::*;
use crate::envelope::{ServerMessage, decode_message};
use crate::test_support::vector;

fn accepted(info: &Value) -> ServerHello {
    let text = json!({
        "type": "server_info",
        "connection_id": "c",
        "info": info,
        "negotiated_capabilities": ["agent.list.request", "agent.get.request"],
    })
    .to_string();
    match decode_message(&text).expect("decodes") {
        ServerMessage::Hello(hello) => *hello,
        other => panic!("not a hello: {other:?}"),
    }
}

/// Capabilities are a set: compare hellos without their order.
fn sorted(mut hello: Value) -> Value {
    for key in ["capabilities", "required_capabilities"] {
        let names: BTreeSet<String> =
            serde_json::from_value(hello[key].take()).expect("a list of names");
        hello[key] = json!(names);
    }
    hello
}

#[test]
fn hellos_equal_those_of_the_upstream_client() {
    let encoded = |hello: Hello<'_>| -> Value {
        serde_json::from_str(&hello.encode().expect("valid")).expect("JSON")
    };
    assert_eq!(
        sorted(encoded(Hello::single("client-1"))),
        sorted(vector("/hellos/single").clone())
    );
    for channel in Channel::ALL {
        assert_eq!(
            sorted(encoded(Hello::split("client-1", channel))),
            sorted(vector(&format!("/hellos/split/{}", channel.index())).clone())
        );
    }
}

#[test]
fn a_dedicated_connection_requires_all_it_declares() {
    let hello = Hello::dedicated("c", &["browser.tunnel.open.request"]);
    assert_eq!(hello.capabilities, ["browser.tunnel.open.request"]);
    assert_eq!(
        hello.required_capabilities,
        ["browser.tunnel.open.request", SINGLE_CONNECTION_CAPABILITY]
    );
    assert!(hello.encode().is_ok());
}

#[test]
fn hellos_a_daemon_would_refuse_are_not_sent() {
    assert_eq!(
        Hello::single("").encode(),
        Err(HandshakeError::InvalidId(String::new()))
    );
    let mut split = Hello::split("c", Channel::Agents);
    split.capabilities.push("one.more");
    assert_eq!(
        split.encode(),
        Err(HandshakeError::TooManyCapabilities {
            count: 65,
            limit: 64
        })
    );
}

#[test]
fn only_protocol_one_zero_is_accepted() {
    let check = |protocol: Value| {
        accepted(&json!({"server_id": "s", "protocol": protocol})).check_protocol()
    };
    assert_eq!(check(json!({"major": 1, "minor": 0})), Ok(()));
    for other in [
        json!({"major": 1, "minor": 1}),
        json!({"major": 2, "minor": 0}),
        Value::Null,
    ] {
        assert_eq!(check(other), Err(HandshakeError::UnsupportedProtocol));
    }
}

#[test]
fn odd_limits_do_not_refuse_a_daemon() {
    let hello = accepted(&json!({"server_id": "s", "limits": {"message_bytes": 1}}));
    assert_eq!(hello.info.limits, None);
}

#[test]
fn a_restart_between_two_channels_is_seen() {
    let hello = |instance: &str| accepted(&json!({"server_id": "s", "instance_id": instance}));
    assert_eq!(hello("1").check_same_daemon(&hello("1")), Ok(()));
    assert_eq!(
        hello("1").check_same_daemon(&hello("2")),
        Err(HandshakeError::DaemonRestarted)
    );
}

#[test]
fn a_method_must_be_negotiated_and_implemented() {
    let hello = accepted(&json!({
        "server_id": "s",
        "features": [server::SINGLE_CONNECTION],
        "implemented_capabilities": ["agent.list.request", "agent.create.request"],
        "future": {"kept": true},
    }));
    assert!(hello.supports("agent.list.request"));
    assert!(!hello.supports("agent.get.request"));
    assert!(!hello.supports("agent.create.request"));
    assert!(hello.info.supports_single_connection());
    assert_eq!(hello.info.extra["future"], json!({"kept": true}));
}

#[test]
fn old_daemons_are_told_by_their_refusal() {
    assert!(needs_split_mode(&ErrorCode::new("unsupported_capability")));
    assert!(needs_split_mode(&ErrorCode::new("invalid_message")));
    assert!(!needs_split_mode(&ErrorCode::new("server_draining")));
}
