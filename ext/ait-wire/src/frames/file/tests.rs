use super::*;
use crate::test_support::vector_bytes;

fn metadata() -> FileMetadata {
    FileMetadata {
        mime: "text/plain".to_owned(),
        size: 5,
        encoding: FileEncoding::Utf8,
        modified_at: "2026-01-01T00:00:00Z".to_owned(),
        revision: None,
        file_name: Some("a.txt".to_owned()),
    }
}

fn frame(body: FileBody<'_>, acknowledged: bool) -> FileFrame<'_> {
    FileFrame {
        request_id: "up-1",
        acknowledged,
        body,
    }
}

#[test]
fn frames_equal_those_of_the_upstream_client() {
    for (pointer, frame) in [
        ("/files/begin", frame(FileBody::Begin(metadata()), false)),
        ("/files/data", frame(FileBody::Data(b"hello"), false)),
        ("/files/end", frame(FileBody::End, false)),
        ("/files/upload", frame(FileBody::Begin(metadata()), true)),
    ] {
        let bytes = vector_bytes(pointer);
        assert_eq!(FileFrame::decode(&bytes).as_ref(), Ok(&frame), "{pointer}");
        assert_eq!(frame.encode().expect("encodes"), bytes, "{pointer}");
    }
}

#[test]
fn acknowledged_frames_shift_their_opcode_only() {
    for (body, opcode) in [
        (FileBody::Begin(metadata()), 0x10),
        (FileBody::Data(b"x"), 0x11),
        (FileBody::End, 0x12),
    ] {
        let frame = frame(body, true);
        assert_eq!(frame.opcode(), opcode);
        let bytes = frame.encode().expect("encodes");
        assert_eq!(bytes[0], opcode + 0x30);
        assert_eq!(FileFrame::decode(&bytes), Ok(frame));
    }
}

#[test]
fn cut_frames_are_refused_at_every_byte() {
    // Data has no length, so a shorter data frame is another valid one.
    for pointer in ["/files/begin", "/files/end"] {
        let bytes = vector_bytes(pointer);
        for end in 0..bytes.len() {
            assert!(
                FileFrame::decode(&bytes[..end]).is_err(),
                "{pointer} cut at {end}"
            );
        }
    }
}

#[test]
fn bytes_left_over_are_refused() {
    for pointer in ["/files/begin", "/files/end"] {
        let mut bytes = vector_bytes(pointer);
        bytes.push(b' ');
        assert_eq!(FileFrame::decode(&bytes), Err(FrameError::TrailingBytes));
    }
}

#[test]
fn limits_hold_both_ways() {
    let full = vec![0; MAX_FILE_CHUNK_BYTES];
    let bytes = frame(FileBody::Data(&full), true).encode().expect("fits");
    assert!(FileFrame::decode(&bytes).is_ok());
    let over = vec![0; MAX_FILE_CHUNK_BYTES + 1];
    let too_large = FrameError::TooLarge {
        length: MAX_FILE_CHUNK_BYTES + 1,
        limit: MAX_FILE_CHUNK_BYTES,
    };
    assert_eq!(
        frame(FileBody::Data(&over), false).encode(),
        Err(too_large.clone())
    );
    let mut bytes = bytes;
    bytes.push(0);
    assert_eq!(FileFrame::decode(&bytes), Err(too_large));
    let mut long = metadata();
    long.file_name = Some("n".repeat(70_000));
    assert!(matches!(
        frame(FileBody::Begin(long), false).encode(),
        Err(FrameError::TooLarge { .. })
    ));
}

#[test]
fn ids_and_metadata_are_checked() {
    let long = "x".repeat(129);
    for id in ["", "a\u{7}b", &long, &"x".repeat(256)] {
        let frame = FileFrame {
            request_id: id,
            acknowledged: false,
            body: FileBody::End,
        };
        assert_eq!(frame.encode(), Err(FrameError::InvalidId));
    }
    assert_eq!(FileFrame::decode(&[0x12, 0]), Err(FrameError::InvalidId));
    assert_eq!(
        FileFrame::decode(&[0x12, 1, 0xff]),
        Err(FrameError::InvalidId)
    );
    assert_eq!(
        FileFrame::decode(b"\x10\x01r\x00\x02{}"),
        Err(FrameError::InvalidMetadata)
    );
    let mut nameless = metadata();
    nameless.mime.clear();
    assert_eq!(
        frame(FileBody::Begin(nameless), false).encode(),
        Err(FrameError::InvalidMetadata)
    );
}
