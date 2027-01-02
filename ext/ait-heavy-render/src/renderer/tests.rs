use super::{
    MODE_ALPHA_GLYPH, MODE_SOLID_RECT, QUAD_INSTANCE_STRIDE, TERMINAL_WGSL, TerminalRenderer,
    build_frame_instances,
};
use crate::{
    color::ResolvedTerminalPalette,
    emulator::{GridPoint, SelectionRange, TerminalEmulator, pure::PureVtEmulator},
    glyph_atlas::GlyphAtlas,
};
use nsh_gpu::GpuRenderer;

#[test]
fn builds_merged_backgrounds_selection_cursor_and_glyph_instances() {
    let mut emu = PureVtEmulator::new(20, 4, 100);
    // Colored background run ("AB"), underlined text, and plain text.
    emu.feed(b"\x1b[44;37mAB\x1b[0m \x1b[4mU\x1b[0m");
    emu.set_selection(Some(SelectionRange {
        start: GridPoint::new(0, 0),
        end: GridPoint::new(0, 3),
    }));
    let _ = emu.find("AB", false);

    let palette = ResolvedTerminalPalette::default();
    let snapshot = emu.snapshot(&palette, 1);
    let mut atlas = GlyphAtlas::new(None);

    let (metrics, focused_instances) =
        build_frame_instances(&snapshot, &mut atlas, 14.0, 1.35, true);
    assert!(metrics.cell_width > 0.0 && metrics.cell_height > 0.0);

    let solid_count = focused_instances
        .iter()
        .filter(|q| q.params[0] == MODE_SOLID_RECT)
        .count();
    let glyph_count = focused_instances
        .iter()
        .filter(|q| q.params[0] == MODE_ALPHA_GLYPH)
        .count();

    // Expect: 1 merged bg rect + 1 search highlight + 1 selection highlight + 1 solid cursor + 1 underline = 5 solid rects.
    assert_eq!(solid_count, 5);
    // Expect glyphs for 'A', 'B', 'U'.
    assert_eq!(glyph_count, 3);

    // Unfocused cursor switches from 1 solid block quad to 4 hollow outline edges (+3 solid quads).
    let (_, unfocused_instances) = build_frame_instances(&snapshot, &mut atlas, 14.0, 1.35, false);
    let unfocused_solid = unfocused_instances
        .iter()
        .filter(|q| q.params[0] == MODE_SOLID_RECT)
        .count();
    assert_eq!(unfocused_solid, solid_count + 3);

    // Instance serialization matches the declared vertex buffer stride.
    let mut bytes = Vec::new();
    focused_instances[0].write_le_bytes(&mut bytes);
    assert_eq!(bytes.len() as u64, QUAD_INSTANCE_STRIDE);
}

#[test]
fn terminal_renderer_accepts_props_and_has_valid_wgsl_entry_points() {
    assert!(TERMINAL_WGSL.contains("fn vs_main"));
    assert!(TERMINAL_WGSL.contains("fn fs_main"));

    let mut renderer = TerminalRenderer::default();
    renderer.set_prop("sessionId", Some(&serde_json::json!(42)));
    renderer.set_prop("fontFamily", Some(&serde_json::json!("JetBrains Mono")));
    renderer.set_prop("fontSize", Some(&serde_json::json!(15.0)));
    renderer.set_prop("lineHeight", Some(&serde_json::json!(1.4)));
    renderer.set_prop("focused", Some(&serde_json::json!(true)));
    assert!(!renderer.animating());
}

#[test]
fn cursor_spans_two_cells_on_wide_character_and_clusters_emit_one_quad() {
    let mut emu = PureVtEmulator::new(20, 3, 100);
    // Print a flag cluster followed by 'A', then move cursor onto the wide flag cell (0, 0).
    emu.feed("\u{1f1e8}\u{1f1f3}A\x1b[1;1H".as_bytes());
    let palette = ResolvedTerminalPalette::default();
    let snapshot = emu.snapshot(&palette, 1);
    let mut atlas = GlyphAtlas::new(None);

    let (metrics, instances) = build_frame_instances(&snapshot, &mut atlas, 16.0, 1.35, true);
    let cursor_quad = instances
        .iter()
        .find(|q| q.params[0] == MODE_SOLID_RECT)
        .expect("solid block cursor quad");
    assert!(
        (cursor_quad.rect[2] - metrics.cell_width * 2.0).abs() < 0.01,
        "cursor on wide flag must span 2 cells: got {} vs {}",
        cursor_quad.rect[2],
        metrics.cell_width * 2.0
    );
}

mod gpu;
