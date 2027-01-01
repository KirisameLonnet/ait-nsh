use super::*;
use crate::hub::{MAX_PAYLOAD_BYTES, PayloadType};
use crate::test_support::{vector, vector_bytes};

#[test]
fn frames_equal_those_of_the_upstream_client() {
    let to = SessionTarget { node: "n" };
    let headers = [
        OutboundHeader::Hello {
            v: 1,
            resume: None,
            f: Some(&["lease", "hosts"]),
        },
        OutboundHeader::Hello {
            v: 1,
            resume: Some(Resume { link: "l", recv: 7 }),
            f: None,
        },
        OutboundHeader::Ack { a: 3 },
        OutboundHeader::State {
            visible: true,
            focus: Some(Focus {
                host: "h",
                agent: Some("a"),
                terminal: None,
            }),
        },
        OutboundHeader::Open {
            seq: 1,
            s: "s",
            to,
            share: Some("x"),
            k: Some(SessionKind::Download),
            w: Some(4096),
            za: false,
        },
        OutboundHeader::Open {
            seq: 2,
            s: "s",
            to,
            share: None,
            k: None,
            w: None,
            za: true,
        },
        OutboundHeader::Msg {
            seq: 3,
            s: "s",
            pt: PayloadType::Binary,
        },
        OutboundHeader::Close {
            seq: 4,
            s: "s",
            code: "done",
        },
    ];
    assert_eq!(vector("/hub").as_array().map(Vec::len), Some(headers.len()));
    for (index, header) in headers.iter().enumerate() {
        let payload = vector_bytes(&format!("/hub/{index}/payload"));
        let frame = header.encode(&payload).expect("fits");
        assert_eq!(
            frame,
            vector_bytes(&format!("/hub/{index}/frame")),
            "{header:?}"
        );
    }
}

#[test]
fn short_headers_have_their_names() {
    let header = |header: OutboundHeader<'_>| {
        let frame = header.encode(b"").expect("fits");
        String::from_utf8(frame[2..].to_vec()).expect("JSON")
    };
    assert_eq!(
        header(OutboundHeader::Ping { n: 1 }),
        r#"{"t":"ping","n":1}"#
    );
    assert_eq!(
        header(OutboundHeader::Credit { s: "s", c: 9 }),
        r#"{"t":"credit","s":"s","c":9}"#
    );
    assert_eq!(
        header(OutboundHeader::Call {
            seq: 2,
            id: "i",
            method: "m"
        }),
        r#"{"t":"call","seq":2,"id":"i","method":"m"}"#
    );
}

#[test]
fn what_the_hub_would_refuse_is_not_sent() {
    let long = "x".repeat(5000);
    let header = OutboundHeader::Credit { s: &long, c: 1 };
    assert!(matches!(
        header.encode(b""),
        Err(HubError::HeaderTooLarge(_))
    ));
    let payload = vec![0; MAX_PAYLOAD_BYTES + 1];
    let header = OutboundHeader::Ack { a: 1 };
    assert!(matches!(
        header.encode(&payload),
        Err(HubError::PayloadTooLarge(_))
    ));
}
