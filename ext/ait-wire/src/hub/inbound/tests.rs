use serde_json::json;

use super::*;
use crate::hub::{REQUIRED_FEATURES, join_frame};
use crate::test_support::{damaged, vector_bytes};

fn header(value: &Value) -> Result<InboundHeader, HubError> {
    let frame = join_frame(value.to_string().as_bytes(), b"")?;
    InboundFrame::decode(&frame).map(|frame| frame.header)
}

fn welcome(extra: &Value) -> Result<Welcome, HubError> {
    let mut value = json!({
        "t": "welcome", "link": "l", "resumed": false, "recv": 0, "node_id": "n",
        "grace_seconds": 30,
    });
    for (key, field) in extra.as_object().expect("an object") {
        value[key] = field.clone();
    }
    match header(&value)? {
        InboundHeader::Welcome(welcome) => Ok(welcome),
        other => panic!("not a welcome: {other:?}"),
    }
}

#[test]
fn a_welcome_tells_what_is_missing() {
    let old = welcome(&json!({"f": ["lease", "hosts"]})).expect("valid");
    assert_eq!(
        old.missing_features(&REQUIRED_FEATURES),
        ["state", "credit", "download"]
    );
    let new = welcome(&json!({"f": REQUIRED_FEATURES})).expect("valid");
    assert!(new.missing_features(&REQUIRED_FEATURES).is_empty());
}

#[test]
fn the_inflated_size_never_exceeds_a_payload() {
    let limit = |extra: Value| welcome(&extra).expect("valid").inflate_limit();
    assert_eq!(limit(json!({})), MAX_PAYLOAD_BYTES);
    assert_eq!(limit(json!({"max_payload": 0})), MAX_PAYLOAD_BYTES);
    assert_eq!(limit(json!({"max_payload": 4096})), 4096);
    assert_eq!(limit(json!({"max_payload": u64::MAX})), MAX_PAYLOAD_BYTES);
}

#[test]
fn a_logged_welcome_hides_its_secret() {
    let welcome = welcome(&json!({"resume_token": "hush"})).expect("valid");
    assert!(!format!("{welcome:?}").contains("hush"));
    let token = welcome.resume_token.expect("a token");
    assert_eq!(token.expose(), "hush");
}

#[test]
fn odd_hints_do_not_refuse_a_welcome() {
    let odd = json!({"ping_seconds": 2.5, "max_payload": "large"});
    let welcome = welcome(&odd).expect("valid");
    assert_eq!(welcome.ping_seconds, None);
    assert_eq!(welcome.inflate_limit(), MAX_PAYLOAD_BYTES);
}

#[test]
fn a_welcome_without_its_fields_is_refused() {
    for wrong in [
        json!({"link": ""}),
        json!({"node_id": null}),
        json!({"recv": -1}),
        json!({"recv": 1_u64 << 53}),
        json!({"resumed": "no"}),
        json!({"resume_token": ""}),
    ] {
        assert!(welcome(&wrong).is_err(), "{wrong}");
    }
}

#[test]
fn numbered_frames_are_told_from_the_others() {
    let numbered = [
        json!({"t": "open", "seq": 5, "s": "s"}),
        json!({"t": "accept", "seq": 5, "s": "s", "w": 10, "za": true}),
        json!({"t": "msg", "seq": 5, "s": "s", "pt": "text"}),
        json!({"t": "close", "seq": 5, "s": "s", "code": "done"}),
        json!({"t": "hosts", "seq": 5, "ver": 1, "full": true}),
        json!({"t": "groups", "seq": 5}),
        json!({"t": "share_presence", "seq": 5}),
        json!({"t": "desktop", "seq": 5}),
        json!({"t": "reply", "seq": 5, "id": "i"}),
        json!({
            "t": "event", "seq": 5, "sub": "s", "cursor": 1, "host_id": "h", "event_id": "e",
            "method": "agent.update",
        }),
    ];
    for value in numbered {
        assert_eq!(header(&value).expect("valid").seq(), Some(5), "{value}");
    }
    let others = [
        json!({"t": "ack", "a": 1}),
        json!({"t": "pong", "n": 1}),
        json!({"t": "error", "code": "bye"}),
        json!({"t": "credit", "s": "s", "c": 1}),
        json!({"t": "of_the_future", "seq": 5}),
    ];
    for value in others {
        assert_eq!(header(&value).expect("valid").seq(), None, "{value}");
    }
    assert_eq!(
        header(&json!({"t": "of_the_future"})).expect("valid"),
        InboundHeader::Unknown
    );
}

#[test]
fn malformed_headers_are_refused() {
    for value in [
        json!(null),
        json!([]),
        json!({}),
        json!({"t": 1}),
        json!({"t": "ack"}),
        json!({"t": "msg", "seq": 1, "s": "", "pt": "text"}),
        json!({"t": "msg", "seq": 1, "s": "s", "pt": "video"}),
        json!({"t": "credit", "s": "s", "c": 1.5}),
    ] {
        assert!(matches!(header(&value), Err(HubError::Json(_))), "{value}");
    }
    assert!(InboundFrame::decode(b"\x00\x02\xff\xff").is_err());
}

fn message(session: Option<&str>, compressed: bool, payload: &[u8]) -> Vec<u8> {
    let mut header = json!({"t": "msg", "seq": 1, "pt": "text", "z": compressed});
    if let Some(session) = session {
        header["s"] = json!(session);
    }
    join_frame(header.to_string().as_bytes(), payload).expect("fits")
}

#[test]
fn only_marked_payloads_of_a_session_are_inflated() {
    let compressed = vector_bytes("/deflate/compressed");
    let content = |frame: &[u8], limit| {
        let frame = InboundFrame::decode(frame).expect("valid");
        frame.content(limit).map(Cow::into_owned)
    };
    let marked = message(Some("s"), true, &compressed);
    assert_eq!(
        content(&marked, Some(10_000)).expect("inflates").len(),
        4000
    );
    assert!(matches!(
        content(&marked, None),
        Err(HubError::UnexpectedDeflate)
    ));
    assert!(matches!(
        content(&marked, Some(3999)),
        Err(HubError::InflatedTooLarge(3999))
    ));
    for plain in [
        message(Some("s"), false, &compressed),
        message(None, true, &compressed),
    ] {
        assert_eq!(content(&plain, Some(10_000)).expect("as it is"), compressed);
    }
    let accept = json!({"t": "accept", "seq": 1, "s": "s", "z": true}).to_string();
    let accept = join_frame(accept.as_bytes(), &compressed).expect("fits");
    assert_eq!(
        content(&accept, Some(10_000)).expect("inflates").len(),
        4000
    );
}

#[test]
fn damaged_frames_do_no_harm() {
    let frame = message(Some("s"), true, &vector_bytes("/deflate/compressed"));
    for bytes in damaged(&frame) {
        if let Ok(frame) = InboundFrame::decode(&bytes) {
            let _ = frame.content(Some(10_000));
        }
    }
}
