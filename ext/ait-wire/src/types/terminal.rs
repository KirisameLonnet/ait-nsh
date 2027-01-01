//! Terminals: their directory, their streams and what appears on them.

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use thiserror::Error;

/// The most rows of a terminal.
pub const MAX_ROWS: u16 = 200;
/// The most columns of a terminal.
pub const MAX_COLUMNS: u16 = 500;
/// The most visible cells of a terminal.
pub const MAX_CELLS: u32 = 50_000;
/// The history a restore asks for.
pub const RESTORE_SCROLLBACK_LINES: u32 = 200;
/// The most terminals one connection may watch.
pub const MAX_TERMINALS: usize = 32;
/// Watches a terminal: [`SubscribeTerminal`], answered by [`TerminalSubscription`].
pub const SUBSCRIBE: &str = "terminal.subscribe.request";
/// Sends [`TerminalInput`] as an event.
pub const INPUT: &str = "terminal.input";

/// The terminal cannot have this size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
#[error("a terminal cannot have {rows} rows and {cols} columns")]
pub struct InvalidSize {
    /// The rows asked for.
    pub rows: u16,
    /// The columns asked for.
    pub cols: u16,
}

/// A size a host accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawSize")]
pub struct TerminalSize {
    rows: u16,
    cols: u16,
}

#[derive(Deserialize)]
struct RawSize {
    rows: u16,
    cols: u16,
}

impl TryFrom<RawSize> for TerminalSize {
    type Error = InvalidSize;

    fn try_from(RawSize { rows, cols }: RawSize) -> Result<Self, InvalidSize> {
        Self::new(rows, cols)
    }
}

impl TerminalSize {
    /// Checks a size.
    ///
    /// # Errors
    ///
    /// Refuses zero, more than [`MAX_ROWS`] or [`MAX_COLUMNS`], and more than [`MAX_CELLS`].
    pub fn new(rows: u16, cols: u16) -> Result<Self, InvalidSize> {
        let fits = (1..=MAX_ROWS).contains(&rows)
            && (1..=MAX_COLUMNS).contains(&cols)
            && u32::from(rows) * u32::from(cols) <= MAX_CELLS;
        fits.then_some(Self { rows, cols })
            .ok_or(InvalidSize { rows, cols })
    }

    /// The nearest size a host accepts, for a view of any size.
    #[must_use]
    pub fn clamped(rows: u16, cols: u16) -> Self {
        let cols = cols.clamp(1, MAX_COLUMNS);
        let most = u16::try_from(MAX_CELLS / u32::from(cols)).unwrap_or(MAX_ROWS);
        Self {
            rows: rows.clamp(1, most.min(MAX_ROWS)),
            cols,
        }
    }

    /// The rows.
    #[must_use]
    pub const fn rows(self) -> u16 {
        self.rows
    }

    /// The columns.
    #[must_use]
    pub const fn cols(self) -> u16 {
        self.cols
    }
}

/// Why a client sends a size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResizeIntent {
    /// The user came to this view: the terminal takes its size.
    Claim,
    /// The view changed; the size counts only while this client owns it.
    Update,
}

/// The payload of a [`crate::frames::terminal::TerminalOpcode::Resize`] frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalResize {
    /// The size.
    #[serde(flatten)]
    pub size: TerminalSize,
    /// Why it is sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent: Option<ResizeIntent>,
}

/// How a stream starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RestoreMode {
    /// With what comes next.
    Live,
    /// With the screen and a little history.
    VisibleSnapshot,
    /// With the screen and all history.
    FullSnapshot,
}

/// What a stream starts with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalRestore {
    /// How it starts.
    pub mode: RestoreMode,
    /// The lines of history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrollback_lines: Option<u32>,
    /// The size to take first, so the screen comes in it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<TerminalSize>,
}

/// Watches a terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscribeTerminal {
    /// The terminal.
    pub terminal_id: String,
    /// What the stream starts with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore: Option<TerminalRestore>,
}

impl SubscribeTerminal {
    /// Watches a terminal from its current screen, in the size of the view.
    #[must_use]
    pub fn restored(terminal_id: &str, size: TerminalSize) -> Self {
        Self {
            terminal_id: terminal_id.to_owned(),
            restore: Some(TerminalRestore {
                mode: RestoreMode::VisibleSnapshot,
                scrollback_lines: Some(RESTORE_SCROLLBACK_LINES),
                size: Some(size),
            }),
        }
    }
}

/// The answer to [`SubscribeTerminal`].
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(untagged)]
pub enum TerminalSubscription {
    /// The terminal is watched.
    #[serde(rename_all = "camelCase")]
    Open {
        /// The terminal.
        terminal_id: String,
        /// The slot of its frames on this connection.
        slot: u8,
        /// Releases the stream.
        #[serde(default)]
        subscription_id: Option<String>,
    },
    /// It cannot be watched.
    #[serde(rename_all = "camelCase")]
    Failed {
        /// The terminal.
        terminal_id: String,
        /// Why.
        error: String,
    },
}

/// Input for a terminal this connection does not watch. A watched one takes `0x02` frames.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInput {
    /// The terminal.
    pub terminal_id: String,
    /// The input.
    pub message: TerminalInputMessage,
}

/// One input.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalInputMessage {
    /// Typed text.
    Input {
        /// The text, with control characters.
        data: String,
    },
    /// A new size.
    Resize(TerminalResize),
    /// The mouse.
    Mouse {
        /// The row, from 0.
        row: u16,
        /// The column, from 0.
        col: u16,
        /// The button, from 0.
        button: u8,
        /// What it did.
        action: MouseAction,
    },
}

/// What a mouse button did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseAction {
    /// It went down.
    Down,
    /// It came up.
    Up,
    /// The mouse moved.
    Move,
}

/// What a terminal is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivityState {
    /// Nothing, or something this client does not know.
    #[default]
    Idle,
    /// It works.
    Working,
    /// It waits for the user.
    Attention,
}

impl<'de> Deserialize<'de> for ActivityState {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match Value::deserialize(deserializer)?.as_str() {
            Some("working") => Self::Working,
            Some("attention") => Self::Attention,
            _ => Self::Idle,
        })
    }
}

/// Why a terminal wants attention.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttentionReason {
    /// Its command ended.
    Finished,
    /// Its command asks something.
    NeedsInput,
}

/// The activity of a terminal.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalActivity {
    /// What it is doing.
    #[serde(default)]
    pub state: ActivityState,
    /// Why it wants attention; reasons this client does not know are left out.
    #[serde(default, deserialize_with = "known_reason")]
    pub attention_reason: Option<AttentionReason>,
    /// Since when, in milliseconds since 1970.
    pub changed_at: f64,
}

fn known_reason<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<AttentionReason>, D::Error> {
    let value = Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(value).unwrap_or_default())
}

/// A terminal of a host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    /// The terminal.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Its directory; absent when the list names one for all.
    #[serde(default)]
    pub cwd: Option<String>,
    /// Its workspace.
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// The title its process set.
    #[serde(default)]
    pub title: Option<String>,
    /// What it is doing.
    #[serde(default)]
    pub activity: Option<TerminalActivity>,
}

/// The terminals of a directory changed: all of them, as they are now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalsChanged {
    /// The subscription this belongs to.
    #[serde(default)]
    pub subscription_id: Option<String>,
    /// The workspace.
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// The directory.
    pub cwd: String,
    /// The terminals.
    pub terminals: Vec<TerminalInfo>,
}

/// A stream ended.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExit {
    /// The subscription that ended.
    #[serde(default)]
    pub subscription_id: Option<String>,
    /// The terminal.
    pub terminal_id: String,
    /// Watching failed; the process may still run.
    #[serde(default)]
    pub error: Option<String>,
}

/// A terminal wants attention.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttention {
    /// The terminal.
    pub terminal_id: String,
    /// Its directory.
    pub cwd: String,
    /// Its workspace.
    #[serde(default)]
    pub workspace_id: Option<String>,
    /// Why.
    pub reason: AttentionReason,
    /// The title of a notification.
    pub title: String,
    /// The text of a notification.
    pub body: String,
    /// Whether to show one.
    pub should_notify: bool,
}

/// An event of terminals.
#[derive(Debug, Clone, PartialEq)]
pub enum TerminalEvent {
    /// `terminal.list.changed`.
    Changed(TerminalsChanged),
    /// `terminal.stream.exit`.
    Exited(TerminalExit),
    /// `terminal.attention.required`.
    Attention(TerminalAttention),
}

impl TerminalEvent {
    /// The methods this type reads.
    pub const METHODS: [&str; 3] = [
        "terminal.list.changed",
        "terminal.stream.exit",
        "terminal.attention.required",
    ];

    /// Reads an event, or returns `None` for a method that is not one of [`Self::METHODS`].
    ///
    /// # Errors
    ///
    /// Fails when the parameters do not fit the method.
    pub fn decode(method: &str, params: Value) -> Result<Option<Self>, serde_json::Error> {
        Ok(Some(match method {
            "terminal.list.changed" => Self::Changed(serde_json::from_value(params)?),
            "terminal.stream.exit" => Self::Exited(serde_json::from_value(params)?),
            "terminal.attention.required" => Self::Attention(serde_json::from_value(params)?),
            _ => return Ok(None),
        }))
    }
}

/// One cell of a screen. Absent attributes are off.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each is an independent attribute of the wire format"
)]
pub struct TerminalCell {
    /// The character, with its combining marks.
    pub char: String,
    /// The color of the text, read by `fg_mode`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fg: Option<u32>,
    /// The color behind it, read by `bg_mode`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg: Option<u32>,
    /// How to read `fg`, as xterm.js numbers it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fg_mode: Option<u32>,
    /// How to read `bg`, as xterm.js numbers it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg_mode: Option<u32>,
    /// Bold.
    pub bold: bool,
    /// Italic.
    pub italic: bool,
    /// Underlined.
    pub underline: bool,
    /// Dim.
    pub dim: bool,
    /// Text and background swapped.
    pub inverse: bool,
    /// Struck through.
    pub strikethrough: bool,
}

/// The shape of a cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CursorStyle {
    /// The whole cell.
    Block,
    /// Its lower edge.
    Underline,
    /// Its left edge.
    Bar,
}

/// The cursor of a screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalCursor {
    /// The row, from 0.
    pub row: u32,
    /// The column, from 0.
    pub col: u32,
    /// Whether it is hidden.
    #[serde(default)]
    pub hidden: bool,
    /// Its shape.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<CursorStyle>,
    /// Whether it blinks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blink: Option<bool>,
}

/// The payload of a [`crate::frames::terminal::TerminalOpcode::Snapshot`] frame.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalState {
    /// The rows of the screen.
    pub rows: u32,
    /// The columns of the screen.
    pub cols: u32,
    /// The screen, row by row.
    pub grid: Vec<Vec<TerminalCell>>,
    /// The history, oldest first.
    pub scrollback: Vec<Vec<TerminalCell>>,
    /// The cursor.
    pub cursor: TerminalCursor,
    /// The title.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// For each row of `grid`, whether its line goes on in the next.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_wrapped: Option<Vec<bool>>,
    /// The same for `scrollback`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrollback_wrapped: Option<Vec<bool>>,
}

#[cfg(test)]
mod tests;
