//! Pure-Rust ANSI/VT terminal grid emulator used where libghostty is
//! not built (web, iOS, 32-bit Android).

use std::collections::VecDeque;

use crate::{
    color::ResolvedTerminalPalette,
    emulator::{
        CellFlags, CursorShape, CursorSnapshot, EmulatorBackend, EmulatorEvent, EmulatorModes,
        FindResult, GridCell, GridPoint, GridSnapshot, SearchState, SelectionRange,
        TerminalEmulator, char_display_width, extract_selection_text,
    },
};

/// Color specification stored per cell prior to palette resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum CellColor {
    /// Inherit terminal default foreground/background.
    #[default]
    Default,
    /// 256-color palette index.
    Indexed(u8),
    /// Direct 24-bit RGB color.
    Rgb(u8, u8, u8),
}

impl CellColor {
    fn resolve(self, default_rgba: [u8; 4], palette: &ResolvedTerminalPalette) -> [u8; 4] {
        match self {
            Self::Default => default_rgba,
            Self::Indexed(idx) => palette.palette_256[usize::from(idx)],
            Self::Rgb(r, g, b) => [r, g, b, 0xff],
        }
    }
}

/// Active SGR pen state applied to newly printed characters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct Pen {
    fg: CellColor,
    bg: CellColor,
    flags: CellFlags,
}

/// Single stored cell inside [`PureVtEmulator`].
#[derive(Debug, Clone, PartialEq, Eq)]
struct StoredCell {
    ch: char,
    fg: CellColor,
    bg: CellColor,
    flags: CellFlags,
    hyperlink: Option<u32>,
    /// Combining characters on `ch`, at most [`MAX_MARKS`] of them.
    marks: Option<Box<str>>,
}

impl Default for StoredCell {
    fn default() -> Self {
        Self {
            ch: ' ',
            fg: CellColor::Default,
            bg: CellColor::Default,
            flags: CellFlags::empty(),
            hyperlink: None,
            marks: None,
        }
    }
}

/// The most combining characters one cell keeps (covers ZWJ emoji sequences).
const MAX_MARKS: usize = 16;
/// The most different hyperlinks one screen history names.
const MAX_HYPERLINKS: usize = 4096;

/// Saved cursor state for DECSC / DECRC and alternate-screen transitions.
#[derive(Debug, Clone, Copy, Default)]
struct SavedCursor {
    col: u16,
    row: u16,
    pen: Pen,
}

/// Incremental byte-level VT parser state.
#[derive(Debug, Clone)]
enum ParserState {
    Ground,
    Escape,
    EscapeIntermediate(u8),
    Csi {
        private: Option<u8>,
        params: Vec<u8>,
        intermediates: Vec<u8>,
    },
    Osc {
        buf: Vec<u8>,
        saw_esc: bool,
    },
    Dcs {
        saw_esc: bool,
    },
}

/// Screen buffer (used separately for primary and alternate screens).
#[derive(Debug, Clone)]
struct ScreenBuffer {
    cols: u16,
    rows: u16,
    lines: Vec<Vec<StoredCell>>,
    scroll_top: u16,
    scroll_bottom: u16,
    cursor_col: u16,
    cursor_row: u16,
    pending_wrap: bool,
    saved_cursor: SavedCursor,
}

impl ScreenBuffer {
    fn new(cols: u16, rows: u16) -> Self {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let blank_row = vec![StoredCell::default(); usize::from(cols)];
        Self {
            cols,
            rows,
            lines: vec![blank_row; usize::from(rows)],
            scroll_top: 0,
            scroll_bottom: rows - 1,
            cursor_col: 0,
            cursor_row: 0,
            pending_wrap: false,
            saved_cursor: SavedCursor::default(),
        }
    }

    fn blank_line(&self, bg: CellColor) -> Vec<StoredCell> {
        vec![
            StoredCell {
                bg,
                ..StoredCell::default()
            };
            usize::from(self.cols)
        ]
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        for line in &mut self.lines {
            line.resize(usize::from(cols), StoredCell::default());
        }
        while self.lines.len() < usize::from(rows) {
            self.lines
                .push(vec![StoredCell::default(); usize::from(cols)]);
        }
        if self.lines.len() > usize::from(rows) {
            let excess = self.lines.len() - usize::from(rows);
            self.lines.drain(0..excess);
            self.cursor_row = self
                .cursor_row
                .saturating_sub(u16::try_from(excess).unwrap_or(u16::MAX));
        }
        self.cols = cols;
        self.rows = rows;
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.cursor_col = self.cursor_col.min(cols - 1);
        self.cursor_row = self.cursor_row.min(rows - 1);
        self.pending_wrap = false;
    }

    fn scroll_up_region(&mut self, count: u16, bg: CellColor) -> Vec<Vec<StoredCell>> {
        let top = usize::from(self.scroll_top.min(self.rows - 1));
        let bottom = usize::from(self.scroll_bottom.min(self.rows - 1));
        if top > bottom {
            return Vec::new();
        }
        let region_len = bottom - top + 1;
        let steps = usize::from(count).min(region_len);
        let mut evicted = Vec::with_capacity(steps);
        for _ in 0..steps {
            let removed = self.lines.remove(top);
            if top == 0 && bottom == usize::from(self.rows - 1) {
                evicted.push(removed);
            }
            self.lines.insert(bottom, self.blank_line(bg));
        }
        evicted
    }

    fn scroll_down_region(&mut self, count: u16, bg: CellColor) {
        let top = usize::from(self.scroll_top.min(self.rows - 1));
        let bottom = usize::from(self.scroll_bottom.min(self.rows - 1));
        if top > bottom {
            return;
        }
        let region_len = bottom - top + 1;
        let steps = usize::from(count).min(region_len);
        for _ in 0..steps {
            self.lines.remove(bottom);
            self.lines.insert(top, self.blank_line(bg));
        }
    }
}

/// Complete pure-Rust VT/ANSI terminal emulator.
#[derive(Debug)]
pub(crate) struct PureVtEmulator {
    primary: ScreenBuffer,
    alternate: ScreenBuffer,
    using_alternate: bool,
    scrollback: VecDeque<Vec<StoredCell>>,
    max_scrollback: usize,
    viewport_offset: usize,
    pen: Pen,
    cursor_shape: CursorShape,
    modes: EmulatorModes,
    title: String,
    hyperlinks: Vec<String>,
    active_hyperlink: Option<u32>,
    parser: ParserState,
    /// Whether G0 and G1 are the line drawing set, and whether G1 is in use.
    line_drawing: [bool; 2],
    shifted: bool,
    utf8_buf: [u8; 4],
    utf8_len: usize,
    utf8_expected: usize,
    selection: Option<SelectionRange>,
    search: SearchState,
    events: Vec<EmulatorEvent>,
}

impl PureVtEmulator {
    /// Creates a new pure-Rust emulator sized to `cols` x `rows` with `max_scrollback` history.
    #[must_use]
    pub(crate) fn new(cols: u16, rows: u16, max_scrollback: usize) -> Self {
        let cols = cols.max(1);
        let rows = rows.max(1);
        Self {
            primary: ScreenBuffer::new(cols, rows),
            alternate: ScreenBuffer::new(cols, rows),
            using_alternate: false,
            scrollback: VecDeque::new(),
            max_scrollback,
            viewport_offset: 0,
            pen: Pen::default(),
            cursor_shape: CursorShape::Block,
            modes: EmulatorModes::default(),
            title: String::new(),
            hyperlinks: Vec::new(),
            active_hyperlink: None,
            parser: ParserState::Ground,
            line_drawing: [false; 2],
            shifted: false,
            utf8_buf: [0; 4],
            utf8_len: 0,
            utf8_expected: 0,
            selection: None,
            search: SearchState::default(),
            events: Vec::new(),
        }
    }

    fn active(&self) -> &ScreenBuffer {
        if self.using_alternate {
            &self.alternate
        } else {
            &self.primary
        }
    }

    fn active_mut(&mut self) -> &mut ScreenBuffer {
        if self.using_alternate {
            &mut self.alternate
        } else {
            &mut self.primary
        }
    }

    fn push_scrollback(&mut self, lines: Vec<Vec<StoredCell>>) {
        if self.using_alternate || self.max_scrollback == 0 {
            return;
        }
        for line in lines {
            if self.scrollback.len() >= self.max_scrollback {
                self.scrollback.pop_front();
                if self.viewport_offset > 0 {
                    self.viewport_offset = self.viewport_offset.saturating_sub(1);
                }
            }
            self.scrollback.push_back(line);
        }
        self.viewport_offset = self.viewport_offset.min(self.scrollback.len());
    }

    fn intern_hyperlink(&mut self, uri: &str) -> Option<u32> {
        if uri.is_empty() {
            return None;
        }
        if let Some(existing) = self.hyperlinks.iter().position(|u| u == uri) {
            return u32::try_from(existing).ok();
        }
        if self.hyperlinks.len() >= MAX_HYPERLINKS {
            return None;
        }
        let id = u32::try_from(self.hyperlinks.len()).ok()?;
        self.hyperlinks.push(uri.to_owned());
        Some(id)
    }

    fn process_byte(&mut self, byte: u8) {
        let state = std::mem::replace(&mut self.parser, ParserState::Ground);
        match state {
            ParserState::Ground => self.handle_ground(byte),
            ParserState::Escape => self.handle_escape(byte),
            ParserState::EscapeIntermediate(inter) => self.handle_escape_intermediate(inter, byte),
            ParserState::Csi {
                private,
                params,
                intermediates,
            } => self.handle_csi_byte(private, params, intermediates, byte),
            ParserState::Osc { buf, saw_esc } => self.handle_osc_byte(buf, saw_esc, byte),
            ParserState::Dcs { saw_esc } => self.handle_dcs_byte(saw_esc, byte),
        }
    }

    fn handle_ground(&mut self, byte: u8) {
        if self.utf8_expected > 0 {
            if (byte & 0b1100_0000) == 0b1000_0000 {
                self.utf8_buf[self.utf8_len] = byte;
                self.utf8_len += 1;
                if self.utf8_len == self.utf8_expected {
                    let len = self.utf8_len;
                    self.utf8_len = 0;
                    self.utf8_expected = 0;
                    let buffer = self.utf8_buf;
                    match std::str::from_utf8(&buffer[..len]) {
                        Ok(text) => text.chars().for_each(|ch| self.put_char(ch)),
                        Err(_) => self.put_char(char::REPLACEMENT_CHARACTER),
                    }
                }
                return;
            }
            // The sequence was cut off: say so, then read this byte by itself.
            self.utf8_len = 0;
            self.utf8_expected = 0;
            self.put_char(char::REPLACEMENT_CHARACTER);
        }

        match byte {
            0x1b => {
                self.parser = ParserState::Escape;
            }
            0x07 => self.events.push(EmulatorEvent::Bell),
            0x08 => {
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = scr.cursor_col.saturating_sub(1);
            }
            0x09 => {
                let scr = self.active_mut();
                scr.pending_wrap = false;
                let next_tab = ((scr.cursor_col / 8) + 1) * 8;
                scr.cursor_col = next_tab.min(scr.cols - 1);
            }
            0x0a..=0x0c => self.line_feed(),
            0x0d => {
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = 0;
            }
            0x0e => self.shifted = true,
            0x0f => self.shifted = false,
            0x00..=0x1f | 0x7f => {}
            0x20..=0x7e => {
                let drawing = self.line_drawing[usize::from(self.shifted)];
                self.put_char(if drawing {
                    line_drawing(byte)
                } else {
                    char::from(byte)
                });
            }
            0xc2..=0xdf => {
                self.utf8_buf[0] = byte;
                self.utf8_len = 1;
                self.utf8_expected = 2;
            }
            0xe0..=0xef => {
                self.utf8_buf[0] = byte;
                self.utf8_len = 1;
                self.utf8_expected = 3;
            }
            0xf0..=0xf4 => {
                self.utf8_buf[0] = byte;
                self.utf8_len = 1;
                self.utf8_expected = 4;
            }
            _ => self.put_char(char::REPLACEMENT_CHARACTER),
        }
    }

    fn handle_escape(&mut self, byte: u8) {
        match byte {
            b'[' => {
                self.parser = ParserState::Csi {
                    private: None,
                    params: Vec::new(),
                    intermediates: Vec::new(),
                };
            }
            b']' => {
                self.parser = ParserState::Osc {
                    buf: Vec::new(),
                    saw_esc: false,
                };
            }
            b'P' => {
                self.parser = ParserState::Dcs { saw_esc: false };
            }
            b'(' | b')' | b'*' | b'+' | b'#' => {
                self.parser = ParserState::EscapeIntermediate(byte);
            }
            b'7' => self.save_cursor(),
            b'8' => self.restore_cursor(),
            b'c' => self.reset(),
            b'D' => self.line_feed(),
            b'E' => {
                self.active_mut().cursor_col = 0;
                self.line_feed();
            }
            b'M' => self.reverse_index(),
            _ => {}
        }
    }

    fn handle_escape_intermediate(&mut self, inter: u8, byte: u8) {
        let set = match inter {
            b'(' => 0,
            b')' => 1,
            _ => return,
        };
        match byte {
            b'0' => self.line_drawing[set] = true,
            b'B' => self.line_drawing[set] = false,
            _ => {}
        }
    }

    #[expect(clippy::match_same_arms, reason = "the arms are distinct sequences")]
    fn handle_csi_byte(
        &mut self,
        mut private: Option<u8>,
        mut params: Vec<u8>,
        mut intermediates: Vec<u8>,
        byte: u8,
    ) {
        match byte {
            0x07 => {
                self.events.push(EmulatorEvent::Bell);
                self.parser = ParserState::Csi {
                    private,
                    params,
                    intermediates,
                };
            }
            0x18 | 0x1a => {
                self.parser = ParserState::Ground;
            }
            0x1b => {
                self.parser = ParserState::Escape;
            }
            b'?' | b'>' | b'<' | b'=' if params.is_empty() && private.is_none() => {
                private = Some(byte);
                self.parser = ParserState::Csi {
                    private,
                    params,
                    intermediates,
                };
            }
            b'0'..=b'9' | b';' | b':' => {
                if params.len() < 256 {
                    params.push(byte);
                }
                self.parser = ParserState::Csi {
                    private,
                    params,
                    intermediates,
                };
            }
            0x20..=0x2f => {
                if intermediates.len() < 8 {
                    intermediates.push(byte);
                }
                self.parser = ParserState::Csi {
                    private,
                    params,
                    intermediates,
                };
            }
            0x40..=0x7e => {
                self.dispatch_csi(private, &params, &intermediates, byte);
                self.parser = ParserState::Ground;
            }
            _ => {
                self.parser = ParserState::Ground;
            }
        }
    }

    fn handle_osc_byte(&mut self, mut buf: Vec<u8>, saw_esc: bool, byte: u8) {
        if saw_esc {
            if byte == b'\\' {
                self.dispatch_osc(&buf);
                self.parser = ParserState::Ground;
            } else {
                self.dispatch_osc(&buf);
                self.parser = ParserState::Escape;
                self.handle_escape(byte);
            }
            return;
        }
        match byte {
            0x07 => {
                self.dispatch_osc(&buf);
                self.parser = ParserState::Ground;
            }
            0x1b => {
                self.parser = ParserState::Osc { buf, saw_esc: true };
            }
            _ => {
                if buf.len() < 4096 {
                    buf.push(byte);
                }
                self.parser = ParserState::Osc {
                    buf,
                    saw_esc: false,
                };
            }
        }
    }

    fn handle_dcs_byte(&mut self, saw_esc: bool, byte: u8) {
        if saw_esc && byte == b'\\' {
            self.parser = ParserState::Ground;
        } else if byte == 0x1b {
            self.parser = ParserState::Dcs { saw_esc: true };
        } else {
            self.parser = ParserState::Dcs { saw_esc: false };
        }
    }

    fn put_char(&mut self, ch: char) {
        if self.try_extend_grapheme(ch) {
            return;
        }
        let width = char_display_width(ch);
        if width == 0 {
            self.put_mark(ch);
            return;
        }
        let pen = self.pen;
        let hyperlink = self.active_hyperlink;

        let scr = self.active_mut();
        let cut = width == 2 && scr.cursor_col + 1 >= scr.cols && !scr.pending_wrap;
        if scr.pending_wrap || cut {
            let row = usize::from(scr.cursor_row);
            if let Some(last) = scr.lines.get_mut(row).and_then(|line| line.last_mut()) {
                if cut {
                    *last = StoredCell::default();
                    last.flags.insert(CellFlags::WIDE_TAIL);
                }
                last.flags.insert(CellFlags::WRAPPED);
            }
            scr.cursor_col = 0;
            self.line_feed();
        }

        let mut flags = pen.flags;
        if hyperlink.is_some() {
            flags.insert(CellFlags::HAS_LINK);
        }
        let cell = StoredCell {
            ch,
            fg: pen.fg,
            bg: pen.bg,
            flags,
            hyperlink,
            marks: None,
        };

        let scr = self.active_mut();
        let row = usize::from(scr.cursor_row);
        let col = usize::from(scr.cursor_col);
        if let Some(line) = scr.lines.get_mut(row)
            && col < line.len()
        {
            clear_halves(line, col, col + width);
            line[col] = cell.clone();
            if width == 2 {
                line[col].flags.insert(CellFlags::WIDE);
                if let Some(tail) = line.get_mut(col + 1) {
                    *tail = StoredCell { ch: ' ', ..cell };
                    tail.flags.insert(CellFlags::WIDE_TAIL);
                }
            }
        }

        let advance = u16::try_from(width).unwrap_or(1);
        if scr.cursor_col + advance >= scr.cols {
            scr.cursor_col = scr.cols - 1;
            scr.pending_wrap = true;
        } else {
            scr.cursor_col += advance;
        }
    }

    /// Joins emoji cluster continuations (ZWJ followers, Fitzpatrick skin tones, variation
    /// selector 16, and the second Regional Indicator of a flag pair) onto the previous cell.
    fn try_extend_grapheme(&mut self, ch: char) -> bool {
        let scr = self.active_mut();
        let row = usize::from(scr.cursor_row);
        let after = usize::from(scr.cursor_col) + usize::from(scr.pending_wrap);
        let Some(mut col) = after.checked_sub(1) else {
            return false;
        };
        let Some(line) = scr.lines.get_mut(row) else {
            return false;
        };
        if col >= line.len() {
            return false;
        }
        if line[col].flags.contains(CellFlags::WIDE_TAIL) {
            col = col.saturating_sub(1);
        }
        let prev_ch = line[col].ch;
        let prev_marks = line[col].marks.as_deref().unwrap_or_default();

        let is_skin_tone = matches!(ch, '\u{1f3fb}'..='\u{1f3ff}');
        let is_regional = matches!(ch, '\u{1f1e6}'..='\u{1f1ff}');
        // Only a pictograph joins: a letter or box glyph after a joiner keeps its own cell.
        let prev_ends_zwj = prev_marks.ends_with('\u{200d}')
            && matches!(ch, '\u{2190}'..='\u{24ff}' | '\u{25a0}'..='\u{2bff}' | '\u{1f000}'..='\u{1faff}');
        let completes_flag =
            is_regional && matches!(prev_ch, '\u{1f1e6}'..='\u{1f1ff}') && prev_marks.is_empty();
        let is_vs16 = ch == '\u{fe0f}';

        if !prev_ends_zwj && !is_skin_tone && !completes_flag && !is_vs16 {
            return false;
        }

        if prev_marks.chars().count() < MAX_MARKS {
            let next_marks = format!("{prev_marks}{ch}");
            line[col].marks = Some(next_marks.into_boxed_str());
        }

        // Flag pairs and VS16 emoji widen a 1-column leading cell to 2 columns when room exists.
        if (completes_flag || is_vs16)
            && !line[col].flags.contains(CellFlags::WIDE)
            && col + 1 < line.len()
        {
            clear_halves(line, col + 1, col + 2);
            line[col].flags.insert(CellFlags::WIDE);
            let mut tail = StoredCell {
                ch: ' ',
                marks: None,
                ..line[col].clone()
            };
            tail.flags.remove(CellFlags::WIDE);
            tail.flags.insert(CellFlags::WIDE_TAIL);
            line[col + 1] = tail;
            let new_after = col + 2;
            if new_after >= usize::from(scr.cols) {
                scr.cursor_col = scr.cols - 1;
                scr.pending_wrap = true;
            } else {
                scr.cursor_col = u16::try_from(new_after).unwrap_or(scr.cols - 1);
                scr.pending_wrap = false;
            }
        }
        true
    }

    /// Joins a zero-width character to the one before the cursor, if there is one.
    fn put_mark(&mut self, mark: char) {
        let scr = self.active_mut();
        let row = usize::from(scr.cursor_row);
        let after = usize::from(scr.cursor_col) + usize::from(scr.pending_wrap);
        let Some(line) = scr.lines.get_mut(row) else {
            return;
        };
        let Some(mut col) = after.checked_sub(1) else {
            return;
        };
        if line[col].flags.contains(CellFlags::WIDE_TAIL) {
            col = col.saturating_sub(1);
        }
        let marks = line[col].marks.as_deref().unwrap_or_default();
        if marks.chars().count() < MAX_MARKS {
            let marks = format!("{marks}{mark}");
            line[col].marks = Some(marks.into());
        }
    }

    /// Joins the wrapped rows of the primary screen and its history, and wraps them anew.
    fn reflow(&mut self, cols: u16, rows: u16) {
        let history = self.scrollback.len();
        let screen = &self.primary;
        let cursor_line = history + usize::from(screen.cursor_row);
        let cursor_col = usize::from(screen.cursor_col) + usize::from(screen.pending_wrap);
        let old = self
            .scrollback
            .drain(..)
            .chain(std::mem::take(&mut self.primary.lines));
        let Rewrapped {
            mut lines,
            cursor_row,
            cursor_col,
        } = rewrap(old, usize::from(cols), (cursor_line, cursor_col));

        // Blank rows below both the text and the cursor make room first.
        while lines.len() > cursor_row + 1
            && lines
                .last()
                .is_some_and(|line| line.iter().all(|cell| *cell == StoredCell::default()))
        {
            lines.pop();
        }
        let top = lines
            .len()
            .saturating_sub(usize::from(rows))
            .min(cursor_row);
        self.scrollback = lines.drain(..top).collect();
        while self.scrollback.len() > self.max_scrollback {
            self.scrollback.pop_front();
        }
        lines.resize(
            usize::from(rows),
            vec![StoredCell::default(); usize::from(cols)],
        );

        let screen = &mut self.primary;
        screen.lines = lines;
        screen.cols = cols;
        screen.rows = rows;
        screen.scroll_top = 0;
        screen.scroll_bottom = rows - 1;
        screen.cursor_row = u16::try_from(cursor_row - top).unwrap_or(0).min(rows - 1);
        screen.pending_wrap = cursor_col >= usize::from(cols);
        screen.cursor_col = u16::try_from(cursor_col).unwrap_or(cols).min(cols - 1);
    }

    fn line_feed(&mut self) {
        let bg = self.pen.bg;
        let evicted = {
            let scr = self.active_mut();
            scr.pending_wrap = false;
            if scr.cursor_row == scr.scroll_bottom {
                scr.scroll_up_region(1, bg)
            } else {
                scr.cursor_row = (scr.cursor_row + 1).min(scr.rows - 1);
                Vec::new()
            }
        };
        if !evicted.is_empty() {
            self.push_scrollback(evicted);
        }
    }

    fn reverse_index(&mut self) {
        let bg = self.pen.bg;
        let scr = self.active_mut();
        scr.pending_wrap = false;
        if scr.cursor_row == scr.scroll_top {
            scr.scroll_down_region(1, bg);
        } else {
            scr.cursor_row = scr.cursor_row.saturating_sub(1);
        }
    }

    fn save_cursor(&mut self) {
        let pen = self.pen;
        let scr = self.active_mut();
        scr.saved_cursor = SavedCursor {
            col: scr.cursor_col,
            row: scr.cursor_row,
            pen,
        };
    }

    fn restore_cursor(&mut self) {
        let saved = self.active().saved_cursor;
        let scr = self.active_mut();
        scr.cursor_col = saved.col.min(scr.cols - 1);
        scr.cursor_row = saved.row.min(scr.rows - 1);
        scr.pending_wrap = false;
        self.pen = saved.pen;
    }

    #[expect(clippy::too_many_lines, reason = "one arm per control sequence")]
    fn dispatch_csi(
        &mut self,
        private: Option<u8>,
        raw_params: &[u8],
        intermediates: &[u8],
        final_byte: u8,
    ) {
        if private == Some(b'?') {
            self.dispatch_dec_private(raw_params, final_byte);
            return;
        }
        if intermediates == b" " && final_byte == b'q' {
            let params = parse_csi_params(raw_params);
            self.cursor_shape = match params.first().copied().unwrap_or(0) {
                3 | 4 => CursorShape::Underline,
                5 | 6 => CursorShape::Bar,
                _ => CursorShape::Block,
            };
            return;
        }
        if private.is_some() {
            return;
        }

        let params = parse_csi_params(raw_params);
        let p0 = params.first().copied().unwrap_or(0);
        let p1 = params.get(1).copied().unwrap_or(0);
        let bg = self.pen.bg;

        match final_byte {
            b'A' => {
                let n = p0.max(1);
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_row = scr.cursor_row.saturating_sub(n);
            }
            b'B' => {
                let n = p0.max(1);
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_row = scr.cursor_row.saturating_add(n).min(scr.rows - 1);
            }
            b'C' => {
                let n = p0.max(1);
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = scr.cursor_col.saturating_add(n).min(scr.cols - 1);
            }
            b'D' => {
                let n = p0.max(1);
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = scr.cursor_col.saturating_sub(n);
            }
            b'E' => {
                let n = p0.max(1);
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = 0;
                scr.cursor_row = scr.cursor_row.saturating_add(n).min(scr.rows - 1);
            }
            b'F' => {
                let n = p0.max(1);
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = 0;
                scr.cursor_row = scr.cursor_row.saturating_sub(n);
            }
            b'G' => {
                let col = p0.max(1) - 1;
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_col = col.min(scr.cols - 1);
            }
            b'H' | b'f' => {
                let row = p0.max(1) - 1;
                let col = p1.max(1) - 1;
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_row = row.min(scr.rows - 1);
                scr.cursor_col = col.min(scr.cols - 1);
            }
            b'd' => {
                let row = p0.max(1) - 1;
                let scr = self.active_mut();
                scr.pending_wrap = false;
                scr.cursor_row = row.min(scr.rows - 1);
            }
            b'J' => self.erase_display(p0, bg),
            b'K' => self.erase_line(p0, bg),
            b'X' => {
                let count = usize::from(p0.max(1));
                let scr = self.active_mut();
                let row = usize::from(scr.cursor_row);
                let col = usize::from(scr.cursor_col);
                if let Some(line) = scr.lines.get_mut(row) {
                    let end = (col + count).min(line.len());
                    for cell in &mut line[col..end] {
                        *cell = StoredCell {
                            bg,
                            ..StoredCell::default()
                        };
                    }
                }
            }
            b'L' => {
                let count = p0.max(1);
                let scr = self.active_mut();
                if scr.cursor_row >= scr.scroll_top && scr.cursor_row <= scr.scroll_bottom {
                    let saved_top = scr.scroll_top;
                    scr.scroll_top = scr.cursor_row;
                    scr.scroll_down_region(count, bg);
                    scr.scroll_top = saved_top;
                }
            }
            b'M' => {
                let count = p0.max(1);
                let scr = self.active_mut();
                if scr.cursor_row >= scr.scroll_top && scr.cursor_row <= scr.scroll_bottom {
                    let saved_top = scr.scroll_top;
                    scr.scroll_top = scr.cursor_row;
                    let _ = scr.scroll_up_region(count, bg);
                    scr.scroll_top = saved_top;
                }
            }
            b'P' => {
                let count = usize::from(p0.max(1));
                let scr = self.active_mut();
                let row = usize::from(scr.cursor_row);
                let col = usize::from(scr.cursor_col);
                if let Some(line) = scr.lines.get_mut(row) {
                    let remove_end = (col + count).min(line.len());
                    let removed = remove_end - col;
                    line.drain(col..remove_end);
                    for _ in 0..removed {
                        line.push(StoredCell {
                            bg,
                            ..StoredCell::default()
                        });
                    }
                }
            }
            b'@' => {
                let count = usize::from(p0.max(1));
                let scr = self.active_mut();
                let row = usize::from(scr.cursor_row);
                let col = usize::from(scr.cursor_col);
                if let Some(line) = scr.lines.get_mut(row) {
                    let width = line.len();
                    for _ in 0..count.min(width.saturating_sub(col)) {
                        line.insert(
                            col,
                            StoredCell {
                                bg,
                                ..StoredCell::default()
                            },
                        );
                        line.pop();
                    }
                }
            }
            b'S' => {
                let evicted = self.active_mut().scroll_up_region(p0.max(1), bg);
                self.push_scrollback(evicted);
            }
            b'T' => {
                self.active_mut().scroll_down_region(p0.max(1), bg);
            }
            b'r' => {
                let scr = self.active_mut();
                let top = p0.max(1).saturating_sub(1);
                let bottom = if p1 == 0 {
                    scr.rows - 1
                } else {
                    p1.saturating_sub(1).min(scr.rows - 1)
                };
                if top < bottom {
                    scr.scroll_top = top;
                    scr.scroll_bottom = bottom;
                    scr.cursor_col = 0;
                    scr.cursor_row = 0;
                    scr.pending_wrap = false;
                }
            }
            b'm' => self.apply_sgr(raw_params),
            b's' => self.save_cursor(),
            b'u' => self.restore_cursor(),
            b'n' => match p0 {
                5 => self
                    .events
                    .push(EmulatorEvent::PtyWrite(b"\x1b[0n".to_vec())),
                6 => {
                    let scr = self.active();
                    let reply = format!("\x1b[{};{}R", scr.cursor_row + 1, scr.cursor_col + 1);
                    self.events
                        .push(EmulatorEvent::PtyWrite(reply.into_bytes()));
                }
                _ => {}
            },
            b'c' if p0 == 0 => {
                self.events
                    .push(EmulatorEvent::PtyWrite(b"\x1b[?62;22c".to_vec()));
            }
            _ => {}
        }
    }

    fn dispatch_dec_private(&mut self, raw_params: &[u8], final_byte: u8) {
        let enable = match final_byte {
            b'h' => true,
            b'l' => false,
            _ => return,
        };
        for mode in parse_csi_params(raw_params) {
            match mode {
                1 => self.modes.application_cursor = enable,
                25 => self.modes.cursor_visible = enable,
                47 | 1047 => self.set_alternate_screen(enable, false),
                1049 => self.set_alternate_screen(enable, true),
                1000 | 1002 | 1003 | 1006 => self.modes.mouse_tracking = enable,
                2004 => self.modes.bracketed_paste = enable,
                _ => {}
            }
        }
    }

    fn set_alternate_screen(&mut self, enable: bool, save_cursor: bool) {
        if enable == self.using_alternate {
            return;
        }
        if enable {
            if save_cursor {
                self.save_cursor();
            }
            self.using_alternate = true;
            self.modes.alternate_screen = true;
            let cols = self.primary.cols;
            let rows = self.primary.rows;
            self.alternate = ScreenBuffer::new(cols, rows);
            self.viewport_offset = 0;
        } else {
            self.using_alternate = false;
            self.modes.alternate_screen = false;
            if save_cursor {
                self.restore_cursor();
            }
        }
    }

    fn erase_display(&mut self, mode: u16, bg: CellColor) {
        let blank = || StoredCell {
            bg,
            ..StoredCell::default()
        };
        match mode {
            0 => {
                let scr = self.active_mut();
                let row = usize::from(scr.cursor_row);
                let col = usize::from(scr.cursor_col);
                if let Some(line) = scr.lines.get_mut(row) {
                    for cell in &mut line[col..] {
                        *cell = blank();
                    }
                }
                for line in scr.lines.iter_mut().skip(row + 1) {
                    for cell in line {
                        *cell = blank();
                    }
                }
            }
            1 => {
                let scr = self.active_mut();
                let row = usize::from(scr.cursor_row);
                let col = usize::from(scr.cursor_col);
                for line in scr.lines.iter_mut().take(row) {
                    for cell in line {
                        *cell = blank();
                    }
                }
                if let Some(line) = scr.lines.get_mut(row) {
                    let end = (col + 1).min(line.len());
                    for cell in &mut line[..end] {
                        *cell = blank();
                    }
                }
            }
            2 => {
                let scr = self.active_mut();
                for line in &mut scr.lines {
                    for cell in line {
                        *cell = blank();
                    }
                }
            }
            3 => {
                self.scrollback.clear();
                self.viewport_offset = 0;
                let scr = self.active_mut();
                for line in &mut scr.lines {
                    for cell in line {
                        *cell = blank();
                    }
                }
            }
            _ => {}
        }
    }

    fn erase_line(&mut self, mode: u16, bg: CellColor) {
        let blank = || StoredCell {
            bg,
            ..StoredCell::default()
        };
        let scr = self.active_mut();
        let row = usize::from(scr.cursor_row);
        let col = usize::from(scr.cursor_col);
        let Some(line) = scr.lines.get_mut(row) else {
            return;
        };
        match mode {
            0 => {
                for cell in &mut line[col..] {
                    *cell = blank();
                }
            }
            1 => {
                let end = (col + 1).min(line.len());
                for cell in &mut line[..end] {
                    *cell = blank();
                }
            }
            2 => {
                for cell in line {
                    *cell = blank();
                }
            }
            _ => {}
        }
    }

    fn apply_sgr(&mut self, raw_params: &[u8]) {
        if raw_params.is_empty() {
            self.pen = Pen::default();
            return;
        }
        let Ok(param_str) = std::str::from_utf8(raw_params) else {
            return;
        };
        let tokens: Vec<&str> = param_str.split(';').collect();
        let mut idx = 0usize;
        while idx < tokens.len() {
            let token = tokens[idx];
            if token.contains(':') {
                let sub: Vec<u16> = token.split(':').map(parse_u16_or_zero).collect();
                match sub.first().copied().unwrap_or(0) {
                    38 => {
                        if let Some(color) = parse_extended_sgr_colon(&sub) {
                            self.pen.fg = color;
                        }
                    }
                    48 => {
                        if let Some(color) = parse_extended_sgr_colon(&sub) {
                            self.pen.bg = color;
                        }
                    }
                    4 => {
                        if sub.get(1).copied().unwrap_or(1) == 0 {
                            self.pen.flags.remove(CellFlags::UNDERLINE);
                        } else {
                            self.pen.flags.insert(CellFlags::UNDERLINE);
                        }
                    }
                    _ => {}
                }
                idx += 1;
                continue;
            }

            let code = parse_u16_or_zero(token);
            match code {
                0 => self.pen = Pen::default(),
                1 => self.pen.flags.insert(CellFlags::BOLD),
                2 => self.pen.flags.insert(CellFlags::DIM),
                3 => self.pen.flags.insert(CellFlags::ITALIC),
                4 | 21 => self.pen.flags.insert(CellFlags::UNDERLINE),
                7 => self.pen.flags.insert(CellFlags::INVERSE),
                8 => self.pen.flags.insert(CellFlags::HIDDEN),
                9 => self.pen.flags.insert(CellFlags::STRIKETHROUGH),
                22 => {
                    self.pen.flags.remove(CellFlags::BOLD);
                    self.pen.flags.remove(CellFlags::DIM);
                }
                23 => self.pen.flags.remove(CellFlags::ITALIC),
                24 => self.pen.flags.remove(CellFlags::UNDERLINE),
                27 => self.pen.flags.remove(CellFlags::INVERSE),
                28 => self.pen.flags.remove(CellFlags::HIDDEN),
                29 => self.pen.flags.remove(CellFlags::STRIKETHROUGH),
                30..=37 => {
                    self.pen.fg = CellColor::Indexed(u8::try_from(code - 30).unwrap_or(7));
                }
                38 => {
                    let (color, consumed) = parse_extended_sgr_semicolon(&tokens[idx..]);
                    if let Some(c) = color {
                        self.pen.fg = c;
                    }
                    idx += consumed;
                    continue;
                }
                39 => self.pen.fg = CellColor::Default,
                40..=47 => {
                    self.pen.bg = CellColor::Indexed(u8::try_from(code - 40).unwrap_or(0));
                }
                48 => {
                    let (color, consumed) = parse_extended_sgr_semicolon(&tokens[idx..]);
                    if let Some(c) = color {
                        self.pen.bg = c;
                    }
                    idx += consumed;
                    continue;
                }
                49 => self.pen.bg = CellColor::Default,
                90..=97 => {
                    self.pen.fg = CellColor::Indexed(u8::try_from(code - 90 + 8).unwrap_or(15));
                }
                100..=107 => {
                    self.pen.bg = CellColor::Indexed(u8::try_from(code - 100 + 8).unwrap_or(8));
                }
                _ => {}
            }
            idx += 1;
        }
    }

    fn dispatch_osc(&mut self, buf: &[u8]) {
        let Ok(raw) = std::str::from_utf8(buf) else {
            return;
        };
        let Some((cmd, payload)) = raw.split_once(';') else {
            return;
        };
        match cmd {
            "0" | "2" => {
                if self.title != payload {
                    payload.clone_into(&mut self.title);
                    self.events
                        .push(EmulatorEvent::TitleChange(self.title.clone()));
                }
            }
            "8" => {
                if let Some((_params, uri)) = payload.split_once(';') {
                    self.active_hyperlink = self.intern_hyperlink(uri);
                }
            }
            _ => {}
        }
    }

    fn line_slice(&self, abs_row: usize) -> Option<&[StoredCell]> {
        if self.using_alternate {
            return self.alternate.lines.get(abs_row).map(Vec::as_slice);
        }
        let sb_len = self.scrollback.len();
        if abs_row < sb_len {
            self.scrollback.get(abs_row).map(Vec::as_slice)
        } else {
            self.primary.lines.get(abs_row - sb_len).map(Vec::as_slice)
        }
    }

    fn viewport_top(&self) -> usize {
        if self.using_alternate {
            0
        } else {
            self.scrollback.len().saturating_sub(self.viewport_offset)
        }
    }

    fn scroll_abs_row_into_view(&mut self, abs_row: usize) {
        if self.using_alternate {
            return;
        }
        let rows = usize::from(self.primary.rows);
        let total = self.total_lines();
        let max_top = total.saturating_sub(rows);
        let top = self.viewport_top();
        if abs_row < top {
            let desired_top = abs_row.min(max_top);
            self.viewport_offset = self.scrollback.len().saturating_sub(desired_top);
        } else if abs_row >= top + rows {
            let desired_top = abs_row.saturating_sub(rows.saturating_sub(1)).min(max_top);
            self.viewport_offset = self.scrollback.len().saturating_sub(desired_top);
        }
    }
}

impl TerminalEmulator for PureVtEmulator {
    fn backend(&self) -> EmulatorBackend {
        EmulatorBackend::PureRust
    }

    fn feed(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.process_byte(byte);
        }
    }

    fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        self.reflow(cols, rows);
        self.alternate.resize(cols, rows);
        self.viewport_offset = self.viewport_offset.min(self.scrollback.len());
    }

    fn reset(&mut self) {
        let cols = self.primary.cols;
        let rows = self.primary.rows;
        self.primary = ScreenBuffer::new(cols, rows);
        self.alternate = ScreenBuffer::new(cols, rows);
        self.using_alternate = false;
        self.scrollback.clear();
        self.viewport_offset = 0;
        self.pen = Pen::default();
        self.cursor_shape = CursorShape::Block;
        self.modes = EmulatorModes::default();
        self.active_hyperlink = None;
        self.hyperlinks.clear();
        self.parser = ParserState::Ground;
        self.line_drawing = [false; 2];
        self.shifted = false;
        self.utf8_len = 0;
        self.utf8_expected = 0;
        self.selection = None;
        self.search.clear();
    }

    fn cols(&self) -> u16 {
        self.active().cols
    }

    fn rows(&self) -> u16 {
        self.active().rows
    }

    fn scrollback_len(&self) -> usize {
        if self.using_alternate {
            0
        } else {
            self.scrollback.len()
        }
    }

    fn total_lines(&self) -> usize {
        self.scrollback_len() + usize::from(self.rows())
    }

    fn viewport_offset(&self) -> usize {
        if self.using_alternate {
            0
        } else {
            self.viewport_offset
        }
    }

    fn scroll_viewport(&mut self, delta: isize) {
        if self.using_alternate {
            return;
        }
        let max_offset = self.scrollback.len();
        if delta < 0 {
            let up = delta.unsigned_abs();
            self.viewport_offset = self.viewport_offset.saturating_add(up).min(max_offset);
        } else {
            let down = delta.unsigned_abs();
            self.viewport_offset = self.viewport_offset.saturating_sub(down);
        }
    }

    fn scroll_to_end(&mut self) {
        self.viewport_offset = 0;
    }

    fn snapshot(&mut self, palette: &ResolvedTerminalPalette, revision: u64) -> GridSnapshot {
        let cols = self.cols();
        let rows = self.rows();
        let viewport_top = self.viewport_top();
        let mut cells = Vec::with_capacity(usize::from(cols) * usize::from(rows));
        let mut graphemes: Vec<(usize, Box<str>)> = Vec::new();

        for row in 0..usize::from(rows) {
            let abs_row = viewport_top + row;
            let line = self.line_slice(abs_row);
            for col in 0..usize::from(cols) {
                if let Some(cell) = line.and_then(|l| l.get(col)) {
                    let mut fg = cell.fg.resolve(palette.foreground, palette);
                    let mut bg = cell.bg.resolve(palette.background, palette);
                    if cell.flags.contains(CellFlags::INVERSE) {
                        std::mem::swap(&mut fg, &mut bg);
                    }
                    let mut flags = cell.flags;
                    if let Some(marks) = cell.marks.as_deref()
                        && !marks.is_empty()
                    {
                        flags.insert(CellFlags::HAS_GRAPHEME);
                        let mut cluster = String::with_capacity(cell.ch.len_utf8() + marks.len());
                        cluster.push(cell.ch);
                        cluster.push_str(marks);
                        graphemes.push((cells.len(), cluster.into_boxed_str()));
                    }
                    cells.push(GridCell {
                        ch: cell.ch,
                        fg,
                        bg,
                        flags,
                    });
                } else {
                    cells.push(GridCell {
                        ch: ' ',
                        fg: palette.foreground,
                        bg: palette.background,
                        flags: CellFlags::empty(),
                    });
                }
            }
        }

        let scr = self.active();
        let cursor_visible = self.modes.cursor_visible && self.viewport_offset() == 0;
        let cursor = CursorSnapshot {
            col: scr.cursor_col.min(cols - 1),
            row: scr.cursor_row.min(rows - 1),
            visible: cursor_visible,
            shape: self.cursor_shape,
        };

        GridSnapshot {
            cols,
            rows,
            total_lines: self.total_lines(),
            viewport_top,
            cells,
            graphemes,
            cursor,
            selection: self.selection,
            search_matches: self.search.matches.clone(),
            active_match: self.search.active_index,
            background: palette.background,
            cursor_color: palette.cursor,
            cursor_text: palette.cursor_text,
            selection_bg: palette.selection_background,
            selection_fg: palette.selection_foreground,
            revision,
        }
    }

    fn modes(&self) -> EmulatorModes {
        self.modes
    }

    fn title(&self) -> String {
        self.title.clone()
    }

    fn hyperlink_at(&self, col: u16, viewport_row: u16) -> Option<String> {
        let abs_row = self.viewport_top() + usize::from(viewport_row);
        let cell = self.line_slice(abs_row)?.get(usize::from(col))?;
        let id = cell.hyperlink?;
        self.hyperlinks.get(usize::try_from(id).ok()?).cloned()
    }

    fn line_text(&self, abs_row: usize) -> String {
        let Some(line) = self.line_slice(abs_row) else {
            return String::new();
        };
        let mut out = String::with_capacity(line.len());
        for cell in line {
            if cell.flags.contains(CellFlags::WIDE_TAIL) {
                continue;
            }
            out.push(cell.ch);
            out.push_str(cell.marks.as_deref().unwrap_or_default());
        }
        out.trim_end().to_owned()
    }

    fn all_text(&self) -> String {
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
        let end_col = self.cols().saturating_sub(1);
        self.selection = Some(SelectionRange {
            start: GridPoint::new(0, 0),
            end: GridPoint::new(total - 1, end_col),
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
        let snapshot_lines: Vec<String> = (0..total).map(|row| self.line_text(row)).collect();
        let result = self
            .search
            .find_in_lines(query, backwards, total, |row| snapshot_lines[row].clone());
        if let Some(current) = result.current {
            self.scroll_abs_row_into_view(current.start.abs_row);
        }
        result
    }

    fn take_events(&mut self) -> Vec<EmulatorEvent> {
        std::mem::take(&mut self.events)
    }
}

fn parse_csi_params(raw: &[u8]) -> Vec<u16> {
    let Ok(s) = std::str::from_utf8(raw) else {
        return Vec::new();
    };
    if s.is_empty() {
        return Vec::new();
    }
    s.split(';').map(parse_u16_or_zero).collect()
}

/// The DEC special graphics set, which programs draw boxes with.
fn line_drawing(byte: u8) -> char {
    const DRAWN: [char; 32] = [
        ' ', '◆', '▒', '␉', '␌', '␍', '␊', '°', '±', '␤', '␋', '┘', '┐', '┌', '└', '┼', '⎺', '⎻',
        '─', '⎼', '⎽', '├', '┤', '┴', '┬', '│', '≤', '≥', 'π', '≠', '£', '·',
    ];
    match byte {
        b'_'..=b'~' => DRAWN[usize::from(byte - b'_')],
        _ => char::from(byte),
    }
}

/// A number too large stays the largest, as other terminals read it.
fn parse_u16_or_zero(token: &str) -> u16 {
    if !token.bytes().all(|byte| byte.is_ascii_digit()) {
        return 0;
    }
    token.bytes().fold(0_u16, |number, digit| {
        number
            .saturating_mul(10)
            .saturating_add(u16::from(digit - b'0'))
    })
}

/// Blanks what is left of wide characters that writing `start..end` cuts in two.
fn clear_halves(line: &mut [StoredCell], start: usize, end: usize) {
    if start > 0 && line[start].flags.contains(CellFlags::WIDE_TAIL) {
        line[start - 1] = StoredCell::default();
    }
    if let Some(cell) = line.get_mut(end)
        && cell.flags.contains(CellFlags::WIDE_TAIL)
    {
        *cell = StoredCell::default();
    }
}

/// Lines wrapped to a new width, and where the cursor went.
struct Rewrapped {
    lines: Vec<Vec<StoredCell>>,
    cursor_row: usize,
    cursor_col: usize,
}

/// Wraps to `cols` what `old` holds; `cursor` is the row and column of the cursor in `old`.
fn rewrap(
    old: impl Iterator<Item = Vec<StoredCell>>,
    cols: usize,
    cursor: (usize, usize),
) -> Rewrapped {
    let mut out = Rewrapped {
        lines: Vec::new(),
        cursor_row: 0,
        cursor_col: 0,
    };
    let mut logical: Vec<StoredCell> = Vec::new();
    let mut cursor_at = None;
    for (index, mut line) in old.enumerate() {
        if index == cursor.0 {
            cursor_at = Some(logical.len() + cursor.1);
        }
        let wrapped = line
            .last()
            .is_some_and(|cell| cell.flags.contains(CellFlags::WRAPPED));
        if wrapped {
            if let Some(last) = line.last_mut() {
                last.flags.remove(CellFlags::WRAPPED);
            }
            // The filler left where a wide character did not fit is not part of the text.
            if line
                .last()
                .is_some_and(|cell| cell.flags.contains(CellFlags::WIDE_TAIL) && cell.ch == ' ')
                && line.len() > 1
                && !line[line.len() - 2].flags.contains(CellFlags::WIDE)
            {
                line.pop();
            }
            logical.append(&mut line);
            continue;
        }
        let kept = line
            .iter()
            .rposition(|cell| *cell != StoredCell::default())
            .map_or(0, |last| last + 1);
        line.truncate(kept);
        logical.append(&mut line);
        wrap_line(
            &std::mem::take(&mut logical),
            cols,
            cursor_at.take(),
            &mut out,
        );
    }
    if !logical.is_empty() || cursor_at.is_some() {
        wrap_line(&logical, cols, cursor_at, &mut out);
    }
    out
}

/// Appends the rows of one line of text, noting where offset `cursor` of it lands.
fn wrap_line(cells: &[StoredCell], cols: usize, cursor: Option<usize>, out: &mut Rewrapped) {
    let mut start = 0;
    loop {
        let mut end = (start + cols).min(cells.len());
        // A wide character is not cut: it begins the next row.
        if end < cells.len() && end > start + 1 && cells[end - 1].flags.contains(CellFlags::WIDE) {
            end -= 1;
        }
        let last = end >= cells.len();
        if let Some(at) = cursor
            && at >= start
            && (at < end || last)
        {
            out.cursor_row = out.lines.len();
            out.cursor_col = (at - start).min(cols);
        }
        let mut row = cells[start..end].to_vec();
        let filler = row.len() < cols && !last;
        row.resize(cols, StoredCell::default());
        if !last && let Some(cell) = row.last_mut() {
            if filler {
                cell.flags.insert(CellFlags::WIDE_TAIL);
            }
            cell.flags.insert(CellFlags::WRAPPED);
        }
        out.lines.push(row);
        if last {
            return;
        }
        start = end;
    }
}

fn parse_extended_sgr_semicolon(tokens: &[&str]) -> (Option<CellColor>, usize) {
    let mode = tokens.get(1).copied().map(parse_u16_or_zero);
    match mode {
        Some(5) => {
            if let Some(idx) = tokens.get(2).copied().map(parse_u16_or_zero) {
                let clamped = u8::try_from(idx.min(255)).unwrap_or(255);
                return (Some(CellColor::Indexed(clamped)), 3);
            }
            (None, 2.min(tokens.len()))
        }
        Some(2) => {
            if tokens.len() >= 5 {
                let r = u8::try_from(parse_u16_or_zero(tokens[2]).min(255)).unwrap_or(255);
                let g = u8::try_from(parse_u16_or_zero(tokens[3]).min(255)).unwrap_or(255);
                let b = u8::try_from(parse_u16_or_zero(tokens[4]).min(255)).unwrap_or(255);
                return (Some(CellColor::Rgb(r, g, b)), 5);
            }
            (None, tokens.len())
        }
        _ => (None, 1),
    }
}

fn parse_extended_sgr_colon(sub: &[u16]) -> Option<CellColor> {
    match sub.get(1).copied() {
        Some(5) => {
            let idx = sub.get(2).copied()?;
            Some(CellColor::Indexed(
                u8::try_from(idx.min(255)).unwrap_or(255),
            ))
        }
        Some(2) => {
            // Support both `38:2:R:G:B` and ITU T.416 `38:2:colorspace:R:G:B`.
            let offset = if sub.len() >= 6 { 3 } else { 2 };
            let r = u8::try_from(sub.get(offset).copied()?.min(255)).unwrap_or(255);
            let g = u8::try_from(sub.get(offset + 1).copied()?.min(255)).unwrap_or(255);
            let b = u8::try_from(sub.get(offset + 2).copied()?.min(255)).unwrap_or(255);
            Some(CellColor::Rgb(r, g, b))
        }
        _ => None,
    }
}
