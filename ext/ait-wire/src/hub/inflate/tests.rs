use std::io::Write as _;

use flate2::Compression;
use flate2::write::{DeflateEncoder, ZlibEncoder};

use super::*;
use crate::test_support::{Noise, damaged, vector, vector_bytes};

fn deflate(bytes: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(bytes).expect("compresses");
    encoder.finish().expect("compresses")
}

#[test]
fn streams_of_the_upstream_side_are_read() {
    let plain = inflate(&vector_bytes("/deflate/compressed"), 1 << 20).expect("inflates");
    let expected = vector("/deflate/plain").as_str().expect("text");
    assert_eq!(plain, expected.as_bytes());
}

#[test]
fn output_of_every_size_near_a_buffer_comes_back() {
    let mut noise = Noise::new(3);
    for length in [0, 1, 4095, 4096, 4097, 8192, 8193, 100_000] {
        let plain = noise.bytes(length);
        let back = inflate(&deflate(&plain), length).expect("fits exactly");
        assert!(back == plain, "{length} bytes");
    }
}

#[test]
fn one_byte_beyond_the_limit_is_refused() {
    let compressed = deflate(&vec![0; 10_000]);
    assert_eq!(inflate(&compressed, 10_000).expect("fits").len(), 10_000);
    for limit in [0, 1, 4096, 9_999] {
        assert!(matches!(
            inflate(&compressed, limit),
            Err(HubError::InflatedTooLarge(refused)) if refused == limit
        ));
    }
}

#[test]
fn a_bomb_stops_at_the_limit() {
    let bomb = deflate(&vec![0; 32 * 1024 * 1024]);
    assert!(bomb.len() < 1024 * 1024, "it passes as a payload");
    assert!(matches!(
        inflate(&bomb, 1024 * 1024),
        Err(HubError::InflatedTooLarge(_))
    ));
}

#[test]
fn bytes_after_the_stream_are_refused() {
    let one = deflate(b"hello");
    for rest in [&[0][..], &one] {
        let input = [&one[..], rest].concat();
        assert!(matches!(inflate(&input, 100), Err(HubError::TrailingBytes)));
    }
}

#[test]
fn cut_and_damaged_streams_do_no_harm() {
    let whole = vector_bytes("/deflate/compressed");
    for end in 0..whole.len() {
        assert!(
            matches!(
                inflate(&whole[..end], 1 << 20),
                Err(HubError::CorruptDeflate)
            ),
            "cut at {end}"
        );
    }
    for bytes in damaged(&whole) {
        assert!(inflate(&bytes, 10_000).map_or(0, |output| output.len()) <= 10_000);
    }
}

#[test]
fn only_raw_deflate_is_accepted() {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(b"hello").expect("compresses");
    let zlib = encoder.finish().expect("compresses");
    assert!(inflate(&zlib, 100).is_err());
}
