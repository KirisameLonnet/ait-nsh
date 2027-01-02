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
