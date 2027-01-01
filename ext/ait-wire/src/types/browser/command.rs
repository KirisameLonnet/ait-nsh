//! The 22 commands of a browser host and their arguments.

use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use super::{BrowserId, ElementRef, HttpUrl, InvalidField};

/// The longest a `wait` may take, in milliseconds.
pub const MAX_WAIT_MS: u32 = 30_000;
/// The most entries `logs` returns.
pub const MAX_LOG_ENTRIES: u32 = 200;

/// The name of a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandName {
    /// Lists the tabs.
    ListTabs,
    /// Opens a tab.
    NewTab,
    /// Describes a page.
    Snapshot,
    /// Clicks an element.
    Click,
    /// Replaces the text of a field.
    Fill,
    /// Waits for a text or an address.
    Wait,
    /// Types text.
    Type,
    /// Presses a key.
    Keypress,
    /// Goes to an address.
    Navigate,
    /// Goes back.
    Back,
    /// Goes forward.
    Forward,
    /// Loads the page again.
    Reload,
    /// Takes a picture.
    Screenshot,
    /// Puts files into a field.
    Upload,
    /// Chooses an option.
    Select,
    /// Moves the mouse over an element.
    Hover,
    /// Drags one element to another.
    Drag,
    /// Reads the console and the network log.
    Logs,
    /// Runs a function in the page.
    Evaluate,
    /// Scrolls.
    Scroll,
    /// Changes the size of the page.
    Resize,
    /// Closes a tab.
    CloseTab,
}

/// A mouse button.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseButton {
    /// The main one.
    #[default]
    Left,
    /// The one for menus.
    Right,
    /// The wheel.
    Middle,
}

/// A key held while clicking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum InputModifier {
    /// Alt or Option.
    Alt,
    /// Control.
    Control,
    /// Command or Windows.
    Meta,
    /// Shift.
    Shift,
}

/// Arguments of `list_tabs`: none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoArgs {}

/// Arguments of `new_tab`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewTabArgs {
    /// The address to open; without one, an empty page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<HttpUrl>,
}

/// Arguments of commands that only name a tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TabArgs {
    /// The tab.
    pub browser_id: BrowserId,
}

/// Arguments of `click`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClickArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The element.
    #[serde(rename = "ref")]
    pub element: ElementRef,
    /// The button.
    #[serde(default)]
    pub button: MouseButton,
    /// Whether to click twice.
    #[serde(default)]
    pub double_click: bool,
    /// Keys held meanwhile.
    #[serde(default)]
    pub modifiers: Vec<InputModifier>,
}

/// Arguments of `fill` and `select`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValueArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The field.
    #[serde(rename = "ref")]
    pub element: ElementRef,
    /// Its new value.
    pub value: String,
}

/// What `wait` waits for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WaitCondition {
    /// This text is on the page.
    Text(String),
    /// The address contains this.
    Url(String),
}

/// Arguments of `wait`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "RawWaitArgs", into = "RawWaitArgs")]
pub struct WaitArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// What to wait for.
    pub condition: WaitCondition,
    /// How long, in milliseconds: 1 to [`MAX_WAIT_MS`].
    pub timeout_ms: Option<u32>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawWaitArgs {
    browser_id: BrowserId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeout_ms: Option<u32>,
}

impl TryFrom<RawWaitArgs> for WaitArgs {
    type Error = InvalidField;

    fn try_from(raw: RawWaitArgs) -> Result<Self, InvalidField> {
        if raw
            .timeout_ms
            .is_some_and(|timeout| !(1..=MAX_WAIT_MS).contains(&timeout))
        {
            return Err(InvalidField::OutOfRange);
        }
        let condition = match (raw.text, raw.url) {
            (Some(text), None) if !text.is_empty() => WaitCondition::Text(text),
            (None, Some(url)) if !url.is_empty() => WaitCondition::Url(url),
            _ => return Err(InvalidField::WaitCondition),
        };
        Ok(Self {
            browser_id: raw.browser_id,
            condition,
            timeout_ms: raw.timeout_ms,
        })
    }
}

impl From<WaitArgs> for RawWaitArgs {
    fn from(args: WaitArgs) -> Self {
        let (text, url) = match args.condition {
            WaitCondition::Text(text) => (Some(text), None),
            WaitCondition::Url(url) => (None, Some(url)),
        };
        Self {
            browser_id: args.browser_id,
            text,
            url,
            timeout_ms: args.timeout_ms,
        }
    }
}

/// Arguments of `type`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TypeArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The field; without one, what has the focus.
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub element: Option<ElementRef>,
    /// The text.
    pub text: String,
}

/// Arguments of `keypress`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeypressArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The element; without one, what has the focus.
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub element: Option<ElementRef>,
    /// The key.
    #[serde(deserialize_with = "non_empty")]
    pub key: String,
}

/// Arguments of `navigate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NavigateArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The address.
    pub url: HttpUrl,
}

/// Arguments of `screenshot`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreenshotArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// Whether to include what is outside the view.
    #[serde(default)]
    pub full_page: bool,
}

/// Arguments of `upload`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UploadArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The file field.
    #[serde(rename = "ref")]
    pub element: ElementRef,
    /// The files, by their paths.
    #[serde(deserialize_with = "paths")]
    pub file_paths: Vec<String>,
}

/// Arguments of `hover`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HoverArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The element.
    #[serde(rename = "ref")]
    pub element: ElementRef,
}

/// Arguments of `drag`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DragArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The element to drag.
    pub source_ref: ElementRef,
    /// Where to drop it.
    pub target_ref: ElementRef,
}

/// Arguments of `logs`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogsArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// How many entries, 1 to [`MAX_LOG_ENTRIES`].
    #[serde(default = "default_entries", deserialize_with = "entries")]
    pub max_entries: u32,
}

/// Arguments of `evaluate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvaluateArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The source of a JavaScript function.
    #[serde(deserialize_with = "non_empty")]
    pub function: String,
    /// The element it gets as its argument.
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub element: Option<ElementRef>,
}

/// Arguments of `scroll`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScrollArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The element; without one, the page.
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub element: Option<ElementRef>,
    /// Pixels to the right.
    pub delta_x: f64,
    /// Pixels down.
    pub delta_y: f64,
}

/// Arguments of `resize`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResizeArgs {
    /// The tab.
    pub browser_id: BrowserId,
    /// The width in pixels, above 0.
    pub width: std::num::NonZeroU32,
    /// The height in pixels, above 0.
    pub height: std::num::NonZeroU32,
}

/// A command with its arguments.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "command", content = "args", rename_all = "snake_case")]
pub enum BrowserCommand {
    /// Lists the tabs.
    ListTabs(NoArgs),
    /// Opens a tab.
    NewTab(NewTabArgs),
    /// Describes a page.
    Snapshot(TabArgs),
    /// Clicks an element.
    Click(ClickArgs),
    /// Replaces the text of a field.
    Fill(ValueArgs),
    /// Waits for a text or an address.
    Wait(WaitArgs),
    /// Types text.
    Type(TypeArgs),
    /// Presses a key.
    Keypress(KeypressArgs),
    /// Goes to an address.
    Navigate(NavigateArgs),
    /// Goes back.
    Back(TabArgs),
    /// Goes forward.
    Forward(TabArgs),
    /// Loads the page again.
    Reload(TabArgs),
    /// Takes a picture.
    Screenshot(ScreenshotArgs),
    /// Puts files into a field.
    Upload(UploadArgs),
    /// Chooses an option.
    Select(ValueArgs),
    /// Moves the mouse over an element.
    Hover(HoverArgs),
    /// Drags one element to another.
    Drag(DragArgs),
    /// Reads the console and the network log.
    Logs(LogsArgs),
    /// Runs a function in the page.
    Evaluate(EvaluateArgs),
    /// Scrolls.
    Scroll(ScrollArgs),
    /// Changes the size of the page.
    Resize(ResizeArgs),
    /// Closes a tab.
    CloseTab(TabArgs),
}

impl BrowserCommand {
    /// The name of the command.
    #[must_use]
    pub const fn name(&self) -> CommandName {
        match self {
            Self::ListTabs(_) => CommandName::ListTabs,
            Self::NewTab(_) => CommandName::NewTab,
            Self::Snapshot(_) => CommandName::Snapshot,
            Self::Click(_) => CommandName::Click,
            Self::Fill(_) => CommandName::Fill,
            Self::Wait(_) => CommandName::Wait,
            Self::Type(_) => CommandName::Type,
            Self::Keypress(_) => CommandName::Keypress,
            Self::Navigate(_) => CommandName::Navigate,
            Self::Back(_) => CommandName::Back,
            Self::Forward(_) => CommandName::Forward,
            Self::Reload(_) => CommandName::Reload,
            Self::Screenshot(_) => CommandName::Screenshot,
            Self::Upload(_) => CommandName::Upload,
            Self::Select(_) => CommandName::Select,
            Self::Hover(_) => CommandName::Hover,
            Self::Drag(_) => CommandName::Drag,
            Self::Logs(_) => CommandName::Logs,
            Self::Evaluate(_) => CommandName::Evaluate,
            Self::Scroll(_) => CommandName::Scroll,
            Self::Resize(_) => CommandName::Resize,
            Self::CloseTab(_) => CommandName::CloseTab,
        }
    }

    /// The tab the command is for; `None` for `list_tabs` and `new_tab`.
    #[must_use]
    pub const fn browser_id(&self) -> Option<&BrowserId> {
        match self {
            Self::ListTabs(_) | Self::NewTab(_) => None,
            Self::Snapshot(args)
            | Self::Back(args)
            | Self::Forward(args)
            | Self::Reload(args)
            | Self::CloseTab(args) => Some(&args.browser_id),
            Self::Click(args) => Some(&args.browser_id),
            Self::Fill(args) | Self::Select(args) => Some(&args.browser_id),
            Self::Wait(args) => Some(&args.browser_id),
            Self::Type(args) => Some(&args.browser_id),
            Self::Keypress(args) => Some(&args.browser_id),
            Self::Navigate(args) => Some(&args.browser_id),
            Self::Screenshot(args) => Some(&args.browser_id),
            Self::Upload(args) => Some(&args.browser_id),
            Self::Hover(args) => Some(&args.browser_id),
            Self::Drag(args) => Some(&args.browser_id),
            Self::Logs(args) => Some(&args.browser_id),
            Self::Evaluate(args) => Some(&args.browser_id),
            Self::Scroll(args) => Some(&args.browser_id),
            Self::Resize(args) => Some(&args.browser_id),
        }
    }
}

#[derive(Deserialize)]
struct RawCommand {
    command: CommandName,
    // Hosts leave it out where every argument is optional.
    #[serde(default)]
    args: Map<String, Value>,
}

impl<'de> Deserialize<'de> for BrowserCommand {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let RawCommand { command, args } = RawCommand::deserialize(deserializer)?;
        Self::from_parts(command, args).map_err(D::Error::custom)
    }
}

impl BrowserCommand {
    fn from_parts(name: CommandName, args: Map<String, Value>) -> Result<Self, serde_json::Error> {
        Ok(match name {
            CommandName::ListTabs => Self::ListTabs(read(args)?),
            CommandName::NewTab => Self::NewTab(read(args)?),
            CommandName::Snapshot => Self::Snapshot(read(args)?),
            CommandName::Click => Self::Click(read(args)?),
            CommandName::Fill => Self::Fill(read(args)?),
            CommandName::Wait => Self::Wait(read(args)?),
            CommandName::Type => Self::Type(read(args)?),
            CommandName::Keypress => Self::Keypress(read(args)?),
            CommandName::Navigate => Self::Navigate(read(args)?),
            CommandName::Back => Self::Back(read(args)?),
            CommandName::Forward => Self::Forward(read(args)?),
            CommandName::Reload => Self::Reload(read(args)?),
            CommandName::Screenshot => Self::Screenshot(read(args)?),
            CommandName::Upload => Self::Upload(read(args)?),
            CommandName::Select => Self::Select(read(args)?),
            CommandName::Hover => Self::Hover(read(args)?),
            CommandName::Drag => Self::Drag(read(args)?),
            CommandName::Logs => Self::Logs(read(args)?),
            CommandName::Evaluate => Self::Evaluate(read(args)?),
            CommandName::Scroll => Self::Scroll(read(args)?),
            CommandName::Resize => Self::Resize(read(args)?),
            CommandName::CloseTab => Self::CloseTab(read(args)?),
        })
    }
}

fn read<T: DeserializeOwned>(args: Map<String, Value>) -> Result<T, serde_json::Error> {
    serde_json::from_value(Value::Object(args))
}

fn non_empty<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if value.is_empty() {
        return Err(D::Error::custom(InvalidField::Empty));
    }
    Ok(value)
}

fn paths<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    let paths = Vec::<String>::deserialize(deserializer)?;
    if paths.is_empty() || paths.iter().any(String::is_empty) {
        return Err(D::Error::custom(InvalidField::Empty));
    }
    Ok(paths)
}

const fn default_entries() -> u32 {
    50
}

fn entries<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let entries = u32::deserialize(deserializer)?;
    if !(1..=MAX_LOG_ENTRIES).contains(&entries) {
        return Err(D::Error::custom(InvalidField::OutOfRange));
    }
    Ok(entries)
}

#[cfg(test)]
mod tests;
