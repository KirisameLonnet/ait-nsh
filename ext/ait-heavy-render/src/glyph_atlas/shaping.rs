//! `swash`-backed OpenType shaping, grapheme cluster compositing, programming ligature shaping,
//! and glyph rasterization for native 64-bit `ghostty` builds.

#![expect(
    clippy::cast_precision_loss,
    reason = "glyph metrics, placements, and advances are well within exact f32 range"
)]

use nsh_gpu::GpuWaker;
use swash::{
    FontRef,
    scale::{Render, ScaleContext, Source, StrikeWith, image::Content},
    shape::ShapeContext,
    tag_from_bytes,
    text::Script,
    zeno::{Angle, Format, Transform},
};

use super::{
    CellMetrics, GlyphKey, RasterOutcome, RasterizedGlyph,
    fallback::{self, FallbackLookup},
};

/// Positioned glyph ID emitted by OpenType shaping for a contiguous text run.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct ShapedGlyphPos {
    pub(super) glyph_id: u16,
    /// Zero-based source column offset of the cluster this glyph belongs to (for ASCII runs).
    pub(super) cluster_col: u32,
    /// Horizontal offset within the cluster (accumulated intra-cluster advance + GPOS x).
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) advance: f32,
}

/// Native `swash` font loader, OpenType shaper, and rasterizer state.
pub(super) struct SwashFontState {
    font_data: Option<Vec<u8>>,
    has_ligatures: bool,
    scale_cx: ScaleContext,
    shape_cx: ShapeContext,
}

impl SwashFontState {
    pub(super) fn load(preferred_family: Option<&str>) -> Self {
        let font_data = discover_system_mono_font(preferred_family);
        let has_ligatures = font_data
            .as_deref()
            .and_then(|bytes| FontRef::from_index(bytes, 0))
            .is_some_and(font_supports_ligatures);
        Self {
            font_data,
            has_ligatures,
            scale_cx: ScaleContext::new(),
            shape_cx: ShapeContext::new(),
        }
    }

    #[cfg(test)]
    pub(super) fn has_font(&self) -> bool {
        self.font_data.is_some()
    }

    /// Whether the primary monospace font advertises OpenType `calt` or `liga` features.
    pub(super) fn has_ligatures(&self) -> bool {
        self.has_ligatures
    }

    fn primary_font(&self) -> Option<FontRef<'_>> {
        let bytes = self.font_data.as_deref()?;
        FontRef::from_index(bytes, 0)
    }

    pub(super) fn cell_metrics(&self, font_size_px: f32, line_height: f32) -> Option<CellMetrics> {
        let font = self.primary_font()?;
        let size = font_size_px.clamp(6.0, 256.0);
        let lh = line_height.clamp(1.0, 3.0);
        let metrics = font.metrics(&[]).scale(size);
        let gid = font.charmap().map('0');
        let advance = if gid != 0 {
            font.glyph_metrics(&[]).scale(size).advance_width(gid)
        } else {
            metrics.average_width
        };
        let cell_width = if advance.is_finite() && advance > 1.0 {
            advance.round().max(4.0)
        } else {
            (size * 0.6).round().max(4.0)
        };
        let natural_height = (metrics.ascent + metrics.descent + metrics.leading).max(size);
        let cell_height = (size * lh).max(natural_height).round().max(8.0);
        let extra = (cell_height - (metrics.ascent + metrics.descent)).max(0.0);
        let baseline = (metrics.ascent + extra * 0.5)
            .clamp(metrics.ascent.min(cell_height), cell_height)
            .round();
        Some(CellMetrics {
            cell_width,
            cell_height,
            baseline,
        })
    }

    /// Rasterizes a single scalar value, asynchronously dispatching fallback lookup when the
    /// primary monospace face lacks it or when an emoji pictograph should use a color emoji face.
    pub(super) fn rasterize_char(
        &mut self,
        key: GlyphKey,
        font_size_px: f32,
        waker: Option<&GpuWaker>,
    ) -> RasterOutcome {
        let Some(bytes) = self.font_data.as_deref() else {
            return RasterOutcome::Missing;
        };
        let Some(primary) = FontRef::from_index(bytes, 0) else {
            return RasterOutcome::Missing;
        };

        if key.ch == ' ' {
            return RasterOutcome::Ready(RasterizedGlyph {
                width: 0,
                height: 0,
                bearing_x: 0.0,
                bearing_y: 0.0,
                is_color: false,
                rgba: Vec::new(),
            });
        }

        let prefer_emoji = fallback::prefers_emoji_font(key.ch);
        if prefer_emoji {
            match fallback::lookup(key.ch, true, waker) {
                FallbackLookup::Found(face) => {
                    if let Some(font) = face.font() {
                        let gid = font.charmap().map(key.ch);
                        if gid != 0
                            && let Some(glyph) = rasterize_glyph_id(
                                &mut self.scale_cx,
                                font,
                                gid,
                                font_size_px,
                                key.bold,
                                key.italic,
                            )
                        {
                            return RasterOutcome::Ready(glyph);
                        }
                    }
                }
                FallbackLookup::Pending => return RasterOutcome::Pending,
                FallbackLookup::Missing => {}
            }
        }

        let primary_gid = primary.charmap().map(key.ch);
        if primary_gid != 0
            && let Some(glyph) = rasterize_glyph_id(
                &mut self.scale_cx,
                primary,
                primary_gid,
                font_size_px,
                key.bold,
                key.italic,
            )
            && (key.ch.is_whitespace() || (glyph.width > 0 && glyph.height > 0))
        {
            return RasterOutcome::Ready(glyph);
        }

        match fallback::lookup(key.ch, false, waker) {
            FallbackLookup::Found(face) => {
                let Some(font) = face.font() else {
                    return RasterOutcome::Missing;
                };
                let gid = font.charmap().map(key.ch);
                if gid == 0 {
                    return RasterOutcome::Missing;
                }
                rasterize_glyph_id(
                    &mut self.scale_cx,
                    font,
                    gid,
                    font_size_px,
                    key.bold,
                    key.italic,
                )
                .map_or(RasterOutcome::Missing, RasterOutcome::Ready)
            }
            FallbackLookup::Pending => RasterOutcome::Pending,
            FallbackLookup::Missing => RasterOutcome::Missing,
        }
    }

    /// Shapes and rasterizes a multi-codepoint grapheme cluster (ZWJ emoji, regional indicator
    /// flags, skin tone modifiers, VS16 sequences, or base + combining marks).
    pub(super) fn rasterize_cluster(
        &mut self,
        cluster: &str,
        font_size_px: f32,
        bold: bool,
        italic: bool,
        waker: Option<&GpuWaker>,
    ) -> RasterOutcome {
        let Some(first_ch) = cluster.chars().next() else {
            return RasterOutcome::Missing;
        };
        let Some(bytes) = self.font_data.as_deref() else {
            return RasterOutcome::Missing;
        };
        let Some(primary) = FontRef::from_index(bytes, 0) else {
            return RasterOutcome::Missing;
        };

        let is_emoji_seq = cluster_prefers_emoji(cluster, first_ch);
        let fallback_face;
        let font = if is_emoji_seq {
            match fallback::lookup(first_ch, true, waker) {
                FallbackLookup::Found(face) => {
                    fallback_face = face;
                    let Some(f) = fallback_face.font() else {
                        return RasterOutcome::Missing;
                    };
                    f
                }
                FallbackLookup::Pending => return RasterOutcome::Pending,
                FallbackLookup::Missing => {
                    if primary.charmap().map(first_ch) != 0 {
                        primary
                    } else {
                        return RasterOutcome::Missing;
                    }
                }
            }
        } else {
            let missing_in_primary = cluster
                .chars()
                .find(|&ch| !is_format_char(ch) && primary.charmap().map(ch) == 0);
            if let Some(missing_ch) = missing_in_primary {
                match fallback::lookup(missing_ch, false, waker) {
                    FallbackLookup::Found(face) => {
                        fallback_face = face;
                        let Some(f) = fallback_face.font() else {
                            return RasterOutcome::Missing;
                        };
                        f
                    }
                    FallbackLookup::Pending => return RasterOutcome::Pending,
                    FallbackLookup::Missing => {
                        if primary.charmap().map(first_ch) != 0 {
                            primary
                        } else {
                            return RasterOutcome::Missing;
                        }
                    }
                }
            } else {
                primary
            }
        };

        let size = font_size_px.clamp(6.0, 256.0);
        let shaped = shape_text(&mut self.shape_cx, font, cluster, size, false);
        if shaped.is_empty() {
            return RasterOutcome::Missing;
        }

        if shaped.len() == 1 {
            return rasterize_glyph_id(
                &mut self.scale_cx,
                font,
                shaped[0].glyph_id,
                size,
                bold,
                italic,
            )
            .map_or(RasterOutcome::Missing, RasterOutcome::Ready);
        }

        composite_shaped_glyphs(&mut self.scale_cx, font, &shaped, size, bold, italic)
            .map_or(RasterOutcome::Missing, RasterOutcome::Ready)
    }

    /// Shapes a contiguous same-style ASCII run using the primary monospace font's `calt`/`liga`
    /// features. Returns `Some(glyphs)` only when shaping actually formed a ligature (substituted
    /// at least one glyph ID relative to nominal character mapping).
    pub(super) fn shape_ligature_run(
        &mut self,
        run: &str,
        font_size_px: f32,
    ) -> Option<Vec<ShapedGlyphPos>> {
        if !self.has_ligatures || run.len() < 2 {
            return None;
        }
        let bytes = self.font_data.as_deref()?;
        let font = FontRef::from_index(bytes, 0)?;
        let charmap = font.charmap();

        let mut nominal = Vec::with_capacity(run.len());
        for ch in run.chars() {
            let gid = charmap.map(ch);
            if gid == 0 {
                return None;
            }
            nominal.push(gid);
        }

        let size = font_size_px.clamp(6.0, 256.0);
        let shaped = shape_text(&mut self.shape_cx, font, run, size, true);
        if shaped.is_empty() {
            return None;
        }

        let substituted = shaped.len() != nominal.len()
            || shaped
                .iter()
                .zip(nominal.iter())
                .any(|(g, &nom)| g.glyph_id != nom || g.x.abs() > 0.01 || g.y.abs() > 0.01);
        substituted.then_some(shaped)
    }

    /// Rasterizes a specific OpenType glyph ID from the primary monospace font.
    pub(super) fn rasterize_primary_glyph_id(
        &mut self,
        glyph_id: u16,
        font_size_px: f32,
        bold: bool,
        italic: bool,
    ) -> Option<RasterizedGlyph> {
        let bytes = self.font_data.as_deref()?;
        let font = FontRef::from_index(bytes, 0)?;
        rasterize_glyph_id(
            &mut self.scale_cx,
            font,
            glyph_id,
            font_size_px,
            bold,
            italic,
        )
    }
}

fn font_supports_ligatures(font: FontRef<'_>) -> bool {
    let calt = tag_from_bytes(b"calt");
    let liga = tag_from_bytes(b"liga");
    font.features()
        .any(|feature| feature.tag() == calt || feature.tag() == liga)
}

fn cluster_prefers_emoji(cluster: &str, first_ch: char) -> bool {
    fallback::prefers_emoji_font(first_ch)
        || cluster.chars().any(|ch| {
            matches!(
                ch,
                '\u{200d}'
                    | '\u{fe0f}'
                    | '\u{20e3}'
                    | '\u{1f3fb}'..='\u{1f3ff}'
                    | '\u{1f1e6}'..='\u{1f1ff}'
            )
        })
}

fn is_format_char(ch: char) -> bool {
    matches!(ch, '\u{200c}' | '\u{200d}' | '\u{fe0e}' | '\u{fe0f}')
}

fn shape_text(
    shape_cx: &mut ShapeContext,
    font: FontRef<'_>,
    text: &str,
    size: f32,
    programming_ligatures: bool,
) -> Vec<ShapedGlyphPos> {
    let mut builder = shape_cx.builder(font).script(Script::Latin).size(size);
    if programming_ligatures {
        builder = builder.features(&[("calt", 1), ("liga", 1)]);
    }
    let mut shaper = builder.build();
    shaper.add_str(text);
    let mut out = Vec::new();
    shaper.shape_with(|cluster| {
        let cluster_col = cluster.source.start;
        let mut sub_x = 0.0_f32;
        for glyph in cluster.glyphs {
            out.push(ShapedGlyphPos {
                glyph_id: glyph.id,
                cluster_col,
                x: sub_x + glyph.x,
                y: glyph.y,
                advance: glyph.advance,
            });
            sub_x += glyph.advance;
        }
    });
    out
}

fn rasterize_glyph_id(
    scale_cx: &mut ScaleContext,
    font: FontRef<'_>,
    glyph_id: u16,
    font_size_px: f32,
    bold: bool,
    italic: bool,
) -> Option<RasterizedGlyph> {
    let size = font_size_px.clamp(6.0, 256.0);
    let mut scaler = scale_cx.builder(font).size(size).hint(true).build();
    let mut render = Render::new(&[
        Source::ColorOutline(0),
        Source::ColorBitmap(StrikeWith::BestFit),
        Source::Outline,
    ]);
    render.format(Format::Alpha);
    if bold {
        render.embolden(0.5);
    }
    if italic {
        render.transform(Some(Transform::skew(
            Angle::from_degrees(-10.0),
            Angle::from_degrees(0.0),
        )));
    }

    let image = render.render(&mut scaler, glyph_id)?;
    let width = image.placement.width;
    let height = image.placement.height;
    let bearing_x = image.placement.left as f32;
    let bearing_y = image.placement.top as f32;
    let pixel_count = usize::try_from(width * height).unwrap_or(0);

    match image.content {
        Content::Mask => {
            let mut rgba = Vec::with_capacity(pixel_count * 4);
            for &alpha in image.data.iter().take(pixel_count) {
                rgba.extend_from_slice(&[alpha, alpha, alpha, alpha]);
            }
            Some(RasterizedGlyph {
                width,
                height,
                bearing_x,
                bearing_y,
                is_color: false,
                rgba,
            })
        }
        Content::Color => {
            let mut rgba = Vec::with_capacity(pixel_count * 4);
            for px in image.data.as_chunks::<4>().0.iter().take(pixel_count) {
                let a = u16::from(px[3]);
                let r = u8::try_from((u16::from(px[0]) * a + 127) / 255).unwrap_or(0);
                let g = u8::try_from((u16::from(px[1]) * a + 127) / 255).unwrap_or(0);
                let b = u8::try_from((u16::from(px[2]) * a + 127) / 255).unwrap_or(0);
                rgba.extend_from_slice(&[r, g, b, px[3]]);
            }
            Some(RasterizedGlyph {
                width,
                height,
                bearing_x,
                bearing_y,
                is_color: true,
                rgba,
            })
        }
        Content::SubpixelMask => {
            let mut rgba = Vec::with_capacity(pixel_count * 4);
            for px in image.data.as_chunks::<4>().0.iter().take(pixel_count) {
                let avg =
                    u8::try_from((u16::from(px[0]) + u16::from(px[1]) + u16::from(px[2])) / 3)
                        .unwrap_or(0);
                rgba.extend_from_slice(&[avg, avg, avg, avg]);
            }
            Some(RasterizedGlyph {
                width,
                height,
                bearing_x,
                bearing_y,
                is_color: false,
                rgba,
            })
        }
    }
}

/// Composites multiple shaped glyphs (such as a base letter plus GPOS-positioned combining
/// diacritics) into a single premultiplied RGBA8 bitmap ready for atlas packing.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "glyph bounding box coordinates are small bounded screen pixels"
)]
fn composite_shaped_glyphs(
    scale_cx: &mut ScaleContext,
    font: FontRef<'_>,
    shaped: &[ShapedGlyphPos],
    size: f32,
    bold: bool,
    italic: bool,
) -> Option<RasterizedGlyph> {
    struct Placed {
        glyph: RasterizedGlyph,
        left: i32,
        top: i32,
    }

    let mut placed = Vec::with_capacity(shaped.len());
    let mut cluster_pen_x = 0.0_f32;
    let mut cluster_advance = 0.0_f32;
    let mut prev_cluster = shaped.first().map_or(0, |pos| pos.cluster_col);
    let mut any_color = false;

    for pos in shaped {
        if pos.cluster_col != prev_cluster {
            cluster_pen_x += cluster_advance;
            cluster_advance = 0.0;
            prev_cluster = pos.cluster_col;
        }
        if let Some(glyph) = rasterize_glyph_id(scale_cx, font, pos.glyph_id, size, bold, italic)
            && glyph.width > 0
            && glyph.height > 0
        {
            any_color |= glyph.is_color;
            let left = (cluster_pen_x + pos.x + glyph.bearing_x).round() as i32;
            // `top` is distance upward from baseline; y_down = -top.
            let top = (pos.y + glyph.bearing_y).round() as i32;
            placed.push(Placed { glyph, left, top });
        }
        cluster_advance += pos.advance;
    }

    if placed.is_empty() {
        return None;
    }

    let mut min_x = i32::MAX;
    let mut max_x = i32::MIN;
    let mut min_y_down = i32::MAX;
    let mut max_y_down = i32::MIN;
    for item in &placed {
        let w = i32::try_from(item.glyph.width).unwrap_or(0);
        let h = i32::try_from(item.glyph.height).unwrap_or(0);
        let y_down = -item.top;
        min_x = min_x.min(item.left);
        max_x = max_x.max(item.left + w);
        min_y_down = min_y_down.min(y_down);
        max_y_down = max_y_down.max(y_down + h);
    }

    let out_w = u32::try_from((max_x - min_x).max(0)).ok()?;
    let out_h = u32::try_from((max_y_down - min_y_down).max(0)).ok()?;
    if out_w == 0 || out_h == 0 || out_w > 512 || out_h > 512 {
        return None;
    }

    let mut rgba = vec![0u8; usize::try_from(out_w * out_h * 4).unwrap_or(0)];
    let out_w_usize = usize::try_from(out_w).unwrap_or(0);

    for item in &placed {
        let origin_x = usize::try_from((item.left - min_x).max(0)).unwrap_or(0);
        let origin_y = usize::try_from((-item.top - min_y_down).max(0)).unwrap_or(0);
        let gw = usize::try_from(item.glyph.width).unwrap_or(0);
        let gh = usize::try_from(item.glyph.height).unwrap_or(0);
        for sy in 0..gh {
            for sx in 0..gw {
                let src_off = (sy * gw + sx) * 4;
                let dst_off = ((origin_y + sy) * out_w_usize + (origin_x + sx)) * 4;
                if src_off + 4 > item.glyph.rgba.len() || dst_off + 4 > rgba.len() {
                    continue;
                }
                let src = &item.glyph.rgba[src_off..src_off + 4];
                let sa = u16::from(src[3]);
                if sa == 0 {
                    continue;
                }
                let inv_sa = 255 - sa;
                for c in 0..4 {
                    let blended =
                        u16::from(src[c]) + (u16::from(rgba[dst_off + c]) * inv_sa + 127) / 255;
                    rgba[dst_off + c] = u8::try_from(blended.min(255)).unwrap_or(255);
                }
            }
        }
    }

    Some(RasterizedGlyph {
        width: out_w,
        height: out_h,
        bearing_x: min_x as f32,
        bearing_y: (-min_y_down) as f32,
        is_color: any_color,
        rgba,
    })
}

fn normalize_family_key(name: &str) -> String {
    name.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(super) fn discover_system_mono_font(preferred_family: Option<&str>) -> Option<Vec<u8>> {
    // Try common OS monospace font files directly (fast, zero subprocess overhead).
    const CANDIDATES: &[&str] = &[
        // Linux
        "/usr/share/fonts/TTF/JetBrainsMono-Regular.ttf",
        "/usr/share/fonts/TTF/FiraCode-Regular.ttf",
        "/usr/share/fonts/TTF/CascadiaCode.ttf",
        "/usr/share/fonts/TTF/MesloLGLNerdFontMono-Regular.ttf",
        "/usr/share/fonts/TTF/FantasqueSansMNerdFontMono-Regular.ttf",
        "/usr/share/fonts/TTF/Hack-Regular.ttf",
        "/usr/share/fonts/TTF/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
        "/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf",
        "/usr/share/fonts/noto/NotoSansMono-Regular.ttf",
        "/usr/share/fonts/liberation/LiberationMono-Regular.ttf",
        "/usr/share/fonts/gnu-free/FreeMono.ttf",
        "/usr/share/fonts/truetype/freefont/FreeMono.ttf",
        // macOS
        "/System/Library/Fonts/SFNSMono.ttf",
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/Monaco.ttf",
        "/Library/Fonts/Courier New.ttf",
        // Windows
        "C:\\Windows\\Fonts\\CascadiaCode.ttf",
        "C:\\Windows\\Fonts\\CascadiaMono.ttf",
        "C:\\Windows\\Fonts\\consola.ttf",
        "C:\\Windows\\Fonts\\lucon.ttf",
    ];

    if let Some(family) = preferred_family {
        let needle = normalize_family_key(family);
        if !needle.is_empty() {
            for path in CANDIDATES {
                if normalize_family_key(path).contains(&needle)
                    && let Ok(bytes) = std::fs::read(path)
                    && FontRef::from_index(&bytes, 0).is_some()
                {
                    return Some(bytes);
                }
            }
        }
    }

    for path in CANDIDATES {
        if let Ok(bytes) = std::fs::read(path)
            && FontRef::from_index(&bytes, 0).is_some()
        {
            return Some(bytes);
        }
    }

    None
}
