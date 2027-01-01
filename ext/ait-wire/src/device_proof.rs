//! The proof that a request to the center comes from a known device: the header
//! `X-Ait-Device-Proof: <kind>.<public key>.<at>.<nonce>.<signature>`.
//!
//! The signature is ECDSA over P-256 with SHA-256, as the 64 bytes `r || s`. The public key is the
//! 65-byte uncompressed point. Both are lowercase hex. Everything here is plain Rust and works the
//! same natively and in a browser.

use std::fmt;

use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::Generate;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::hub::HubLane;

/// The HTTP header of a proof.
pub const DEVICE_PROOF_HEADER: &str = "X-Ait-Device-Proof";
/// The first signed line.
const VERSION: &str = "ait-device-v1";
/// The bytes of an uncompressed P-256 point.
pub const PUBLIC_KEY_BYTES: usize = 65;
/// The bytes of a P1363 signature.
pub const SIGNATURE_BYTES: usize = 64;
/// The bytes of a private key.
pub const PRIVATE_KEY_BYTES: usize = 32;

/// Why a proof could not be made or checked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum DeviceProofError {
    /// A signed field has a line break, which would let two statements sign the same text.
    #[error("a signed field contains a line break")]
    LineBreak,
    /// The nonce is empty or has characters the header cannot carry.
    #[error("invalid nonce")]
    InvalidNonce,
    /// The private key is not a P-256 scalar.
    #[error("invalid private key")]
    InvalidPrivateKey,
    /// The header does not have the five parts of a proof.
    #[error("malformed device proof")]
    Malformed,
    /// The public key is not a point of the curve.
    #[error("invalid public key")]
    InvalidPublicKey,
    /// The signature does not fit the statement and the key.
    #[error("the signature does not match")]
    BadSignature,
}

/// The kind of client a device runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceKind {
    /// A browser.
    Web,
    /// A desktop application.
    Desktop,
    /// A phone or a tablet.
    Mobile,
}

impl DeviceKind {
    /// The name in the header and in the signed text.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::Desktop => "desktop",
            Self::Mobile => "mobile",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        [Self::Web, Self::Desktop, Self::Mobile]
            .into_iter()
            .find(|kind| kind.as_str() == value)
    }
}

/// The request a proof is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProofPurpose<'a> {
    /// `POST /v1/nodes/register`.
    Register {
        /// This installation.
        installation_id: &'a str,
        /// The registration, as in the request's body.
        registration_id: &'a str,
        /// The name shown to the user, as in the request's body. Remove line breaks first.
        device_name: &'a str,
    },
    /// `POST /v1/node-sessions/{id}/hub-tickets`.
    Ticket {
        /// The node session of the path.
        node_session_id: &'a str,
        /// The lane of the request's body.
        lane: HubLane,
    },
}

/// Everything a proof signs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProofStatement<'a> {
    /// The request.
    pub purpose: ProofPurpose<'a>,
    /// The kind of client.
    pub kind: DeviceKind,
    /// The time, in seconds since 1970 by the center's clock.
    pub at: u64,
    /// A fresh random value, such as [`crate::id::new_id`] gives.
    pub nonce: &'a str,
}

impl ProofStatement<'_> {
    /// The signed text: one field a line.
    ///
    /// # Errors
    ///
    /// Refuses fields with line breaks and nonces the header cannot carry.
    pub fn text(&self) -> Result<String, DeviceProofError> {
        if !valid_nonce(self.nonce) {
            return Err(DeviceProofError::InvalidNonce);
        }
        let at = self.at.to_string();
        let tail = [self.kind.as_str(), &at, self.nonce];
        let lines = match self.purpose {
            ProofPurpose::Register {
                installation_id,
                registration_id,
                device_name,
            } => [
                &[
                    VERSION,
                    "register",
                    installation_id,
                    registration_id,
                    device_name,
                ][..],
                &tail,
            ]
            .concat(),
            ProofPurpose::Ticket {
                node_session_id,
                lane,
            } => [
                &[VERSION, "ticket", node_session_id, lane.as_str()][..],
                &tail,
            ]
            .concat(),
        };
        if lines.iter().any(|line| line.contains(['\n', '\r'])) {
            return Err(DeviceProofError::LineBreak);
        }
        Ok(lines.join("\n"))
    }
}

fn valid_nonce(nonce: &str) -> bool {
    !nonce.is_empty()
        && nonce
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// The private key of a device. Its `Debug` says nothing, and its memory is cleared on drop.
#[derive(Clone)]
pub struct DeviceKey(SigningKey);

impl fmt::Debug for DeviceKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("DeviceKey(..)")
    }
}

impl DeviceKey {
    /// Makes a new key from the platform's randomness.
    #[must_use]
    pub fn generate() -> Self {
        Self(SigningKey::generate())
    }

    /// Restores a key from its secret bytes.
    ///
    /// # Errors
    ///
    /// [`DeviceProofError::InvalidPrivateKey`] when they are no P-256 scalar.
    pub fn from_secret_bytes(bytes: &[u8; PRIVATE_KEY_BYTES]) -> Result<Self, DeviceProofError> {
        SigningKey::from_bytes(bytes.into())
            .map(Self)
            .map_err(|_| DeviceProofError::InvalidPrivateKey)
    }

    /// The secret bytes, for the operating system's key store only.
    #[must_use]
    pub fn to_secret_bytes(&self) -> [u8; PRIVATE_KEY_BYTES] {
        self.0.to_bytes().into()
    }

    /// The public key as an uncompressed point.
    #[must_use]
    pub fn public_key(&self) -> [u8; PUBLIC_KEY_BYTES] {
        let mut key = [0; PUBLIC_KEY_BYTES];
        key.copy_from_slice(self.0.verifying_key().to_sec1_point(false).as_bytes());
        key
    }

    /// Signs a statement. The same key and statement always give the same proof (RFC 6979).
    ///
    /// # Errors
    ///
    /// Refuses the statements [`ProofStatement::text`] refuses.
    pub fn prove(&self, statement: &ProofStatement<'_>) -> Result<DeviceProof, DeviceProofError> {
        let signature: Signature = self.0.sign(statement.text()?.as_bytes());
        Ok(DeviceProof {
            kind: statement.kind,
            public_key: self.public_key(),
            at: statement.at,
            nonce: statement.nonce.to_owned(),
            signature: signature.to_bytes().into(),
        })
    }
}

/// A signed statement, without the purpose it was signed for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceProof {
    /// The kind of client.
    pub kind: DeviceKind,
    /// The uncompressed public key.
    pub public_key: [u8; PUBLIC_KEY_BYTES],
    /// When it was signed, in seconds since 1970.
    pub at: u64,
    /// The random value.
    pub nonce: String,
    /// `r || s`.
    pub signature: [u8; SIGNATURE_BYTES],
}

impl DeviceProof {
    /// The value of [`DEVICE_PROOF_HEADER`].
    #[must_use]
    pub fn header_value(&self) -> String {
        format!(
            "{}.{}.{}.{}.{}",
            self.kind.as_str(),
            to_hex(&self.public_key),
            self.at,
            self.nonce,
            to_hex(&self.signature)
        )
    }

    /// Reads the value of [`DEVICE_PROOF_HEADER`]. This does not check the signature.
    ///
    /// # Errors
    ///
    /// [`DeviceProofError::Malformed`] when it is not a proof.
    pub fn parse(value: &str) -> Result<Self, DeviceProofError> {
        let parts: Vec<&str> = value.split('.').collect();
        let [kind, public_key, at, nonce, signature] = parts[..] else {
            return Err(DeviceProofError::Malformed);
        };
        let digits = !at.is_empty() && at.bytes().all(|byte| byte.is_ascii_digit());
        if !digits || !valid_nonce(nonce) {
            return Err(DeviceProofError::Malformed);
        }
        Ok(Self {
            kind: DeviceKind::parse(kind).ok_or(DeviceProofError::Malformed)?,
            public_key: from_hex(public_key).ok_or(DeviceProofError::Malformed)?,
            at: at.parse().map_err(|_| DeviceProofError::Malformed)?,
            nonce: nonce.to_owned(),
            signature: from_hex(signature).ok_or(DeviceProofError::Malformed)?,
        })
    }

    /// Checks the signature for `purpose`. Whether the time is recent, the nonce new and the key
    /// known is for the caller to decide.
    ///
    /// # Errors
    ///
    /// Fails for a key that is not on the curve and for a signature of anything else.
    pub fn verify(&self, purpose: ProofPurpose<'_>) -> Result<(), DeviceProofError> {
        let text = ProofStatement {
            purpose,
            kind: self.kind,
            at: self.at,
            nonce: &self.nonce,
        }
        .text()?;
        let key = VerifyingKey::from_sec1_bytes(&self.public_key)
            .map_err(|_| DeviceProofError::InvalidPublicKey)?;
        Signature::from_slice(&self.signature)
            .and_then(|signature| key.verify(text.as_bytes(), &signature))
            .map_err(|_| DeviceProofError::BadSignature)
    }
}

fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    bytes
        .iter()
        .flat_map(|byte| [byte >> 4, byte & 0x0f])
        .map(|digit| char::from(DIGITS[usize::from(digit)]))
        .collect()
}

fn from_hex<const N: usize>(text: &str) -> Option<[u8; N]> {
    let (pairs, []) = text.as_bytes().as_chunks::<2>() else {
        return None;
    };
    if pairs.len() != N {
        return None;
    }
    let mut bytes = [0; N];
    for (byte, [high, low]) in bytes.iter_mut().zip(pairs) {
        *byte = (hex_digit(*high)? << 4) | hex_digit(*low)?;
    }
    Some(bytes)
}

const fn hex_digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests;
