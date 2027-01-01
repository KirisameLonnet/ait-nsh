//! Bytes that travel as base64 text inside JSON, with a limit checked while reading.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use thiserror::Error;

/// More bytes than a field may hold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("{length} bytes exceed the limit of {limit}")]
pub struct TooLong {
    /// The bytes given.
    pub length: usize,
    /// The limit of the field.
    pub limit: usize,
}

/// At most `MAX` bytes, written as standard base64.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Base64Data<const MAX: usize>(Vec<u8>);

impl<const MAX: usize> Base64Data<MAX> {
    /// Wraps bytes.
    ///
    /// # Errors
    ///
    /// Refuses more than `MAX` bytes.
    pub fn new(bytes: Vec<u8>) -> Result<Self, TooLong> {
        if bytes.len() > MAX {
            return Err(TooLong {
                length: bytes.len(),
                limit: MAX,
            });
        }
        Ok(Self(bytes))
    }

    /// The bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    /// Takes the bytes out.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.0
    }
}

impl<const MAX: usize> Serialize for Base64Data<MAX> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&STANDARD.encode(&self.0))
    }
}

impl<'de, const MAX: usize> Deserialize<'de> for Base64Data<MAX> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        // Checked before decoding, so an oversized field costs no second buffer.
        if text.len() > MAX.div_ceil(3) * 4 {
            return Err(D::Error::custom("base64 data exceeds its limit"));
        }
        let bytes = STANDARD.decode(text).map_err(D::Error::custom)?;
        Self::new(bytes).map_err(D::Error::custom)
    }
}

#[cfg(test)]
mod tests;
