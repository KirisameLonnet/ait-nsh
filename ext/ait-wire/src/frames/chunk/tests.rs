use super::*;
use crate::test_support::{Noise, vector_bytes};

/// Sends `text` through a sender and an assembler that acknowledges every chunk.
fn transfer(text: &str) -> (Vec<usize>, String) {
    let mut sender = ChunkSender::new(3, text.to_owned()).expect("fits");
    let mut assembler = ChunkAssembler::default();
    let mut sizes = Vec::new();
    let mut message = None;
    while let Some(frame) = sender.next_frame() {
        assert_eq!(sender.next_frame(), None, "one chunk at a time");
        assert_eq!(message, None, "nothing follows the last chunk");
        sizes.push(frame.len());
        let chunk = ChunkFrame::decode(&frame).expect("valid");
        let progress = assembler.push(chunk).expect("in order");
        sender
            .acknowledge(progress.id, progress.offset)
            .expect("acknowledges the last chunk");
        message = progress.message;
    }
    assert!(sender.is_complete());
    let message = message.expect("complete");
    (sizes, String::from_utf8(message).expect("UTF-8"))
}

#[test]
fn the_first_chunk_equals_the_upstream_clients() {
    let header = vector_bytes("/chunk/header");
    let total = u32::from_be_bytes([header[5], header[6], header[7], header[8]]);
    let text = "x".repeat(usize::try_from(total).expect("fits"));
    let mut sender = ChunkSender::new(1, text).expect("fits");
    let frame = sender.next_frame().expect("a chunk");
    assert_eq!(frame[..HEADER_BYTES], header);
    assert_eq!(frame.len(), HEADER_BYTES + MAX_CHUNK_BYTES);
}

#[test]
fn messages_come_out_as_they_went_in() {
    // Three bytes a character: chunks end inside characters.
    let text = "\u{56fe}\u{7247}".repeat(200_000);
    let (sizes, back) = transfer(&text);
    assert_eq!(back, text);
    assert_eq!(sizes.len(), text.len().div_ceil(MAX_CHUNK_BYTES));
    let exact = "y".repeat(MAX_CHUNK_BYTES * 2);
    assert_eq!(transfer(&exact).0, [HEADER_BYTES + MAX_CHUNK_BYTES; 2]);
    assert_eq!(transfer("z").1, "z");
}

#[test]
fn any_division_into_chunks_is_put_together() {
    let mut noise = Noise::new(11);
    for _ in 0..200 {
        let length = 1 + noise.below(300);
        let message = noise.bytes(length);
        let mut assembler = ChunkAssembler::default();
        let mut offset = 0;
        let mut result = None;
        while offset < length {
            let size = 1 + noise.below(length - offset);
            let chunk = ChunkFrame {
                id: 5,
                total: u32::try_from(length).expect("fits"),
                offset: u32::try_from(offset).expect("fits"),
                bytes: &message[offset..offset + size],
            };
            let frame = chunk.encode();
            result = assembler
                .push(ChunkFrame::decode(&frame).expect("valid"))
                .expect("in order")
                .message;
            offset += size;
        }
        assert_eq!(result, Some(message));
    }
}

#[test]
fn chunks_that_do_not_continue_are_refused() {
    let chunk = |id, total, offset| ChunkFrame {
        id,
        total,
        offset,
        bytes: b"ab",
    };
    let mut assembler = ChunkAssembler::default();
    assert_eq!(assembler.push(chunk(1, 6, 2)), Err(FrameError::OutOfOrder));
    for wrong in [
        chunk(2, 6, 2),
        chunk(1, 8, 2),
        chunk(1, 6, 0),
        chunk(1, 6, 4),
    ] {
        assembler.push(chunk(1, 6, 0)).expect("starts");
        assert_eq!(assembler.push(wrong), Err(FrameError::OutOfOrder));
    }
    // The failed message is gone and another may start.
    let progress = assembler.push(chunk(9, 2, 0)).expect("starts again");
    assert_eq!(progress.message.as_deref(), Some(&b"ab"[..]));
}

#[test]
fn headers_are_checked() {
    let frame = |total: u32, offset: u32, bytes: usize| {
        let mut frame = vec![OPCODE];
        for word in [1, total, offset] {
            frame.extend_from_slice(&word.to_be_bytes());
        }
        frame.resize(HEADER_BYTES + bytes, 0);
        frame
    };
    let whole = frame(4, 0, 4);
    for end in 1..=HEADER_BYTES {
        assert_eq!(
            ChunkFrame::decode(&whole[..end]),
            Err(FrameError::Truncated)
        );
    }
    assert_eq!(ChunkFrame::decode(&[]), Err(FrameError::Empty));
    assert_eq!(
        ChunkFrame::decode(&[0x31]),
        Err(FrameError::UnknownOpcode(0x31))
    );
    assert_eq!(
        ChunkFrame::decode(&frame(4, 0, 5)),
        Err(FrameError::TrailingBytes)
    );
    assert_eq!(
        ChunkFrame::decode(&frame(4, 5, 1)),
        Err(FrameError::OutOfOrder)
    );
    assert_eq!(
        ChunkFrame::decode(&frame(0, 0, 1)),
        Err(FrameError::TrailingBytes)
    );
    assert!(matches!(
        ChunkFrame::decode(&frame(u32::MAX, 0, 1)),
        Err(FrameError::TooLarge {
            limit: MAX_ASSEMBLED_BYTES,
            ..
        })
    ));
    assert!(matches!(
        ChunkFrame::decode(&frame(1 << 20, 0, MAX_CHUNK_BYTES + 1)),
        Err(FrameError::TooLarge {
            limit: MAX_CHUNK_BYTES,
            ..
        })
    ));
}

#[test]
fn wrong_acknowledgements_are_refused() {
    let mut sender = ChunkSender::new(1, "x".repeat(MAX_CHUNK_BYTES + 1)).expect("fits");
    assert_eq!(sender.acknowledge(1, 0), Err(FrameError::OutOfOrder));
    sender.next_frame().expect("a chunk");
    let sent = u32::try_from(MAX_CHUNK_BYTES).expect("fits");
    assert_eq!(sender.acknowledge(2, sent), Err(FrameError::OutOfOrder));
    assert_eq!(sender.acknowledge(1, sent - 1), Err(FrameError::OutOfOrder));
    assert_eq!(sender.acknowledge(1, sent), Ok(()));
    assert_eq!(sender.acknowledge(1, sent), Err(FrameError::OutOfOrder));
    assert!(!sender.is_complete());
}

#[test]
fn only_messages_of_a_possible_size_are_sent() {
    assert!(!needs_chunks(&"x".repeat(MAX_MESSAGE_BYTES)));
    assert!(needs_chunks(&"x".repeat(MAX_MESSAGE_BYTES + 1)));
    assert_eq!(ChunkSender::new(1, String::new()), Err(FrameError::Empty));
    let over = "x".repeat(MAX_ASSEMBLED_BYTES + 1);
    assert!(matches!(
        ChunkSender::new(1, over),
        Err(FrameError::TooLarge { .. })
    ));
}
