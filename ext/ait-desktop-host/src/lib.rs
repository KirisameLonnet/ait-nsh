//! This machine's daemon and the SSH ways to remote hosts.

#![allow(
    clippy::missing_errors_doc,
    clippy::must_use_candidate,
    clippy::needless_pass_by_value,
    reason = "TSX calls these functions: arguments arrive owned, and errors are codes of the contract"
)]

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
mod desktop;

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};

/// What `ait-desktop-host` exports to TSX.
#[native_module("ait-desktop-host")]
fn native(registry: &mut Registry) {
    registry.module::<DesktopHost>();
}

/// The state of this machine's daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum DaemonPhase {
    /// This platform runs no daemon.
    Unsupported,
    /// The user turned it off.
    Disabled,
    /// None runs.
    Stopped,
    /// It was started and does not answer yet.
    Starting,
    /// It answers.
    Running,
    /// It was asked to stop.
    Stopping,
    /// A daemon of an earlier run holds the data directory and does not answer yet.
    Reattaching,
    /// It is not running; `failure` says why.
    Failed,
}

/// Why a daemon failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum DaemonFailureCode {
    /// There is no `aitd` to run.
    #[prop(rename = "binary_missing")]
    BinaryMissing,
    /// The system did not start it.
    #[prop(rename = "spawn_failed")]
    SpawnFailed,
    /// It ended by itself.
    Exited,
    /// It did not answer in time.
    #[prop(rename = "not_ready")]
    NotReady,
    /// Its token file cannot be read.
    #[prop(rename = "token_unreadable")]
    TokenUnreadable,
    /// Another process answers in its place.
    #[prop(rename = "pid_mismatch")]
    PidMismatch,
    /// Something else listens on its address.
    #[prop(rename = "address_in_use")]
    AddressInUse,
}

/// Where an `aitd` was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum BinarySource {
    /// The path the user chose.
    Settings,
    /// The variable `AITD_BIN`.
    Environment,
    /// The app's own resources.
    Bundled,
    /// A directory of `PATH`.
    Path,
}

/// Where the daemon's environment comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ShellEnvSource {
    /// The app's own environment.
    Inherited,
    /// The user's login shell.
    #[prop(rename = "login_shell")]
    LoginShell,
    /// The shell gave none; the app's own is used.
    Failed,
}

/// A failure of the daemon.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DaemonFailure {
    /// What happened.
    pub code: DaemonFailureCode,
    /// The same for people.
    pub message: String,
    /// The end of `daemon.log`.
    pub log_tail: String,
}

/// This machine's daemon.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DaemonStatus {
    /// How far it is.
    pub phase: DaemonPhase,
    /// Its lasting identity.
    #[prop(nullable)]
    pub server_id: Option<String>,
    /// Its process.
    #[prop(nullable)]
    pub pid: Option<u32>,
    /// `127.0.0.1:<port>`.
    #[prop(nullable)]
    pub listen: Option<String>,
    /// Its version.
    #[prop(nullable)]
    pub version: Option<String>,
    /// Epoch milliseconds.
    #[prop(nullable)]
    pub started_at_ms: Option<f64>,
    /// The directory it keeps its data in.
    pub data_dir: String,
    /// Started by an earlier run of the app and taken over.
    pub reattached: bool,
    /// Another version runs until its agents are idle.
    pub upgrade_waiting: bool,
    /// This app launched it, in this run or an earlier one. Only such a daemon is stopped,
    /// restarted or upgraded.
    pub owned: bool,
    /// Why it failed.
    #[prop(nullable)]
    pub failure: Option<DaemonFailure>,
}

/// How the daemon is kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct DaemonSettings {
    /// The app starts and keeps the daemon.
    pub enabled: bool,
    /// Default `127.0.0.1:0`.
    pub listen: String,
    /// It stays when the app quits (default `false`).
    pub keep_running_after_quit: bool,
    /// The `aitd` to run; null: the one `locateBinary` finds.
    #[prop(nullable)]
    pub binary_path: Option<String>,
}

impl Default for DaemonSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            listen: "127.0.0.1:0".to_owned(),
            keep_running_after_quit: false,
            binary_path: None,
        }
    }
}

/// An `aitd` on this machine: a program of its own, never linked into the app.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct DaemonBinary {
    /// Where it is.
    pub path: String,
    /// `environment`: `AITD_BIN`. `bundled`: the app's `resources/bin/aitd`.
    pub source: BinarySource,
    /// What `aitd --version` said.
    #[prop(nullable)]
    pub version: Option<String>,
}

/// Which daemon to stop: the one the user saw, not one started since.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(exact)]
pub struct StopConfirmation {
    /// `DaemonStatus.pid`.
    pub pid: u32,
    /// `DaemonStatus.startedAtMs`.
    pub started_at_ms: f64,
}

/// What the login shell gave.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ShellEnvReport {
    /// Where the environment comes from.
    pub source: ShellEnvSource,
    /// The shell that was asked.
    #[prop(nullable)]
    pub shell: Option<String>,
    /// How long it took, in milliseconds.
    pub duration_ms: u32,
    /// The entries of `PATH`; no other variable reaches TSX.
    pub path: Vec<String>,
    /// Why the shell gave none.
    #[prop(nullable)]
    pub error: Option<String>,
}

/// Kind of external desktop target.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum EditorTargetKind {
    /// A code editor or IDE.
    Editor,
    /// The platform file manager.
    #[prop(rename = "file-manager")]
    FileManager,
}

/// An external editor or file manager detected on this machine.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct EditorTargetInfo {
    /// Stable target identifier (`vscode`, `cursor`, `zed`, `finder`, etc.).
    pub id: String,
    /// Human-readable display label.
    pub label: String,
    /// Whether this target is an editor or the file manager.
    pub kind: EditorTargetKind,
}

/// Request to open a local workspace or file in a specific editor target.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
#[prop(exact)]
pub struct OpenEditorRequest {
    /// Target identifier returned by `listEditorTargets`.
    pub editor_id: String,
    /// Absolute local directory path of the workspace.
    pub workspace_path: String,
    /// Optional absolute local file path to open within the workspace.
    #[prop(nullable)]
    pub file_path: Option<String>,
    /// Optional 1-based line number.
    #[prop(nullable)]
    pub line: Option<u32>,
    /// Optional 1-based column number.
    #[prop(nullable)]
    pub column: Option<u32>,
}

/// An installed font family discovered on this machine.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct SystemFontInfo {
    /// Family name suitable for `fontFamily`.
    pub family: String,
    /// Whether the family is fixed-width / monospace.
    pub monospace: bool,
}

/// Physical dimensions and optional logical geometry for a connected monitor.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct MonitorPhysicalInfo {
    /// 16-hex-digit display ID matching NSH `Display.id`.
    pub display_id: String,
    /// Alternative hashed IDs (e.g. EDID model name or HDMI alias) for display matching.
    pub alt_display_ids: Vec<String>,
    /// Physical screen width in millimeters (`0` when unknown).
    pub width_mm: u32,
    /// Physical screen height in millimeters (`0` when unknown).
    pub height_mm: u32,
    /// Optional logical width in pixels reported by the compositor.
    #[prop(nullable)]
    pub logical_width: Option<u32>,
    /// Optional logical height in pixels reported by the compositor.
    #[prop(nullable)]
    pub logical_height: Option<u32>,
    /// Optional compositor scale factor.
    #[prop(nullable)]
    pub scale_factor: Option<f64>,
}

/// System text scale and connected monitor physical dimensions on desktop platforms.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SystemDisplayInfo {
    /// Live OS text scale (`gtk-xft-dpi / 96` on Linux), or null when unavailable.
    #[prop(nullable)]
    pub system_font_scale: Option<f64>,
    /// Connected monitors with EDID / compositor physical dimensions.
    pub monitors: Vec<MonitorPhysicalInfo>,
}

/// This machine's daemon and shell.
#[module]
pub struct DesktopHost;

#[module]
impl DesktopHost {
    /// Whether this platform can run a daemon: macOS, Linux, and Windows once its daemon ships.
    pub fn is_supported() -> bool {
        cfg!(any(target_os = "macos", target_os = "linux"))
    }

    /// Whether this platform can reach hosts over SSH: macOS, Linux and Windows.
    pub fn supports_ssh() -> bool {
        cfg!(any(
            target_os = "macos",
            target_os = "linux",
            target_os = "windows"
        ))
    }

    /// Reads the settings, takes a kept daemon over or starts one, and gives the core the SSH
    /// connector. Does nothing where the platform supports neither.
    pub fn install(sys: System, cx: CallCx<'_>) -> Later<()> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).install(&cx)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (sys, cx);
            Later::new(async { Ok::<(), JsError>(()) })
        }
    }

    /// The daemon now.
    pub fn status(sys: System) -> DaemonStatus {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).status()
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            unsupported_status()
        }
    }

    /// Hears its changes.
    pub fn on_status(
        #[args(status)] listener: Callback<DaemonStatus>,
        sys: System,
        cx: CallCx<'_>,
    ) -> Stop {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).on_status(listener, &cx)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (listener, sys, cx);
            Stop::new(|| {})
        }
    }

    /// Finds the `aitd` to run; null when there is none.
    pub async fn locate_binary(sys: System) -> Option<DaemonBinary> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys)
                .locate_binary()
                .await
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            None
        }
    }

    /// The settings.
    pub fn settings(sys: System) -> DaemonSettings {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).settings()
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            DaemonSettings {
                enabled: false,
                ..DaemonSettings::default()
            }
        }
    }

    /// Saves settings; another `listen` or binary restarts the daemon.
    pub async fn set_settings(
        settings: DaemonSettings,
        sys: System,
    ) -> Result<DaemonStatus, JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys)
                .set_settings(settings)
                .await
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (settings, sys);
            Err(unsupported_error())
        }
    }

    /// Starts it, or takes the running one over; resolves once it answers (30 seconds).
    pub async fn start(sys: System) -> Result<DaemonStatus, JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).start().await
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            Err(unsupported_error())
        }
    }

    /// Stops the daemon the user confirmed.
    pub async fn stop(
        confirmation: StopConfirmation,
        sys: System,
    ) -> Result<DaemonStatus, JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys)
                .stop(confirmation)
                .await
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (confirmation, sys);
            Err(unsupported_error())
        }
    }

    /// Stops the daemon the user confirmed and starts another.
    pub async fn restart(
        confirmation: StopConfirmation,
        sys: System,
    ) -> Result<DaemonStatus, JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys)
                .restart(confirmation)
                .await
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (confirmation, sys);
            Err(unsupported_error())
        }
    }

    /// The end of `daemon.log`.
    pub async fn read_log(max_bytes: Option<u32>, sys: System) -> Result<String, JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys)
                .read_log(max_bytes)
                .await
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (max_bytes, sys);
            Err(unsupported_error())
        }
    }

    /// What the login shell gave the daemon's environment.
    pub fn shell_env(sys: System) -> ShellEnvReport {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).shell_env()
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            ShellEnvReport {
                source: ShellEnvSource::Inherited,
                shell: None,
                duration_ms: 0,
                path: Vec::new(),
                error: None,
            }
        }
    }

    /// Call before the app quits: hands the daemon on, or stops it.
    pub async fn prepare_quit(sys: System) {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).prepare_quit().await;
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
        }
    }

    /// Whether this platform supports external editor launching and file-manager actions.
    pub fn supports_desktop_opener() -> bool {
        cfg!(any(
            target_os = "macos",
            target_os = "linux",
            target_os = "windows"
        ))
    }

    /// Lists external editors and the platform file manager available on this machine.
    pub fn list_editor_targets(sys: System) -> Vec<EditorTargetInfo> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).list_editor_targets()
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            Vec::new()
        }
    }

    /// Opens a local workspace or file in the requested editor target using an argv array.
    pub fn open_editor_target(request: OpenEditorRequest, sys: System) -> Result<(), JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).open_editor_target(request)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (request, sys);
            Err(unsupported_error())
        }
    }

    /// Reveals a local file or folder in the platform file manager.
    pub fn reveal_in_file_manager(path: String, sys: System) -> Result<(), JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).reveal_in_file_manager(path)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (path, sys);
            Err(unsupported_error())
        }
    }

    /// Opens a local file or folder with the operating system's default application.
    pub fn open_with_default(path: String, sys: System) -> Result<(), JsError> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).open_with_default(path)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (path, sys);
            Err(unsupported_error())
        }
    }

    /// Returns whether `path` is an existing absolute directory on this machine.
    pub fn check_directory(path: String, sys: System) -> bool {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).check_directory(path)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = (path, sys);
            false
        }
    }

    /// Lists installed system font families on desktop platforms.
    pub fn list_system_fonts(sys: System) -> Vec<SystemFontInfo> {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).list_system_fonts()
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            Vec::new()
        }
    }

    /// Reads OS text scale and connected monitor physical dimensions on desktop platforms.
    pub fn read_display_info(sys: System) -> SystemDisplayInfo {
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        {
            desktop::HostRuntime::from_system(&sys).read_display_info()
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        {
            let _ = sys;
            SystemDisplayInfo {
                system_font_scale: None,
                monitors: Vec::new(),
            }
        }
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn unsupported_status() -> DaemonStatus {
    DaemonStatus {
        phase: DaemonPhase::Unsupported,
        server_id: None,
        pid: None,
        listen: None,
        version: None,
        started_at_ms: None,
        data_dir: String::new(),
        reattached: false,
        upgrade_waiting: false,
        owned: false,
        failure: None,
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn unsupported_error() -> JsError {
    JsError::Error("this platform does not run a built-in Ait daemon".to_owned())
        .with_code("core_unsupported")
        .with("retryable", false)
}

#[cfg(test)]
mod tests;
