use std::collections::BTreeMap;
use std::io::Cursor;

use super::{parse_fc_list_output, read_sfnt_families};
use crate::SystemFontInfo;

fn build_minimal_ttf(family: &str, fixed_pitch: bool) -> Vec<u8> {
    // Build a minimal valid TrueType header with `name` (ID 1, Windows UTF-16BE English) and `post`.
    let utf16: Vec<u8> = family
        .encode_utf16()
        .flat_map(u16::to_be_bytes)
        .collect();
    let mut name_table = Vec::new();
    name_table.extend_from_slice(&0u16.to_be_bytes()); // format 0
    name_table.extend_from_slice(&1u16.to_be_bytes()); // count = 1
    name_table.extend_from_slice(&18u16.to_be_bytes()); // stringOffset = 6 + 12
    name_table.extend_from_slice(&3u16.to_be_bytes()); // platformID = Windows
    name_table.extend_from_slice(&1u16.to_be_bytes()); // encodingID = Unicode BMP
    name_table.extend_from_slice(&0x0409u16.to_be_bytes()); // languageID = en-US
    name_table.extend_from_slice(&1u16.to_be_bytes()); // nameID = Family
    name_table.extend_from_slice(
        &u16::try_from(utf16.len()).expect("family fits u16").to_be_bytes(),
    );
    name_table.extend_from_slice(&0u16.to_be_bytes()); // offset 0
    name_table.extend_from_slice(&utf16);

    let mut post_table = vec![0u8; 32];
    post_table[0..4].copy_from_slice(&0x0002_0000u32.to_be_bytes());
    let pitch: u32 = u32::from(fixed_pitch);
    post_table[12..16].copy_from_slice(&pitch.to_be_bytes());

    let mut out = Vec::new();
    // SFNT header: 12 bytes + 2 table records * 16 bytes = 44 bytes
    let name_offset = 44u32;
    let name_len = u32::try_from(name_table.len()).expect("name table fits u32");
    let post_offset = name_offset + name_len;
    let post_len = u32::try_from(post_table.len()).expect("post table fits u32");

    out.extend_from_slice(b"\x00\x01\x00\x00");
    out.extend_from_slice(&2u16.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());

    // `name` record
    out.extend_from_slice(b"name");
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&name_offset.to_be_bytes());
    out.extend_from_slice(&name_len.to_be_bytes());

    // `post` record
    out.extend_from_slice(b"post");
    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(&post_offset.to_be_bytes());
    out.extend_from_slice(&post_len.to_be_bytes());

    out.extend_from_slice(&name_table);
    out.extend_from_slice(&post_table);
    out
}

#[test]
fn parses_fc_list_output_with_dedup_and_monospace_flag() {
    let raw = "\
Inter\t
Inter\t0
JetBrains Mono,JetBrains Mono NL\t100
.HiddenSystem\t0
Fira Code\t110
jetbrains mono\t0
";
    let mut map: BTreeMap<String, SystemFontInfo> = BTreeMap::new();
    parse_fc_list_output(raw, &mut map);

    assert_eq!(map.len(), 3);
    assert_eq!(
        map.get("inter"),
        Some(&SystemFontInfo {
            family: "Inter".to_owned(),
            monospace: false,
        })
    );
    assert_eq!(
        map.get("jetbrains mono"),
        Some(&SystemFontInfo {
            family: "JetBrains Mono".to_owned(),
            monospace: true,
        })
    );
    assert_eq!(
        map.get("fira code"),
        Some(&SystemFontInfo {
            family: "Fira Code".to_owned(),
            monospace: true,
        })
    );
}

#[test]
fn reads_sfnt_family_and_fixed_pitch_from_ttf() {
    let mono_bytes = build_minimal_ttf("Cascadia Mono", true);
    let mut cursor = Cursor::new(mono_bytes);
    assert_eq!(
        read_sfnt_families(&mut cursor),
        vec![SystemFontInfo {
            family: "Cascadia Mono".to_owned(),
            monospace: true,
        }]
    );

    let sans_bytes = build_minimal_ttf("SF Pro Text", false);
    let mut cursor = Cursor::new(sans_bytes);
    assert_eq!(
        read_sfnt_families(&mut cursor),
        vec![SystemFontInfo {
            family: "SF Pro Text".to_owned(),
            monospace: false,
        }]
    );
}
