use super::{GlyphAtlas, GlyphKey, INITIAL_ATLAS_SIZE};

#[test]
fn caches_and_packs_ascii_glyphs_without_overlap() {
    let mut atlas = GlyphAtlas::new(None);
    assert_eq!(atlas.width(), INITIAL_ATLAS_SIZE);
    assert_eq!(atlas.height(), INITIAL_ATLAS_SIZE);
    assert!(atlas.take_resized());
    assert!(atlas.take_dirty());

    let key_a = GlyphKey::new('A', 14.0, false, false);
    let key_b = GlyphKey::new('B', 14.0, true, false);
    let entry_a = atlas.get_or_insert(key_a, 14.0).expect("glyph A");
    let entry_b = atlas.get_or_insert(key_b, 14.0).expect("glyph B");

    assert!(entry_a.width > 0 && entry_a.height > 0);
    assert!(entry_b.width > 0 && entry_b.height > 0);
    assert!(entry_a.uv[2] > entry_a.uv[0]);
    assert!(entry_a.uv[3] > entry_a.uv[1]);
    assert_ne!(entry_a.uv.map(f32::to_bits), entry_b.uv.map(f32::to_bits));
    assert!(atlas.take_dirty());

    // Cache hit does not mark atlas dirty again.
    let cached_a = atlas.get_or_insert(key_a, 14.0).expect("cached A");
    assert_eq!(cached_a.uv.map(f32::to_bits), entry_a.uv.map(f32::to_bits));
    assert!(!atlas.take_dirty());
    assert_eq!(atlas.cached_count(), 2);

    // Non-zero pixels were blitted into the atlas shadow buffer.
    assert!(atlas.pixels().iter().any(|&b| b > 0));
}

#[test]
fn computes_positive_cell_metrics_and_handles_whitespace() {
    let mut atlas = GlyphAtlas::new(None);
    let metrics = atlas.cell_metrics(16.0, 1.35);
    assert!(metrics.cell_width >= 4.0);
    assert!(metrics.cell_height >= 16.0);
    assert!(metrics.baseline > 0.0 && metrics.baseline <= metrics.cell_height);

    let space = atlas
        .get_or_insert(GlyphKey::new(' ', 16.0, false, false), 16.0)
        .expect("space glyph");
    assert_eq!(space.width, 0);
    assert_eq!(space.height, 0);
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
#[test]
fn swash_rasterizes_glyphs_when_ghostty_feature_enabled() {
    let mut atlas = GlyphAtlas::new(Some("DejaVuSansMono"));
    let entry = atlas
        .get_or_insert(GlyphKey::new('M', 18.0, false, false), 18.0)
        .expect("glyph M");
    assert!(entry.width > 0);
    assert!(entry.height > 0);
    // On hosts with system monospace fonts, verify swash actually loaded a font.
    if atlas.has_swash_font() {
        assert!(atlas.cell_metrics(18.0, 1.35).cell_width >= 8.0);
    }
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
#[test]
fn shapes_composite_emoji_clusters_and_combining_marks() {
    let mut atlas = GlyphAtlas::new(Some("DejaVuSansMono"));

    // Trigger background fallback lookups (non-blocking), then wait for worker completion.
    let clusters = [
        "e\u{0301}",
        "\u{1f44d}\u{1f3fd}",
        "\u{1f1e8}\u{1f1f3}",
        "\u{1f1fa}\u{1f1f8}",
        "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}",
        "\u{2764}\u{fe0f}",
    ];
    for cluster in clusters {
        let _ = atlas.get_or_insert_cluster(cluster, 18.0, false, false);
    }
    super::fallback::wait_for_idle();

    // Combining mark must rasterize to a non-empty glyph.
    let accented = atlas
        .get_or_insert_cluster("e\u{0301}", 18.0, false, false)
        .expect("combining mark cluster");
    assert!(accented.width > 0 && accented.height > 0);

    // Every composite emoji cluster must produce a valid cached entry without crashing.
    let cn_flag = atlas
        .get_or_insert_cluster("\u{1f1e8}\u{1f1f3}", 18.0, false, false)
        .expect("CN flag");
    let us_flag = atlas
        .get_or_insert_cluster("\u{1f1fa}\u{1f1f8}", 18.0, false, false)
        .expect("US flag");
    let skin = atlas
        .get_or_insert_cluster("\u{1f44d}\u{1f3fd}", 18.0, false, false)
        .expect("skin tone emoji");
    let family = atlas
        .get_or_insert_cluster(
            "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}\u{200d}\u{1f466}",
            18.0,
            false,
            false,
        )
        .expect("ZWJ family emoji");
    let heart = atlas
        .get_or_insert_cluster("\u{2764}\u{fe0f}", 18.0, false, false)
        .expect("VS16 heart");

    for entry in [cn_flag, us_flag, skin, family, heart] {
        assert!(entry.width > 0 && entry.height > 0);
    }
    // Distinct clusters get distinct atlas slots.
    assert_ne!(cn_flag.uv.map(f32::to_bits), us_flag.uv.map(f32::to_bits));

    // When a color emoji font is installed (e.g. Noto Color Emoji), verify color bitmaps are used.
    if cn_flag.is_color {
        assert!(us_flag.is_color);
        assert!(skin.is_color);
        assert!(family.is_color);
        assert!(heart.is_color);
    }
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
#[test]
fn ligature_shaping_handles_fonts_with_and_without_calt() {
    // Try a known ligature font if installed; otherwise verify graceful no-op on plain mono.
    let mut atlas = GlyphAtlas::new(Some("FantasqueSansM Nerd Font Mono"));
    let cw = atlas.cell_metrics(16.0, 1.35).cell_width;
    if atlas.has_ligatures() {
        let shaped = atlas.shape_ligature_run("->", 16.0, false, false, cw);
        assert!(
            shaped.is_none() || shaped.as_ref().is_some_and(|g| !g.is_empty()),
            "ligature shaping returns non-empty glyphs when substituted"
        );
    } else {
        assert!(
            atlas
                .shape_ligature_run("->", 16.0, false, false, cw)
                .is_none()
        );
    }
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
#[test]
fn prompt_symbols_rasterize_real_glyphs_not_replacement_boxes() {
    let mut atlas = GlyphAtlas::new(Some("DejaVuSansMono"));
    let prompt_symbols = [
        '\u{e0b0}', // Powerline right arrow
        '\u{e0b2}', // Powerline left arrow
        '\u{e0a0}', // Powerline git branch
        '\u{f024b}', // Nerd Font folder
        '\u{f179}', // Nerd Font Apple
        '\u{f418}', // Nerd Font git branch
        '\u{276f}', // Starship arrow ❯
        '\u{26a1}', // Lightning ⚡
        '\u{23fb}', // IEC power ⏻
        '\u{279c}', // Arrow ➜
        '\u{2713}', // Check ✓
        '\u{2717}', // Cross ✗
    ];
    for ch in prompt_symbols {
        let _ = atlas.get_or_insert(GlyphKey::new(ch, 20.0, false, false), 20.0);
    }
    super::fallback::wait_for_idle();

    let missing = atlas
        .get_or_insert(GlyphKey::new('\u{10fffd}', 20.0, false, false), 20.0)
        .expect("missing glyph");
    let mut distinct_uvs = std::collections::HashSet::new();
    for ch in prompt_symbols {
        let entry = atlas
            .get_or_insert(GlyphKey::new(ch, 20.0, false, false), 20.0)
            .expect("prompt symbol glyph");
        assert!(entry.width > 0 && entry.height > 0, "empty glyph for {ch:?}");
        assert_ne!(
            (entry.width, entry.height),
            (missing.width, missing.height),
            "symbol {ch:?} fell back to replacement box dimensions"
        );
        distinct_uvs.insert(entry.uv.map(f32::to_bits));
    }
    assert_eq!(distinct_uvs.len(), prompt_symbols.len());

    // Optional PNG capture for visual inspection when `AIT_TERM_SHOT_DIR` is set.
    if let Ok(dir) = std::env::var("AIT_TERM_SHOT_DIR") {
        let lines = [
            " \u{f179} ~/ait-nsh \u{e0b0} \u{e0a0} feat/leftovers \u{e0b0} \u{f418} +12 -3 \u{2713} \u{2717} \u{26a1} ",
            " \u{f024b} worktrees/images \u{e0b2} \u{23fb} ready \u{279c} \u{276f} cargo test --lib",
        ];
        let font_size = 22.0_f32;
        let metrics = atlas.cell_metrics(font_size, 1.5);
        for line in lines {
            for ch in line.chars() {
                let _ = atlas.get_or_insert(GlyphKey::new(ch, font_size, false, false), font_size);
            }
        }
        super::fallback::wait_for_idle();
        let w = 860usize;
        let h = 120usize;
        for (name, bg, fg) in [
            ("terminal-symbols-dark.png", [24u8, 24, 27, 255], [244u8, 244, 245, 255]),
            ("terminal-symbols-light.png", [250u8, 250, 252, 255], [24u8, 24, 27, 255]),
        ] {
            let mut img = vec![0u8; w * h * 4];
            for px in img.chunks_exact_mut(4) {
                px.copy_from_slice(&bg);
            }
            for (row_idx, line) in lines.iter().enumerate() {
                let row_y = 24.0 + (row_idx as f32) * metrics.cell_height;
                for (col_idx, ch) in line.chars().enumerate() {
                    if ch == ' ' {
                        continue;
                    }
                    let Some(entry) =
                        atlas.get_or_insert(GlyphKey::new(ch, font_size, false, false), font_size)
                    else {
                        continue;
                    };
                    if entry.width == 0 || entry.height == 0 {
                        continue;
                    }
                    let aw = atlas.width() as usize;
                    let ax = (entry.uv[0] * (atlas.width() as f32)).round() as usize;
                    let ay = (entry.uv[1] * (atlas.height() as f32)).round() as usize;
                    let gx = (24.0 + (col_idx as f32) * metrics.cell_width + entry.bearing_x).round()
                        as isize;
                    let gy = (row_y + metrics.baseline - entry.bearing_y).round() as isize;
                    for sy in 0..entry.height as usize {
                        for sx in 0..entry.width as usize {
                            let dx = gx + sx as isize;
                            let dy = gy + sy as isize;
                            if dx < 0 || dy < 0 || dx >= w as isize || dy >= h as isize {
                                continue;
                            }
                            let a_off = ((ay + sy) * aw + (ax + sx)) * 4;
                            let alpha = u16::from(atlas.pixels()[a_off + 3]);
                            if alpha == 0 {
                                continue;
                            }
                            let d_off = (dy as usize * w + dx as usize) * 4;
                            for c in 0..3 {
                                let blended = (u16::from(fg[c]) * alpha
                                    + u16::from(img[d_off + c]) * (255 - alpha)
                                    + 127)
                                    / 255;
                                img[d_off + c] = u8::try_from(blended.min(255)).unwrap_or(255);
                            }
                        }
                    }
                }
            }
            let path = std::path::Path::new(&dir).join(name);
            let _ = std::fs::write(path, encode_rgba_png(w as u32, h as u32, &img));
        }
    }
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    fn crc32(data: &[u8]) -> u32 {
        let mut c = 0xffff_ffff_u32;
        for &b in data {
            c ^= u32::from(b);
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            }
        }
        !c
    }
    fn adler32(data: &[u8]) -> u32 {
        let (mut a, mut b) = (1u32, 0u32);
        for &x in data {
            a = (a + u32::from(x)) % 65521;
            b = (b + a) % 65521;
        }
        (b << 16) | a
    }
    fn chunk(kind: &[u8; 4], data: &[u8], out: &mut Vec<u8>) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let crc = crc32(&out[start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    }
    let mut raw = Vec::with_capacity((width as usize * 4 + 1) * height as usize);
    for y in 0..height as usize {
        raw.push(0);
        let row_start = y * width as usize * 4;
        raw.extend_from_slice(&rgba[row_start..row_start + width as usize * 4]);
    }
    let mut zlib = Vec::with_capacity(raw.len() + 64);
    zlib.extend_from_slice(&[0x78, 0x01]);
    let mut off = 0;
    while off < raw.len() {
        let len = (raw.len() - off).min(65535);
        let last = u8::from(off + len >= raw.len());
        zlib.push(last);
        zlib.extend_from_slice(&(len as u16).to_le_bytes());
        zlib.extend_from_slice(&(!(len as u16)).to_le_bytes());
        zlib.extend_from_slice(&raw[off..off + len]);
        off += len;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
    let mut png = vec![137, 80, 78, 71, 13, 10, 26, 10];
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(b"IHDR", &ihdr, &mut png);
    chunk(b"IDAT", &zlib, &mut png);
    chunk(b"IEND", &[], &mut png);
    png
}
