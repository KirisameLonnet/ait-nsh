//! Dynamic RGBA8 glyph texture atlas backed by `swash` on native `ghostty` builds and a
//! built-in crisp bitmap rasterizer fallback on all platforms.

#![expect(
    clippy::cast_precision_loss,
    reason = "cell, atlas and viewport sizes are far below what f32 holds exactly"
)]

use std::collections::HashMap;

use nsh_gpu::GpuWaker;

/// Initial square atlas dimension in texels.
pub(crate) const INITIAL_ATLAS_SIZE: u32 = 512;
/// Upper bound for dynamic atlas growth in texels.
const MAX_ATLAS_SIZE: u32 = 2048;
/// 1px padding between packed glyphs prevents bilinear bleed.
const GLYPH_PADDING: u32 = 1;
/// Upper bound on cached OpenType ligature shaping results.
#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
const MAX_LIGATURE_CACHE: usize = 1024;

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
mod fallback;
#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
mod shaping;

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
    pub(crate) fn new(ch: char, size_px: f32, bold: bool, italic: bool) -> Self {
        Self {
            ch,
            size_tenths: quantize_size(size_px),
            bold,
            italic,
        }
    }
}

#[must_use]
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped into [60.0, 2560.0] before casting to u16"
)]
fn quantize_size(size_px: f32) -> u16 {
    (size_px.clamp(6.0, 256.0) * 10.0).round() as u16
}

/// Lookup key for a cached multi-codepoint grapheme cluster (ZWJ emoji, flags, skin tones,
/// combining diacritics).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct ClusterKey {
    text: Box<str>,
    size_tenths: u16,
    bold: bool,
    italic: bool,
}

/// Lookup key for a specific OpenType-shaped glyph ID from the primary monospace font.
#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct ShapedGlyphKey {
    glyph_id: u16,
    size_tenths: u16,
    bold: bool,
    italic: bool,
}

/// One positioned glyph emitted by OpenType ligature shaping for a contiguous text run.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct ShapedCellGlyph {
    /// Atlas entry for this shaped glyph.
    pub(crate) entry: GlyphEntry,
    /// Horizontal offset from the start of the shaped run in physical pixels.
    pub(crate) x_offset: f32,
    /// Vertical offset from the baseline (positive upward) in physical pixels.
    pub(crate) y_offset: f32,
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
pub(super) struct RasterizedGlyph {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) bearing_x: f32,
    pub(super) bearing_y: f32,
    pub(super) is_color: bool,
    pub(super) rgba: Vec<u8>,
}

/// Outcome of attempting to rasterize a glyph or cluster without blocking the render thread.
#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
pub(super) enum RasterOutcome {
    /// Rasterization succeeded and is ready to pack and cache in the atlas.
    Ready(RasterizedGlyph),
    /// A fallback font is loading asynchronously; skip drawing for now and do not cache.
    Pending,
    /// No font provides this glyph; caller should pack and cache the fallback replacement box.
    Missing,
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
    cluster_entries: HashMap<ClusterKey, GlyphEntry>,
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    shaped_entries: HashMap<ShapedGlyphKey, GlyphEntry>,
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    ligature_cache: HashMap<(Box<str>, u16), Option<Vec<shaping::ShapedGlyphPos>>>,
    dirty: bool,
    resized: bool,
    font_family: Option<String>,
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    waker: Option<GpuWaker>,
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    swash_state: shaping::SwashFontState,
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
            cluster_entries: HashMap::new(),
            #[cfg(all(
                all(target_pointer_width = "64", not(target_os = "ios")),
                feature = "ghostty"
            ))]
            shaped_entries: HashMap::new(),
            #[cfg(all(
                all(target_pointer_width = "64", not(target_os = "ios")),
                feature = "ghostty"
            ))]
            ligature_cache: HashMap::new(),
            dirty: true,
            resized: true,
            font_family: font_family.map(str::to_owned),
            #[cfg(all(
                all(target_pointer_width = "64", not(target_os = "ios")),
                feature = "ghostty"
            ))]
            waker: None,
            #[cfg(all(
                all(target_pointer_width = "64", not(target_os = "ios")),
                feature = "ghostty"
            ))]
            swash_state: shaping::SwashFontState::load(font_family),
        }
    }

    /// Registers the GPU waker used to trigger a redraw when an asynchronous fallback font finishes
    /// loading in the background.
    #[cfg_attr(
        not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )),
        expect(
            clippy::unused_self,
            reason = "async fallback font loading runs only on native ghostty builds"
        )
    )]
    pub(crate) fn set_waker(&mut self, waker: GpuWaker) {
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            self.waker = Some(waker);
        }
        #[cfg(not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )))]
        {
            let _ = waker;
        }
    }

    /// Whether the active primary monospace font advertises OpenType `calt` or `liga` features.
    #[must_use]
    #[cfg_attr(
        not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )),
        expect(clippy::unused_self, reason = "ligatures require native swash shaping")
    )]
    pub(crate) fn has_ligatures(&self) -> bool {
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            self.swash_state.has_ligatures()
        }
        #[cfg(not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )))]
        {
            false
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
            self.swash_state = shaping::SwashFontState::load(font_family);
            self.ligature_cache.clear();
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
    ///
    /// Returns `None` while an asynchronous fallback font is still loading in the background so
    /// the caller renders nothing rather than caching a wrong replacement glyph.
    pub(crate) fn get_or_insert(&mut self, key: GlyphKey, font_size_px: f32) -> Option<GlyphEntry> {
        if let Some(&entry) = self.entries.get(&key) {
            return Some(entry);
        }

        let raster = self.rasterize_char(key, font_size_px)?;
        let entry = self.pack_raster(raster)?;
        self.entries.insert(key, entry);
        Some(entry)
    }

    /// Looks up or shapes, rasterizes, and packs a multi-codepoint grapheme cluster (ZWJ emoji,
    /// regional indicator flags, skin tone modifiers, VS16 sequences, or combining diacritics).
    ///
    /// Returns `None` while an asynchronous fallback font is still loading in the background.
    pub(crate) fn get_or_insert_cluster(
        &mut self,
        cluster: &str,
        font_size_px: f32,
        bold: bool,
        italic: bool,
    ) -> Option<GlyphEntry> {
        let key = ClusterKey {
            text: cluster.into(),
            size_tenths: quantize_size(font_size_px),
            bold,
            italic,
        };
        if let Some(&entry) = self.cluster_entries.get(&key) {
            return Some(entry);
        }

        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        let raster = match self.swash_state.rasterize_cluster(
            cluster,
            font_size_px,
            bold,
            italic,
            self.waker.as_ref(),
        ) {
            RasterOutcome::Ready(glyph) => glyph,
            RasterOutcome::Pending => return None,
            RasterOutcome::Missing => {
                let first = cluster.chars().next().unwrap_or(' ');
                rasterize_fallback_glyph(
                    GlyphKey::new(first, font_size_px, bold, italic),
                    font_size_px,
                )
            }
        };

        #[cfg(not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )))]
        let raster = {
            let first = cluster.chars().next().unwrap_or(' ');
            rasterize_fallback_glyph(
                GlyphKey::new(first, font_size_px, bold, italic),
                font_size_px,
            )
        };

        let entry = self.pack_raster(raster)?;
        self.cluster_entries.insert(key, entry);
        Some(entry)
    }

    /// Shapes a contiguous same-style ASCII run using the primary monospace font's `calt`/`liga`
    /// OpenType features. Returns `Some(glyphs)` only when shaping actually formed a ligature.
    #[cfg_attr(
        not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )),
        expect(clippy::unused_self, reason = "ligature shaping requires native swash")
    )]
    pub(crate) fn shape_ligature_run(
        &mut self,
        run: &str,
        font_size_px: f32,
        bold: bool,
        italic: bool,
        cell_width: f32,
    ) -> Option<Vec<ShapedCellGlyph>> {
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            if !self.swash_state.has_ligatures() || run.len() < 2 {
                return None;
            }
            let size_tenths = quantize_size(font_size_px);
            let cache_key = (Box::<str>::from(run), size_tenths);
            let shaped = if let Some(cached) = self.ligature_cache.get(&cache_key) {
                cached.clone()
            } else {
                let computed = self.swash_state.shape_ligature_run(run, font_size_px);
                if self.ligature_cache.len() >= MAX_LIGATURE_CACHE {
                    self.ligature_cache.clear();
                }
                self.ligature_cache.insert(cache_key, computed.clone());
                computed
            }?;

            let mut out = Vec::with_capacity(shaped.len());
            for pos in shaped {
                if let Some(entry) =
                    self.get_or_insert_shaped_glyph(pos.glyph_id, font_size_px, bold, italic)
                    && entry.width > 0
                    && entry.height > 0
                {
                    // Anchor each cluster to its exact terminal grid column so long lines never
                    // drift horizontally from the cell grid.
                    let x_offset = (pos.cluster_col as f32) * cell_width + pos.x;
                    out.push(ShapedCellGlyph {
                        entry,
                        x_offset,
                        y_offset: pos.y,
                    });
                }
            }
            Some(out)
        }
        #[cfg(not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )))]
        {
            let _ = (run, font_size_px, bold, italic, cell_width);
            None
        }
    }

    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    fn get_or_insert_shaped_glyph(
        &mut self,
        glyph_id: u16,
        font_size_px: f32,
        bold: bool,
        italic: bool,
    ) -> Option<GlyphEntry> {
        let key = ShapedGlyphKey {
            glyph_id,
            size_tenths: quantize_size(font_size_px),
            bold,
            italic,
        };
        if let Some(&entry) = self.shaped_entries.get(&key) {
            return Some(entry);
        }
        let raster =
            self.swash_state
                .rasterize_primary_glyph_id(glyph_id, font_size_px, bold, italic)?;
        let entry = self.pack_raster(raster)?;
        self.shaped_entries.insert(key, entry);
        Some(entry)
    }

    fn pack_raster(&mut self, raster: RasterizedGlyph) -> Option<GlyphEntry> {
        if raster.width == 0 || raster.height == 0 {
            return Some(GlyphEntry {
                uv: [0.0; 4],
                bearing_x: raster.bearing_x,
                bearing_y: raster.bearing_y,
                width: 0,
                height: 0,
                is_color: raster.is_color,
            });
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
        self.cluster_entries.clear();
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        self.shaped_entries.clear();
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
        for entry in self.cluster_entries.values_mut() {
            entry.uv[0] *= scale;
            entry.uv[1] *= scale;
            entry.uv[2] *= scale;
            entry.uv[3] *= scale;
        }
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        for entry in self.shaped_entries.values_mut() {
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
    #[cfg_attr(
        not(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        )),
        expect(
            clippy::unnecessary_wraps,
            reason = "both builds share the optional glyph signature"
        )
    )]
    fn rasterize_char(&mut self, key: GlyphKey, font_size_px: f32) -> Option<RasterizedGlyph> {
        #[cfg(all(
            all(target_pointer_width = "64", not(target_os = "ios")),
            feature = "ghostty"
        ))]
        {
            match self
                .swash_state
                .rasterize_char(key, font_size_px, self.waker.as_ref())
            {
                RasterOutcome::Ready(glyph) => return Some(glyph),
                RasterOutcome::Pending => return None,
                RasterOutcome::Missing => {}
            }
        }
        Some(rasterize_fallback_glyph(key, font_size_px))
    }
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
