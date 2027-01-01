use super::*;

#[test]
fn frames_are_cut_where_their_header_ends() {
    let frame = join_frame(b"{}", b"payload").expect("fits");
    assert_eq!(frame[..4], [0, 2, b'{', b'}']);
    assert_eq!(
        split_frame(&frame).expect("whole"),
        (&b"{}"[..], &b"payload"[..])
    );
    for end in 0..4 {
        assert!(matches!(
            split_frame(&frame[..end]),
            Err(HubError::Truncated)
        ));
    }
}

#[test]
fn the_largest_frame_passes_and_a_larger_one_does_not() {
    let (header, payload) = (vec![b' '; MAX_HEADER_BYTES], vec![0; MAX_PAYLOAD_BYTES]);
    let mut frame = join_frame(&header, &payload).expect("fits");
    assert!(split_frame(&frame).is_ok());
    frame.push(0);
    assert!(matches!(
        split_frame(&frame),
        Err(HubError::PayloadTooLarge(_))
    ));
    let over = [&header[..], b" "].concat();
    assert!(matches!(
        join_frame(&over, b""),
        Err(HubError::HeaderTooLarge(4097))
    ));
    assert!(matches!(
        join_frame(b"{}", &[&payload[..], b"x"].concat()),
        Err(HubError::PayloadTooLarge(_))
    ));
    // The length alone is enough to refuse a frame.
    assert!(matches!(
        split_frame(&[0x10, 0x01]),
        Err(HubError::HeaderTooLarge(4097))
    ));
}

#[test]
fn lanes_have_one_spelling() {
    for lane in [HubLane::Main, HubLane::Bulk] {
        assert_eq!(
            serde_json::to_value(lane).expect("serializes"),
            lane.as_str()
        );
    }
}
