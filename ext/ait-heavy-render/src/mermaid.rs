//! Native Mermaid-to-SVG rendering with semantic theme injection, error mapping, and LRU caching.

use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Mutex, OnceLock},
};

use mermaid_rs_renderer::{
    DiagramKind, LayoutConfig, Theme, compute_layout, measure_svg_dimensions, parse_mermaid_strict,
    render_svg,
};
use nsh_core::prelude::JsError;

use crate::{
    MermaidOptions, MermaidSvg,
    color::{blend_rgb, format_hex, is_dark_css_color, parse_css_rgba8},
};

/// Maximum accepted Mermaid source size in bytes (64 KiB).
pub(crate) const MAX_SOURCE_BYTES: usize = 64 * 1024;
/// The most edges of a graph, as Mermaid's own `maxEdges`. The layout grows steeply with them
/// (seconds at the limit, with `ext/vendor/mermaid-rs-renderer`'s patches) and cannot be stopped,
/// so large graphs have their own worker and never hold up small ones. Sequence diagrams are laid
/// out in order and have no such limit.
pub(crate) const MAX_EDGES: usize = 500;
const MAX_NODES: usize = 600;
/// Sources past this many bytes (about a hundred edges) go to the worker for large diagrams.
const LARGE_SOURCE_BYTES: usize = 1500;
/// Maximum number of rendered SVG diagrams kept in the in-memory LRU cache.
pub(crate) const CACHE_CAPACITY: usize = 64;
/// Error code returned when a diagram exceeds [`MAX_SOURCE_BYTES`].
pub(crate) const ERR_TOO_LARGE: &str = "mermaid_too_large";
/// Error code returned when Mermaid syntax parsing or layout fails.
pub(crate) const ERR_PARSE_ERROR: &str = "mermaid_parse_error";
/// Error code of a render that [`cancel`] ended.
pub(crate) const ERR_CANCELLED: &str = "mermaid_cancelled";

/// Default sans-serif fallback font stack appended after any caller-provided font family.
const DEFAULT_FONT_FALLBACK: &str =
    "Inter, ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", \"DejaVu Sans\", sans-serif";

/// Typed internal failure before crossing the JS boundary.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub(crate) enum MermaidError {
    /// The graph has more than its layout handles in reasonable time.
    #[error("mermaid diagram with {nodes} nodes and {edges} edges is too large to lay out")]
    TooComplex {
        /// Nodes of the graph.
        nodes: usize,
        /// Edges of the graph.
        edges: usize,
    },
    /// Input exceeded [`MAX_SOURCE_BYTES`].
    #[error("mermaid diagram source ({bytes} bytes) exceeds limit of {MAX_SOURCE_BYTES} bytes")]
    TooLarge {
        /// Actual byte length of the rejected source.
        bytes: usize,
    },
    /// Nobody waits for it anymore.
    #[error("mermaid rendering was cancelled")]
    Cancelled,
    /// Input could not be parsed or rendered as a valid Mermaid diagram.
    #[error("invalid mermaid diagram: {message}")]
    Parse {
        /// Diagnostic message describing the failure.
        message: String,
    },
}

impl MermaidError {
    /// Stable error code exposed on the JS `Error.code` property.
    #[must_use]
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::TooLarge { .. } | Self::TooComplex { .. } => ERR_TOO_LARGE,
            Self::Parse { .. } => ERR_PARSE_ERROR,
            Self::Cancelled => ERR_CANCELLED,
        }
    }

    /// Converts this failure into a structured [`JsError`].
    #[must_use]
    pub(crate) fn into_js_error(self) -> JsError {
        let code = self.code();
        JsError::Error(self.to_string())
            .with_code(code)
            .with("retryable", false)
    }
}

/// Deterministic cache key covering diagram source and rendering options.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct CacheKey {
    source: String,
    colors: BTreeMap<String, String>,
    font_family: Option<String>,
}

impl CacheKey {
    fn new(source: String, options: &MermaidOptions) -> Self {
        Self {
            source,
            colors: options.colors.clone(),
            font_family: options.font_family.clone(),
        }
    }
}

/// Bounded least-recently-used cache for rendered Mermaid diagrams.
#[derive(Debug)]
pub(crate) struct MermaidCache {
    capacity: usize,
    entries: VecDeque<(CacheKey, MermaidSvg)>,
    hits: u64,
    misses: u64,
}

impl MermaidCache {
    /// Creates an empty cache with the given entry capacity.
    #[must_use]
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: VecDeque::with_capacity(capacity.max(1)),
            hits: 0,
            misses: 0,
        }
    }

    /// Looks up `key`, promoting it to most-recently-used on hit.
    pub(crate) fn get(&mut self, key: &CacheKey) -> Option<MermaidSvg> {
        let pos = self.entries.iter().position(|(k, _)| k == key)?;
        let entry = self.entries.remove(pos)?;
        let value = entry.1.clone();
        self.entries.push_back(entry);
        self.hits = self.hits.saturating_add(1);
        Some(value)
    }

    /// Inserts or refreshes `(key, value)`, evicting the least-recently-used item when full.
    pub(crate) fn insert(&mut self, key: CacheKey, value: MermaidSvg) {
        if let Some(pos) = self.entries.iter().position(|(k, _)| k == &key) {
            self.entries.remove(pos);
        } else if self.entries.len() >= self.capacity {
            self.entries.pop_front();
        }
        self.entries.push_back((key, value));
        self.misses = self.misses.saturating_add(1);
    }

    /// Returns the number of cached entries.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `(hits, misses)` counters for verification.
    #[cfg(test)]
    pub(crate) fn stats(&self) -> (u64, u64) {
        (self.hits, self.misses)
    }
}

fn global_cache() -> &'static Mutex<MermaidCache> {
    static CACHE: OnceLock<Mutex<MermaidCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(MermaidCache::new(CACHE_CAPACITY)))
}

/// Renders a Mermaid diagram asynchronously, offloading cache misses to a worker thread on native
/// targets while serving cache hits immediately.
pub(crate) async fn render_async(
    source: String,
    options: MermaidOptions,
) -> Result<MermaidSvg, JsError> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err(MermaidError::TooLarge {
            bytes: source.len(),
        }
        .into_js_error());
    }
    if source.trim().is_empty() {
        return Err(MermaidError::Parse {
            message: "empty mermaid diagram source".to_owned(),
        }
        .into_js_error());
    }

    let key = CacheKey::new(source.clone(), &options);
    if let Ok(mut cache) = global_cache().lock()
        && let Some(cached) = cache.get(&key)
    {
        return Ok(cached);
    }

    run_render_job(source, options)
        .await
        .map_err(MermaidError::into_js_error)
}

#[cfg(not(target_arch = "wasm32"))]
mod worker {
    use std::{
        future::Future,
        pin::Pin,
        sync::{Arc, Mutex, OnceLock, Weak, mpsc},
        task::{Context, Poll, Waker},
    };

    use super::{LARGE_SOURCE_BYTES, MermaidError, render_sync};
    use crate::{MermaidOptions, MermaidSvg};

    #[derive(Default)]
    struct JobState {
        result: Option<Result<MermaidSvg, MermaidError>>,
        /// A result is there or was taken: the worker has nothing left to do.
        finished: bool,
        waker: Option<Waker>,
    }

    impl JobState {
        fn finish(&mut self, result: Result<MermaidSvg, MermaidError>) {
            if self.finished {
                return;
            }
            self.finished = true;
            self.result = Some(result);
            if let Some(waker) = self.waker.take() {
                waker.wake();
            }
        }
    }

    struct RenderJob {
        source: String,
        options: MermaidOptions,
        /// Gone once the caller dropped its future.
        state: Weak<Mutex<JobState>>,
    }

    /// The waiting end of a job.
    pub(super) struct JobFuture {
        state: Arc<Mutex<JobState>>,
    }

    impl Future for JobFuture {
        type Output = Result<MermaidSvg, MermaidError>;

        fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
            let Ok(mut state) = self.state.lock() else {
                return Poll::Ready(Err(MermaidError::Parse {
                    message: "mermaid worker state lock poisoned".to_owned(),
                }));
            };
            if let Some(result) = state.result.take() {
                Poll::Ready(result)
            } else {
                state.waker = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    }

    /// Jobs somebody may still wait for, by source.
    type Waiting = Mutex<Vec<(String, Weak<Mutex<JobState>>)>>;

    fn waiting() -> &'static Waiting {
        static WAITING: Waiting = Mutex::new(Vec::new());
        &WAITING
    }

    /// Ends the newest wait for `source`: a queued layout is dropped, a running one runs out on
    /// its worker and only fills the cache.
    pub(super) fn cancel(source: &str) {
        let Ok(mut waiting) = waiting().lock() else {
            return;
        };
        let Some(at) = waiting.iter().rposition(|(of, _)| of == source) else {
            return;
        };
        if let Some(state) = waiting.remove(at).1.upgrade()
            && let Ok(mut state) = state.lock()
        {
            state.finish(Err(MermaidError::Cancelled));
        }
    }

    fn start(name: &str) -> Option<mpsc::Sender<RenderJob>> {
        let (tx, rx) = mpsc::channel::<RenderJob>();
        let spawned = std::thread::Builder::new()
            .name(name.to_owned())
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    let wanted = job
                        .state
                        .upgrade()
                        .is_some_and(|state| state.lock().is_ok_and(|state| !state.finished));
                    if !wanted {
                        continue;
                    }
                    let result = render_sync(&job.source, &job.options);
                    if let Ok(rendered) = &result {
                        super::remember(job.source, &job.options, rendered);
                    }
                    if let Some(state) = job.state.upgrade()
                        && let Ok(mut state) = state.lock()
                    {
                        state.finish(result);
                    }
                }
            });
        spawned.ok().map(|_| tx)
    }

    /// Queues a layout; `None` when no thread could start.
    pub(super) fn submit(source: &str, options: &MermaidOptions) -> Option<JobFuture> {
        static SMALL: OnceLock<Option<mpsc::Sender<RenderJob>>> = OnceLock::new();
        static LARGE: OnceLock<Option<mpsc::Sender<RenderJob>>> = OnceLock::new();
        let worker = if source.len() > LARGE_SOURCE_BYTES {
            LARGE.get_or_init(|| start("ait-mermaid-large"))
        } else {
            SMALL.get_or_init(|| start("ait-mermaid"))
        };
        let state = Arc::new(Mutex::new(JobState::default()));
        if let Ok(mut waiting) = waiting().lock() {
            waiting.retain(|(_, state)| state.strong_count() > 0);
            waiting.push((source.to_owned(), Arc::downgrade(&state)));
        }
        worker
            .as_ref()?
            .send(RenderJob {
                source: source.to_owned(),
                options: options.clone(),
                state: Arc::downgrade(&state),
            })
            .ok()?;
        Some(JobFuture { state })
    }
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_render_job(
    source: String,
    options: MermaidOptions,
) -> Result<MermaidSvg, MermaidError> {
    match worker::submit(&source, &options) {
        Some(job) => job.await,
        None => render_sync(&source, &options),
    }
}

/// Ends the newest pending render of `source`.
pub(crate) fn cancel(source: &str) {
    #[cfg(not(target_arch = "wasm32"))]
    worker::cancel(source);
    #[cfg(target_arch = "wasm32")]
    let _ = source;
}

fn remember(source: String, options: &MermaidOptions, rendered: &MermaidSvg) {
    if let Ok(mut cache) = global_cache().lock() {
        cache.insert(CacheKey::new(source, options), rendered.clone());
    }
}

#[cfg(target_arch = "wasm32")]
async fn run_render_job(
    source: String,
    options: MermaidOptions,
) -> Result<MermaidSvg, MermaidError> {
    let rendered = render_sync(&source, &options)?;
    remember(source, &options, &rendered);
    Ok(rendered)
}

/// Synchronously validates, lays out, and renders a Mermaid diagram into SVG with exact dimensions.
pub(crate) fn render_sync(
    source: &str,
    options: &MermaidOptions,
) -> Result<MermaidSvg, MermaidError> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err(MermaidError::TooLarge {
            bytes: source.len(),
        });
    }
    if source.trim().is_empty() {
        return Err(MermaidError::Parse {
            message: "empty mermaid diagram source".to_owned(),
        });
    }

    let theme = build_mermaid_theme(options);
    let layout_config = LayoutConfig::default();

    let rendered = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let parsed = parse_mermaid_strict(source).map_err(|err| MermaidError::Parse {
            message: err.to_string(),
        })?;
        let (nodes, edges) = (parsed.graph.nodes.len(), parsed.graph.edges.len());
        if parsed.graph.kind != DiagramKind::Sequence && (nodes > MAX_NODES || edges > MAX_EDGES) {
            return Err(MermaidError::TooComplex { nodes, edges });
        }
        let layout = compute_layout(&parsed.graph, &theme, &layout_config);
        let dims = measure_svg_dimensions(&layout, &layout_config, None);
        let svg = render_svg(&layout, &theme, &layout_config);
        let width = resolve_dimension(dims.width, dims.viewbox_width);
        let height = resolve_dimension(dims.height, dims.viewbox_height);
        Ok(MermaidSvg { svg, width, height })
    }));

    match rendered {
        Ok(result) => result,
        Err(_) => Err(MermaidError::Parse {
            message: "mermaid renderer encountered an unexpected syntax construct".to_owned(),
        }),
    }
}

fn resolve_dimension(primary: f32, fallback: f32) -> f64 {
    if primary.is_finite() && primary > 0.0 {
        f64::from(primary)
    } else if fallback.is_finite() && fallback > 0.0 {
        f64::from(fallback)
    } else {
        1.0
    }
}

/// Builds a `mermaid_rs_renderer::Theme` matched to NSH semantic colors and font family.
#[must_use]
pub(crate) fn build_mermaid_theme(options: &MermaidOptions) -> Theme {
    let background = lookup_color(&options.colors, &["background"]);
    let foreground = lookup_color(&options.colors, &["foreground"]);
    let primary = lookup_color(&options.colors, &["primary"]);
    let border = lookup_color(&options.colors, &["border"]);
    let muted_fg = lookup_color(&options.colors, &["mutedForeground", "muted_foreground"]);
    let card = lookup_color(&options.colors, &["card"]);

    let dark = background.as_deref().is_some_and(is_dark_css_color);
    let mut theme = if dark { Theme::dark() } else { Theme::modern() };
    theme.font_size = 14.0;

    if let Some(bg) = background.as_ref() {
        theme.background.clone_from(bg);
    }

    let bg_rgb = parse_css_rgba8(&theme.background).unwrap_or(if dark {
        [0x18, 0x18, 0x1b, 0xff]
    } else {
        [0xff, 0xff, 0xff, 0xff]
    });

    if let Some(fg) = foreground.as_ref() {
        theme.text_color.clone_from(fg);
        theme.primary_text_color.clone_from(fg);
        theme.pie_title_text_color.clone_from(fg);
        theme.pie_section_text_color.clone_from(fg);
        theme.pie_legend_text_color.clone_from(fg);
        theme.git_tag_label_color.clone_from(fg);
    }

    let card_surface = card.as_ref().or(background.as_ref());
    if let Some(surface) = card_surface {
        theme.primary_color.clone_from(surface);
        theme.sequence_actor_fill.clone_from(surface);
        theme.edge_label_background.clone_from(surface);
        theme.git_tag_label_background.clone_from(surface);
    }

    if let Some(primary_color) = primary.as_ref() {
        let primary_rgb = parse_css_rgba8(primary_color);
        if let Some(p_rgb) = primary_rgb {
            let tint = blend_rgb(bg_rgb, p_rgb, if dark { 0.20 } else { 0.12 });
            let soft_tint = blend_rgb(bg_rgb, p_rgb, if dark { 0.12 } else { 0.06 });
            let tint_hex = format_hex(tint);
            let soft_hex = format_hex(soft_tint);
            if card.is_none() {
                theme.primary_color.clone_from(&tint_hex);
                theme.sequence_actor_fill.clone_from(&tint_hex);
            }
            theme.secondary_color.clone_from(&tint_hex);
            theme.tertiary_color.clone_from(&soft_hex);
            theme.cluster_background = soft_hex;
            theme.sequence_activation_fill.clone_from(&tint_hex);
            theme.sequence_note_fill = tint_hex;
            theme.sequence_note_border.clone_from(primary_color);
            theme.pie_colors[0].clone_from(primary_color);
        } else {
            theme.sequence_note_border.clone_from(primary_color);
        }
    }

    if let Some(border_color) = border.as_ref() {
        theme.primary_border_color.clone_from(border_color);
        theme.cluster_border.clone_from(border_color);
        theme.sequence_actor_border.clone_from(border_color);
        theme.sequence_activation_border.clone_from(border_color);
        theme.git_tag_label_border.clone_from(border_color);
        theme.pie_outer_stroke_color.clone_from(border_color);
        theme.pie_stroke_color.clone_from(border_color);
    }

    if let Some(line_color) = muted_fg
        .as_ref()
        .or(border.as_ref())
        .or(foreground.as_ref())
    {
        theme.line_color.clone_from(line_color);
        theme.sequence_actor_line.clone_from(line_color);
    }

    if let Some(font) = options
        .font_family
        .as_deref()
        .and_then(sanitize_font_family)
    {
        theme.font_family = format!("{font}, {DEFAULT_FONT_FALLBACK}");
    } else {
        DEFAULT_FONT_FALLBACK.clone_into(&mut theme.font_family);
    }

    theme
}

fn lookup_color(colors: &BTreeMap<String, String>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(raw) = colors.get(*key) {
            let trimmed = raw.trim();
            if let Some(rgba) = parse_css_rgba8(trimmed) {
                return Some(format_hex(rgba));
            }
        }
    }
    None
}

fn sanitize_font_family(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lowered = trimmed.to_ascii_lowercase();
    if lowered.contains("url(") || lowered.contains("</style") || lowered.contains('<') {
        return None;
    }
    let cleaned: String = trimmed
        .chars()
        .filter(|ch| !ch.is_control() && *ch != ';')
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_owned())
    }
}

#[cfg(test)]
mod tests;
