//! Vectors shared with the upstream TypeScript codec, see `scripts/check-hub-interop.mjs`.

use std::fmt::Write as _;

use ait_wire::device_proof::{DeviceKey, DeviceKind, DeviceProof, ProofPurpose, ProofStatement};
use ait_wire::hub::inbound::{InboundFrame, InboundHeader};
use ait_wire::hub::outbound::{Focus, OutboundHeader, Resume, SessionTarget};
use ait_wire::hub::{HubLane, PayloadType, SessionKind};
use serde_json::{Value, json};

const RUST: &str = include_str!("../vectors/rust.json");
const UPSTREAM: &str = include_str!("../vectors/ts.json");

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, byte| {
        write!(text, "{byte:02x}").expect("written to memory");
        text
    })
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex"))
        .collect()
}

fn register() -> ProofPurpose<'static> {
    ProofPurpose::Register {
        installation_id: "installation-1",
        registration_id: "registration-1",
        device_name: "Test device",
    }
}

fn ticket(lane: HubLane) -> ProofPurpose<'static> {
    ProofPurpose::Ticket {
        node_session_id: "node-session-1",
        lane,
    }
}

type Sent = (&'static str, OutboundHeader<'static>, &'static [u8]);

fn sent() -> [Sent; 10] {
    [
        (
            "hello",
            OutboundHeader::Hello {
                v: 1,
                resume: None,
                f: Some(&["lease", "credit"]),
            },
            b"",
        ),
        (
            "resume",
            OutboundHeader::Hello {
                v: 1,
                resume: Some(Resume {
                    link: "link-1",
                    recv: 7,
                }),
                f: None,
            },
            b"",
        ),
        ("ack", OutboundHeader::Ack { a: 9 }, b""),
        ("ping", OutboundHeader::Ping { n: 3 }, b""),
        (
            "state",
            OutboundHeader::State {
                visible: true,
                focus: Some(Focus {
                    host: "host-1",
                    agent: Some("agent-1"),
                    terminal: None,
                }),
            },
            b"",
        ),
        ("credit", OutboundHeader::Credit { s: "s1", c: 4096 }, b""),
        (
            "call",
            OutboundHeader::Call {
                seq: 1,
                id: "c1",
                method: "share.subscribe",
            },
            b"{}",
        ),
        (
            "open",
            OutboundHeader::Open {
                seq: 2,
                s: "s1",
                to: SessionTarget { node: "node-1" },
                share: Some("share-1"),
                k: Some(SessionKind::Download),
                w: Some(1024),
                za: true,
            },
            b"token",
        ),
        (
            "msg",
            OutboundHeader::Msg {
                seq: 3,
                s: "s1",
                pt: PayloadType::Text,
            },
            "h\u{e9}llo".as_bytes(),
        ),
        (
            "close",
            OutboundHeader::Close {
                seq: 4,
                s: "s1",
                code: "done",
            },
            b"",
        ),
    ]
}

fn encoded() -> Value {
    let frames: Vec<Value> = sent()
        .into_iter()
        .map(|(name, header, payload)| {
            let bytes = header.encode(payload).expect("within the limits");
            json!({ "name": name, "hex": hex(&bytes) })
        })
        .collect();
    let key = DeviceKey::from_secret_bytes(&[7; 32]).expect("a scalar");
    let proofs: Vec<Value> = [("register", register()), ("ticket", ticket(HubLane::Main))]
        .into_iter()
        .map(|(name, purpose)| {
            let proof = key
                .prove(&ProofStatement {
                    purpose,
                    kind: DeviceKind::Desktop,
                    at: 1_800_000_000,
                    nonce: "nonce-1",
                })
                .expect("signed");
            json!({ "name": name, "header": proof.header_value() })
        })
        .collect();
    json!({ "frames": frames, "proofs": proofs })
}

#[test]
fn what_this_client_sends_is_what_upstream_was_shown() {
    let now = encoded();
    if std::env::var_os("AIT_UPDATE_VECTORS").is_some() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/hub/vectors/rust.json");
        let text = serde_json::to_string_pretty(&now).expect("JSON") + "\n";
        std::fs::write(path, text).expect("written");
        return;
    }
    let committed: Value = serde_json::from_str(RUST).expect("JSON");
    assert_eq!(now, committed);
}

#[test]
fn what_upstream_encodes_and_signs_is_read_here() {
    let vectors: Value = serde_json::from_str(UPSTREAM).expect("JSON");
    let mut seen = Vec::new();
    for frame in vectors["frames"].as_array().expect("frames") {
        let name = frame["name"].as_str().expect("named");
        let bytes = unhex(frame["hex"].as_str().expect("hex"));
        let decoded = InboundFrame::decode(&bytes).expect(name);
        let content = decoded.content(Some(1024 * 1024)).expect(name);
        assert_eq!(hex(&content), frame["content"], "{name}");
        match decoded.header {
            InboundHeader::Welcome(welcome) => {
                assert_eq!((welcome.link.as_str(), welcome.recv), ("link-1", 0));
                assert!(welcome.missing_features(&["lease"]).is_empty());
            }
            header => assert!(!format!("{header:?}").starts_with("Unknown"), "{name}"),
        }
        seen.push(name.to_owned());
    }
    assert_eq!(
        seen,
        [
            "welcome",
            "accept",
            "msg",
            "compressed",
            "redirect",
            "credit",
            "ack",
            "pong"
        ]
    );
    for proof in vectors["proofs"].as_array().expect("proofs") {
        let purpose = match proof["name"].as_str() {
            Some("register") => register(),
            _ => ticket(HubLane::Bulk),
        };
        let header = proof["header"].as_str().expect("a header");
        let parsed = DeviceProof::parse(header).expect("parsed");
        parsed.verify(purpose).expect("verified");
    }
}
