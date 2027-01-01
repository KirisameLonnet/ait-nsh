//! Helpers of the tests: messages recorded from the upstream client, and hostile input.

use std::sync::LazyLock;

use serde_json::Value;

static VECTORS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("vectors.json")).expect("vectors.json is valid")
});

/// The recorded value at a JSON pointer.
pub(crate) fn vector(pointer: &str) -> &'static Value {
    VECTORS
        .pointer(pointer)
        .unwrap_or_else(|| panic!("no vector {pointer}"))
}

/// The recorded bytes at a JSON pointer.
pub(crate) fn vector_bytes(pointer: &str) -> Vec<u8> {
    unhex(vector(pointer).as_str().expect("the vector is text"))
}

pub(crate) fn unhex(text: &str) -> Vec<u8> {
    let (pairs, rest) = text.as_bytes().as_chunks::<2>();
    assert!(rest.is_empty(), "hex has an even length");
    pairs
        .iter()
        .map(|pair| {
            let pair = std::str::from_utf8(pair).expect("hex is ASCII");
            u8::from_str_radix(pair, 16).expect("hex digits")
        })
        .collect()
}

/// A repeatable source of bytes (xorshift), so a failure can be run again.
pub(crate) struct Noise(u64);

impl Noise {
    pub(crate) fn new(seed: u64) -> Self {
        Self(seed | 1)
    }

    pub(crate) fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % u64::try_from(limit).expect("limit fits")).expect("fits")
    }

    pub(crate) fn bytes(&mut self, length: usize) -> Vec<u8> {
        (0..length)
            .map(|_| u8::try_from(self.below(256)).expect("below 256"))
            .collect()
    }
}

/// Every cut of `message`, and copies of it with one byte changed: all of them must be handled
/// without a panic.
pub(crate) fn damaged(message: &[u8]) -> Vec<Vec<u8>> {
    let mut noise = Noise::new(7);
    let cuts = (0..message.len()).map(|end| message[..end].to_vec());
    let changes = (0..message.len()).map(|index| {
        let mut copy = message.to_vec();
        copy[index] ^= u8::try_from(1 + noise.below(255)).expect("below 256");
        copy
    });
    cuts.chain(changes).collect()
}
