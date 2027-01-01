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
