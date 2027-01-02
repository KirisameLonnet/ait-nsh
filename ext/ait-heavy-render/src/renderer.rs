//! `nsh_gpu::wgpu` instanced terminal grid renderer backed by [`GlyphAtlas`].

#![expect(
    clippy::cast_precision_loss,
    reason = "cell, atlas and viewport sizes are far below what f32 holds exactly"
)]

use nsh_core::JsonValue;
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer, GpuWaker, wgpu};

use crate::{
    color::{ResolvedTerminalPalette, rgba8_to_premul_f32, rgba8_to_wgpu_color},
    emulator::{CellFlags, CursorShape, GridCell, GridSnapshot},
    glyph_atlas::{CellMetrics, GlyphAtlas, GlyphEntry, GlyphKey},
    session::lookup_bridge,
};

/// WGSL shader drawing solid rectangles (cell backgrounds, selection, search highlights, cursor,
/// decorations) and glyph atlas quads in a single instanced render pass.
pub(crate) const TERMINAL_WGSL: &str = r"
struct Uniforms {
    viewport: vec2<f32>,
    _pad: vec2<f32>,
};

@group(0) @binding(0)
var<uniform> u: Uniforms;
@group(0) @binding(1)
var atlas_tex: texture_2d<f32>;
@group(0) @binding(2)
var atlas_sampler: sampler;

struct InstanceInput {
    @location(0) rect: vec4<f32>,
    @location(1) uv: vec4<f32>,
    @location(2) color: vec4<f32>,
    @location(3) params: vec4<f32>,
};

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) color: vec4<f32>,
    @location(2) mode: f32,
    @location(3) opacity: f32,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, inst: InstanceInput) -> VertexOutput {
    var corners = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 1.0),
    );
    let corner = corners[vid];
    let px = inst.rect.xy + corner * inst.rect.zw;
    let ndc_x = (px.x / max(u.viewport.x, 1.0)) * 2.0 - 1.0;
    let ndc_y = 1.0 - (px.y / max(u.viewport.y, 1.0)) * 2.0;

    var out: VertexOutput;
    out.position = vec4<f32>(ndc_x, ndc_y, 0.0, 1.0);
    out.uv = mix(inst.uv.xy, inst.uv.zw, corner);
    out.color = inst.color;
    out.mode = inst.params.x;
    out.opacity = inst.params.y;
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    if (in.mode < 0.5) {
        return in.color * in.opacity;
    }
    let sample = textureSample(atlas_tex, atlas_sampler, in.uv);
    if (in.mode < 1.5) {
        return in.color * (sample.a * in.opacity);
    }
    return sample * in.opacity;
}
";

/// Byte size of one serialized [`QuadInstance`] (16 x `f32` = 64 bytes).
const QUAD_INSTANCE_STRIDE: u64 = 64;
/// Minimum instance buffer capacity in quads.
const INITIAL_INSTANCE_CAPACITY: usize = 512;

/// Rendering mode stored in `QuadInstance::params[0]`.
const MODE_SOLID_RECT: f32 = 0.0;
const MODE_ALPHA_GLYPH: f32 = 1.0;
const MODE_COLOR_GLYPH: f32 = 2.0;

/// Soft amber tint for passive search matches.
const SEARCH_MATCH_BG: [u8; 4] = [0xd2, 0x99, 0x22, 0x70];
/// Bright highlight for the currently focused search match.
const SEARCH_ACTIVE_BG: [u8; 4] = [0xf0, 0xb4, 0x29, 0xd8];

/// One instanced quad emitted into the GPU vertex buffer.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct QuadInstance {
    /// Physical pixel rectangle `[x, y, w, h]`.
    pub(crate) rect: [f32; 4],
    /// Atlas UV coordinates `[u0, v0, u1, v1]`.
    pub(crate) uv: [f32; 4],
    /// Premultiplied sRGB color `[r, g, b, a]`.
    pub(crate) color: [f32; 4],
    /// `[mode, opacity, 0.0, 0.0]`.
    pub(crate) params: [f32; 4],
}

impl QuadInstance {
    #[must_use]
    fn solid(x: f32, y: f32, w: f32, h: f32, rgba: [u8; 4], opacity: f32) -> Self {
        Self {
            rect: [x, y, w, h],
            uv: [0.0, 0.0, 0.0, 0.0],
            color: rgba8_to_premul_f32(rgba),
            params: [MODE_SOLID_RECT, opacity, 0.0, 0.0],
        }
    }

    #[must_use]
    #[expect(clippy::too_many_arguments, reason = "the fields of one quad")]
    fn glyph(
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        uv: [f32; 4],
        rgba: [u8; 4],
        is_color: bool,
        opacity: f32,
    ) -> Self {
        let mode = if is_color {
            MODE_COLOR_GLYPH
        } else {
            MODE_ALPHA_GLYPH
        };
        Self {
            rect: [x, y, w, h],
            uv,
            color: rgba8_to_premul_f32(rgba),
            params: [mode, opacity, 0.0, 0.0],
        }
    }

    fn write_le_bytes(&self, out: &mut Vec<u8>) {
        for v in self
            .rect
            .iter()
            .chain(&self.uv)
            .chain(&self.color)
            .chain(&self.params)
        {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
}

/// Pure-CPU batch builder converting a [`GridSnapshot`] into back-to-front [`QuadInstance`]s.
///
/// Order: cell backgrounds (merged horizontally) -> search highlights -> selection highlights ->
/// cursor -> anti-aliased glyphs & underline/strikethrough bars.
#[expect(
    clippy::too_many_lines,
    reason = "one pass per layer, in drawing order"
)]
pub(crate) fn build_frame_instances(
    snapshot: &GridSnapshot,
    atlas: &mut GlyphAtlas,
    font_size_px: f32,
    line_height: f32,
    focused: bool,
) -> (CellMetrics, Vec<QuadInstance>) {
    let metrics = atlas.cell_metrics(font_size_px, line_height);
    let cw = metrics.cell_width;
    let ch = metrics.cell_height;
    let cols = usize::from(snapshot.cols);
    let rows = usize::from(snapshot.rows);

    let mut instances = Vec::with_capacity(cols * rows + 32);

    // 1. Cell background rectangles (merged horizontally across adjacent cells of equal color).
    for row in 0..rows {
        let y = (row as f32) * ch;
        let mut col = 0usize;
        while col < cols {
            let bg = snapshot.cells[row * cols + col].bg;
            if bg == snapshot.background {
                col += 1;
                continue;
            }
            let start = col;
            col += 1;
            while col < cols && snapshot.cells[row * cols + col].bg == bg {
                col += 1;
            }
            instances.push(QuadInstance::solid(
                (start as f32) * cw,
                y,
                ((col - start) as f32) * cw,
                ch,
                bg,
                1.0,
            ));
        }
    }

    // 2. Search match highlights.
    for (idx, range) in snapshot.search_matches.iter().enumerate() {
        let color = if snapshot.active_match == Some(idx) {
            SEARCH_ACTIVE_BG
        } else {
            SEARCH_MATCH_BG
        };
        push_range_rects(
            &mut instances,
            *range,
            snapshot.viewport_top,
            rows,
            cols,
            cw,
            ch,
            color,
        );
    }

    // 3. Selection highlight rectangles.
    if let Some(selection) = snapshot.selection {
        push_range_rects(
            &mut instances,
            selection,
            snapshot.viewport_top,
            rows,
            cols,
            cw,
            ch,
            snapshot.selection_bg,
        );
    }

    // 4. Cursor rectangle (2 cells wide when sitting on a wide glyph).
    let cursor_is_solid_block =
        snapshot.cursor.visible && focused && matches!(snapshot.cursor.shape, CursorShape::Block);
    if snapshot.cursor.visible
        && usize::from(snapshot.cursor.col) < cols
        && usize::from(snapshot.cursor.row) < rows
    {
        let c_idx = usize::from(snapshot.cursor.row) * cols + usize::from(snapshot.cursor.col);
        let cursor_w = if snapshot
            .cells
            .get(c_idx)
            .is_some_and(|cell| cell.flags.contains(CellFlags::WIDE))
        {
            cw * 2.0
        } else {
            cw
        };
        let cx = f32::from(snapshot.cursor.col) * cw;
        let cy = f32::from(snapshot.cursor.row) * ch;
        let effective_shape = if focused {
            snapshot.cursor.shape
        } else {
            CursorShape::HollowBlock
        };
        push_cursor_quads(
            &mut instances,
            cx,
            cy,
            cursor_w,
            ch,
            effective_shape,
            snapshot.cursor_color,
        );
    }

    // 5. Anti-aliased glyphs (including grapheme clusters & OpenType ligatures) and decorations.
    let stroke = (font_size_px / 14.0).round().max(1.0);
    let ligatures_enabled = atlas.has_ligatures();
    let mut run_buf = String::new();
    for row in 0..rows {
        let abs_row = snapshot.viewport_top + row;
        let row_y = (row as f32) * ch;
        let mut col = 0usize;
        // A run without a ligature is drawn cell by cell: not looked at again from each of them.
        let mut plain_until = 0usize;
        while col < cols {
            let cell_index = row * cols + col;
            let cell = &snapshot.cells[cell_index];
            if cell.flags.contains(CellFlags::WIDE_TAIL) || cell.flags.contains(CellFlags::HIDDEN) {
                col += 1;
                continue;
            }
            let col_u16 = u16::try_from(col).unwrap_or(u16::MAX);
            let is_cursor_cell = cursor_is_solid_block
                && snapshot.cursor.col == col_u16
                && usize::from(snapshot.cursor.row) == row;
            let is_selected = snapshot
                .selection
                .is_some_and(|sel| sel.contains(abs_row, col_u16));

            let fg = resolve_cell_fg(snapshot, cell, is_cursor_cell, is_selected);
            let opacity = if cell.flags.contains(CellFlags::DIM) {
                0.6
            } else {
                1.0
            };

            // Try shaping a contiguous same-style ASCII run for programming ligatures.
            if ligatures_enabled
                && col >= plain_until
                && !is_cursor_cell
                && is_ligature_run_cell(cell)
            {
                let run_end = find_ligature_run_end(
                    snapshot,
                    row,
                    abs_row,
                    col,
                    cols,
                    fg,
                    is_selected,
                    cursor_is_solid_block,
                );
                if run_end - col >= 2 {
                    run_buf.clear();
                    for c in col..run_end {
                        run_buf.push(snapshot.cells[row * cols + c].ch);
                    }
                    if has_ligature_candidate(&run_buf)
                        && let Some(shaped) = atlas.shape_ligature_run(
                            &run_buf,
                            font_size_px,
                            cell.flags.contains(CellFlags::BOLD),
                            cell.flags.contains(CellFlags::ITALIC),
                            cw,
                        )
                    {
                        let run_x = (col as f32) * cw;
                        for glyph in shaped {
                            let gx = (run_x + glyph.x_offset + glyph.entry.bearing_x).round();
                            let gy =
                                (row_y + metrics.baseline - glyph.y_offset - glyph.entry.bearing_y)
                                    .round();
                            instances.push(QuadInstance::glyph(
                                gx,
                                gy,
                                glyph.entry.width as f32,
                                glyph.entry.height as f32,
                                glyph.entry.uv,
                                fg,
                                glyph.entry.is_color,
                                opacity,
                            ));
                        }
                        for c in col..run_end {
                            let c_cell = &snapshot.cells[row * cols + c];
                            push_cell_decorations(
                                &mut instances,
                                (c as f32) * cw,
                                row_y,
                                cw,
                                ch,
                                metrics.baseline,
                                stroke,
                                c_cell.flags,
                                fg,
                                opacity,
                            );
                        }
                        col = run_end;
                        continue;
                    }
                }
                plain_until = run_end;
            }

            let cell_x = (col as f32) * cw;
            let span_w = if cell.flags.contains(CellFlags::WIDE) {
                cw * 2.0
            } else {
                cw
            };

            let entry = if cell.flags.contains(CellFlags::HAS_GRAPHEME)
                && let Some(cluster) = snapshot.grapheme_at(cell_index)
            {
                atlas.get_or_insert_cluster(
                    cluster,
                    font_size_px,
                    cell.flags.contains(CellFlags::BOLD),
                    cell.flags.contains(CellFlags::ITALIC),
                )
            } else if cell.ch != ' ' && cell.ch != '\0' {
                let key = GlyphKey::new(
                    cell.ch,
                    font_size_px,
                    cell.flags.contains(CellFlags::BOLD),
                    cell.flags.contains(CellFlags::ITALIC),
                );
                atlas.get_or_insert(key, font_size_px)
            } else {
                None
            };

            if let Some(entry) = entry
                && entry.width > 0
                && entry.height > 0
            {
                push_glyph_quad(
                    &mut instances,
                    cell_x,
                    row_y,
                    span_w,
                    ch,
                    metrics.baseline,
                    entry,
                    fg,
                    opacity,
                );
            }

            push_cell_decorations(
                &mut instances,
                cell_x,
                row_y,
                span_w,
                ch,
                metrics.baseline,
                stroke,
                cell.flags,
                fg,
                opacity,
            );
            col += 1;
        }
    }

    (metrics, instances)
}

fn resolve_cell_fg(
    snapshot: &GridSnapshot,
    cell: &GridCell,
    is_cursor_cell: bool,
    is_selected: bool,
) -> [u8; 4] {
    if is_cursor_cell {
        snapshot.cursor_text
    } else if is_selected {
        snapshot.selection_fg.unwrap_or(cell.fg)
    } else {
        cell.fg
    }
}

fn is_ligature_run_cell(cell: &GridCell) -> bool {
    cell.ch.is_ascii_graphic()
        && !cell.flags.contains(CellFlags::WIDE)
        && !cell.flags.contains(CellFlags::WIDE_TAIL)
        && !cell.flags.contains(CellFlags::HAS_GRAPHEME)
        && !cell.flags.contains(CellFlags::HIDDEN)
}

#[allow(
    clippy::too_many_arguments,
    reason = "checks style equality across adjacent cells in one row"
)]
fn find_ligature_run_end(
    snapshot: &GridSnapshot,
    row: usize,
    abs_row: usize,
    start_col: usize,
    cols: usize,
    fg: [u8; 4],
    is_selected: bool,
    cursor_is_solid_block: bool,
) -> usize {
    let base = &snapshot.cells[row * cols + start_col];
    let bold = base.flags.contains(CellFlags::BOLD);
    let italic = base.flags.contains(CellFlags::ITALIC);
    let dim = base.flags.contains(CellFlags::DIM);

    let mut end = start_col + 1;
    while end < cols {
        let col_u16 = u16::try_from(end).unwrap_or(u16::MAX);
        if cursor_is_solid_block
            && snapshot.cursor.col == col_u16
            && usize::from(snapshot.cursor.row) == row
        {
            break;
        }
        let next = &snapshot.cells[row * cols + end];
        let next_sel = snapshot
            .selection
            .is_some_and(|sel| sel.contains(abs_row, col_u16));
        if !is_ligature_run_cell(next)
            || next_sel != is_selected
            || resolve_cell_fg(snapshot, next, false, next_sel) != fg
            || next.flags.contains(CellFlags::BOLD) != bold
            || next.flags.contains(CellFlags::ITALIC) != italic
            || next.flags.contains(CellFlags::DIM) != dim
        {
            break;
        }
        end += 1;
    }
    end
}

/// Fast pre-filter: returns `true` if `run` contains adjacent ASCII punctuation/operators or
/// classic `f`/`i`/`l` ligature pairs so plain identifiers skip shaping completely.
fn has_ligature_candidate(run: &str) -> bool {
    let bytes = run.as_bytes();
    for pair in bytes.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if a.is_ascii_punctuation() && b.is_ascii_punctuation() {
            return true;
        }
        if a == b'f' && matches!(b, b'f' | b'i' | b'l') {
            return true;
        }
    }
    false
}

#[allow(
    clippy::too_many_arguments,
    reason = "internal helper placing one glyph quad inside its cell"
)]
fn push_glyph_quad(
    instances: &mut Vec<QuadInstance>,
    cell_x: f32,
    row_y: f32,
    span_w: f32,
    ch: f32,
    baseline: f32,
    entry: GlyphEntry,
    fg: [u8; 4],
    opacity: f32,
) {
    let mut gw = entry.width as f32;
    let mut gh = entry.height as f32;
    if entry.is_color {
        // Fit color emoji cleanly within its cell span without overflowing neighboring rows.
        let scale = (span_w / gw).min(ch / gh).min(1.0);
        gw *= scale;
        gh *= scale;
        let gx = (cell_x + (span_w - gw) * 0.5).round();
        let gy = (row_y + (ch - gh) * 0.5).round();
        instances.push(QuadInstance::glyph(
            gx, gy, gw, gh, entry.uv, fg, true, opacity,
        ));
    } else {
        let gx = (cell_x + entry.bearing_x).round();
        let gy = (row_y + baseline - entry.bearing_y).round();
        instances.push(QuadInstance::glyph(
            gx, gy, gw, gh, entry.uv, fg, false, opacity,
        ));
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "internal helper drawing underline and strikethrough bars"
)]
fn push_cell_decorations(
    instances: &mut Vec<QuadInstance>,
    cell_x: f32,
    row_y: f32,
    span_w: f32,
    ch: f32,
    baseline: f32,
    stroke: f32,
    flags: CellFlags,
    fg: [u8; 4],
    opacity: f32,
) {
    if flags.contains(CellFlags::UNDERLINE) || flags.contains(CellFlags::HAS_LINK) {
        let uy = (row_y + baseline + stroke).min(row_y + ch - stroke);
        instances.push(QuadInstance::solid(cell_x, uy, span_w, stroke, fg, opacity));
    }
    if flags.contains(CellFlags::STRIKETHROUGH) {
        let sy = (row_y + ch * 0.5).round();
        instances.push(QuadInstance::solid(cell_x, sy, span_w, stroke, fg, opacity));
    }
}

#[allow(
    clippy::too_many_arguments,
    reason = "internal helper packing highlight rectangles for a single viewport"
)]
fn push_range_rects(
    instances: &mut Vec<QuadInstance>,
    range: crate::emulator::SelectionRange,
    viewport_top: usize,
    rows: usize,
    cols: usize,
    cw: f32,
    ch: f32,
    color: [u8; 4],
) {
    let (lo, hi) = range.ordered();
    let viewport_end = viewport_top + rows;
    let start_row = lo.abs_row.max(viewport_top);
    let end_row = hi.abs_row.min(viewport_end.saturating_sub(1));
    if start_row > end_row || cols == 0 {
        return;
    }

    for abs_row in start_row..=end_row {
        let vrow = abs_row - viewport_top;
        let c0 = if abs_row == lo.abs_row {
            usize::from(lo.col).min(cols - 1)
        } else {
            0
        };
        let c1 = if abs_row == hi.abs_row {
            usize::from(hi.col).min(cols - 1)
        } else {
            cols - 1
        };
        if c0 <= c1 {
            instances.push(QuadInstance::solid(
                (c0 as f32) * cw,
                (vrow as f32) * ch,
                ((c1 - c0 + 1) as f32) * cw,
                ch,
                color,
                1.0,
            ));
        }
    }
}

fn push_cursor_quads(
    instances: &mut Vec<QuadInstance>,
    x: f32,
    y: f32,
    cw: f32,
    ch: f32,
    shape: CursorShape,
    color: [u8; 4],
) {
    let thickness = (cw * 0.14).round().clamp(1.0, 3.0);
    match shape {
        CursorShape::Block => {
            instances.push(QuadInstance::solid(x, y, cw, ch, color, 1.0));
        }
        CursorShape::Underline => {
            let h = thickness.max(2.0).min(ch);
            instances.push(QuadInstance::solid(x, y + ch - h, cw, h, color, 1.0));
        }
        CursorShape::Bar => {
            let w = thickness.max(2.0).min(cw);
            instances.push(QuadInstance::solid(x, y, w, ch, color, 1.0));
        }
        CursorShape::HollowBlock => {
            let t = thickness.min(cw * 0.5).min(ch * 0.5);
            // Top, bottom, left, right outline edges.
            instances.push(QuadInstance::solid(x, y, cw, t, color, 1.0));
            instances.push(QuadInstance::solid(x, y + ch - t, cw, t, color, 1.0));
            instances.push(QuadInstance::solid(
                x,
                y + t,
                t,
                (ch - t * 2.0).max(0.0),
                color,
                1.0,
            ));
            instances.push(QuadInstance::solid(
                x + cw - t,
                y + t,
                t,
                (ch - t * 2.0).max(0.0),
                color,
                1.0,
            ));
        }
    }
}

/// Device-owned GPU resources held by [`TerminalRenderer`].
struct GpuPipelineState {
    format: wgpu::TextureFormat,
    pipeline: wgpu::RenderPipeline,
    bind_group_layout: wgpu::BindGroupLayout,
    uniform_buffer: wgpu::Buffer,
    sampler: wgpu::Sampler,
    atlas_texture: wgpu::Texture,
    bind_group: wgpu::BindGroup,
    instance_buffer: wgpu::Buffer,
    instance_capacity: usize,
}

impl GpuPipelineState {
    #[expect(
        clippy::too_many_lines,
        reason = "one wgpu pipeline descriptor after another"
    )]
    fn new(
        device: &wgpu::Device,
        format: wgpu::TextureFormat,
        atlas_width: u32,
        atlas_height: u32,
    ) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("ait-terminal-wgsl"),
            source: wgpu::ShaderSource::Wgsl(TERMINAL_WGSL.into()),
        });

        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("ait-terminal-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("ait-terminal-pipeline-layout"),
            bind_group_layouts: &[Some(&bind_group_layout)],
            immediate_size: 0,
        });

        let vertex_attributes = [
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x4,
                offset: 0,
                shader_location: 0,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x4,
                offset: 16,
                shader_location: 1,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x4,
                offset: 32,
                shader_location: 2,
            },
            wgpu::VertexAttribute {
                format: wgpu::VertexFormat::Float32x4,
                offset: 48,
                shader_location: 3,
            },
        ];

        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("ait-terminal-pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: QUAD_INSTANCE_STRIDE,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &vertex_attributes,
                })],
            },
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: wgpu::PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: wgpu::PipelineCompilationOptions::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });

        let uniform_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("ait-terminal-uniforms"),
            size: 16,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("ait-terminal-atlas-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::MipmapFilterMode::Nearest,
            ..Default::default()
        });

        let atlas_texture = create_atlas_texture(device, atlas_width, atlas_height);
        let bind_group = create_bind_group(
            device,
            &bind_group_layout,
            &uniform_buffer,
            &atlas_texture,
            &sampler,
        );

        let instance_buffer = create_instance_buffer(device, INITIAL_INSTANCE_CAPACITY);

        Self {
            format,
            pipeline,
            bind_group_layout,
            uniform_buffer,
            sampler,
            atlas_texture,
            bind_group,
            instance_buffer,
            instance_capacity: INITIAL_INSTANCE_CAPACITY,
        }
    }

    fn recreate_atlas(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        self.atlas_texture = create_atlas_texture(device, width, height);
        self.bind_group = create_bind_group(
            device,
            &self.bind_group_layout,
            &self.uniform_buffer,
            &self.atlas_texture,
            &self.sampler,
        );
    }

    fn ensure_instance_capacity(&mut self, device: &wgpu::Device, needed: usize) {
        if needed <= self.instance_capacity {
            return;
        }
        let next = needed.next_power_of_two().max(INITIAL_INSTANCE_CAPACITY);
        self.instance_buffer = create_instance_buffer(device, next);
        self.instance_capacity = next;
    }
}

fn create_atlas_texture(device: &wgpu::Device, width: u32, height: u32) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("ait-terminal-glyph-atlas"),
        size: wgpu::Extent3d {
            width: width.max(1),
            height: height.max(1),
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    })
}

fn create_bind_group(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    uniform_buffer: &wgpu::Buffer,
    atlas_texture: &wgpu::Texture,
    sampler: &wgpu::Sampler,
) -> wgpu::BindGroup {
    let view = atlas_texture.create_view(&wgpu::TextureViewDescriptor::default());
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("ait-terminal-bg"),
        layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform_buffer.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::TextureView(&view),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: wgpu::BindingResource::Sampler(sampler),
            },
        ],
    })
}

fn create_instance_buffer(device: &wgpu::Device, capacity: usize) -> wgpu::Buffer {
    let size = (capacity as u64)
        .saturating_mul(QUAD_INSTANCE_STRIDE)
        .max(QUAD_INSTANCE_STRIDE);
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("ait-terminal-instances"),
        size,
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

/// GPU terminal grid renderer registered as `"ait/terminal"` on `nsh_gpu`.
pub(crate) struct TerminalRenderer {
    session_id: Option<u64>,
    font_family: Option<String>,
    font_size: f32,
    line_height: f32,
    focused: bool,
    atlas: GlyphAtlas,
    gpu: Option<GpuPipelineState>,
    waker: Option<GpuWaker>,
    last_emitted_metrics: Option<(f32, f32)>,
    staging_bytes: Vec<u8>,
}

impl Default for TerminalRenderer {
    fn default() -> Self {
        Self {
            session_id: None,
            font_family: None,
            font_size: 13.0,
            line_height: 1.35,
            focused: false,
            atlas: GlyphAtlas::default(),
            gpu: None,
            waker: None,
            last_emitted_metrics: None,
            staging_bytes: Vec::new(),
        }
    }
}

impl TerminalRenderer {
    fn bind_waker_to_session(&self) {
        if let (Some(id), Some(waker)) = (self.session_id, self.waker.as_ref())
            && let Some(bridge) = lookup_bridge(id)
            && let Ok(mut guard) = bridge.lock()
        {
            guard.set_waker(waker.clone());
        }
    }
}

impl GpuRenderer for TerminalRenderer {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        let waker = cx.waker();
        self.atlas.set_waker(waker.clone());
        self.waker = Some(waker);
        self.bind_waker_to_session();
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        match name {
            "sessionId" => {
                self.session_id = value.and_then(JsonValue::as_u64);
                self.bind_waker_to_session();
            }
            "fontFamily" => {
                let family = value.and_then(JsonValue::as_str).map(str::to_owned);
                self.atlas.set_font_family(family.as_deref());
                self.font_family = family;
            }
            "fontSize" => {
                if let Some(size) = value.and_then(JsonValue::as_f64) {
                    #[allow(
                        clippy::cast_possible_truncation,
                        reason = "font size in points fits comfortably in f32"
                    )]
                    let sz = (size as f32).clamp(6.0, 128.0);
                    self.font_size = sz;
                }
            }
            "lineHeight" => {
                if let Some(lh) = value.and_then(JsonValue::as_f64) {
                    #[allow(
                        clippy::cast_possible_truncation,
                        reason = "line-height multiplier fits comfortably in f32"
                    )]
                    let clamped = (lh as f32).clamp(1.0, 3.0);
                    self.line_height = clamped;
                }
            }
            "focused" => {
                self.focused = value.and_then(JsonValue::as_bool).unwrap_or(false);
            }
            _ => {}
        }
    }

    #[expect(clippy::too_many_lines, reason = "the steps of one frame in order")]
    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let scale = frame.scale().max(1.0);
        let (snapshot, focused, font_family, font_size, line_height) = self
            .session_id
            .and_then(lookup_bridge)
            .and_then(|bridge| {
                bridge.lock().ok().map(|guard| {
                    (
                        guard.snapshot.clone(),
                        guard.focused,
                        guard.font_family.clone(),
                        guard.font_size,
                        guard.line_height,
                    )
                })
            })
            .unwrap_or_else(|| {
                let fallback = ResolvedTerminalPalette::default();
                (
                    std::sync::Arc::new(GridSnapshot::empty(80, 24, &fallback)),
                    self.focused,
                    self.font_family.clone(),
                    self.font_size,
                    self.line_height,
                )
            });

        self.atlas.set_font_family(font_family.as_deref());
        let font_size_px = (font_size * scale).clamp(6.0, 256.0);
        let (metrics, instances) = build_frame_instances(
            &snapshot,
            &mut self.atlas,
            font_size_px,
            line_height,
            focused,
        );

        // Notify the UI layer of exact cell metrics in points when they change.
        let cell_width_points = metrics.cell_width / scale;
        let cell_height_points = metrics.cell_height / scale;
        let should_emit = match self.last_emitted_metrics {
            Some((last_width, last_height)) => {
                (last_width - cell_width_points).abs() > 0.05
                    || (last_height - cell_height_points).abs() > 0.05
            }
            None => true,
        };
        if should_emit {
            self.last_emitted_metrics = Some((cell_width_points, cell_height_points));
            frame.emit(
                "metrics",
                serde_json::json!({
                    "cellWidth": cell_width_points,
                    "cellHeight": cell_height_points,
                }),
            );
        }

        let format = frame.format();
        let needs_pipeline = self.gpu.as_ref().is_none_or(|state| state.format != format);
        if needs_pipeline {
            self.gpu = Some(GpuPipelineState::new(
                frame.device(),
                format,
                self.atlas.width(),
                self.atlas.height(),
            ));
            let _ = self.atlas.take_resized();
            // Force initial upload of atlas pixels onto the fresh texture.
            if let Some(gpu) = self.gpu.as_ref() {
                upload_atlas(frame.queue(), &gpu.atlas_texture, &self.atlas);
                let _ = self.atlas.take_dirty();
            }
        }

        let Some(gpu) = self.gpu.as_mut() else {
            return;
        };

        if self.atlas.take_resized() {
            gpu.recreate_atlas(frame.device(), self.atlas.width(), self.atlas.height());
            upload_atlas(frame.queue(), &gpu.atlas_texture, &self.atlas);
            let _ = self.atlas.take_dirty();
        } else if self.atlas.take_dirty() {
            upload_atlas(frame.queue(), &gpu.atlas_texture, &self.atlas);
        }

        // Write viewport uniform (`[width, height, 0.0, 0.0]`).
        let mut uniform_bytes = [0u8; 16];
        uniform_bytes[0..4].copy_from_slice(&(frame.width() as f32).to_le_bytes());
        uniform_bytes[4..8].copy_from_slice(&(frame.height() as f32).to_le_bytes());
        frame
            .queue()
            .write_buffer(&gpu.uniform_buffer, 0, &uniform_bytes);

        // Serialize and upload instanced quads.
        let instance_count = u32::try_from(instances.len()).unwrap_or(u32::MAX);
        if !instances.is_empty() {
            gpu.ensure_instance_capacity(frame.device(), instances.len());
            self.staging_bytes.clear();
            self.staging_bytes
                .reserve(instances.len() * usize::try_from(QUAD_INSTANCE_STRIDE).unwrap_or(64));
            for inst in &instances {
                inst.write_le_bytes(&mut self.staging_bytes);
            }
            frame
                .queue()
                .write_buffer(&gpu.instance_buffer, 0, &self.staging_bytes);
        }

        let clear_color = rgba8_to_wgpu_color(snapshot.background);
        let target = frame.target().clone();
        let mut pass = frame
            .encoder()
            .begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("ait-terminal-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &target,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(clear_color),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
                multiview_mask: None,
            });

        if instance_count > 0 {
            pass.set_pipeline(&gpu.pipeline);
            pass.set_bind_group(0, &gpu.bind_group, &[]);
            pass.set_vertex_buffer(0, gpu.instance_buffer.slice(..));
            pass.draw(0..6, 0..instance_count);
        }
    }
}

fn upload_atlas(queue: &wgpu::Queue, texture: &wgpu::Texture, atlas: &GlyphAtlas) {
    queue.write_texture(
        wgpu::TexelCopyTextureInfo {
            texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        atlas.pixels(),
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(atlas.width() * 4),
            rows_per_image: Some(atlas.height()),
        },
        wgpu::Extent3d {
            width: atlas.width(),
            height: atlas.height(),
            depth_or_array_layers: 1,
        },
    );
}

#[cfg(test)]
mod tests;
