use super::*;
use crate::test_support::vector_bytes;

const OPCODES: [TerminalOpcode; 5] = [
    TerminalOpcode::Output,
    TerminalOpcode::Input,
    TerminalOpcode::Resize,
    TerminalOpcode::Snapshot,
    TerminalOpcode::Restore,
];

#[test]
fn frames_equal_those_of_the_upstream_client() {
    for (index, opcode) in OPCODES.into_iter().enumerate() {
        let frame = TerminalFrame {
            opcode,
            slot: 9,
            payload: b"hi",
        };
        let bytes = vector_bytes(&format!("/terminal/{index}/frame"));
        assert_eq!(frame.encode(), bytes);
        assert_eq!(TerminalFrame::decode(&bytes), Ok(frame));
    }
}

#[test]
fn payloads_may_be_empty_but_slots_may_not_be_missing() {
    let empty = TerminalFrame::decode(&[0x01, 255]).expect("a frame without output");
    assert_eq!((empty.slot, empty.payload), (255, &[][..]));
    assert_eq!(TerminalFrame::decode(&[0x01]), Err(FrameError::Truncated));
    assert_eq!(TerminalFrame::decode(&[]), Err(FrameError::Empty));
    assert_eq!(
        TerminalFrame::decode(&[0x06, 0]),
        Err(FrameError::UnknownOpcode(0x06))
    );
}

#[test]
fn output_is_not_required_to_be_text() {
    let every_byte: Vec<u8> = (0..=u8::MAX).collect();
    let frame = TerminalFrame {
        opcode: TerminalOpcode::Output,
        slot: 0,
        payload: &every_byte,
    };
    assert_eq!(TerminalFrame::decode(&frame.encode()), Ok(frame));
}
