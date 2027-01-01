//! External editor discovery, detached argv launch, reveal in file manager, default open,
//! and directory validation for desktop platforms.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::{EditorTargetInfo, EditorTargetKind, OpenEditorRequest};

use super::environment::Environment;

const RUNTIME_CONTROL_ENV_KEYS: &[&str] = &[
    "PASEO_NODE_ENV",
    "PASEO_DESKTOP_MANAGED",
    "PASEO_SUPERVISED",
    "ELECTRON_RUN_AS_NODE",
    "ELECTRON_NO_ATTACH_CONSOLE",
    "AIT_SERVER_TOKEN",
];

const MAC_LAUNCHABLE_EXTS: &[&str] = &[
    "app", "pkg", "mpkg", "workflow", "action", "prefpane", "saver",
];

/// Target desktop OS kind for discovery and argument formatting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetOs {
    /// macOS (Darwin).
    Macos,
    /// Windows.
    Windows,
    /// Linux and other Unix desktops.
    Linux,
}

impl TargetOs {
    /// Returns the host target OS compiled into this binary.
    #[must_use]
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Macos
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// Argument style expected by an editor executable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArgStyle {
    /// VS Code family: `[workspace]` or `[workspace, file]` or `[workspace, --goto, file:l:c]`.
    Goto,
    /// Zed: `[workspace]` or `[workspace, file:l:c]`.
    Zed,
    /// Kiro: `["ide", workspace, ...]` with `--goto`.
    Kiro,
    /// `JetBrains` & Android Studio: `[--line l, --column c, workspace, file]`.
    JetBrains,
    /// Android Studio places `[workspace, --line l, --column c, file]`.
    AndroidStudio,
    /// OS file manager.
    FileManager,
}

/// Specification of one supported editor or file-manager target (matches upstream Ait 1:1).
struct TargetSpec {
    id: &'static str,
    label: &'static str,
    kind: EditorTargetKind,
    commands: &'static [&'static str],
    mac_apps: &'static [&'static str],
    mac_bundle_bins: &'static [&'static str],
    win_candidates: &'static [(&'static str, &'static str)],
    style: ArgStyle,
    os_filter: Option<TargetOs>,
}

const TARGETS: &[TargetSpec] = &[
    TargetSpec {
        id: "cursor",
        label: "Cursor",
        kind: EditorTargetKind::Editor,
        commands: &["cursor"],
        mac_apps: &["Cursor"],
        mac_bundle_bins: &["Cursor.app/Contents/Resources/app/bin/cursor"],
        win_candidates: &[
            (
                "LOCALAPPDATA",
                "Programs/cursor/resources/app/bin/cursor.cmd",
            ),
            ("LOCALAPPDATA", "Programs/cursor/Cursor.exe"),
            ("ProgramFiles", "Cursor/resources/app/bin/cursor.cmd"),
            ("ProgramFiles", "Cursor/Cursor.exe"),
        ],
        style: ArgStyle::Goto,
        os_filter: None,
    },
    TargetSpec {
        id: "trae",
        label: "Trae",
        kind: EditorTargetKind::Editor,
        commands: &["trae"],
        mac_apps: &[],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::Goto,
        os_filter: None,
    },
    TargetSpec {
        id: "kiro",
        label: "Kiro",
        kind: EditorTargetKind::Editor,
        commands: &["kiro"],
        mac_apps: &[],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::Kiro,
        os_filter: None,
    },
    TargetSpec {
        id: "vscode",
        label: "VS Code",
        kind: EditorTargetKind::Editor,
        commands: &["code"],
        mac_apps: &["Visual Studio Code"],
        mac_bundle_bins: &["Visual Studio Code.app/Contents/Resources/app/bin/code"],
        win_candidates: &[
            ("LOCALAPPDATA", "Programs/Microsoft VS Code/bin/code.cmd"),
            ("ProgramFiles", "Microsoft VS Code/bin/code.cmd"),
        ],
        style: ArgStyle::Goto,
        os_filter: None,
    },
    TargetSpec {
        id: "vscode-insiders",
        label: "VS Code Insiders",
        kind: EditorTargetKind::Editor,
        commands: &["code-insiders"],
        mac_apps: &["Visual Studio Code - Insiders"],
        mac_bundle_bins: &["Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code"],
        win_candidates: &[
            (
                "LOCALAPPDATA",
                "Programs/Microsoft VS Code Insiders/bin/code-insiders.cmd",
            ),
            (
                "ProgramFiles",
                "Microsoft VS Code Insiders/bin/code-insiders.cmd",
            ),
        ],
        style: ArgStyle::Goto,
        os_filter: None,
    },
    TargetSpec {
        id: "vscodium",
        label: "VSCodium",
        kind: EditorTargetKind::Editor,
        commands: &["codium"],
        mac_apps: &["VSCodium"],
        mac_bundle_bins: &["VSCodium.app/Contents/Resources/app/bin/codium"],
        win_candidates: &[
            ("LOCALAPPDATA", "Programs/VSCodium/bin/codium.cmd"),
            ("ProgramFiles", "VSCodium/bin/codium.cmd"),
        ],
        style: ArgStyle::Goto,
        os_filter: None,
    },
    TargetSpec {
        id: "zed",
        label: "Zed",
        kind: EditorTargetKind::Editor,
        commands: &["zed", "zeditor"],
        mac_apps: &["Zed"],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::Zed,
        os_filter: None,
    },
    TargetSpec {
        id: "antigravity",
        label: "Antigravity",
        kind: EditorTargetKind::Editor,
        commands: &["agy", "antigravity"],
        mac_apps: &[],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::Goto,
        os_filter: None,
    },
    TargetSpec {
        id: "android-studio",
        label: "Android Studio",
        kind: EditorTargetKind::Editor,
        commands: &["studio", "studio64"],
        mac_apps: &[],
        mac_bundle_bins: &["Android Studio.app/Contents/MacOS/studio"],
        win_candidates: &[],
        style: ArgStyle::AndroidStudio,
        os_filter: None,
    },
    TargetSpec {
        id: "intellij-idea",
        label: "IntelliJ IDEA",
        kind: EditorTargetKind::Editor,
        commands: &["idea", "idea64"],
        mac_apps: &[],
        mac_bundle_bins: &[
            "IntelliJ IDEA.app/Contents/MacOS/idea",
            "IntelliJ IDEA Ultimate.app/Contents/MacOS/idea",
            "IntelliJ IDEA CE.app/Contents/MacOS/idea",
            "IntelliJ IDEA Community Edition.app/Contents/MacOS/idea",
        ],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "aqua",
        label: "Aqua",
        kind: EditorTargetKind::Editor,
        commands: &["aqua", "aqua64"],
        mac_apps: &[],
        mac_bundle_bins: &["Aqua.app/Contents/MacOS/aqua"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "clion",
        label: "CLion",
        kind: EditorTargetKind::Editor,
        commands: &["clion", "clion64"],
        mac_apps: &[],
        mac_bundle_bins: &["CLion.app/Contents/MacOS/clion"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "datagrip",
        label: "DataGrip",
        kind: EditorTargetKind::Editor,
        commands: &["datagrip", "datagrip64"],
        mac_apps: &[],
        mac_bundle_bins: &["DataGrip.app/Contents/MacOS/datagrip"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "dataspell",
        label: "DataSpell",
        kind: EditorTargetKind::Editor,
        commands: &["dataspell", "dataspell64"],
        mac_apps: &[],
        mac_bundle_bins: &["DataSpell.app/Contents/MacOS/dataspell"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "goland",
        label: "GoLand",
        kind: EditorTargetKind::Editor,
        commands: &["goland", "goland64"],
        mac_apps: &[],
        mac_bundle_bins: &["GoLand.app/Contents/MacOS/goland"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "phpstorm",
        label: "PhpStorm",
        kind: EditorTargetKind::Editor,
        commands: &["phpstorm", "phpstorm64"],
        mac_apps: &[],
        mac_bundle_bins: &["PhpStorm.app/Contents/MacOS/phpstorm"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "pycharm",
        label: "PyCharm",
        kind: EditorTargetKind::Editor,
        commands: &["pycharm", "pycharm64"],
        mac_apps: &[],
        mac_bundle_bins: &[
            "PyCharm.app/Contents/MacOS/pycharm",
            "PyCharm Professional Edition.app/Contents/MacOS/pycharm",
            "PyCharm CE.app/Contents/MacOS/pycharm",
            "PyCharm Community Edition.app/Contents/MacOS/pycharm",
        ],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "rider",
        label: "Rider",
        kind: EditorTargetKind::Editor,
        commands: &["rider", "rider64"],
        mac_apps: &[],
        mac_bundle_bins: &["Rider.app/Contents/MacOS/rider"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "rubymine",
        label: "RubyMine",
        kind: EditorTargetKind::Editor,
        commands: &["rubymine", "rubymine64"],
        mac_apps: &[],
        mac_bundle_bins: &["RubyMine.app/Contents/MacOS/rubymine"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "rustrover",
        label: "RustRover",
        kind: EditorTargetKind::Editor,
        commands: &["rustrover", "rustrover64"],
        mac_apps: &[],
        mac_bundle_bins: &["RustRover.app/Contents/MacOS/rustrover"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "webstorm",
        label: "WebStorm",
        kind: EditorTargetKind::Editor,
        commands: &["webstorm", "webstorm64"],
        mac_apps: &[],
        mac_bundle_bins: &["WebStorm.app/Contents/MacOS/webstorm"],
        win_candidates: &[],
        style: ArgStyle::JetBrains,
        os_filter: None,
    },
    TargetSpec {
        id: "finder",
        label: "Finder",
        kind: EditorTargetKind::FileManager,
        commands: &[],
        mac_apps: &[],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::FileManager,
        os_filter: Some(TargetOs::Macos),
    },
    TargetSpec {
        id: "explorer",
        label: "Explorer",
        kind: EditorTargetKind::FileManager,
        commands: &[],
        mac_apps: &[],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::FileManager,
        os_filter: Some(TargetOs::Windows),
    },
    TargetSpec {
        id: "file-manager",
        label: "Files",
        kind: EditorTargetKind::FileManager,
        commands: &[],
        mac_apps: &[],
        mac_bundle_bins: &[],
        win_candidates: &[],
        style: ArgStyle::FileManager,
        os_filter: Some(TargetOs::Linux),
    },
];

/// Concrete program + argument array to spawn without a shell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchSpec {
    /// Executable path or name.
    pub command: String,
    /// Arguments passed directly via argv.
    pub args: Vec<String>,
}

/// Errors produced by desktop opener operations.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OpenerError {
    /// Path validation failed.
    #[error("{0}")]
    InvalidPath(String),
    /// Unknown or unavailable editor target.
    #[error("{0}")]
    Unavailable(String),
    /// Unsafe command argument rejected (e.g., quotes/NUL/newlines for Windows batch scripts).
    #[error("{0}")]
    UnsafeArgument(String),
    /// Process launch failed.
    #[error("{0}")]
    SpawnFailed(String),
}

impl OpenerError {
    /// Stable error code for the JS contract.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidPath(_) => "invalid_path",
            Self::Unavailable(_) => "target_unavailable",
            Self::UnsafeArgument(_) => "unsafe_argument",
            Self::SpawnFailed(_) => "spawn_failed",
        }
    }
}

/// Whether `directory` is a macOS launchable bundle whose opening would execute code.
#[must_use]
pub fn is_launchable_bundle(directory: &str, os: TargetOs) -> bool {
    if os != TargetOs::Macos {
        return false;
    }
    let trimmed = directory.trim_end_matches('/');
    let Some((_, ext)) = trimmed.rsplit_once('.') else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    MAC_LAUNCHABLE_EXTS.contains(&lower.as_str())
}

/// Returns `true` when `path` is an absolute path to an existing directory on disk.
#[must_use]
pub fn check_directory(path: &str) -> bool {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return false;
    }
    let candidate = Path::new(trimmed);
    candidate.is_absolute() && candidate.is_dir()
}

/// Lists editor and file-manager targets available on this machine.
#[must_use]
pub fn list_editor_targets(env: &Environment, home: &Path) -> Vec<EditorTargetInfo> {
    let os = TargetOs::current();
    list_editor_targets_for(os, env, home, &|path| Path::new(path).exists())
}

pub(crate) fn list_editor_targets_for(
    os: TargetOs,
    env: &Environment,
    home: &Path,
    path_exists: &dyn Fn(&str) -> bool,
) -> Vec<EditorTargetInfo> {
    TARGETS
        .iter()
        .filter(|spec| target_matches_os(spec, os))
        .filter(|spec| is_target_installed(spec, os, env, home, path_exists))
        .map(|spec| EditorTargetInfo {
            id: spec.id.to_owned(),
            label: spec.label.to_owned(),
            kind: spec.kind,
        })
        .collect()
}

/// Resolves and launches an editor target for `request` without using a shell.
pub fn open_editor_target(
    request: &OpenEditorRequest,
    env: &Environment,
    home: &Path,
) -> Result<(), OpenerError> {
    let os = TargetOs::current();
    validate_open_request(request)?;
    let spec = build_editor_launch(request, os, env, home, &|path| Path::new(path).exists())?;
    spawn_detached(&spec, env)
}

/// Reveals `raw_path` selected in the platform file manager.
pub fn reveal_in_file_manager(raw_path: &str, env: &Environment) -> Result<(), OpenerError> {
    let path = validate_existing_absolute(raw_path, "Reveal path")?;
    let spec = build_reveal_spec(&path, TargetOs::current());
    spawn_detached(&spec, env)
}

/// Opens `raw_path` with the operating system's default application.
/// Launchable macOS bundles are revealed instead of executed.
pub fn open_with_default(raw_path: &str, env: &Environment) -> Result<(), OpenerError> {
    let os = TargetOs::current();
    let path = validate_existing_absolute(raw_path, "Path")?;
    let canonical = std::fs::canonicalize(&path)
        .unwrap_or_else(|_| PathBuf::from(&path))
        .to_string_lossy()
        .into_owned();
    let spec = if is_launchable_bundle(&canonical, os) {
        build_reveal_spec(&canonical, os)
    } else {
        build_open_default_spec(&canonical, os)
    };
    spawn_detached(&spec, env)
}

fn validate_existing_absolute(raw: &str, label: &str) -> Result<String, OpenerError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(OpenerError::InvalidPath(format!(
            "{label} must be a valid absolute path."
        )));
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err(OpenerError::InvalidPath(format!(
            "{label} must be an absolute local path."
        )));
    }
    if !path.exists() {
        return Err(OpenerError::InvalidPath(format!(
            "Path does not exist: {trimmed}"
        )));
    }
    Ok(trimmed.to_owned())
}

fn validate_open_request(request: &OpenEditorRequest) -> Result<(), OpenerError> {
    let workspace = validate_existing_absolute(&request.workspace_path, "Workspace path")?;
    if !Path::new(&workspace).is_dir() {
        return Err(OpenerError::InvalidPath(format!(
            "Workspace path must be a directory: {workspace}"
        )));
    }
    if let Some(file_path) = &request.file_path {
        let _ = validate_existing_absolute(file_path, "File path")?;
    }
    Ok(())
}

pub(crate) fn build_editor_launch(
    request: &OpenEditorRequest,
    os: TargetOs,
    env: &Environment,
    home: &Path,
    path_exists: &dyn Fn(&str) -> bool,
) -> Result<LaunchSpec, OpenerError> {
    let spec = TARGETS
        .iter()
        .find(|candidate| candidate.id == request.editor_id)
        .ok_or_else(|| {
            OpenerError::Unavailable(format!("Unknown editor target: {}", request.editor_id))
        })?;
    if !target_matches_os(spec, os) {
        return Err(OpenerError::Unavailable(format!(
            "Editor target unavailable on this platform: {}",
            spec.label
        )));
    }
    if spec.style == ArgStyle::FileManager {
        return Ok(if let Some(file_path) = &request.file_path {
            build_reveal_spec(file_path, os)
        } else if is_launchable_bundle(&request.workspace_path, os) {
            build_reveal_spec(&request.workspace_path, os)
        } else {
            build_open_default_spec(&request.workspace_path, os)
        });
    }

    if let Some(command) = resolve_target_command(spec, os, env, home, path_exists) {
        let args = format_editor_args(spec.style, request);
        ensure_cmd_safe(&command, &args, os)?;
        return Ok(LaunchSpec { command, args });
    }
    if os == TargetOs::Macos
        && let Some(app_name) = find_mac_app(spec, home, path_exists)
    {
        let mut args = vec![
            "-a".to_owned(),
            app_name.to_owned(),
            request.workspace_path.clone(),
        ];
        if let Some(file_path) = &request.file_path {
            args.push(file_path.clone());
        }
        return Ok(LaunchSpec {
            command: "/usr/bin/open".to_owned(),
            args,
        });
    }
    Err(OpenerError::Unavailable(format!(
        "Editor target unavailable: {}",
        spec.label
    )))
}

pub(crate) fn build_reveal_spec(path: &str, os: TargetOs) -> LaunchSpec {
    match os {
        TargetOs::Macos => LaunchSpec {
            command: "/usr/bin/open".to_owned(),
            args: vec!["-R".to_owned(), path.to_owned()],
        },
        TargetOs::Windows => LaunchSpec {
            command: "explorer.exe".to_owned(),
            args: vec![format!("/select,{path}")],
        },
        TargetOs::Linux => {
            let open_target = Path::new(path)
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .map_or_else(|| path.to_owned(), |p| p.to_string_lossy().into_owned());
            LaunchSpec {
                command: "xdg-open".to_owned(),
                args: vec![open_target],
            }
        }
    }
}

pub(crate) fn build_open_default_spec(path: &str, os: TargetOs) -> LaunchSpec {
    match os {
        TargetOs::Macos => LaunchSpec {
            command: "/usr/bin/open".to_owned(),
            args: vec![path.to_owned()],
        },
        TargetOs::Windows => LaunchSpec {
            command: "explorer.exe".to_owned(),
            args: vec![path.to_owned()],
        },
        TargetOs::Linux => LaunchSpec {
            command: "xdg-open".to_owned(),
            args: vec![path.to_owned()],
        },
    }
}

fn format_location(file_path: &str, line: Option<u32>, column: Option<u32>) -> String {
    match (line, column) {
        (Some(line), Some(column)) => format!("{file_path}:{line}:{column}"),
        (Some(line), None) => format!("{file_path}:{line}"),
        (None, _) => file_path.to_owned(),
    }
}

fn format_editor_args(style: ArgStyle, request: &OpenEditorRequest) -> Vec<String> {
    let ws = &request.workspace_path;
    let Some(file) = &request.file_path else {
        return match style {
            ArgStyle::Kiro => vec!["ide".to_owned(), ws.clone()],
            ArgStyle::Goto
            | ArgStyle::Zed
            | ArgStyle::JetBrains
            | ArgStyle::AndroidStudio
            | ArgStyle::FileManager => vec![ws.clone()],
        };
    };
    match style {
        ArgStyle::Goto => {
            if request.line.is_some() {
                vec![
                    ws.clone(),
                    "--goto".to_owned(),
                    format_location(file, request.line, request.column),
                ]
            } else {
                vec![ws.clone(), file.clone()]
            }
        }
        ArgStyle::Zed => vec![
            ws.clone(),
            format_location(file, request.line, request.column),
        ],
        ArgStyle::Kiro => {
            if request.line.is_some() {
                vec![
                    "ide".to_owned(),
                    ws.clone(),
                    "--goto".to_owned(),
                    format_location(file, request.line, request.column),
                ]
            } else {
                vec!["ide".to_owned(), ws.clone(), file.clone()]
            }
        }
        ArgStyle::JetBrains => {
            let mut args = Vec::with_capacity(6);
            if let Some(line) = request.line {
                args.push("--line".to_owned());
                args.push(line.to_string());
            }
            if let Some(column) = request.column {
                args.push("--column".to_owned());
                args.push(column.to_string());
            }
            args.push(ws.clone());
            args.push(file.clone());
            args
        }
        ArgStyle::AndroidStudio => {
            let mut args = Vec::with_capacity(6);
            args.push(ws.clone());
            if let Some(line) = request.line {
                args.push("--line".to_owned());
                args.push(line.to_string());
            }
            if let Some(column) = request.column {
                args.push("--column".to_owned());
                args.push(column.to_string());
            }
            args.push(file.clone());
            args
        }
        ArgStyle::FileManager => vec![file.clone()],
    }
}

fn target_matches_os(spec: &TargetSpec, os: TargetOs) -> bool {
    spec.os_filter.is_none_or(|only| only == os)
}

fn is_target_installed(
    spec: &TargetSpec,
    os: TargetOs,
    env: &Environment,
    home: &Path,
    path_exists: &dyn Fn(&str) -> bool,
) -> bool {
    if spec.style == ArgStyle::FileManager {
        return true;
    }
    resolve_target_command(spec, os, env, home, path_exists).is_some()
        || (os == TargetOs::Macos && find_mac_app(spec, home, path_exists).is_some())
}

fn find_mac_app<'a>(
    spec: &'a TargetSpec,
    home: &Path,
    path_exists: &dyn Fn(&str) -> bool,
) -> Option<&'a str> {
    let home_str = home.to_string_lossy();
    spec.mac_apps.iter().copied().find(|name| {
        let candidates = [
            format!("/Applications/{name}.app"),
            format!("{home_str}/Applications/{name}.app"),
            format!("/System/Applications/{name}.app"),
        ];
        candidates.iter().any(|candidate| path_exists(candidate))
    })
}

fn resolve_target_command(
    spec: &TargetSpec,
    os: TargetOs,
    env: &Environment,
    home: &Path,
    path_exists: &dyn Fn(&str) -> bool,
) -> Option<String> {
    let path_value = env
        .text("PATH")
        .or_else(|| env.text("Path"))
        .or_else(|| env.text("path"))
        .unwrap_or("");
    let delimiter = if os == TargetOs::Windows { ';' } else { ':' };

    for command in spec.commands {
        for directory in path_value.split(delimiter) {
            if directory.is_empty() {
                continue;
            }
            let base = format!("{directory}/{command}");
            if os != TargetOs::Windows {
                if path_exists(&base) {
                    return Some(base);
                }
                continue;
            }
            let has_ext = Path::new(command).extension().is_some();
            let exts: &[&str] = if has_ext {
                &[""]
            } else {
                &[".exe", ".cmd", ".bat", ".com", ""]
            };
            for ext in exts {
                let candidate = format!("{base}{ext}");
                if path_exists(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }

    if os == TargetOs::Macos {
        let home_str = home.to_string_lossy();
        for rel in spec.mac_bundle_bins {
            let system_path = format!("/Applications/{rel}");
            if path_exists(&system_path) {
                return Some(system_path);
            }
            let user_path = format!("{home_str}/Applications/{rel}");
            if path_exists(&user_path) {
                return Some(user_path);
            }
        }
    }

    if os == TargetOs::Windows {
        for (var_name, rel) in spec.win_candidates {
            if let Some(root) = env.text(var_name) {
                let candidate = format!("{root}/{rel}");
                if path_exists(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }

    None
}

fn ensure_cmd_safe(command: &str, args: &[String], os: TargetOs) -> Result<(), OpenerError> {
    if os != TargetOs::Windows {
        return Ok(());
    }
    let is_batch = Path::new(command)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if !is_batch {
        return Ok(());
    }
    let is_unsafe = |value: &str| {
        value
            .chars()
            .any(|ch| matches!(ch, '"' | '\r' | '\n' | '\0'))
    };
    if is_unsafe(command) || args.iter().any(|arg| is_unsafe(arg)) {
        return Err(OpenerError::UnsafeArgument(
            "Editor target command lines cannot contain quotes or line breaks.".to_owned(),
        ));
    }
    Ok(())
}

fn spawn_detached(spec: &LaunchSpec, env: &Environment) -> Result<(), OpenerError> {
    let mut cmd = Command::new(&spec.command);
    cmd.args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for key in RUNTIME_CONTROL_ENV_KEYS {
        cmd.env_remove(key);
    }
    for (key, value) in env.iter() {
        let blocked = key
            .to_str()
            .is_some_and(|name| RUNTIME_CONTROL_ENV_KEYS.contains(&name));
        if !blocked {
            cmd.env(key, value);
        }
    }
    cmd.spawn().map(|_child| ()).map_err(|error| {
        OpenerError::SpawnFailed(format!("Failed to launch {}: {error}", spec.command))
    })
}

#[cfg(test)]
mod tests;
