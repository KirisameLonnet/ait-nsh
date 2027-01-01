//! What a browser host answers.

use serde::{Deserialize, Serialize};

use super::command::CommandName;
use super::{BrowserId, ElementRef};

/// Why a command failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BrowserErrorCode {
    /// The user turned browser tools off.
    #[serde(rename = "browser_disabled")]
    Disabled,
    /// No browser is connected.
    #[serde(rename = "browser_no_host")]
    NoHost,
    /// There is no such tab.
    #[serde(rename = "browser_tab_not_found")]
    TabNotFound,
    /// The tab was closed meanwhile.
    #[serde(rename = "browser_tab_closed")]
    TabClosed,
    /// It took too long.
    #[serde(rename = "browser_timeout")]
    Timeout,
    /// The page has not been drawn yet.
    #[serde(rename = "screenshot_no_frame")]
    ScreenshotNoFrame,
    /// It is not allowed.
    #[serde(rename = "browser_denied")]
    Denied,
    /// This browser cannot do it.
    #[serde(rename = "browser_unsupported")]
    Unsupported,
    /// The element is gone; take a new snapshot.
    #[serde(rename = "browser_stale_ref")]
    StaleRef,
    /// Anything else.
    #[serde(rename = "browser_unknown_error")]
    Unknown,
}

/// A failed command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrowserError {
    /// Why.
    pub code: BrowserErrorCode,
    /// The explanation for the agent; never empty.
    pub message: String,
    /// Whether the same command may work later.
    #[serde(default)]
    pub retryable: bool,
}

/// The kind of a dialog a page opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DialogKind {
    /// `alert()`.
    Alert,
    /// `confirm()`.
    Confirm,
    /// `prompt()`.
    Prompt,
    /// The page asks before it is left.
    BeforeUnload,
}

/// How a dialog was closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DialogAction {
    /// With OK.
    Accepted,
    /// With Cancel.
    Dismissed,
}

/// A dialog that appeared during a command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogEvent {
    /// Its kind.
    #[serde(rename = "type")]
    pub kind: DialogKind,
    /// Its text.
    pub message: String,
    /// What a prompt proposed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_value: Option<String>,
    /// How it was closed.
    pub action: DialogAction,
    /// What was entered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_text: Option<String>,
    /// When, in milliseconds since 1970.
    pub timestamp: f64,
}

/// A tab of the browser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabInfo {
    /// The tab.
    pub browser_id: BrowserId,
    /// The workspace it belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    /// Its address.
    pub url: String,
    /// Its title.
    pub title: String,
    /// Whether it is in front.
    #[serde(default)]
    pub is_active: bool,
    /// Whether it is loading.
    #[serde(default)]
    pub is_loading: bool,
    /// Whether it can go back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_go_back: Option<bool>,
    /// Whether it can go forward.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_go_forward: Option<bool>,
}

/// The format of a snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum SnapshotFormat {
    /// The accessibility tree as YAML.
    #[default]
    #[serde(rename = "aria-yaml")]
    AriaYaml,
}

/// The size of a snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SnapshotStats {
    /// Nodes of the tree.
    pub node_count: u32,
    /// Elements with a reference.
    pub ref_count: u32,
    /// Characters of text.
    pub text_length: u32,
    /// Embedded pages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub iframe_count: Option<u32>,
    /// The depth of the tree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_depth: Option<u32>,
}

/// A line of the console.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConsoleEntry {
    /// Its level, such as `error`.
    pub level: String,
    /// Its text.
    pub message: String,
    /// The script it came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// The line of that script.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<i64>,
    /// When, in milliseconds since 1970.
    pub timestamp: f64,
}

/// A request of the page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkEntry {
    /// The address.
    pub url: String,
    /// The HTTP method.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    /// The HTTP status.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<i64>,
    /// What asked for it.
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// When it started, in milliseconds.
    pub start_time: f64,
    /// How long it took, in milliseconds.
    pub duration: f64,
    /// The bytes transferred.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transfer_size: Option<f64>,
}

/// Where the mouse went; empty when no real mouse was used.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Position {
    /// Pixels from the left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    /// Pixels from the top.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
}

/// What a `wait` saw.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WaitMatch {
    /// The text.
    Text,
    /// The address.
    Url,
}

/// The MIME type of a screenshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum ScreenshotType {
    /// PNG.
    #[default]
    #[serde(rename = "image/png")]
    Png,
}

/// The result of a command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "command",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum BrowserResult {
    /// The tabs.
    ListTabs {
        /// At most [`super::MAX_LISTED_TABS`].
        tabs: Vec<TabInfo>,
    },
    /// The new tab.
    NewTab {
        /// The tab.
        browser_id: BrowserId,
        /// The workspace it belongs to.
        workspace_id: String,
        /// Its address.
        url: String,
    },
    /// The page.
    Snapshot {
        /// The tab.
        browser_id: BrowserId,
        /// The workspace it belongs to.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace_id: Option<String>,
        /// Its address.
        url: String,
        /// Its title.
        title: String,
        /// The format of `snapshot`.
        format: SnapshotFormat,
        /// The description.
        snapshot: String,
        /// Whether something was left out.
        truncated: bool,
        /// Its size.
        stats: SnapshotStats,
    },
    /// Clicked.
    Click {
        /// The tab.
        browser_id: BrowserId,
        /// The element.
        #[serde(rename = "ref")]
        element: ElementRef,
        /// Where.
        #[serde(flatten)]
        position: Position,
    },
    /// Filled.
    Fill {
        /// The tab.
        browser_id: BrowserId,
        /// The field.
        #[serde(rename = "ref")]
        element: ElementRef,
    },
    /// Waited.
    Wait {
        /// The tab.
        browser_id: BrowserId,
        /// What appeared.
        matched: WaitMatch,
    },
    /// Typed.
    Type {
        /// The tab.
        browser_id: BrowserId,
        /// The field.
        #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
        element: Option<ElementRef>,
        /// Where it was clicked first.
        #[serde(flatten)]
        position: Position,
    },
    /// Pressed.
    Keypress {
        /// The tab.
        browser_id: BrowserId,
        /// The key.
        key: String,
        /// The element.
        #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
        element: Option<ElementRef>,
        /// Where it was clicked first.
        #[serde(flatten)]
        position: Position,
    },
    /// Went there.
    Navigate {
        /// The tab.
        browser_id: BrowserId,
        /// The address now.
        url: String,
    },
    /// Went back.
    Back {
        /// The tab.
        browser_id: BrowserId,
    },
    /// Went forward.
    Forward {
        /// The tab.
        browser_id: BrowserId,
    },
    /// Loaded again.
    Reload {
        /// The tab.
        browser_id: BrowserId,
    },
    /// The picture.
    Screenshot {
        /// The tab.
        browser_id: BrowserId,
        /// The format of the picture.
        mime_type: ScreenshotType,
        /// The picture as base64; never empty.
        data_base64: String,
        /// Its width in pixels.
        width: u32,
        /// Its height in pixels.
        height: u32,
    },
    /// Files were put in.
    Upload {
        /// The tab.
        browser_id: BrowserId,
        /// The field.
        #[serde(rename = "ref")]
        element: ElementRef,
        /// The files.
        file_paths: Vec<String>,
    },
    /// Chosen.
    Select {
        /// The tab.
        browser_id: BrowserId,
        /// The field.
        #[serde(rename = "ref")]
        element: ElementRef,
        /// The option.
        value: String,
    },
    /// The mouse is over it.
    Hover {
        /// The tab.
        browser_id: BrowserId,
        /// The element.
        #[serde(rename = "ref")]
        element: ElementRef,
        /// Where.
        #[serde(flatten)]
        position: Position,
    },
    /// Dragged.
    Drag {
        /// The tab.
        browser_id: BrowserId,
        /// The element dragged.
        source_ref: ElementRef,
        /// The element it was dropped on.
        target_ref: ElementRef,
        /// Pixels from the left where it began.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_x: Option<f64>,
        /// Pixels from the top where it began.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_y: Option<f64>,
        /// Pixels from the left where it ended.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_x: Option<f64>,
        /// Pixels from the top where it ended.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_y: Option<f64>,
    },
    /// The logs.
    Logs {
        /// The tab.
        browser_id: BrowserId,
        /// The console.
        console: Vec<ConsoleEntry>,
        /// The requests; empty where the platform hides them.
        network: Vec<NetworkEntry>,
    },
    /// The function returned.
    Evaluate {
        /// The tab.
        browser_id: BrowserId,
        /// What it returned, as JSON text.
        result_json: String,
        /// Whether it was cut.
        truncated: bool,
    },
    /// Scrolled.
    Scroll {
        /// The tab.
        browser_id: BrowserId,
        /// The element.
        #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
        element: Option<ElementRef>,
        /// Pixels to the right.
        delta_x: f64,
        /// Pixels down.
        delta_y: f64,
        /// Where the mouse was.
        #[serde(flatten)]
        position: Position,
    },
    /// The page has a new size.
    Resize {
        /// The tab.
        browser_id: BrowserId,
        /// The width in pixels.
        width: std::num::NonZeroU32,
        /// The height in pixels.
        height: std::num::NonZeroU32,
    },
    /// Closed.
    CloseTab {
        /// The tab.
        browser_id: BrowserId,
    },
}

impl BrowserResult {
    /// The command this is the result of.
    #[must_use]
    pub const fn name(&self) -> CommandName {
        self.parts().0
    }

    /// The tab the result names; `None` for `list_tabs`.
    #[must_use]
    pub const fn browser_id(&self) -> Option<&BrowserId> {
        self.parts().1
    }

    const fn parts(&self) -> (CommandName, Option<&BrowserId>) {
        match self {
            Self::ListTabs { .. } => (CommandName::ListTabs, None),
            Self::NewTab { browser_id, .. } => (CommandName::NewTab, Some(browser_id)),
            Self::Snapshot { browser_id, .. } => (CommandName::Snapshot, Some(browser_id)),
            Self::Click { browser_id, .. } => (CommandName::Click, Some(browser_id)),
            Self::Fill { browser_id, .. } => (CommandName::Fill, Some(browser_id)),
            Self::Wait { browser_id, .. } => (CommandName::Wait, Some(browser_id)),
            Self::Type { browser_id, .. } => (CommandName::Type, Some(browser_id)),
            Self::Keypress { browser_id, .. } => (CommandName::Keypress, Some(browser_id)),
            Self::Navigate { browser_id, .. } => (CommandName::Navigate, Some(browser_id)),
            Self::Back { browser_id } => (CommandName::Back, Some(browser_id)),
            Self::Forward { browser_id } => (CommandName::Forward, Some(browser_id)),
            Self::Reload { browser_id } => (CommandName::Reload, Some(browser_id)),
            Self::Screenshot { browser_id, .. } => (CommandName::Screenshot, Some(browser_id)),
            Self::Upload { browser_id, .. } => (CommandName::Upload, Some(browser_id)),
            Self::Select { browser_id, .. } => (CommandName::Select, Some(browser_id)),
            Self::Hover { browser_id, .. } => (CommandName::Hover, Some(browser_id)),
            Self::Drag { browser_id, .. } => (CommandName::Drag, Some(browser_id)),
            Self::Logs { browser_id, .. } => (CommandName::Logs, Some(browser_id)),
            Self::Evaluate { browser_id, .. } => (CommandName::Evaluate, Some(browser_id)),
            Self::Scroll { browser_id, .. } => (CommandName::Scroll, Some(browser_id)),
            Self::Resize { browser_id, .. } => (CommandName::Resize, Some(browser_id)),
            Self::CloseTab { browser_id } => (CommandName::CloseTab, Some(browser_id)),
        }
    }
}

/// The answer to an [`super::ExecuteRequest`].
#[derive(Debug, Clone, PartialEq)]
pub enum ExecuteResponse {
    /// It was done.
    Success {
        /// The result.
        result: BrowserResult,
        /// Dialogs that appeared meanwhile.
        dialogs: Vec<DialogEvent>,
    },
    /// It was not.
    Failure {
        /// Why.
        error: BrowserError,
        /// Dialogs that appeared meanwhile.
        dialogs: Vec<DialogEvent>,
    },
}

impl ExecuteResponse {
    /// A failure without dialogs.
    #[must_use]
    pub fn failure(code: BrowserErrorCode, message: &str, retryable: bool) -> Self {
        Self::Failure {
            error: BrowserError {
                code,
                message: message.to_owned(),
                retryable,
            },
            dialogs: Vec::new(),
        }
    }
}

#[derive(Serialize)]
struct RawResponse<'a> {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<&'a BrowserResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'a BrowserError>,
    #[serde(skip_serializing_if = "<[DialogEvent]>::is_empty")]
    dialogs: &'a [DialogEvent],
}

impl Serialize for ExecuteResponse {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let raw = match self {
            Self::Success { result, dialogs } => RawResponse {
                ok: true,
                result: Some(result),
                error: None,
                dialogs,
            },
            Self::Failure { error, dialogs } => RawResponse {
                ok: false,
                result: None,
                error: Some(error),
                dialogs,
            },
        };
        raw.serialize(serializer)
    }
}

#[cfg(test)]
mod tests;
