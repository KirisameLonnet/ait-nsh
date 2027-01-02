//! Unified terminal emulator abstraction supporting both `libghostty-vt` and a pure-Rust VT grid.

#[cfg(all(
    all(target_pointer_width = "64", not(target_os = "ios")),
    feature = "ghostty"
))]
pub(crate) mod ghostty;
pub(crate) mod pure;

use unicode_width::UnicodeWidthChar;

use crate::color::ResolvedTerminalPalette;

/// Which VT engine backs a [`TerminalEmulator`] instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(test), expect(dead_code, reason = "read by the tests"))]
pub(crate) enum EmulatorBackend {
    /// Native `libghostty-vt` C/Zig VT engine.
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    Ghostty,
    /// Built-in pure-Rust ANSI/VT grid emulator.
    PureRust,
}

/// Bitflag attributes for a single rendered terminal cell.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct CellFlags(u16);

impl CellFlags {
    /// Bold text weight.
    pub(crate) const BOLD: u16 = 1 << 0;
    /// Faint / dimmed foreground.
    pub(crate) const DIM: u16 = 1 << 1;
    /// Italic slant.
    pub(crate) const ITALIC: u16 = 1 << 2;
    /// Underline decoration.
    pub(crate) const UNDERLINE: u16 = 1 << 3;
    /// Strikethrough decoration.
    pub(crate) const STRIKETHROUGH: u16 = 1 << 4;
    /// Foreground and background swapped.
    pub(crate) const INVERSE: u16 = 1 << 5;
    /// Concealed / invisible glyph.
    pub(crate) const HIDDEN: u16 = 1 << 6;
    /// Leading cell of a double-width glyph.
    pub(crate) const WIDE: u16 = 1 << 7;
    /// Trailing spacer cell of a double-width glyph (skip glyph draw).
    pub(crate) const WIDE_TAIL: u16 = 1 << 8;
    /// Cell belongs to an OSC 8 hyperlink.
    pub(crate) const HAS_LINK: u16 = 1 << 9;
    /// Last cell of a row whose line goes on in the next one (the pure engine's, for reflow).
    pub(crate) const WRAPPED: u16 = 1 << 10;
    /// Cell has a multi-codepoint grapheme cluster stored in [`GridSnapshot::graphemes`].
    pub(crate) const HAS_GRAPHEME: u16 = 1 << 11;

    /// Empty flag set.
    #[must_use]
    pub(crate) const fn empty() -> Self {
        Self(0)
    }

    /// Sets `mask` bits.
    pub(crate) fn insert(&mut self, mask: u16) {
        self.0 |= mask;
    }

    /// Clears `mask` bits.
    pub(crate) fn remove(&mut self, mask: u16) {
        self.0 &= !mask;
    }

    /// Returns `true` when all bits in `mask` are set.
    #[must_use]
    pub(crate) const fn contains(self, mask: u16) -> bool {
        (self.0 & mask) == mask
    }
}

/// Visual shape of the terminal cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum CursorShape {
    /// Filled block cursor.
    #[default]
    Block,
    /// Horizontal underline cursor.
    Underline,
    /// Vertical bar cursor.
    Bar,
    /// Hollow outline block cursor.
    HollowBlock,
}

/// Snapshot of cursor placement and visibility within the current viewport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct CursorSnapshot {
    /// Zero-based column within the viewport.
    pub(crate) col: u16,
    /// Zero-based row within the viewport.
    pub(crate) row: u16,
    /// Whether the cursor is visible in the current viewport.
    pub(crate) visible: bool,
    /// Visual shape requested by the program.
    pub(crate) shape: CursorShape,
}

/// One resolved cell in a [`GridSnapshot`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GridCell {
    /// Primary display character (`' '` for blank cells).
    pub(crate) ch: char,
    /// Resolved foreground RGBA8 color (before selection/cursor overrides).
    pub(crate) fg: [u8; 4],
    /// Resolved background RGBA8 color (before selection/cursor overrides).
    pub(crate) bg: [u8; 4],
    /// Styling and layout flags.
    pub(crate) flags: CellFlags,
}

/// Absolute coordinate in the terminal buffer (scrollback + active screen).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub(crate) struct GridPoint {
    /// Zero-based absolute row (0 = oldest scrollback line).
    pub(crate) abs_row: usize,
    /// Zero-based column within the row.
    pub(crate) col: u16,
}

impl GridPoint {
    /// Constructs a new grid coordinate.
    #[must_use]
    pub(crate) const fn new(abs_row: usize, col: u16) -> Self {
        Self { abs_row, col }
    }
}

/// Inclusive cell range representing a text selection or search match.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SelectionRange {
    /// Anchor coordinate where selection started.
    pub(crate) start: GridPoint,
    /// Active end coordinate (inclusive).
    pub(crate) end: GridPoint,
}

impl SelectionRange {
    /// Returns `(lo, hi)` ordered lexicographically.
    #[must_use]
    pub(crate) fn ordered(self) -> (GridPoint, GridPoint) {
        if self.start <= self.end {
            (self.start, self.end)
        } else {
            (self.end, self.start)
        }
    }

    /// Returns `true` when `(abs_row, col)` falls within this inclusive range.
    #[must_use]
    pub(crate) fn contains(self, abs_row: usize, col: u16) -> bool {
        let (lo, hi) = self.ordered();
        let point = GridPoint::new(abs_row, col);
        point >= lo && point <= hi
    }
}

/// Result returned by [`TerminalEmulator::find`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct FindResult {
    /// Total number of matches across scrollback and active screen.
    pub(crate) total: u32,
    /// Index of the focused match inside the match list, if any.
    pub(crate) current_index: Option<usize>,
    /// Cell range of the focused match, if any.
    pub(crate) current: Option<SelectionRange>,
}

/// Active VT input/display modes reported by the emulator.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each is one mode of the terminal"
)]
pub(crate) struct EmulatorModes {
    /// DECCKM: arrow keys emit `ESC O A..D` instead of `ESC [ A..D`.
    pub(crate) application_cursor: bool,
    /// Mode 2004: wrap paste payloads in `ESC [ 200~` .. `ESC [ 201~`.
    pub(crate) bracketed_paste: bool,
    /// DECTCEM: cursor visibility flag.
    pub(crate) cursor_visible: bool,
    /// Alternate screen buffer is active.
    pub(crate) alternate_screen: bool,
    /// Program enabled mouse tracking.
    pub(crate) mouse_tracking: bool,
}

impl Default for EmulatorModes {
    fn default() -> Self {
        Self {
            application_cursor: false,
            bracketed_paste: false,
            cursor_visible: true,
            alternate_screen: false,
            mouse_tracking: false,
        }
    }
}

/// Side-effect event emitted while processing VT output bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum EmulatorEvent {
    /// OSC 0 or OSC 2 updated the terminal title.
    TitleChange(String),
    /// BEL (0x07) was received.
    Bell,
    /// Emulator generated a response payload to write back to the PTY (e.g. DSR/DA).
    PtyWrite(Vec<u8>),
}

/// Immutable, `Send + Sync` render snapshot shared between the engine thread and GPU renderer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct GridSnapshot {
    /// Visible columns.
    pub(crate) cols: u16,
    /// Visible rows.
    pub(crate) rows: u16,
    /// Total lines (scrollback + active screen).
    pub(crate) total_lines: usize,
    /// Absolute row index corresponding to viewport row 0.
    pub(crate) viewport_top: usize,
    /// Flat row-major viewport cells (`usize::from(cols) * usize::from(rows)`).
    pub(crate) cells: Vec<GridCell>,
    /// Multi-codepoint UTF-8 grapheme clusters for cells with [`CellFlags::HAS_GRAPHEME`],
    /// sorted by flat cell index. Empty on ordinary single-scalar screens.
    pub(crate) graphemes: Vec<(usize, Box<str>)>,
    /// Cursor placement in viewport coordinates.
    pub(crate) cursor: CursorSnapshot,
    /// Active selection range, if any.
    pub(crate) selection: Option<SelectionRange>,
    /// Active search matches.
    pub(crate) search_matches: Vec<SelectionRange>,
    /// Index of the active match inside `search_matches`.
    pub(crate) active_match: Option<usize>,
    /// Default background color for clearing the frame.
    pub(crate) background: [u8; 4],
    /// Cursor fill/border color.
    pub(crate) cursor_color: [u8; 4],
    /// Text color drawn on top of a filled block cursor.
    pub(crate) cursor_text: [u8; 4],
    /// Selection highlight fill color.
    pub(crate) selection_bg: [u8; 4],
    /// Optional override foreground color for selected cells.
    pub(crate) selection_fg: Option<[u8; 4]>,
    /// Monotonically increasing revision counter.
    pub(crate) revision: u64,
}

impl GridSnapshot {
    /// Creates an empty snapshot with default dark palette colors.
    #[must_use]
    pub(crate) fn empty(cols: u16, rows: u16, palette: &ResolvedTerminalPalette) -> Self {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let count = usize::from(cols) * usize::from(rows);
        Self {
            cols,
            rows,
            total_lines: usize::from(rows),
            viewport_top: 0,
            cells: vec![
                GridCell {
                    ch: ' ',
                    fg: palette.foreground,
                    bg: palette.background,
                    flags: CellFlags::empty(),
                };
                count
            ],
            graphemes: Vec::new(),
            cursor: CursorSnapshot {
                col: 0,
                row: 0,
                visible: true,
                shape: CursorShape::Block,
            },
            selection: None,
            search_matches: Vec::new(),
            active_match: None,
            background: palette.background,
            cursor_color: palette.cursor,
            cursor_text: palette.cursor_text,
            selection_bg: palette.selection_background,
            selection_fg: palette.selection_foreground,
            revision: 0,
        }
    }

    /// Full UTF-8 grapheme cluster text for a multi-codepoint cell at flat index `cell_index`.
    #[must_use]
    pub(crate) fn grapheme_at(&self, cell_index: usize) -> Option<&str> {
        self.graphemes
            .binary_search_by_key(&cell_index, |(idx, _)| *idx)
            .ok()
            .map(|pos| self.graphemes[pos].1.as_ref())
    }

    /// The viewport's text, one line per row, without trailing blanks or concealed characters.
    #[must_use]
    pub(crate) fn screen_text(&self) -> String {
        let cols = usize::from(self.cols.max(1));
        let mut out = String::with_capacity(self.cells.len());
        for (row_idx, row) in self.cells.chunks(cols).enumerate() {
            if row_idx > 0 {
                out.push('\n');
            }
            let start = out.len();
            let row_base = row_idx * cols;
            for (col_idx, cell) in row.iter().enumerate() {
                if cell.flags.contains(CellFlags::WIDE_TAIL) {
                    continue;
                }
                if cell.flags.contains(CellFlags::HIDDEN) {
                    out.push(' ');
                } else if cell.flags.contains(CellFlags::HAS_GRAPHEME)
                    && let Some(cluster) = self.grapheme_at(row_base + col_idx)
                {
                    out.push_str(cluster);
                } else {
                    out.push(cell.ch);
                }
            }
            out.truncate(start + out[start..].trim_end().len());
        }
        out
    }

    /// Reads cell `(col, row)` in viewport coordinates.
    #[must_use]
    #[cfg_attr(not(test), expect(dead_code, reason = "read by the tests"))]
    pub(crate) fn cell(&self, col: u16, row: u16) -> Option<&GridCell> {
        if col >= self.cols || row >= self.rows {
            return None;
        }
        let idx = usize::from(row) * usize::from(self.cols) + usize::from(col);
        self.cells.get(idx)
    }
}

/// Shared search state held by emulators to support repeated forward/backward `find` stepping.
#[derive(Debug, Default, Clone)]
pub(crate) struct SearchState {
    pub(crate) query: String,
    pub(crate) matches: Vec<SelectionRange>,
    pub(crate) active_index: Option<usize>,
}

impl SearchState {
    /// Clears any active search results.
    pub(crate) fn clear(&mut self) {
        self.query.clear();
        self.matches.clear();
        self.active_index = None;
    }

    /// Runs case-insensitive substring search across all terminal lines and steps forward or
    /// backward through the results.
    pub(crate) fn find_in_lines(
        &mut self,
        query: &str,
        backwards: bool,
        total_lines: usize,
        mut line_at: impl FnMut(usize) -> String,
    ) -> FindResult {
        if query.is_empty() {
            self.clear();
            return FindResult::default();
        }

        let needle = query.to_lowercase();
        let same_query = self.query == query;
        let matches = collect_matches(&needle, total_lines, &mut line_at);

        if matches.is_empty() {
            query.clone_into(&mut self.query);
            self.matches.clear();
            self.active_index = None;
            return FindResult::default();
        }

        let next_index = match (same_query, self.active_index) {
            (true, Some(curr)) => {
                if backwards {
                    if curr == 0 {
                        matches.len() - 1
                    } else {
                        curr - 1
                    }
                } else {
                    (curr + 1) % matches.len()
                }
            }
            _ if backwards => matches.len() - 1,
            _ => 0,
        };

        let current = matches.get(next_index).copied();
        let total = u32::try_from(matches.len()).unwrap_or(u32::MAX);
        query.clone_into(&mut self.query);
        self.matches = matches;
        self.active_index = Some(next_index);

        FindResult {
            total,
            current_index: Some(next_index),
            current,
        }
    }
}

fn collect_matches(
    needle_lower: &str,
    total_lines: usize,
    line_at: &mut impl FnMut(usize) -> String,
) -> Vec<SelectionRange> {
    let mut out = Vec::new();
    let needle_chars: Vec<char> = needle_lower.chars().collect();
    if needle_chars.is_empty() {
        return out;
    }

    for abs_row in 0..total_lines {
        let line = line_at(abs_row);
        if line.is_empty() {
            continue;
        }
        // Track each display cell's column alongside its lowercased character.
        let mut cols_and_chars: Vec<(u16, char)> = Vec::new();
        let mut col: usize = 0;
        for ch in line.chars() {
            let width = char_display_width(ch);
            for lc in ch.to_lowercase() {
                if let Ok(col_u16) = u16::try_from(col) {
                    cols_and_chars.push((col_u16, lc));
                }
            }
            col = col.saturating_add(width);
        }

        if cols_and_chars.len() < needle_chars.len() {
            continue;
        }

        let mut i = 0;
        while i + needle_chars.len() <= cols_and_chars.len() {
            let matched = needle_chars
                .iter()
                .enumerate()
                .all(|(off, expected)| cols_and_chars[i + off].1 == *expected);
            if matched {
                let start_col = cols_and_chars[i].0;
                let end_col = cols_and_chars[i + needle_chars.len() - 1].0;
                out.push(SelectionRange {
                    start: GridPoint::new(abs_row, start_col),
                    end: GridPoint::new(abs_row, end_col),
                });
                i += needle_chars.len();
            } else {
                i += 1;
            }
        }
    }

    out
}

/// Extracts plain text covered by `range` from lines provided by `line_at`.
#[must_use]
pub(crate) fn extract_selection_text(
    range: SelectionRange,
    total_lines: usize,
    mut line_at: impl FnMut(usize) -> String,
) -> String {
    if total_lines == 0 {
        return String::new();
    }
    let (lo, hi) = range.ordered();
    let last_row = hi.abs_row.min(total_lines.saturating_sub(1));
    if lo.abs_row > last_row {
        return String::new();
    }

    let mut lines = Vec::with_capacity(last_row - lo.abs_row + 1);
    for row in lo.abs_row..=last_row {
        let line = line_at(row);
        let start_col = if row == lo.abs_row {
            usize::from(lo.col)
        } else {
            0
        };
        let end_col = if row == hi.abs_row {
            usize::from(hi.col)
        } else {
            usize::MAX
        };
        let mut slice = String::new();
        let mut col = 0usize;
        let mut taken = false;
        for ch in line.chars() {
            let width = char_display_width(ch);
            // A combining character goes where the one it joins went.
            if width > 0 {
                if col > end_col {
                    break;
                }
                taken = col >= start_col;
            }
            if taken {
                slice.push(ch);
            }
            col = col.saturating_add(width);
        }
        lines.push(slice.trim_end().to_owned());
    }

    lines.join("\n")
}

/// Cells a character takes: 2 for wide ones, 0 for those that join the one before.
#[must_use]
pub(crate) fn char_display_width(ch: char) -> usize {
    UnicodeWidthChar::width(ch).map_or(1, |width| width.min(2))
}

/// Unified terminal emulator interface implemented by `GhosttyEmulator` and `PureVtEmulator`.
pub(crate) trait TerminalEmulator {
    /// Returns which backend implements this emulator.
    #[cfg_attr(not(test), expect(dead_code, reason = "read by the tests"))]
    fn backend(&self) -> EmulatorBackend;

    /// Processes raw PTY output bytes.
    fn feed(&mut self, bytes: &[u8]);

    /// Resizes the active terminal grid to `cols` x `rows`.
    fn resize(&mut self, cols: u16, rows: u16);

    /// Resets the screen, scrollback, cursor, and modes.
    fn reset(&mut self);

    /// Current screen width in columns.
    fn cols(&self) -> u16;

    /// Current screen height in rows.
    fn rows(&self) -> u16;

    /// Number of lines currently stored in scrollback history.
    fn scrollback_len(&self) -> usize;

    /// Total lines (scrollback + active screen).
    fn total_lines(&self) -> usize;

    /// Lines scrolled upward into history (`0` means anchored at live bottom).
    fn viewport_offset(&self) -> usize;

    /// Scrolls the viewport by `delta` rows (negative = up into scrollback, positive = down).
    fn scroll_viewport(&mut self, delta: isize);

    /// Scrolls immediately back to the live bottom of the screen.
    fn scroll_to_end(&mut self);

    /// Produces a resolved [`GridSnapshot`] suitable for GPU rendering.
    fn snapshot(&mut self, palette: &ResolvedTerminalPalette, revision: u64) -> GridSnapshot;

    /// Returns currently active terminal modes.
    fn modes(&self) -> EmulatorModes;

    /// Current window/tab title set via OSC 0/2.
    #[cfg_attr(not(test), expect(dead_code, reason = "read by the tests"))]
    fn title(&self) -> String;

    /// Returns the OSC 8 hyperlink URI at `(col, viewport_row)`, if any.
    fn hyperlink_at(&self, col: u16, viewport_row: u16) -> Option<String>;

    /// Extracts trimmed plain text for an absolute line index (`0..total_lines()`).
    fn line_text(&self, abs_row: usize) -> String;

    /// Extracts the full terminal text (scrollback + active screen), joined by `\n`.
    fn all_text(&self) -> String;

    /// Updates or clears the selection range.
    fn set_selection(&mut self, range: Option<SelectionRange>);

    /// Selects the entire buffer from the first scrollback line to the last screen line.
    fn select_all(&mut self);

    /// Extracts the currently selected text, or an empty string if nothing is selected.
    fn selected_text(&self) -> String;

    /// Searches across scrollback and screen, scrolls to the next/previous match, and returns
    /// match count and focused range.
    fn find(&mut self, query: &str, backwards: bool) -> FindResult;

    /// Drains all side-effect events emitted since the previous call.
    fn take_events(&mut self) -> Vec<EmulatorEvent>;
}

/// Creates the preferred emulator for the current build (`GhosttyEmulator` when `ghostty` is
/// compiled in on native targets, otherwise `PureVtEmulator`).
#[must_use]
pub(crate) fn create_emulator(
    cols: u16,
    rows: u16,
    max_scrollback: usize,
) -> Box<dyn TerminalEmulator> {
    #[cfg(all(
        all(target_pointer_width = "64", not(target_os = "ios")),
        feature = "ghostty"
    ))]
    {
        if let Ok(emu) = ghostty::GhosttyEmulator::new(cols, rows, max_scrollback) {
            return Box::new(emu);
        }
    }

    Box::new(pure::PureVtEmulator::new(cols, rows, max_scrollback))
}

#[cfg(test)]
mod tests;
