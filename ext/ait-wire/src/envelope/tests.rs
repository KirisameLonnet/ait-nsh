use serde_json::json;

use super::*;
use crate::handshake::ServerInfo;
use crate::test_support::{damaged, vector};

fn host(features: &Value) -> ServerInfo {
    serde_json::from_value(json!({"server_id": "s", "features": features})).expect("valid info")
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        other => panic!("not an object: {other}"),
    }
}

fn encode(method: &str, id: Option<&str>, params: Value) -> Result<OutgoingMessage, EnvelopeError> {
    encode_message(method, id, object(params), &host(&json!([])))
}

fn wire(message: &OutgoingMessage) -> Value {
    serde_json::from_str(&message.text).expect("JSON")
}

#[test]
fn envelopes_equal_those_of_the_upstream_client() {
    let cases = vector("/envelopes").as_array().expect("a list");
    assert_eq!(cases.len(), 14);
    for case in cases {
        let mut message = object(case["message"].clone());
        let method = message["type"].as_str().expect("a type").to_owned();
        // The schema of an answer to the host keeps its parameters in `payload`.
        if let Some(payload) = message.remove("payload") {
            message = object(payload);
        }
        let encoded =
            encode_message(&method, None, message, &host(&case["features"])).expect("encodes");
        assert_eq!(wire(&encoded), case["wire"], "{method}");
        assert_eq!(
            encoded.request_id.as_deref(),
            case["wire"]["request_id"].as_str()
        );
    }
}

#[test]
fn the_request_id_of_the_envelope_is_not_the_one_of_the_business() {
    let message = encode(
        "agent.permission.resolve.request",
        Some("rpc-1"),
        json!({"agentId": "a", "requestId": "perm-1"}),
    )
    .expect("encodes");
    assert_eq!(wire(&message)["request_id"], "rpc-1");
    assert_eq!(wire(&message)["params"]["requestId"], "perm-1");

    // A provider may name a permission in ways no envelope could.
    let odd = "p\n".repeat(100);
    let message = encode(
        "agent.permission.resolve.request",
        None,
        json!({"requestId": odd}),
    )
    .expect("encodes");
    assert!(valid_id(message.request_id.as_deref().expect("an id")));
    assert_eq!(wire(&message)["params"]["requestId"], odd.as_str());

    let missing = encode("agent.side_question.ask.request", None, json!({}));
    assert!(matches!(missing, Err(EnvelopeError::MissingRequestId(_))));
}

#[test]
fn pings_carry_their_id_as_nonce() {
    let message = encode("connection.ping", None, json!({})).expect("encodes");
    let id = message.request_id.as_deref().expect("an id");
    assert_eq!(wire(&message)["params"], json!({"nonce": id}));
}

#[test]
fn events_have_no_request_id() {
    // An id would make the caller wait for an answer that never comes.
    let message = encode("voice.audio.played", Some("r"), json!({"id": "chunk"})).expect("encodes");
    assert_eq!(message.request_id, None);
    assert_eq!(
        wire(&message),
        json!({"type": "event", "method": "voice.audio.played", "params": {"id": "chunk"}})
    );
}

#[test]
fn what_cannot_be_sent_is_refused() {
    assert!(matches!(
        encode("no.such.method", None, json!({})),
        Err(EnvelopeError::UnknownMethod(_))
    ));
    assert!(matches!(
        encode("agent.list.request", Some(""), json!({})),
        Err(EnvelopeError::InvalidRequestId)
    ));
    assert!(matches!(
        encode("agent.list.request", None, json!({"requestId": "a\nb"})),
        Err(EnvelopeError::InvalidRequestId)
    ));
    assert!(matches!(
        encode(
            "browser.automation.execute.response",
            None,
            json!({"ok": true})
        ),
        Err(EnvelopeError::MissingRequestId(_))
    ));
    assert!(matches!(to_params(&7), Err(EnvelopeError::ParamsNotObject)));
}

#[test]
fn answers_and_errors_are_read() {
    assert_eq!(
        decode_message(r#"{"type":"response","request_id":"r","result":{"a":1}}"#).expect("reads"),
        ServerMessage::Response {
            request_id: "r".to_owned(),
            result: json!({"a": 1})
        }
    );
    let error = |text| match decode_message(text).expect("reads") {
        ServerMessage::Error(error) => error,
        other => panic!("not an error: {other:?}"),
    };
    let busy = error(
        r#"{"type":"error","request_id":"r","code":"resource_exhausted","message":"Busy","retryable":true}"#,
    );
    assert_eq!(busy.code, ErrorCode::RESOURCE_EXHAUSTED);
    assert!(busy.retryable);
    // An event was refused: no request, and an old daemon gives no text.
    let event = error(r#"{"type":"error","request_id":null,"code":"brand_new"}"#);
    assert_eq!(event.request_id, None);
    assert_eq!(event.message, "brand_new");
    assert!(!event.retryable);
}

#[test]
fn events_get_their_canonical_method() {
    let method = |name: &str| {
        let text = json!({"type": "event", "method": name, "params": {}}).to_string();
        match decode_message(&text).expect("reads") {
            ServerMessage::Event { method, .. } => method,
            other => panic!("not an event: {other:?}"),
        }
    };
    assert_eq!(method("agent_stream"), "agent.stream");
    assert_eq!(
        method("agent_permission_request"),
        "agent.permission.request"
    );
    assert_eq!(method("project.update"), "project.update");
}

#[test]
fn acknowledgements_and_host_calls_are_told_apart() {
    let event = |method: &str, params: Value| {
        decode_message(&json!({"type": "event", "method": method, "params": params}).to_string())
    };
    assert_eq!(
        event("connection.chunk.ack", json!({"id": 1, "offset": 262_144})).expect("reads"),
        ServerMessage::ChunkAck {
            id: 1,
            offset: 262_144
        }
    );
    assert_eq!(
        event(
            "connection.upload.ack",
            json!({"requestId": "u", "opcode": 16})
        )
        .expect("reads"),
        ServerMessage::UploadAck {
            request_id: "u".to_owned(),
            opcode: 0x10
        }
    );
    assert!(event("connection.chunk.ack", json!({"id": -1, "offset": 0})).is_err());
    let params = json!({"requestId": "call", "command": {"command": "list_tabs"}});
    let ServerMessage::HostCall(call) = event(BROWSER_EXECUTE, params.clone()).expect("reads")
    else {
        panic!("not a host call");
    };
    assert_eq!((call.request_id.as_str(), &call.params), ("call", &params));
    assert!(event(BROWSER_EXECUTE, json!({})).is_err());
}

#[test]
fn malformed_messages_are_errors_not_panics() {
    for text in [
        "",
        "null",
        "[]",
        "{}",
        r#"{"type":7}"#,
        r#"{"type":"surprise"}"#,
        r#"{"type":"response","result":{}}"#,
        r#"{"type":"error"}"#,
        r#"{"type":"event"}"#,
        r#"{"type":"server_info","info":{}}"#,
        r#"{"type":"server_info","info":{"server_id":"s"}}"#,
    ] {
        assert!(decode_message(text).is_err(), "{text}");
    }
    let message =
        br#"{"type":"event","method":"connection.chunk.ack","params":{"id":1,"offset":2}}"#;
    for bytes in damaged(message) {
        if let Ok(text) = std::str::from_utf8(&bytes) {
            let _ = decode_message(text);
        }
    }
}

#[test]
fn answers_get_the_names_of_the_schemas() {
    let name = |method: &str, result: Value, agent: Option<&str>| {
        let spec = methods::lookup(method).expect("known");
        name_response(spec, "r", result, agent)
            .map(|response| (response.name, Value::Object(response.payload)))
    };
    assert_eq!(
        name("agent.list.request", json!({"agents": []}), None),
        Some((
            "agent.list.response",
            json!({"agents": [], "requestId": "r"})
        ))
    );
    assert_eq!(
        name("agent.resume.request", json!({}), Some("a")),
        Some((
            "status",
            json!({"status": "agent_resumed", "agentId": "a", "requestId": "r"})
        ))
    );
    // The result knows better which agent it is about.
    let (_, payload) = name(
        "agent.import.request",
        json!({"agentId": "new"}),
        Some("old"),
    )
    .expect("named");
    assert_eq!(payload["agentId"], "new");
    assert_eq!(name("terminal.unsubscribe.request", json!({}), None), None);
    let resolved = json!({"agentId": "a", "requestId": "perm-1", "resolution": {}});
    assert_eq!(
        name("agent.permission.resolve.request", resolved.clone(), None),
        Some(("agent.permission.resolved", resolved))
    );
}
