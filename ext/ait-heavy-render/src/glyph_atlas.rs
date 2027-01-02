//! Dynamic RGBA8 glyph texture atlas backed by `swash` on native `ghostty` builds and a
//! built-in crisp bitmap rasterizer fallback on all platforms.

#![expect(
    clippy::cast_precision_loss,
    reason = "cell, atlas and viewport sizes are far below what f32 holds exactly"
)]

use std::collections::HashMap;

/// Initial square atlas dimension in texels.
pub(crate) const INITIAL_ATLAS_SIZE: u32 = 512;
/// Upper bound for dynamic atlas growth in texels.
const MAX_ATLAS_SIZE: u32 = 2048;
/// 1px padding between packed glyphs prevents bilinear bleed.
const GLYPH_PADDING: u32 = 1;

/// Lookup key for a cached glyph in [`GlyphAtlas`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct GlyphKey {
    /// Unicode scalar value to rasterize.
    pub(crate) ch: char,
    /// Physical pixel size quantized to tenths of a pixel.
    pub(crate) size_tenths: u16,
    /// Bold weight flag.
    pub(crate) bold: bool,
    /// Italic slant flag.
    pub(crate) italic: bool,
}

impl GlyphKey {
    /// Quantizes `size_px` into a cache key.
    #[must_use]
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped into [60.0, 2560.0] before casting to u16"
    )]
    pub(crate) fn new(ch: char, size_px: f32, bold: bool, italic: bool) -> Self {
        let size_tenths = (size_px.clamp(6.0, 256.0) * 10.0).round() as u16;
        Self {
            ch,
            size_tenths,
            bold,
            italic,
        }
    }
}

/// Packed glyph placement and UV rectangle inside the atlas texture.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct GlyphEntry {
    /// Normalized UVs `[u0, v0, u1, v1]`.
    pub(crate) uv: [f32; 4],
    /// Horizontal offset from cell origin in physical pixels.
    pub(crate) bearing_x: f32,
    /// Vertical offset from baseline (positive upward) in physical pixels.
    pub(crate) bearing_y: f32,
    /// Rasterized bitmap width in physical pixels.
    pub(crate) width: u32,
    /// Rasterized bitmap height in physical pixels.
    pub(crate) height: u32,
    /// Whether the bitmap contains full RGBA color data (rather than tintable white+alpha).
    pub(crate) is_color: bool,
}

/// Physical pixel cell metrics derived from the active font and scale factor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct CellMetrics {
    /// Width of one narrow terminal cell in physical pixels.
    pub(crate) cell_width: f32,
    /// Height of one terminal row in physical pixels.
    pub(crate) cell_height: f32,
    /// Baseline distance from the top of the cell in physical pixels.
    pub(crate) baseline: f32,
}

impl CellMetrics {
    /// Computes fallback monospace metrics when no outline font is loaded.
    #[must_use]
    pub(crate) fn fallback(font_size_px: f32, line_height: f32) -> Self {
        let size = font_size_px.clamp(6.0, 256.0);
        let lh = line_height.clamp(1.0, 3.0);
        let cell_width = (size * 0.6).round().max(4.0);
        let cell_height = (size * lh).round().max(8.0);
        let baseline = (cell_height * 0.80).round();
        Self {
            cell_width,
            cell_height,
            baseline,
        }
    }
}

/// Rasterized RGBA8 bitmap returned by a font rasterizer prior to atlas insertion.
struct RasterizedGlyph {
    width: u32,
    height: u32,
    bearing_x: f32,
    bearing_y: f32,
    is_color: bool,
    rgba: Vec<u8>,
}

/// Dynamic shelf-packed RGBA8 glyph atlas with CPU shadow buffer for `wgpu` uploads.
pub(crate) struct GlyphAtlas {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
    cursor_x: u32,
    cursor_y: u32,
    shelf_height: u32,
    entries: HashMap<GlyphKey, GlyphEntry>,
    dirty: bool,
    resized: bool,
    font_family: Option<String>,
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    swash_state: SwashFontState,
}

impl Default for GlyphAtlas {
    fn default() -> Self {
        Self::new(None)
    }
}

impl GlyphAtlas {
    /// Creates a new glyph atlas, loading a matching system monospace font when `swash` is
    /// compiled in.
    #[must_use]
    pub(crate) fn new(font_family: Option<&str>) -> Self {
        let size = INITIAL_ATLAS_SIZE;
        let pixels = vec![0u8; usize::try_from(size * size * 4).unwrap_or(0)];
        Self {
            width: size,
            height: size,
            pixels,
            cursor_x: GLYPH_PADDING,
            cursor_y: GLYPH_PADDING,
            shelf_height: 0,
            entries: HashMap::new(),
            dirty: true,
            resized: true,
            font_family: font_family.map(str::to_owned),
            #[cfg(all(
                all(target_pointer_width = "64", not(target_os = "ios")),
                feature = "ghostty"
            ))]
            swash_state: SwashFontState::load(font_family),
        }
    }

    /// Updates the preferred font family; clears cached glyphs when the family changes.
    pub(crate) fn set_font_family(&mut self, font_family: Option<&str>) {
        let changed = self.font_family.as_deref() != font_family;
        if !changed {
            return;
        }
        self.font_family = font_family.map(str::to_owned);
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            self.swash_state = SwashFontState::load(font_family);
        }
        self.clear();
    }

    /// Computes physical pixel cell metrics for `font_size_px` and `line_height`.
    #[must_use]
    #[cfg_attr(
        not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )),
        expect(clippy::unused_self, reason = "the font is loaded only with ghostty")
    )]
    pub(crate) fn cell_metrics(&self, font_size_px: f32, line_height: f32) -> CellMetrics {
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            if let Some(metrics) = self.swash_state.cell_metrics(font_size_px, line_height) {
                return metrics;
            }
        }
        CellMetrics::fallback(font_size_px, line_height)
    }

    /// Looks up or rasterizes and packs `key`, returning its atlas placement.
    pub(crate) fn get_or_insert(&mut self, key: GlyphKey, font_size_px: f32) -> Option<GlyphEntry> {
        if let Some(&entry) = self.entries.get(&key) {
            return Some(entry);
        }

        let raster = self.rasterize(key, font_size_px)?;
        if raster.width == 0 || raster.height == 0 {
            let empty = GlyphEntry {
                uv: [0.0; 4],
                bearing_x: raster.bearing_x,
                bearing_y: raster.bearing_y,
                width: 0,
                height: 0,
                is_color: raster.is_color,
            };
            self.entries.insert(key, empty);
            return Some(empty);
        }

        let (x, y) = self.allocate_slot(raster.width, raster.height)?;
        self.blit(x, y, raster.width, raster.height, &raster.rgba);

        let inv_w = 1.0 / (self.width as f32);
        let inv_h = 1.0 / (self.height as f32);
        let entry = GlyphEntry {
            uv: [
                (x as f32) * inv_w,
                (y as f32) * inv_h,
                ((x + raster.width) as f32) * inv_w,
                ((y + raster.height) as f32) * inv_h,
            ],
            bearing_x: raster.bearing_x,
            bearing_y: raster.bearing_y,
            width: raster.width,
            height: raster.height,
            is_color: raster.is_color,
        };
        self.entries.insert(key, entry);
        self.dirty = true;
        Some(entry)
    }

    /// Atlas width in texels.
    #[must_use]
    pub(crate) fn width(&self) -> u32 {
        self.width
    }

    /// Atlas height in texels.
    #[must_use]
    pub(crate) fn height(&self) -> u32 {
        self.height
    }

    /// Raw RGBA8 pixel buffer (`width * height * 4` bytes).
    #[must_use]
    pub(crate) fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    /// Returns `true` when the atlas dimensions changed since the last GPU sync.
    #[must_use]
    pub(crate) fn take_resized(&mut self) -> bool {
        std::mem::take(&mut self.resized)
    }

    /// Returns `true` when pixel data changed since the last GPU upload.
    #[must_use]
    pub(crate) fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }

    /// Number of glyphs currently cached in the atlas.
    #[cfg(test)]
    pub(crate) fn cached_count(&self) -> usize {
        self.entries.len()
    }

    /// Whether a real `swash` system font is loaded.
    #[cfg(all(
        test,
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    pub(crate) fn has_swash_font(&self) -> bool {
        self.swash_state.has_font()
    }

    fn clear(&mut self) {
        self.pixels.fill(0);
        self.cursor_x = GLYPH_PADDING;
        self.cursor_y = GLYPH_PADDING;
        self.shelf_height = 0;
        self.entries.clear();
        self.dirty = true;
    }

    fn allocate_slot(&mut self, w: u32, h: u32) -> Option<(u32, u32)> {
        if w + GLYPH_PADDING * 2 > MAX_ATLAS_SIZE || h + GLYPH_PADDING * 2 > MAX_ATLAS_SIZE {
            return None;
        }

        if let Some(pos) = self.try_place_shelf(w, h) {
            return Some(pos);
        }

        if self.width < MAX_ATLAS_SIZE {
            self.grow_double();
            if let Some(pos) = self.try_place_shelf(w, h) {
                return Some(pos);
            }
        }

        // Atlas is full at max capacity: clear and repack fresh glyphs.
        self.clear();
        self.try_place_shelf(w, h)
    }

    fn try_place_shelf(&mut self, w: u32, h: u32) -> Option<(u32, u32)> {
        if self.cursor_x + w + GLYPH_PADDING > self.width {
            self.cursor_x = GLYPH_PADDING;
            self.cursor_y = self
                .cursor_y
                .saturating_add(self.shelf_height)
                .saturating_add(GLYPH_PADDING);
            self.shelf_height = 0;
        }
        if self.cursor_y + h + GLYPH_PADDING > self.height {
            return None;
        }
        let x = self.cursor_x;
        let y = self.cursor_y;
        self.cursor_x = self
            .cursor_x
            .saturating_add(w)
            .saturating_add(GLYPH_PADDING);
        self.shelf_height = self.shelf_height.max(h);
        Some((x, y))
    }

    fn grow_double(&mut self) {
        let new_size = (self.width * 2).min(MAX_ATLAS_SIZE);
        let mut new_pixels = vec![0u8; usize::try_from(new_size * new_size * 4).unwrap_or(0)];
        let old_stride = usize::try_from(self.width * 4).unwrap_or(0);
        let new_stride = usize::try_from(new_size * 4).unwrap_or(0);

        for row in 0..usize::try_from(self.height).unwrap_or(0) {
            let src_start = row * old_stride;
            let dst_start = row * new_stride;
            if src_start + old_stride <= self.pixels.len()
                && dst_start + old_stride <= new_pixels.len()
            {
                new_pixels[dst_start..dst_start + old_stride]
                    .copy_from_slice(&self.pixels[src_start..src_start + old_stride]);
            }
        }

        // Rescale existing UV coordinates to the new atlas dimensions.
        let scale = (self.width as f32) / (new_size as f32);
        for entry in self.entries.values_mut() {
            entry.uv[0] *= scale;
            entry.uv[1] *= scale;
            entry.uv[2] *= scale;
            entry.uv[3] *= scale;
        }

        self.width = new_size;
        self.height = new_size;
        self.pixels = new_pixels;
        self.resized = true;
        self.dirty = true;
    }

    fn blit(&mut self, dst_x: u32, dst_y: u32, w: u32, h: u32, src: &[u8]) {
        let atlas_w = usize::try_from(self.width).unwrap_or(0);
        let gw = usize::try_from(w).unwrap_or(0);
        let gh = usize::try_from(h).unwrap_or(0);
        let dx = usize::try_from(dst_x).unwrap_or(0);
        let dy = usize::try_from(dst_y).unwrap_or(0);

        for row in 0..gh {
            let src_off = row * gw * 4;
            let dst_off = ((dy + row) * atlas_w + dx) * 4;
            let row_bytes = gw * 4;
            if src_off + row_bytes <= src.len() && dst_off + row_bytes <= self.pixels.len() {
                self.pixels[dst_off..dst_off + row_bytes]
                    .copy_from_slice(&src[src_off..src_off + row_bytes]);
            }
        }
    }

    #[cfg_attr(
        not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )),
        expect(clippy::unused_self, reason = "the font is loaded only with ghostty")
    )]
    #[expect(
        clippy::unnecessary_wraps,
        reason = "both builds share the optional glyph signature"
    )]
    fn rasterize(&mut self, key: GlyphKey, font_size_px: f32) -> Option<RasterizedGlyph> {
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            if let Some(glyph) = self.swash_state.rasterize(key, font_size_px) {
                return Some(glyph);
            }
        }
        Some(rasterize_fallback_glyph(key, font_size_px))
    }
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
mod fallback;

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
struct SwashFontState {
    font_data: Option<Vec<u8>>,
    scale_cx: swash::scale::ScaleContext,
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
impl SwashFontState {
    fn load(preferred_family: Option<&str>) -> Self {
        let font_data = discover_system_mono_font(preferred_family);
        Self {
            font_data,
            scale_cx: swash::scale::ScaleContext::new(),
        }
    }

    #[cfg(test)]
    fn has_font(&self) -> bool {
        self.font_data.is_some()
    }

    fn font_ref(&self) -> Option<swash::FontRef<'_>> {
        let bytes = self.font_data.as_deref()?;
        swash::FontRef::from_index(bytes, 0)
    }

    fn cell_metrics(&self, font_size_px: f32, line_height: f32) -> Option<CellMetrics> {
        let font = self.font_ref()?;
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

    fn rasterize(&mut self, key: GlyphKey, font_size_px: f32) -> Option<RasterizedGlyph> {
        let bytes = self.font_data.as_deref()?;
        let mut font = swash::FontRef::from_index(bytes, 0)?;
        let mut glyph_id = font.charmap().map(key.ch);
        let borrowed;
        if glyph_id == 0 && key.ch != ' ' {
            borrowed = fallback::face_for(key.ch)?;
            font = borrowed.font()?;
            glyph_id = font.charmap().map(key.ch);
        }
        let size = font_size_px.clamp(6.0, 256.0);
        let mut scaler = self.scale_cx.builder(font).size(size).hint(true).build();
        let mut render = swash::scale::Render::new(&[
            swash::scale::Source::ColorOutline(0),
            swash::scale::Source::ColorBitmap(swash::scale::StrikeWith::BestFit),
            swash::scale::Source::Outline,
        ]);
        render.format(swash::zeno::Format::Alpha);
        if key.bold {
            render.embolden(0.5);
        }
        if key.italic {
            render.transform(Some(swash::zeno::Transform::skew(
                swash::zeno::Angle::from_degrees(-10.0),
                swash::zeno::Angle::from_degrees(0.0),
            )));
        }

        let image = render.render(&mut scaler, glyph_id)?;
        let width = image.placement.width;
        let height = image.placement.height;
        let bearing_x = image.placement.left as f32;
        let bearing_y = image.placement.top as f32;
        let pixel_count = usize::try_from(width * height).unwrap_or(0);

        match image.content {
            swash::scale::image::Content::Mask => {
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
            swash::scale::image::Content::Color => {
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
            swash::scale::image::Content::SubpixelMask => {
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
}

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
fn discover_system_mono_font(preferred_family: Option<&str>) -> Option<Vec<u8>> {
    // 1. Try common OS monospace font files directly (fast, zero subprocess overhead).
    const CANDIDATES: &[&str] = &[
        // Linux
        "/usr/share/fonts/TTF/JetBrainsMono-Regular.ttf",
        "/usr/share/fonts/TTF/MesloLGLNerdFontMono-Regular.ttf",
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
        "C:\\Windows\\Fonts\\CascadiaMono.ttf",
        "C:\\Windows\\Fonts\\consola.ttf",
        "C:\\Windows\\Fonts\\lucon.ttf",
    ];

    if let Some(family) = preferred_family {
        let lower = family.to_ascii_lowercase();
        for path in CANDIDATES {
            let file_lower = path.to_ascii_lowercase();
            if file_lower.contains(&lower)
                && let Ok(bytes) = std::fs::read(path)
                && swash::FontRef::from_index(&bytes, 0).is_some()
            {
                return Some(bytes);
            }
        }
    }

    for path in CANDIDATES {
        if let Ok(bytes) = std::fs::read(path)
            && swash::FontRef::from_index(&bytes, 0).is_some()
        {
            return Some(bytes);
        }
    }

    None
}

/// Crisp 5x7 procedural bitmap rasterizer scaled cleanly to `font_size_px`, used when `swash` is
/// unavailable (non-ghostty builds, iOS, `wasm32`) or when a glyph is missing from the font.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "glyph dimensions are bounded positive integers"
)]
fn rasterize_fallback_glyph(key: GlyphKey, font_size_px: f32) -> RasterizedGlyph {
    if key.ch.is_whitespace() {
        return RasterizedGlyph {
            width: 0,
            height: 0,
            bearing_x: 0.0,
            bearing_y: 0.0,
            is_color: false,
            rgba: Vec::new(),
        };
    }

    let size = font_size_px.clamp(6.0, 256.0);
    let scale = (size / 11.0).round().max(1.0) as u32;
    let width = 5 * scale + u32::from(key.bold);
    let height = 7 * scale;
    let bitmap = fallback_bitmap_5x7(key.ch);
    let mut rgba = vec![0u8; usize::try_from(width * height * 4).unwrap_or(0)];

    for (gy, &row_bits) in bitmap.iter().enumerate() {
        for gx in 0..5usize {
            let lit = ((row_bits >> (4 - gx)) & 1) != 0;
            if !lit {
                continue;
            }
            let base_x = gx * usize::try_from(scale).unwrap_or(1);
            let base_y = gy * usize::try_from(scale).unwrap_or(1);
            let stroke_w = usize::try_from(scale + u32::from(key.bold)).unwrap_or(1);
            let stroke_h = usize::try_from(scale).unwrap_or(1);
            let w_usize = usize::try_from(width).unwrap_or(0);
            for dy in 0..stroke_h {
                for dx in 0..stroke_w {
                    let px = (base_x + dx).min(w_usize.saturating_sub(1));
                    let py = base_y + dy;
                    let off = (py * w_usize + px) * 4;
                    if off + 4 <= rgba.len() {
                        rgba[off..off + 4].copy_from_slice(&[0xff, 0xff, 0xff, 0xff]);
                    }
                }
            }
        }
    }

    RasterizedGlyph {
        width,
        height,
        bearing_x: 1.0,
        bearing_y: height as f32,
        is_color: false,
        rgba,
    }
}

/// Minimal 5x7 bitmap table covering printable ASCII and a replacement box for non-ASCII fallback.
#[must_use]
fn fallback_bitmap_5x7(ch: char) -> [u8; 7] {
    match ch {
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '"' => [0x0a, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00],
        '#' => [0x0a, 0x1f, 0x0a, 0x0a, 0x1f, 0x0a, 0x00],
        '$' => [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
        '%' => [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
        '&' => [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '*' => [0x00, 0x04, 0x15, 0x0e, 0x15, 0x04, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
        '-' => [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x06, 0x06],
        '/' => [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
        '0' => [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
        '1' => [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
        '2' => [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
        '3' => [0x0e, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0e],
        '4' => [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
        '5' => [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
        '6' => [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
        '7' => [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
        '9' => [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
        ':' => [0x00, 0x06, 0x06, 0x00, 0x06, 0x06, 0x00],
        ';' => [0x00, 0x06, 0x06, 0x00, 0x06, 0x04, 0x08],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '=' => [0x00, 0x00, 0x1f, 0x00, 0x1f, 0x00, 0x00],
        '>' => [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
        '?' => [0x0e, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '@' => [0x0e, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0e],
        'A' | 'a' => [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
        'B' | 'b' => [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
        'C' | 'c' => [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
        'D' | 'd' => [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
        'E' | 'e' => [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
        'F' | 'f' => [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
        'G' | 'g' => [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
        'H' | 'h' => [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
        'I' | 'i' => [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
        'J' | 'j' => [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
        'K' | 'k' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' | 'l' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
        'M' | 'm' => [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' | 'n' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' | 'o' => [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
        'P' | 'p' => [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
        'Q' | 'q' => [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
        'R' | 'r' => [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
        'S' | 's' => [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
        'T' | 't' => [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' | 'u' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
        'V' | 'v' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
        'W' | 'w' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
        'X' | 'x' => [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
        'Y' | 'y' => [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
        'Z' | 'z' => [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
        '[' => [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
        '\\' => [0x10, 0x10, 0x08, 0x04, 0x02, 0x01, 0x01],
        ']' => [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
        '^' => [0x04, 0x0a, 0x11, 0x00, 0x00, 0x00, 0x00],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
        '`' => [0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00],
        '{' => [0x02, 0x04, 0x04, 0x08, 0x04, 0x04, 0x02],
        '|' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        '}' => [0x08, 0x04, 0x04, 0x02, 0x04, 0x04, 0x08],
        '~' => [0x00, 0x08, 0x15, 0x02, 0x00, 0x00, 0x00],
        _ => [0x1f, 0x11, 0x15, 0x15, 0x15, 0x11, 0x1f],
    }
}

#[cfg(test)]
mod tests;
