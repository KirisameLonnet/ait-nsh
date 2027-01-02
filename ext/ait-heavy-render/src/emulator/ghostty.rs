//! Native `libghostty-vt 0.2.2` terminal emulator implementation (zero `unsafe`).

use std::{cell::RefCell, rc::Rc};

use libghostty_vt::{
    Error, RenderState, Terminal, TerminalOptions,
    fmt::{Format, Formatter, FormatterOptions},
    render::{CellIterator, CursorVisualStyle, RowIterator},
    screen::{CellWide, Screen},
    style::{Palette, PaletteIndex, RgbColor, Underline},
    terminal::{Mode, Point, PointCoordinate, ScrollViewport},
};

use crate::{
    color::ResolvedTerminalPalette,
    emulator::{
        CellFlags, CursorShape, CursorSnapshot, EmulatorBackend, EmulatorEvent, EmulatorModes,
        FindResult, GridCell, GridPoint, GridSnapshot, SearchState, SelectionRange,
        TerminalEmulator, extract_selection_text,
    },
};

/// Default pixel cell metrics forwarded to `libghostty-vt::Terminal::resize`.
const DEFAULT_CELL_WIDTH_PX: u32 = 8;
const DEFAULT_CELL_HEIGHT_PX: u32 = 16;

/// Safe Rust wrapper around [`libghostty_vt::Terminal`] implementing [`TerminalEmulator`].
pub(crate) struct GhosttyEmulator {
    terminal: Terminal<'static, 'static>,
    render_state: RenderState<'static>,
    row_iter: RowIterator<'static>,
    cell_iter: CellIterator<'static>,
    events: Rc<RefCell<Vec<EmulatorEvent>>>,
    cols: u16,
    rows: u16,
    cell_width_px: u32,
    cell_height_px: u32,
    last_palette_bg: Option<[u8; 4]>,
    last_palette_fg: Option<[u8; 4]>,
    last_palette_cursor: Option<[u8; 4]>,
    last_palette_ansi: Option<[[u8; 4]; 16]>,
    selection: Option<SelectionRange>,
    search: SearchState,
}

impl GhosttyEmulator {
    /// Creates a new `libghostty-vt` terminal instance and wires PTY write, bell, and title
    /// effect callbacks.
    pub(crate) fn new(cols: u16, rows: u16, max_scrollback: usize) -> Result<Self, Error> {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let events = Rc::new(RefCell::new(Vec::<EmulatorEvent>::new()));

        let mut terminal = Terminal::new(TerminalOptions {
            cols,
            rows,
            max_scrollback,
        })?;
        // Enable Unicode UAX #29 grapheme clustering (mode 2027) so ZWJ emoji, flags, skin
        // tones, and variation sequences stay in one cell like kitty and Ghostty.
        let _ = terminal.set_mode(Mode::GRAPHEME_CLUSTER, true);

        let pty_events = Rc::clone(&events);
        terminal.on_pty_write(move |_term, data| {
            pty_events
                .borrow_mut()
                .push(EmulatorEvent::PtyWrite(data.to_vec()));
        })?;

        let bell_events = Rc::clone(&events);
        terminal.on_bell(move |_term| {
            bell_events.borrow_mut().push(EmulatorEvent::Bell);
        })?;

        let title_events = Rc::clone(&events);
        terminal.on_title_changed(move |term| {
            let title = term.title().unwrap_or_default().to_owned();
            title_events
                .borrow_mut()
                .push(EmulatorEvent::TitleChange(title));
        })?;

        let render_state = RenderState::new()?;
        let row_iter = RowIterator::new()?;
        let cell_iter = CellIterator::new()?;

        Ok(Self {
            terminal,
            render_state,
            row_iter,
            cell_iter,
            events,
            cols,
            rows,
            cell_width_px: DEFAULT_CELL_WIDTH_PX,
            cell_height_px: DEFAULT_CELL_HEIGHT_PX,
            last_palette_bg: None,
            last_palette_fg: None,
            last_palette_cursor: None,
            last_palette_ansi: None,
            selection: None,
            search: SearchState::default(),
        })
    }

    fn sync_palette(&mut self, palette: &ResolvedTerminalPalette) {
        let ansi_16: [[u8; 4]; 16] = std::array::from_fn(|i| palette.palette_256[i]);
        if self.last_palette_bg == Some(palette.background)
            && self.last_palette_fg == Some(palette.foreground)
            && self.last_palette_cursor == Some(palette.cursor)
            && self.last_palette_ansi == Some(ansi_16)
        {
            return;
        }
        let _ = self.terminal.set_default_bg_color(Some(RgbColor {
            r: palette.background[0],
            g: palette.background[1],
            b: palette.background[2],
        }));
        let _ = self.terminal.set_default_fg_color(Some(RgbColor {
            r: palette.foreground[0],
            g: palette.foreground[1],
            b: palette.foreground[2],
        }));
        let _ = self.terminal.set_default_cursor_color(Some(RgbColor {
            r: palette.cursor[0],
            g: palette.cursor[1],
            b: palette.cursor[2],
        }));

        let mut ghostty_palette = Palette::default();
        for (idx, rgba) in palette.palette_256.iter().enumerate() {
            if let Ok(index) = u8::try_from(idx) {
                ghostty_palette.set(
                    PaletteIndex(index),
                    RgbColor {
                        r: rgba[0],
                        g: rgba[1],
                        b: rgba[2],
                    },
                );
            }
        }
        let _ = self
            .terminal
            .set_default_color_palette(Some(ghostty_palette));

        self.last_palette_bg = Some(palette.background);
        self.last_palette_fg = Some(palette.foreground);
        self.last_palette_cursor = Some(palette.cursor);
        self.last_palette_ansi = Some(ansi_16);
    }

    fn viewport_top_row(&self) -> usize {
        if let Ok(sb) = self.terminal.scrollbar() {
            usize::try_from(sb.offset).unwrap_or(0)
        } else {
            self.scrollback_len()
        }
    }

    fn scroll_abs_row_into_view(&mut self, abs_row: usize) {
        let rows = usize::from(self.rows());
        let total = self.total_lines();
        let max_top = total.saturating_sub(rows);
        let top = self.viewport_top_row();
        if abs_row < top {
            self.terminal
                .scroll_viewport(ScrollViewport::Row(abs_row.min(max_top)));
        } else if abs_row >= top + rows {
            let target = abs_row.saturating_sub(rows.saturating_sub(1)).min(max_top);
            self.terminal.scroll_viewport(ScrollViewport::Row(target));
        }
    }
}

impl TerminalEmulator for GhosttyEmulator {
    fn backend(&self) -> EmulatorBackend {
        EmulatorBackend::Ghostty
    }

    fn feed(&mut self, bytes: &[u8]) {
        self.terminal.vt_write(bytes);
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        if self
            .terminal
            .resize(cols, rows, self.cell_width_px, self.cell_height_px)
            .is_ok()
        {
            self.cols = cols;
            self.rows = rows;
        }
    }

    fn reset(&mut self) {
        self.terminal.reset();
        let _ = self.terminal.set_mode(Mode::GRAPHEME_CLUSTER, true);
        self.selection = None;
        self.search.clear();
    }

    fn cols(&self) -> u16 {
        self.terminal.cols().unwrap_or(self.cols).max(1)
    }

    fn rows(&self) -> u16 {
        self.terminal.rows().unwrap_or(self.rows).max(1)
    }

    fn scrollback_len(&self) -> usize {
        self.terminal.scrollback_rows().unwrap_or(0)
    }

    fn total_lines(&self) -> usize {
        self.terminal
            .total_rows()
            .unwrap_or_else(|_| usize::from(self.rows()))
    }

    fn viewport_offset(&self) -> usize {
        if let Ok(sb) = self.terminal.scrollbar() {
            let max_offset = sb.total.saturating_sub(sb.len);
            usize::try_from(max_offset.saturating_sub(sb.offset)).unwrap_or(0)
        } else {
            0
        }
    }

    fn scroll_viewport(&mut self, delta: isize) {
        self.terminal.scroll_viewport(ScrollViewport::Delta(delta));
    }

    fn scroll_to_end(&mut self) {
        self.terminal.scroll_viewport(ScrollViewport::Bottom);
    }

    #[expect(
        clippy::too_many_lines,
        reason = "one pass over libghostty's render state"
    )]
    fn snapshot(&mut self, palette: &ResolvedTerminalPalette, revision: u64) -> GridSnapshot {
        self.sync_palette(palette);
        let cols = self.cols();
        let rows = self.rows();
        let total_lines = self.total_lines();
        let viewport_top = self.viewport_top_row();

        let Ok(snapshot) = self.render_state.update(&self.terminal) else {
            return GridSnapshot::empty(cols, rows, palette);
        };

        let rs_colors = snapshot.colors().ok();
        let default_background = rs_colors
            .as_ref()
            .map_or(palette.background, |c| rgb_to_rgba(c.background));
        let default_foreground = rs_colors
            .as_ref()
            .map_or(palette.foreground, |c| rgb_to_rgba(c.foreground));
        let cursor_color = rs_colors
            .as_ref()
            .and_then(|c| c.cursor)
            .map_or(palette.cursor, rgb_to_rgba);

        let cursor_visible = snapshot.cursor_visible().unwrap_or(false);
        let cursor_shape = match snapshot.cursor_visual_style() {
            Ok(CursorVisualStyle::Bar) => CursorShape::Bar,
            Ok(CursorVisualStyle::Underline) => CursorShape::Underline,
            Ok(CursorVisualStyle::BlockHollow) => CursorShape::HollowBlock,
            Ok(_) | Err(_) => CursorShape::Block,
        };
        let cursor = match snapshot.cursor_viewport().ok().flatten() {
            Some(pos) if cursor_visible => CursorSnapshot {
                col: pos.x.min(cols - 1),
                row: pos.y.min(rows - 1),
                visible: true,
                shape: cursor_shape,
            },
            _ => CursorSnapshot {
                col: 0,
                row: 0,
                visible: false,
                shape: cursor_shape,
            },
        };

        let mut cells = Vec::with_capacity(usize::from(cols) * usize::from(rows));
        let mut graphemes: Vec<(usize, Box<str>)> = Vec::new();
        let mut grapheme_buf = String::with_capacity(8);

        if let Ok(mut row_iteration) = self.row_iter.update(&snapshot) {
            while let Some(row_handle) = row_iteration.next() {
                let mut col_count = 0usize;
                if let Ok(mut cell_iteration) = self.cell_iter.update(row_handle) {
                    while let Some(cell_handle) = cell_iteration.next() {
                        if col_count >= usize::from(cols) {
                            break;
                        }
                        col_count += 1;

                        let raw_cell = cell_handle.raw_cell().ok();
                        let wide = raw_cell.and_then(|c| c.wide().ok());
                        let has_hyperlink = raw_cell
                            .and_then(|c| c.has_hyperlink().ok())
                            .unwrap_or(false);

                        let style = if cell_handle.has_styling().unwrap_or(false) {
                            cell_handle.style().unwrap_or_default()
                        } else {
                            libghostty_vt::style::Style::default()
                        };

                        let mut fg = cell_handle
                            .fg_color()
                            .ok()
                            .flatten()
                            .map_or(default_foreground, rgb_to_rgba);
                        let mut bg = cell_handle
                            .bg_color()
                            .ok()
                            .flatten()
                            .map_or(default_background, rgb_to_rgba);

                        let mut flags = CellFlags::empty();
                        if style.bold {
                            flags.insert(CellFlags::BOLD);
                        }
                        if style.faint {
                            flags.insert(CellFlags::DIM);
                        }
                        if style.italic {
                            flags.insert(CellFlags::ITALIC);
                        }
                        if style.underline != Underline::None {
                            flags.insert(CellFlags::UNDERLINE);
                        }
                        if style.strikethrough {
                            flags.insert(CellFlags::STRIKETHROUGH);
                        }
                        if style.inverse {
                            flags.insert(CellFlags::INVERSE);
                            std::mem::swap(&mut fg, &mut bg);
                        }
                        if style.invisible {
                            flags.insert(CellFlags::HIDDEN);
                        }
                        if has_hyperlink {
                            flags.insert(CellFlags::HAS_LINK);
                        }
                        match wide {
                            Some(CellWide::Wide) => flags.insert(CellFlags::WIDE),
                            Some(CellWide::SpacerTail | CellWide::SpacerHead) => {
                                flags.insert(CellFlags::WIDE_TAIL);
                            }
                            _ => {}
                        }

                        grapheme_buf.clear();
                        let ch = if cell_handle.graphemes_utf8(&mut grapheme_buf).is_ok() {
                            let mut chars = grapheme_buf.chars();
                            let first = chars.next().unwrap_or(' ');
                            if chars.next().is_some() {
                                flags.insert(CellFlags::HAS_GRAPHEME);
                                graphemes.push((cells.len(), grapheme_buf.as_str().into()));
                            }
                            first
                        } else {
                            ' '
                        };

                        cells.push(GridCell { ch, fg, bg, flags });
                    }
                }
                while col_count < usize::from(cols) {
                    cells.push(GridCell {
                        ch: ' ',
                        fg: default_foreground,
                        bg: default_background,
                        flags: CellFlags::empty(),
                    });
                    col_count += 1;
                }
            }
        }

        let expected = usize::from(cols) * usize::from(rows);
        while cells.len() < expected {
            cells.push(GridCell {
                ch: ' ',
                fg: default_foreground,
                bg: default_background,
                flags: CellFlags::empty(),
            });
        }
        cells.truncate(expected);
        graphemes.retain(|(idx, _)| *idx < expected);

        GridSnapshot {
            cols,
            rows,
            total_lines,
            viewport_top,
            cells,
            graphemes,
            cursor,
            selection: self.selection,
            search_matches: self.search.matches.clone(),
            active_match: self.search.active_index,
            background: default_background,
            cursor_color,
            cursor_text: palette.cursor_text,
            selection_bg: palette.selection_background,
            selection_fg: palette.selection_foreground,
            revision,
        }
    }

    fn modes(&self) -> EmulatorModes {
        EmulatorModes {
            application_cursor: self.terminal.mode(Mode::DECCKM).unwrap_or(false),
            bracketed_paste: self.terminal.mode(Mode::BRACKETED_PASTE).unwrap_or(false),
            cursor_visible: self.terminal.is_cursor_visible().unwrap_or(true),
            alternate_screen: matches!(self.terminal.active_screen(), Ok(Screen::Alternate)),
            mouse_tracking: self.terminal.is_mouse_tracking().unwrap_or(false),
        }
    }

    fn title(&self) -> String {
        self.terminal.title().unwrap_or_default().to_owned()
    }

    fn hyperlink_at(&self, col: u16, viewport_row: u16) -> Option<String> {
        let grid_ref = self
            .terminal
            .grid_ref(Point::Viewport(PointCoordinate {
                x: col,
                y: u32::from(viewport_row),
            }))
            .ok()?;

        let mut buf = vec![0u8; 256];
        let len = match grid_ref.hyperlink_uri(&mut buf) {
            Ok(len) => len,
            Err(Error::OutOfSpace { required }) => {
                buf.resize(required, 0);
                grid_ref.hyperlink_uri(&mut buf).ok()?
            }
            Err(_) => return None,
        };
        if len == 0 {
            return None;
        }
        buf.truncate(len);
        String::from_utf8(buf).ok()
    }

    fn line_text(&self, abs_row: usize) -> String {
        let Ok(y) = u32::try_from(abs_row) else {
            return String::new();
        };
        let cols = self.cols();
        let mut out = String::with_capacity(usize::from(cols));
        let mut char_buf = ['\0'; 8];

        for x in 0..cols {
            let Ok(grid_ref) = self
                .terminal
                .grid_ref(Point::Screen(PointCoordinate { x, y }))
            else {
                break;
            };
            let Ok(cell) = grid_ref.cell() else {
                out.push(' ');
                continue;
            };
            if matches!(cell.wide(), Ok(CellWide::SpacerTail | CellWide::SpacerHead)) {
                continue;
            }
            match grid_ref.graphemes(&mut char_buf) {
                Ok(0) => out.push(' '),
                Ok(n) => {
                    for &ch in &char_buf[..n] {
                        out.push(ch);
                    }
                }
                Err(Error::OutOfSpace { required }) => {
                    let mut big = vec!['\0'; required];
                    if let Ok(n) = grid_ref.graphemes(&mut big) {
                        for &ch in &big[..n] {
                            out.push(ch);
                        }
                    } else {
                        out.push(' ');
                    }
                }
                Err(_) => out.push(' '),
            }
        }

        out.trim_end().to_owned()
    }

    fn all_text(&self) -> String {
        let opts = FormatterOptions::new()
            .with_format(Format::Plain)
            .with_trim(true);
        if let Ok(mut formatter) = Formatter::new(&self.terminal, opts)
            && let Ok(bytes) = formatter.format_alloc(None)
            && let Ok(text) = std::str::from_utf8(&bytes)
        {
            return text.trim_end_matches('\n').to_owned();
        }

        let total = self.total_lines();
        let mut lines: Vec<String> = (0..total).map(|row| self.line_text(row)).collect();
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        lines.join("\n")
    }

    fn set_selection(&mut self, range: Option<SelectionRange>) {
        self.selection = range;
    }

    fn select_all(&mut self) {
        let total = self.total_lines();
        if total == 0 {
            self.selection = None;
            return;
        }
        self.selection = Some(SelectionRange {
            start: GridPoint::new(0, 0),
            end: GridPoint::new(total - 1, self.cols().saturating_sub(1)),
        });
    }

    fn selected_text(&self) -> String {
        let Some(range) = self.selection else {
            return String::new();
        };
        extract_selection_text(range, self.total_lines(), |row| self.line_text(row))
    }

    fn find(&mut self, query: &str, backwards: bool) -> FindResult {
        let total = self.total_lines();
        let lines: Vec<String> = (0..total).map(|row| self.line_text(row)).collect();
        let result = self
            .search
            .find_in_lines(query, backwards, total, |row| lines[row].clone());
        if let Some(current) = result.current {
            self.scroll_abs_row_into_view(current.start.abs_row);
        }
        result
    }

    fn take_events(&mut self) -> Vec<EmulatorEvent> {
        std::mem::take(&mut *self.events.borrow_mut())
    }
}

fn rgb_to_rgba(rgb: RgbColor) -> [u8; 4] {
    [rgb.r, rgb.g, rgb.b, 0xff]
}
