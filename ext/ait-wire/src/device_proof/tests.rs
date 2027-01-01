use super::*;
use crate::test_support::{unhex, vector};

/// The P-256 key of RFC 6979, appendix A.2.5.
const RFC_KEY: &str = "c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721";

fn rfc_key() -> DeviceKey {
    let bytes = unhex(RFC_KEY).try_into().expect("32 bytes");
    DeviceKey::from_secret_bytes(&bytes).expect("a valid key")
}

const TICKET: ProofPurpose<'_> = ProofPurpose::Ticket {
    node_session_id: "session-1",
    lane: HubLane::Main,
};

const STATEMENT: ProofStatement<'_> = ProofStatement {
    purpose: TICKET,
    kind: DeviceKind::Desktop,
    at: 1_767_225_600,
    nonce: "n-1",
};

#[test]
fn signs_as_the_rfc_does() {
    let key = rfc_key();
    assert_eq!(
        to_hex(&key.public_key()),
        "0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6\
         7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299"
    );
    let signature: Signature = key.0.sign(b"sample");
    assert_eq!(
        to_hex(&signature.to_bytes()),
        "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716\
         f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8"
    );
}

/// The signature was made by OpenSSL, with the nonce of RFC 6979.
#[test]
fn a_proof_is_the_same_every_time() {
    let proof = rfc_key().prove(&STATEMENT).expect("signs");
    assert_eq!(
        proof.header_value(),
        "desktop.\
         0460fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6\
         7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299\
         .1767225600.n-1.\
         852823f7d0ea1ad47ee9e37c6e2a780d51757a27f4e44407d81aa8dc8dfe2d60\
         d1a67017dd9cf1ace763ff6699913303953fd07b4eb4c265a24567116ddff8f1"
    );
}

#[test]
fn proofs_of_a_browser_are_verified() {
    let register = ProofPurpose::Register {
        installation_id: "install-1",
        registration_id: "registration-1",
        device_name: "My Laptop",
    };
    let ticket = ProofPurpose::Ticket {
        node_session_id: "session-1",
        lane: HubLane::Bulk,
    };
    for (name, purpose) in [("register", register), ("ticket", ticket)] {
        let field = |key| {
            let value = vector(&format!("/proofs/{name}/{key}"));
            value.as_str().expect("text")
        };
        let proof = DeviceProof::parse(field("header")).expect("parses");
        let statement = ProofStatement {
            purpose,
            kind: proof.kind,
            at: proof.at,
            nonce: &proof.nonce,
        };
        assert_eq!(statement.text().as_deref(), Ok(field("text")));
        assert_eq!(proof.verify(purpose), Ok(()));
        assert_eq!(proof.header_value(), field("header"));
    }
}

#[test]
fn a_proof_covers_every_field() {
    let proof = rfc_key().prove(&STATEMENT).expect("signs");
    assert_eq!(proof.verify(TICKET), Ok(()));
    let bulk = ProofPurpose::Ticket {
        node_session_id: "session-1",
        lane: HubLane::Bulk,
    };
    assert_eq!(proof.verify(bulk), Err(DeviceProofError::BadSignature));
    let changes: [fn(&mut DeviceProof); 5] = [
        |proof| proof.kind = DeviceKind::Mobile,
        |proof| proof.at += 1,
        |proof| proof.nonce.push('x'),
        |proof| proof.signature[0] ^= 1,
        |proof| proof.public_key = DeviceKey::generate().public_key(),
    ];
    for change in changes {
        let mut forged = proof.clone();
        change(&mut forged);
        assert_eq!(forged.verify(TICKET), Err(DeviceProofError::BadSignature));
    }
    let mut off_curve = proof;
    off_curve.public_key[64] ^= 1;
    assert_eq!(
        off_curve.verify(TICKET),
        Err(DeviceProofError::InvalidPublicKey)
    );
}

#[test]
fn lines_cannot_be_smuggled_into_the_statement() {
    let register = |device_name| ProofStatement {
        purpose: ProofPurpose::Register {
            installation_id: "i",
            registration_id: "r",
            device_name,
        },
        ..STATEMENT
    };
    for name in ["a\nweb", "a\rb"] {
        assert_eq!(register(name).text(), Err(DeviceProofError::LineBreak));
    }
    assert!(register("\u{7535}\u{8111}").text().is_ok());
    for nonce in ["", "a.b", "a b", "a\nb"] {
        let statement = ProofStatement { nonce, ..STATEMENT };
        assert_eq!(
            rfc_key().prove(&statement),
            Err(DeviceProofError::InvalidNonce)
        );
    }
}

#[test]
fn malformed_headers_are_refused() {
    let valid = rfc_key().prove(&STATEMENT).expect("signs").header_value();
    let parts: Vec<&str> = valid.split('.').collect();
    let with = |index: usize, value: &str| {
        let mut parts = parts.clone();
        parts[index] = value;
        parts.join(".")
    };
    let upper = parts[1].to_uppercase();
    for header in [
        String::new(),
        parts[..4].join("."),
        format!("{valid}.more"),
        with(0, "phone"),
        with(1, "04"),
        with(1, &upper),
        with(1, &"\u{e9}".repeat(65)),
        with(2, ""),
        with(2, "+1"),
        with(2, "99999999999999999999999"),
        with(3, ""),
        with(4, &parts[4][1..]),
    ] {
        assert_eq!(
            DeviceProof::parse(&header),
            Err(DeviceProofError::Malformed)
        );
    }
}

#[test]
fn keys_survive_their_store_and_stay_out_of_logs() {
    let key = DeviceKey::generate();
    let restored = DeviceKey::from_secret_bytes(&key.to_secret_bytes()).expect("valid");
    assert_eq!(restored.public_key(), key.public_key());
    assert_eq!(format!("{key:?}"), "DeviceKey(..)");
    for invalid in [[0; PRIVATE_KEY_BYTES], [0xff; PRIVATE_KEY_BYTES]] {
        let error = DeviceKey::from_secret_bytes(&invalid).expect_err("not a key");
        assert_eq!(error, DeviceProofError::InvalidPrivateKey);
    }
}
