use super::*;
use crate::test_support::{Noise, damaged, vector_bytes};

#[test]
fn the_first_byte_tells_the_family() {
    assert!(matches!(
        BinaryFrame::decode(&[0x01, 0, b'x']),
        Ok(BinaryFrame::Terminal(_))
    ));
    let file = vector_bytes("/files/upload");
    assert!(matches!(
        BinaryFrame::decode(&file),
        Ok(BinaryFrame::File(_))
    ));
    let mut chunk = vector_bytes("/chunk/header");
    chunk.push(b'{');
    assert!(matches!(
        BinaryFrame::decode(&chunk),
        Ok(BinaryFrame::Chunk(_))
    ));
    assert_eq!(BinaryFrame::decode(&[]), Err(FrameError::Empty));
    for opcode in (0x00..=0xff)
        .filter(|opcode| !matches!(opcode, 0x01..=0x05 | 0x10..=0x12 | 0x30 | 0x40..=0x42))
    {
        assert_eq!(
            BinaryFrame::decode(&[opcode, 0, 0]),
            Err(FrameError::UnknownOpcode(opcode))
        );
    }
}

#[test]
fn no_input_makes_a_decoder_panic() {
    let mut noise = Noise::new(42);
    let known = [0x01, 0x05, 0x10, 0x11, 0x12, 0x30, 0x40, 0x41, 0x42];
    for _ in 0..20_000 {
        let length = noise.below(40);
        let mut bytes = noise.bytes(length);
        if let Some(first) = bytes.first_mut() {
            *first = known[noise.below(known.len())];
        }
        let _ = BinaryFrame::decode(&bytes);
    }
    for pointer in ["/files/begin", "/files/data", "/files/end", "/files/upload"] {
        for bytes in damaged(&vector_bytes(pointer)) {
            let _ = BinaryFrame::decode(&bytes);
        }
    }
}
