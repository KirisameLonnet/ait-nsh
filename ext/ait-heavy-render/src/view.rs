//! `<AitTerminal />` component wiring `ait_client_core::bridge::TerminalFeed`,
//! `nsh_gpu` GPU rendering, and `nsh_base::Terminal` fallback into a unified view.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::Arc,
};

use ait_client_core::bridge::{TerminalChunk, take_terminal_feed};
use nsh_base::{
    Terminal as BaseTerminal, TerminalApi as BaseTerminalApi, TerminalEvent as BaseTerminalEvent,
    terminal as base_terminal,
};
use nsh_core::{
    JsonValue,
    element::{Os, WheelDelta, input, set_clipboard_text, try_os},
    prelude::*,
};

use crate::{
    AitTerminalEvent, AitTerminalProps, RenderCapabilities, TerminalEngine,
    color::to_nsh_terminal_palette,
    keys::interactive_key_bindings,
    session::{FeedWakeSignal, PointerDownOutcome, TerminalSession},
};

/// Reason emitted when GPU rendering is unavailable because `ghostty` was not enabled at build
/// time.
pub(crate) const REASON_BUILT_WITHOUT_GHOSTTY: &str = "built_without_ghostty";
/// Reason emitted on platforms where native GPU terminal views are not supported (such as Web).
pub(crate) const REASON_UNSUPPORTED_PLATFORM: &str = "gpu_unsupported_platform";

/// Reports the native rendering capabilities of this build and platform.
#[must_use]
pub(crate) fn capabilities() -> RenderCapabilities {
    let ghostty = cfg!(all(
        target_pointer_width = "64",
        not(target_os = "ios"),
        feature = "ghostty"
    ));
    let platform_gpu = !cfg!(target_arch = "wasm32") && try_os() != Some(Os::Web);
    RenderCapabilities {
        ghostty,
        gpu_terminal: ghostty && platform_gpu,
        mermaid: true,
    }
}

/// Resolves the requested [`TerminalEngine`] into `(active_engine, fallback_reason)`.
#[must_use]
pub(crate) fn resolve_engine(
    requested: TerminalEngine,
    caps: &RenderCapabilities,
) -> (TerminalEngine, Option<&'static str>) {
    match requested {
        TerminalEngine::Text => (TerminalEngine::Text, None),
        TerminalEngine::Auto | TerminalEngine::Gpu => {
            if caps.gpu_terminal {
                (TerminalEngine::Gpu, None)
            } else if !caps.ghostty {
                (TerminalEngine::Text, Some(REASON_BUILT_WITHOUT_GHOSTTY))
            } else {
                (TerminalEngine::Text, Some(REASON_UNSUPPORTED_PLATFORM))
            }
        }
    }
}

/// Shared handle held by [`crate::AitTerminalApi`] and the [`AitTerminal`] component tree.
#[derive(Clone)]
pub(crate) struct TerminalHandle {
    session: Rc<RefCell<TerminalSession>>,
    active_engine: Signal<TerminalEngine>,
    rev: Signal<u64>,
    focused: Signal<bool>,
    sink_ref: ElementRef,
    text_term_ref: ComponentRef<BaseTerminal>,
    /// Output that arrived before the `Text` terminal was there.
    backlog: Rc<RefCell<Vec<TerminalChunk>>>,
    cx: Scope<AitTerminalEvent>,
}

impl TerminalHandle {
    /// Focuses whichever terminal engine is currently active.
    pub(crate) fn focus(&self) {
        if self.active_engine.get_untracked() == TerminalEngine::Gpu {
            self.sink_ref.focus();
        } else if let Some(api) = self.text_term_ref.api::<BaseTerminalApi>() {
            api.focus();
        }
    }

    /// Pastes text into the active terminal session.
    pub(crate) fn paste(&self, text: &str) {
        self.session.borrow_mut().paste(text);
        self.bump_rev();
    }

    /// Sends a symbolic key (`"escape"`, `"tab"`, `"up"`, `"ctrl+c"`, ...) to the PTY.
    pub(crate) fn send_key(&self, key: &str) {
        if self.session.borrow_mut().send_key(key) {
            self.bump_rev();
        }
    }

    /// Arms or releases the key bar's Ctrl.
    pub(crate) fn set_ctrl(&self, armed: bool) {
        self.session.borrow_mut().set_ctrl(armed);
    }

    /// Clears the screen and scrollback on both the session emulator and `Text` engine mirror.
    pub(crate) fn clear(&self) {
        let sel_change = self.session.borrow_mut().clear();
        if let Some(api) = self.text_term_ref.api::<BaseTerminalApi>() {
            api.reset();
        }
        self.bump_rev();
        if let Some(sel) = sel_change {
            self.cx.emit(AitTerminalEvent::SelectionChange(sel.into()));
        }
    }

    /// Selects the entire terminal buffer.
    pub(crate) fn select_all(&self) {
        let sel_change = self.session.borrow_mut().select_all();
        self.bump_rev();
        if let Some(sel) = sel_change {
            self.cx.emit(AitTerminalEvent::SelectionChange(sel.into()));
        }
    }

    /// Returns the currently selected text.
    #[must_use]
    pub(crate) fn selection(&self) -> String {
        self.session.borrow().selection()
    }

    /// Returns the full terminal buffer text.
    #[must_use]
    pub(crate) fn text(&self) -> String {
        self.session.borrow().text()
    }

    /// Finds `query` across scrollback and active screen and scrolls to the next match.
    pub(crate) fn find(&self, query: &str, backwards: bool) -> u32 {
        let total = self.session.borrow_mut().find(query, backwards);
        self.bump_rev();
        total
    }

    /// Scrolls back to the live bottom of the terminal.
    pub(crate) fn scroll_to_end(&self) {
        self.session.borrow_mut().scroll_to_end();
        self.bump_rev();
    }

    fn bump_rev(&self) {
        let rev = self.session.borrow().revision();
        self.rev.set(rev);
    }

    /// Writes output into the `Text` terminal, keeping it while that is not mounted yet.
    fn mirror(&self, chunks: Vec<TerminalChunk>) {
        if self.active_engine.get_untracked() != TerminalEngine::Text {
            return;
        }
        self.backlog.borrow_mut().extend(chunks);
        let Some(api) = self.text_term_ref.api::<BaseTerminalApi>() else {
            return;
        };
        for chunk in self.backlog.take() {
            match chunk {
                TerminalChunk::Reset { .. } => api.reset(),
                TerminalChunk::Bytes(bytes) => api.write_bytes(&bytes),
                TerminalChunk::Exit => {}
            }
        }
    }

    /// Sends typed text, and tells TSX when it used an armed Ctrl.
    fn typed(&self, text: &str) {
        let armed = self.session.borrow().ctrl_armed();
        self.session.borrow_mut().send_text(text);
        if armed && !self.session.borrow().ctrl_armed() {
            self.cx.emit(AitTerminalEvent::CtrlUsed);
        }
    }

    fn apply_drain(&self) {
        let drained = self.session.borrow_mut().drain_feed();
        if drained.chunks.is_empty() && drained.titles.is_empty() && drained.bells == 0 {
            return;
        }
        self.bump_rev();
        self.mirror(drained.chunks);

        for title in drained.titles {
            self.cx.emit(AitTerminalEvent::TitleChange(title.into()));
        }
        for _ in 0..drained.bells {
            self.cx.emit(AitTerminalEvent::Bell);
        }
    }
}

/// Builds the `<AitTerminal />` element tree and registers [`crate::AitTerminalApi`] methods.
#[expect(clippy::too_many_lines, reason = "one component and its bindings")]
pub(crate) fn build_terminal_view(
    props: AitTerminalProps,
    cx: Scope<AitTerminalEvent>,
) -> (TerminalHandle, impl IntoElement) {
    let caps = capabilities();
    let requested = props.engine.get_untracked();
    let (initial_engine, initial_reason) = resolve_engine(requested, &caps);

    #[allow(
        clippy::cast_possible_truncation,
        reason = "font size and line height fit comfortably in f32"
    )]
    let init_font_size = props.font_size.get_untracked() as f32;
    #[allow(
        clippy::cast_possible_truncation,
        reason = "font size and line height fit comfortably in f32"
    )]
    let init_line_height = props.line_height.get_untracked() as f32;
    let max_scrollback = usize::try_from(props.scrollback.get_untracked()).unwrap_or(10_000);

    let session = Rc::new(RefCell::new(TerminalSession::new(
        max_scrollback,
        init_font_size,
        init_line_height,
    )));
    let active_engine = signal(initial_engine);
    let rev = signal(0u64);
    let focused = signal(false);
    let sink_ref = element_ref();
    let text_term_ref = component_ref::<BaseTerminal>();

    let handle = TerminalHandle {
        session: Rc::clone(&session),
        active_engine,
        rev,
        focused,
        sink_ref,
        text_term_ref,
        backlog: Rc::default(),
        cx,
    };

    session
        .borrow_mut()
        .set_mirrored(initial_engine == TerminalEngine::Text);

    // Report the initially selected engine.
    cx.emit(AitTerminalEvent::Engine(
        initial_engine,
        initial_reason.map(SharedString::from),
    ));

    // Keep session colors, typography, and read-only mode synchronized with reactive props.
    {
        let session = Rc::clone(&session);
        effect(move || {
            let read_only = props.read_only.get();
            session.borrow_mut().set_read_only(read_only);
        });
    }
    {
        let session = Rc::clone(&session);
        effect(move || {
            props.colors.with(|colors| {
                session.borrow_mut().set_colors(colors.as_ref());
            });
        });
    }
    {
        let session = Rc::clone(&session);
        effect(move || {
            let family = props.font_family.get();
            #[allow(
                clippy::cast_possible_truncation,
                reason = "font size in points fits comfortably in f32"
            )]
            let font_size = props.font_size.get() as f32;
            #[allow(
                clippy::cast_possible_truncation,
                reason = "line height fits comfortably in f32"
            )]
            let line_height = props.line_height.get() as f32;
            session
                .borrow_mut()
                .set_typography(family.as_deref(), font_size, line_height);
        });
    }

    // Subscribe directly to `ait_client_core::bridge::take_terminal_feed` (bytes never cross TSX).
    {
        let handle = handle.clone();
        let active_wake: Rc<RefCell<Option<Arc<FeedWakeSignal>>>> = Rc::new(RefCell::new(None));
        let cleanup_wake = Rc::clone(&active_wake);
        let cleanup_session = Rc::clone(&session);
        cleanup(move || {
            if let Some(sig) = cleanup_wake.borrow_mut().take() {
                sig.close();
            }
            cleanup_session.borrow_mut().detach_feed();
        });

        effect(move || {
            let feed_id = props.feed.get();
            if let Some(prev) = active_wake.borrow_mut().take() {
                prev.close();
            }
            handle.session.borrow_mut().detach_feed();

            if feed_id.is_empty() {
                return;
            }
            let Some(feed) = take_terminal_feed(feed_id.as_str()) else {
                return;
            };

            let wake_signal = FeedWakeSignal::new();
            let wake_cb = Arc::clone(&wake_signal);
            let drained = handle
                .session
                .borrow_mut()
                .attach_feed(feed, move || wake_cb.notify());

            *active_wake.borrow_mut() = Some(Arc::clone(&wake_signal));
            if !drained.chunks.is_empty() || !drained.titles.is_empty() || drained.bells > 0 {
                handle.bump_rev();
                handle.mirror(drained.chunks);
                for title in drained.titles {
                    handle.cx.emit(AitTerminalEvent::TitleChange(title.into()));
                }
                for _ in 0..drained.bells {
                    handle.cx.emit(AitTerminalEvent::Bell);
                }
            }

            let pump_handle = handle.clone();
            let pump_signal = Arc::clone(&wake_signal);
            spawn(async move {
                while pump_signal.next_ready().await {
                    pump_handle.apply_drain();
                }
            });
        });
    }

    // Bind special keys while the GPU surface has keyboard focus.
    {
        let handle = handle.clone();
        effect(move || {
            if active_engine.get() != TerminalEngine::Gpu || props.read_only.get() || !focused.get()
            {
                return;
            }
            let apple = try_os().is_some_and(|os| matches!(os, Os::MacOs | Os::Ios));
            // The grid is pixels, so the platform has no selection of its own to copy.
            let copy_handle = handle.clone();
            on_key_with(
                if apple { "cmd+c" } else { "ctrl+shift+c" },
                KeyOptions {
                    when: nsh_core::keymap::When::Always,
                    for_focus: true,
                    ..Default::default()
                },
                move |_| {
                    let selected = copy_handle.selection();
                    if !selected.is_empty() {
                        drop(set_clipboard_text(selected));
                    }
                },
            );
            for key_name in interactive_key_bindings(apple) {
                let h = handle.clone();
                let key_owned = key_name.clone();
                on_key_with(
                    &key_name,
                    KeyOptions {
                        when: nsh_core::keymap::When::Always,
                        repeat: true,
                        for_focus: true,
                        ..Default::default()
                    },
                    move |_| {
                        h.send_key(&key_owned);
                    },
                );
            }
        });
    }

    let gpu_handle = handle.clone();
    let text_handle = handle.clone();
    let gpu_props = props.clone();
    let element = view().flex_1().w_full().h_full().child(
        when(
            move || active_engine.get() == TerminalEngine::Gpu,
            move || build_gpu_view(gpu_handle.clone(), gpu_props.clone()),
        )
        .otherwise(move || build_text_view(text_handle.clone(), props.clone())),
    );

    (handle, element)
}

#[expect(clippy::too_many_lines, reason = "one view and its handlers")]
fn build_gpu_view(handle: TerminalHandle, props: AitTerminalProps) -> impl IntoElement {
    let session_id = handle.session.borrow().session_id();
    let cell_metrics = Rc::new(Cell::new((8.0_f32, 18.0_f32)));
    let last_bounds = Rc::new(Cell::new(Bounds::<Points>::default()));

    let metrics_event = Rc::clone(&cell_metrics);
    let bounds_for_metrics = Rc::clone(&last_bounds);
    let handle_for_metrics = handle.clone();

    let metrics_layout = Rc::clone(&cell_metrics);
    let bounds_for_layout = Rc::clone(&last_bounds);
    let handle_for_layout = handle.clone();

    let metrics_press = Rc::clone(&cell_metrics);
    let handle_for_press = handle.clone();
    let handle_for_focus = handle.clone();

    let metrics_move = Rc::clone(&cell_metrics);
    let handle_for_move = handle.clone();

    let handle_for_up = handle.clone();
    let handle_for_wheel = handle.clone();
    let handle_for_error = handle.clone();

    let handle_for_sink_change = handle.clone();
    let handle_for_sink_focus = handle.clone();
    let handle_for_sink_blur = handle.clone();
    let sink_sent = Rc::new(RefCell::new(String::new()));
    let sink_sent_change = Rc::clone(&sink_sent);
    let sink_sent_blur = Rc::clone(&sink_sent);

    let rev = handle.rev;
    let focused = handle.focused;
    let sink_ref = handle.sink_ref;

    let screen_handle = handle.clone();

    let mut container = view()
        .relative()
        .flex_1()
        .w_full()
        .h_full()
        .overflow_hidden()
        .on_layout(move |bounds: &Bounds<Points>| {
            bounds_for_layout.set(*bounds);
            let (cw, ch) = metrics_layout.get();
            resize_from_bounds(&handle_for_layout, *bounds, cw, ch);
        })
        .on_press(move |_: &PressEvent| handle_for_focus.focus())
        // On the way down, so that the drag that follows has where it starts.
        .on_press_down(move |e: &PressEvent| {
            let (cw, ch) = metrics_press.get();
            let (col, row) = point_to_cell(e.position, cw, ch);
            let link_mod = if try_os().is_some_and(|os| matches!(os, Os::MacOs | Os::Ios)) {
                e.modifiers.cmd
            } else {
                e.modifiers.ctrl
            };
            // Bound first: the arms read the session again.
            let outcome = handle_for_press
                .session
                .borrow_mut()
                .pointer_down(col, row, link_mod);
            match outcome {
                PointerDownOutcome::Link(url) => {
                    handle_for_press
                        .cx
                        .emit(AitTerminalEvent::LinkPress(url.into()));
                }
                PointerDownOutcome::SelectionChanged(text) => {
                    handle_for_press.bump_rev();
                    handle_for_press
                        .cx
                        .emit(AitTerminalEvent::SelectionChange(text.into()));
                }
                PointerDownOutcome::None => {}
            }
        })
        .on_mouse_move(move |e: &MouseEvent| {
            if e.pressed_button.is_none() {
                return;
            }
            let (cw, ch) = metrics_move.get();
            let (col, row) = point_to_cell(e.position, cw, ch);
            let selected = handle_for_move.session.borrow_mut().pointer_move(col, row);
            if let Some(sel) = selected {
                handle_for_move.bump_rev();
                handle_for_move
                    .cx
                    .emit(AitTerminalEvent::SelectionChange(sel.into()));
            }
        })
        .on_mouse_up(move |_: &MouseEvent| {
            handle_for_up.session.borrow_mut().pointer_up();
        })
        .on_wheel(move |e: &WheelEvent| {
            let delta_lines = wheel_delta_lines(e.delta);
            if delta_lines != 0 {
                handle_for_wheel
                    .session
                    .borrow_mut()
                    .scroll_viewport(delta_lines);
                handle_for_wheel.bump_rev();
            }
        })
        // The grid is pixels. Behind it, unseen, is the text it shows, for screen readers.
        .child(
            text(move || {
                screen_handle.rev.get();
                SharedString::from(screen_handle.session.borrow().screen_text())
            })
            .absolute()
            .left(px(0.0))
            .top(px(0.0))
            .opacity(0.0),
        )
        .child(
            gpu_view()
                .renderer_named("ait/terminal")
                .w_full()
                .h_full()
                .prop("sessionId", JsonValue::from(session_id))
                .prop("revision", move || JsonValue::from(rev.get()))
                .prop("focused", move || JsonValue::from(focused.get()))
                .prop("fontSize", move || JsonValue::from(props.font_size.get()))
                .prop("lineHeight", move || {
                    JsonValue::from(props.line_height.get())
                })
                .prop("fontFamily", move || {
                    props
                        .font_family
                        .get()
                        .map_or(JsonValue::Null, |f| JsonValue::from(f.as_str()))
                })
                .on_native_event(move |ev: &NativeEvent| {
                    if ev.name.as_ref() == "metrics"
                        && let (Some(cw), Some(ch)) = (
                            ev.data.get("cellWidth").and_then(JsonValue::as_f64),
                            ev.data.get("cellHeight").and_then(JsonValue::as_f64),
                        )
                    {
                        #[allow(
                            clippy::cast_possible_truncation,
                            reason = "cell metrics in points fit in f32"
                        )]
                        let pair = ((cw as f32).max(2.0), (ch as f32).max(4.0));
                        metrics_event.set(pair);
                        resize_from_bounds(
                            &handle_for_metrics,
                            bounds_for_metrics.get(),
                            pair.0,
                            pair.1,
                        );
                    }
                })
                .on_error(move |err: &GpuViewErrorEvent| {
                    handle_for_error.session.borrow_mut().set_mirrored(true);
                    handle_for_error.active_engine.set(TerminalEngine::Text);
                    handle_for_error.cx.emit(AitTerminalEvent::Engine(
                        TerminalEngine::Text,
                        Some(SharedString::from(err.message.clone())),
                    ));
                }),
        )
        .child(when(
            move || !props.read_only.get(),
            move || {
                let change_handle = handle_for_sink_change.clone();
                let focus_handle = handle_for_sink_focus.clone();
                let blur_handle = handle_for_sink_blur.clone();
                let sent_change = Rc::clone(&sink_sent_change);
                let sent_blur = Rc::clone(&sink_sent_blur);
                input()
                    .element_ref(&sink_ref)
                    .absolute()
                    .left(px(0.0))
                    .top(px(0.0))
                    .w(px(1.0))
                    .h(px(1.0))
                    .opacity(0.0)
                    .on_focus(move || {
                        focus_handle.focused.set(true);
                        focus_handle.session.borrow_mut().set_focused(true);
                    })
                    .on_blur(move || {
                        blur_handle.focused.set(false);
                        blur_handle.session.borrow_mut().set_focused(false);
                        sent_blur.borrow_mut().clear();
                    })
                    .on_change(move |text: &str| {
                        let mut prev = sent_change.borrow_mut();
                        let shared: usize = prev
                            .chars()
                            .zip(text.chars())
                            .take_while(|(a, b)| a == b)
                            .map(|(a, _)| a.len_utf8())
                            .sum();
                        let typed = &text[shared..];
                        if !typed.is_empty() {
                            change_handle.typed(typed);
                            change_handle.bump_rev();
                        }
                        text.clone_into(&mut prev);
                    })
            },
        ));

    if let Some(label) = props.accessibility_label.get_untracked() {
        container = container.label(label);
    }
    container
}

fn build_text_view(handle: TerminalHandle, props: AitTerminalProps) -> impl IntoElement {
    let data_handle = handle.clone();
    let resize_handle = handle.clone();
    let title_handle = handle.clone();
    let bell_handle = handle.clone();

    base_terminal()
        .flex_1()
        .w_full()
        .h_full()
        .min_h(px(0.0))
        .component_ref(&handle.text_term_ref)
        .scrollback(props.scrollback)
        .font_family(props.font_family)
        .font_size(move || {
            #[allow(
                clippy::cast_possible_truncation,
                reason = "font size in points fits in f32"
            )]
            Points(props.font_size.get() as f32)
        })
        .line_height(move || {
            #[allow(
                clippy::cast_possible_truncation,
                reason = "line height in points fits in f32"
            )]
            Points((props.font_size.get() * props.line_height.get()) as f32)
        })
        .read_only(props.read_only)
        .accessibility_label(props.accessibility_label)
        .palette(move || {
            props
                .colors
                .with(|colors| colors.as_ref().map(to_nsh_terminal_palette))
        })
        .on_data(move |data: &SharedString| {
            data_handle.typed(data.as_str());
        })
        .on_resize(move |event: &BaseTerminalEvent| {
            let &BaseTerminalEvent::Resize(cols, rows) = event else {
                return;
            };
            resize_handle.mirror(Vec::new());
            let cols_u16 = u16::try_from(cols).unwrap_or(u16::MAX).max(1);
            let rows_u16 = u16::try_from(rows).unwrap_or(u16::MAX).max(1);
            if resize_handle
                .session
                .borrow_mut()
                .resize(cols_u16, rows_u16)
            {
                resize_handle.cx.emit(AitTerminalEvent::Resize(cols, rows));
            }
        })
        .on_title_change(move |title: &SharedString| {
            title_handle
                .cx
                .emit(AitTerminalEvent::TitleChange(title.clone()));
        })
        .on_bell(move || {
            bell_handle.cx.emit(AitTerminalEvent::Bell);
        })
}

fn resize_from_bounds(handle: &TerminalHandle, bounds: Bounds<Points>, cell_w: f32, cell_h: f32) {
    if cell_w <= 0.0
        || cell_h <= 0.0
        || bounds.size.width.0 < cell_w
        || bounds.size.height.0 < cell_h
    {
        return;
    }
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped positive grid dimensions fit in u16"
    )]
    let cols = (bounds.size.width.0 / cell_w)
        .floor()
        .clamp(1.0, f32::from(u16::MAX)) as u16;
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped positive grid dimensions fit in u16"
    )]
    let rows = (bounds.size.height.0 / cell_h)
        .floor()
        .clamp(1.0, f32::from(u16::MAX)) as u16;

    if handle.session.borrow_mut().resize(cols, rows) {
        handle.bump_rev();
        handle
            .cx
            .emit(AitTerminalEvent::Resize(u32::from(cols), u32::from(rows)));
    }
}

/// Converts an NSH `WheelDelta` into signed viewport rows (`negative` scrolls up into
/// scrollback, `positive` scrolls down toward the live bottom), matching both `WheelDelta`
/// and `TerminalEmulator::scroll_viewport` sign conventions.
#[must_use]
pub(crate) fn wheel_delta_lines(delta: WheelDelta) -> isize {
    match delta {
        WheelDelta::Lines(pt) => {
            #[allow(
                clippy::cast_possible_truncation,
                reason = "scroll delta lines fit in isize"
            )]
            let lines = pt.y.round() as isize;
            lines
        }
        WheelDelta::Points(pt) => {
            #[allow(
                clippy::cast_possible_truncation,
                reason = "scroll delta points converted to line steps"
            )]
            let lines = (pt.y.0 / 18.0).round() as isize;
            lines
        }
    }
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped non-negative coordinates fit in u16"
)]
fn point_to_cell(pos: Point<Points>, cell_w: f32, cell_h: f32) -> (u16, u16) {
    let col = (pos.x.0.max(0.0) / cell_w.max(1.0))
        .floor()
        .min(f32::from(u16::MAX)) as u16;
    let row = (pos.y.0.max(0.0) / cell_h.max(1.0))
        .floor()
        .min(f32::from(u16::MAX)) as u16;
    (col, row)
}

#[cfg(test)]
mod tests;
