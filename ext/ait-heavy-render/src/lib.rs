//! Native GPU terminal grid and Mermaid diagram rendering for Ait NSH.

#![allow(
    clippy::missing_errors_doc,
    clippy::must_use_candidate,
    clippy::needless_pass_by_value,
    reason = "TSX calls these functions: arguments arrive owned, and errors are codes of the contract"
)]

mod color;
mod emulator;
mod glyph_atlas;
mod keys;
mod mermaid;
mod renderer;
mod session;
mod view;

use nsh_core::prelude::*;
use nsh_gpu::GpuRegistry;

use crate::{renderer::TerminalRenderer, view::TerminalHandle};

/// What `ait-heavy-render` exports to TSX.
#[native_module("ait-heavy-render")]
fn native(registry: &mut Registry) {
    registry
        .register::<AitTerminal>()
        .module::<HeavyRender>()
        .module::<Mermaid>()
        .gpu_renderer("ait/terminal", TerminalRenderer::default);
}

/// What draws the terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum TerminalEngine {
    /// `gpu` where it works, else `text`.
    Auto,
    /// `libghostty-vt` and the GPU grid.
    Gpu,
    /// NSH's `Terminal`.
    Text,
}

/// Colors of the terminal: `ThemeDocument.terminalLight` or `terminalDark`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TerminalColors {
    /// Behind the text.
    pub background: String,
    /// Text without a color of its own.
    pub foreground: String,
    /// The cursor.
    pub cursor: String,
    /// The character under the cursor.
    pub cursor_text: String,
    /// Behind selected text.
    pub selection_background: String,
    /// Selected text; null keeps its color.
    #[prop(nullable)]
    pub selection_foreground: Option<String>,
    /// 16 colors.
    pub ansi: Vec<String>,
}

/// The props of [`AitTerminal`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct AitTerminalProps {
    /// `TerminalView.feed` of the terminal to show.
    pub feed: Prop<SharedString>,
    /// What draws it, read once.
    #[prop(default = TerminalEngine::Auto)]
    pub engine: Prop<TerminalEngine>,
    /// The colors; the app's theme when left out.
    pub colors: Prop<Option<TerminalColors>>,
    /// The font, the theme's `font-mono` when left out.
    pub font_family: Prop<Option<SharedString>>,
    /// The font size in points.
    #[prop(default = 13.0)]
    pub font_size: Prop<f64>,
    /// The line height as a multiple of the font size.
    #[prop(default = 1.35)]
    pub line_height: Prop<f64>,
    /// Lines kept above the screen.
    #[prop(default = 10000)]
    pub scrollback: Prop<u32>,
    /// Takes no input.
    #[prop(default = false)]
    pub read_only: Prop<bool>,
    /// The name screen readers say.
    pub accessibility_label: Prop<Option<SharedString>>,
}

/// The events of an [`AitTerminal`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum AitTerminalEvent {
    /// The rows and columns that fit; the terminal was told already.
    #[args(cols, rows)]
    Resize(u32, u32),
    /// The program named the terminal.
    #[args(title)]
    TitleChange(SharedString),
    /// The program rang.
    Bell,
    /// A link was pressed with the platform's modifier.
    #[args(url)]
    LinkPress(SharedString),
    /// The selection changed: its text, empty when none.
    #[args(text)]
    SelectionChange(SharedString),
    /// A typed character used the Ctrl that `set_ctrl` armed.
    CtrlUsed,
    /// The engine in use: `gpu` or `text`, and why not `gpu`.
    #[args(engine, reason)]
    Engine(TerminalEngine, Option<SharedString>),
}

/// What an [`AitTerminal`]'s ref does.
#[derive(Clone)]
pub struct AitTerminalApi {
    handle: TerminalHandle,
}

#[methods]
impl AitTerminalApi {
    /// Focuses it.
    pub fn focus(&self) {
        self.handle.focus();
    }
    /// Types text into it, as a paste.
    pub fn paste(&self, text: String) {
        self.handle.paste(&text);
    }
    /// Sends a key of the on-screen key bar (`escape`, `tab`, `up`, `ctrl+c`, ...).
    pub fn send_key(&self, key: String) {
        self.handle.send_key(&key);
    }
    /// Makes the next typed character a control character.
    pub fn set_ctrl(&self, armed: bool) {
        self.handle.set_ctrl(armed);
    }
    /// Clears the screen and what is above it.
    pub fn clear(&self) {
        self.handle.clear();
    }
    /// Selects everything.
    pub fn select_all(&self) {
        self.handle.select_all();
    }
    /// The selected text.
    pub fn selection(&self) -> String {
        self.handle.selection()
    }
    /// The whole text.
    pub fn text(&self) -> String {
        self.handle.text()
    }
    /// Finds text and goes to the next place; the number of places.
    pub fn find(&self, query: String, backwards: Option<bool>) -> u32 {
        self.handle.find(&query, backwards.unwrap_or(false))
    }
    /// Scrolls to the end.
    pub fn scroll_to_end(&self) {
        self.handle.scroll_to_end();
    }
}

/// A terminal of a host. Its bytes go from the connection to the grid without passing TSX.
#[component(methods = AitTerminalApi)]
pub fn AitTerminal(props: AitTerminalProps, cx: Scope<AitTerminalEvent>) -> impl IntoElement {
    let (handle, element) = view::build_terminal_view(props, cx);
    cx.methods(AitTerminalApi { handle });
    element
}

/// What this build and device can draw.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RenderCapabilities {
    /// Built with `libghostty-vt`.
    pub ghostty: bool,
    /// The grid may run: a build with it on a platform with a GPU view.
    pub gpu_terminal: bool,
    /// Diagrams render.
    pub mermaid: bool,
}

/// What this build can draw.
#[module]
pub struct HeavyRender;

#[module]
impl HeavyRender {
    /// The capabilities.
    pub fn capabilities() -> RenderCapabilities {
        view::capabilities()
    }
}

/// How a diagram looks.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(exact)]
pub struct MermaidOptions {
    /// The colors: `background`, `foreground`, `primary`, `border`, `mutedForeground`, `card`.
    pub colors: std::collections::BTreeMap<String, String>,
    /// The font; the app's own when left out.
    pub font_family: Option<String>,
}

/// A diagram.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MermaidSvg {
    /// The drawing.
    pub svg: String,
    /// Its width in points.
    pub width: f64,
    /// Its height in points.
    pub height: f64,
}

/// Diagrams.
#[module]
pub struct Mermaid;

#[module]
impl Mermaid {
    /// Renders a diagram off the UI's thread; the same source and options come from a cache.
    /// Rejects with `mermaid_parse_error` or `mermaid_too_large`.
    pub async fn render(source: String, options: MermaidOptions) -> Result<MermaidSvg, JsError> {
        mermaid::render_async(source, options).await
    }

    /// Stops waiting for `source`: its newest pending render rejects with `mermaid_cancelled`.
    pub fn cancel(source: String) {
        mermaid::cancel(&source);
    }
}

#[cfg(test)]
mod tests;
