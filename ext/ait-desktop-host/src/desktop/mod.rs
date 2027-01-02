//! Desktop implementation of `ait-desktop-host`: local `aitd` supervision and SSH connectors.

pub mod binary;
pub mod display;
pub mod environment;
pub mod fonts;
pub mod listen;
pub mod log;
pub mod manager;
pub mod opener;
pub mod paths;
pub mod probe;
pub mod process;
pub mod record;
pub mod settings;
pub mod ssh;
pub mod timestamp;
pub mod websocket;

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;

use ait_client_core::HostTransport;
use ait_client_core::bridge::{LocalDaemon, Secret, register_connector, set_local_daemon};
use nsh_core::element::Local;
use nsh_core::image::AssetBase;
use nsh_core::prelude::*;
use tokio::sync::watch;

use self::environment::UserEnvironment;
use self::manager::{ActiveDaemon, DaemonManager, ManagerConfig, ManagerError, StatusUpdate};
use self::paths::DataDir;
use self::settings::SettingsStore;
use self::ssh::SshConnector;
use crate::{
    DaemonBinary, DaemonPhase, DaemonSettings, DaemonStatus, EditorTargetInfo, OpenEditorRequest,
    ShellEnvReport, StopConfirmation, SystemDisplayInfo, SystemFontInfo,
};

/// Whether this desktop OS supports running the bundled local `aitd` daemon.
pub const DAEMON_SUPPORTED: bool = cfg!(any(target_os = "macos", target_os = "linux"));

/// Per-VM runtime state held inside `System::locals`.
#[derive(Default)]
pub struct HostRuntime {
    state: RefCell<Option<Initialized>>,
    listeners: RefCell<Vec<(u64, Callback<DaemonStatus>)>>,
    next_listener: Cell<u64>,
    ssh_registered: Cell<bool>,
    installed: Cell<bool>,
    pump_stop: RefCell<Option<watch::Sender<bool>>>,
    last_active: RefCell<Option<ActiveDaemon>>,
}

struct Initialized {
    environment: Arc<UserEnvironment>,
    manager: Arc<DaemonManager>,
}

impl Local for HostRuntime {
    fn close(&self) {
        self.stop_pump();
        self.listeners.borrow_mut().clear();
        if self.last_active.borrow_mut().take().is_some() {
            set_local_daemon(None);
        }
    }
}

impl HostRuntime {
    /// Returns the per-VM runtime from `sys.locals`, creating it on first use.
    pub fn from_system(sys: &System) -> Rc<Self> {
        let runtime = sys.locals.get::<Self>();
        runtime.ensure_initialized(sys);
        runtime
    }

    fn ensure_initialized(&self, sys: &System) {
        let mut slot = self.state.borrow_mut();
        if slot.is_some() {
            return;
        }
        let inherited = manager::inherited_environment();
        let home = home_dir(sys, &inherited);
        let root = paths::data_dir(&inherited, &home, cfg!(debug_assertions));
        let data_dir = DataDir::new(root.clone());
        let settings_path = sys
            .data_dir
            .as_ref()
            .map(|dir| dir.join(settings::FILE_NAME))
            .or_else(|| Some(root.join(settings::FILE_NAME)));
        let settings_store = SettingsStore::load(settings_path);
        let bundled = bundled_candidates(sys);
        let environment = Arc::new(UserEnvironment::new(inherited));
        let manager = DaemonManager::new(
            data_dir,
            Arc::clone(&environment),
            settings_store,
            bundled,
            ManagerConfig::default(),
        );
        *slot = Some(Initialized {
            environment,
            manager,
        });
    }

    fn manager(&self) -> Arc<DaemonManager> {
        Arc::clone(
            &self
                .state
                .borrow()
                .as_ref()
                .expect("HostRuntime is initialized before use")
                .manager,
        )
    }

    fn environment(&self) -> Arc<UserEnvironment> {
        Arc::clone(
            &self
                .state
                .borrow()
                .as_ref()
                .expect("HostRuntime is initialized before use")
                .environment,
        )
    }

    fn stop_pump(&self) {
        if let Some(stop) = self.pump_stop.borrow_mut().take() {
            let _ = stop.send(true);
        }
    }

    fn ensure_pump(self: &Rc<Self>, cx: &CallCx<'_>) {
        if self.pump_stop.borrow().is_some() {
            return;
        }
        let (stop_tx, mut stop_rx) = watch::channel(false);
        *self.pump_stop.borrow_mut() = Some(stop_tx);
        let mut updates = self.manager().subscribe();
        let weak = Rc::downgrade(self);
        cx.start(async move {
            loop {
                tokio::select! {
                    changed = updates.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        let update = updates.borrow_and_update().clone();
                        let Some(runtime) = weak.upgrade() else {
                            break;
                        };
                        runtime.dispatch_update(update);
                    }
                    _ = stop_rx.wait_for(|stopped| *stopped) => break,
                }
            }
        });
    }

    fn dispatch_update(&self, update: StatusUpdate) {
        self.sync_core_bridge(update.active);
        let listeners: Vec<_> = self
            .listeners
            .borrow()
            .iter()
            .map(|(_, callback)| callback.clone())
            .collect();
        for listener in listeners {
            listener.post(update.status.clone());
        }
    }

    fn sync_core_bridge(&self, active: Option<ActiveDaemon>) {
        // A managed daemon that is down stays a known host, offline: its settings, where it is
        // started again, hang on it. Turning management off or quitting forgets it.
        let managed = self.installed.get()
            && self
                .state
                .borrow()
                .as_ref()
                .is_some_and(|state| state.manager.settings().enabled);
        if active.is_none() && managed {
            return;
        }
        let mut current = self.last_active.borrow_mut();
        if *current == active {
            return;
        }
        current.clone_from(&active);
        let bridged = active.map(|daemon| LocalDaemon {
            connect_address: daemon.connect_address,
            token: Secret::new(daemon.token.expose()),
            server_id: daemon.server_id,
        });
        set_local_daemon(bridged);
    }

    /// Registers the SSH connector and boots the local daemon when supported and enabled.
    pub fn install(self: &Rc<Self>, cx: &CallCx<'_>) -> Later<()> {
        if !self.ssh_registered.replace(true) {
            let connector = Rc::new(SshConnector::new(self.environment()));
            register_connector(HostTransport::RemoteSsh, connector);
        }
        if !DAEMON_SUPPORTED {
            return Later::new(async { Ok::<(), JsError>(()) });
        }
        self.installed.set(true);
        self.ensure_pump(cx);
        let manager = self.manager();
        let weak = Rc::downgrade(self);
        Later::new(async move {
            manager.start_maintenance().await;
            manager.boot().await;
            if let Some(runtime) = weak.upgrade() {
                runtime.sync_core_bridge(manager.active_daemon());
            }
            Ok::<(), JsError>(())
        })
    }

    /// Current daemon status.
    pub fn status(&self) -> DaemonStatus {
        if !DAEMON_SUPPORTED {
            return unsupported_status(self.manager().data_dir().root());
        }
        self.manager().status()
    }

    /// Registers a status listener; never fires immediately (push rule P1).
    pub fn on_status(self: &Rc<Self>, listener: Callback<DaemonStatus>, cx: &CallCx<'_>) -> Stop {
        if !DAEMON_SUPPORTED {
            return Stop::new(|| {});
        }
        let id = self.next_listener.get();
        self.next_listener.set(id.wrapping_add(1));
        self.listeners.borrow_mut().push((id, listener));
        self.ensure_pump(cx);
        let weak = Rc::downgrade(self);
        Stop::new(move || {
            if let Some(runtime) = weak.upgrade() {
                runtime
                    .listeners
                    .borrow_mut()
                    .retain(|(entry, _)| *entry != id);
                if runtime.listeners.borrow().is_empty() && !runtime.installed.get() {
                    runtime.stop_pump();
                }
            }
        })
    }

    /// Locates the `aitd` binary on this machine.
    pub async fn locate_binary(&self) -> Option<DaemonBinary> {
        if !DAEMON_SUPPORTED {
            return None;
        }
        self.manager().locate_binary().await
    }

    /// Current daemon settings.
    pub fn settings(&self) -> DaemonSettings {
        if !DAEMON_SUPPORTED {
            return DaemonSettings {
                enabled: false,
                ..DaemonSettings::default()
            };
        }
        self.manager().settings()
    }

    /// Updates daemon settings.
    pub async fn set_settings(
        self: &Rc<Self>,
        next: DaemonSettings,
    ) -> Result<DaemonStatus, JsError> {
        if !DAEMON_SUPPORTED {
            return Err(unsupported_error());
        }
        let manager = self.manager();
        let result = manager
            .set_settings(next)
            .await
            .map_err(manager_error_to_js);
        self.sync_core_bridge(manager.active_daemon());
        result
    }

    /// Starts or adopts the local daemon.
    pub async fn start(self: &Rc<Self>) -> Result<DaemonStatus, JsError> {
        if !DAEMON_SUPPORTED {
            return Err(unsupported_error());
        }
        let manager = self.manager();
        let result = manager.start().await.map_err(manager_error_to_js);
        self.sync_core_bridge(manager.active_daemon());
        result
    }

    /// Stops the confirmed daemon.
    pub async fn stop(
        self: &Rc<Self>,
        confirmation: StopConfirmation,
    ) -> Result<DaemonStatus, JsError> {
        if !DAEMON_SUPPORTED {
            return Err(unsupported_error());
        }
        let manager = self.manager();
        let result = manager
            .stop(confirmation)
            .await
            .map_err(manager_error_to_js);
        self.sync_core_bridge(manager.active_daemon());
        result
    }

    /// Restarts the confirmed daemon.
    pub async fn restart(
        self: &Rc<Self>,
        confirmation: StopConfirmation,
    ) -> Result<DaemonStatus, JsError> {
        if !DAEMON_SUPPORTED {
            return Err(unsupported_error());
        }
        let manager = self.manager();
        let result = manager
            .restart(confirmation)
            .await
            .map_err(manager_error_to_js);
        self.sync_core_bridge(manager.active_daemon());
        result
    }

    /// Reads the tail of `daemon.log`.
    pub async fn read_log(&self, max_bytes: Option<u32>) -> Result<String, JsError> {
        if !DAEMON_SUPPORTED {
            return Err(unsupported_error());
        }
        self.manager()
            .read_log(max_bytes)
            .await
            .map_err(JsError::from)
    }

    /// Login shell environment diagnostic report.
    pub fn shell_env(&self) -> ShellEnvReport {
        self.manager().shell_env()
    }

    /// Hands over or stops the local daemon before the app quits.
    pub async fn prepare_quit(self: &Rc<Self>) {
        self.installed.set(false);
        self.stop_pump();
        if DAEMON_SUPPORTED {
            self.manager().prepare_quit().await;
        }
        self.sync_core_bridge(None);
    }

    /// Lists available external editors and the platform file manager.
    pub fn list_editor_targets(&self) -> Vec<EditorTargetInfo> {
        let env = self.environment().current();
        let home = home_dir_from_env(&env);
        opener::list_editor_targets(&env, &home)
    }

    /// Opens a local workspace or file in the requested editor target.
    pub fn open_editor_target(&self, request: OpenEditorRequest) -> Result<(), JsError> {
        let env = self.environment().current();
        let home = home_dir_from_env(&env);
        opener::open_editor_target(&request, &env, &home).map_err(opener_error_to_js)
    }

    /// Reveals a local file or folder in the platform file manager.
    pub fn reveal_in_file_manager(&self, path: String) -> Result<(), JsError> {
        let env = self.environment().current();
        opener::reveal_in_file_manager(&path, &env).map_err(opener_error_to_js)
    }

    /// Opens a local file or folder with the default system application.
    pub fn open_with_default(&self, path: String) -> Result<(), JsError> {
        let env = self.environment().current();
        opener::open_with_default(&path, &env).map_err(opener_error_to_js)
    }

    /// Returns whether `path` is an existing absolute directory.
    pub fn check_directory(&self, path: String) -> bool {
        let _ = self;
        opener::check_directory(&path)
    }

    /// Lists installed font families on this machine, sorted alphabetically.
    pub fn list_system_fonts(&self) -> Vec<SystemFontInfo> {
        let env = self.environment().current();
        let home = home_dir_from_env(&env);
        fonts::list_system_fonts(&env, &home)
    }

    /// Reads OS text scale and connected monitor physical dimensions.
    pub fn read_display_info(&self) -> SystemDisplayInfo {
        let env = self.environment().current();
        let home = home_dir_from_env(&env);
        display::read_display_info(&env, &home)
    }
}

fn home_dir_from_env(env: &environment::Environment) -> PathBuf {
    if let Some(home) = env.get("HOME").or_else(|| env.get("USERPROFILE")) {
        return PathBuf::from(home);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn opener_error_to_js(error: opener::OpenerError) -> JsError {
    let code = error.code();
    JsError::Error(error.to_string())
        .with_code(code)
        .with("retryable", false)
}

fn home_dir(sys: &System, env: &environment::Environment) -> PathBuf {
    if let Some(home) = sys.paths.home_dir.clone() {
        return home;
    }
    if let Some(home) = env.get("HOME").or_else(|| env.get("USERPROFILE")) {
        return PathBuf::from(home);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn bundled_candidates(sys: &System) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    match &sys.asset_base {
        Some(AssetBase::Directory(dir)) => paths.push(binary::bundled_path(dir)),
        Some(AssetBase::Directories(dirs)) => {
            paths.extend(dirs.iter().map(|dir| binary::bundled_path(dir)));
        }
        Some(AssetBase::Http(_)) | None => {}
    }
    if let Some(installed) = &sys.paths.installed_assets {
        let candidate = binary::bundled_path(installed);
        if !paths.contains(&candidate) {
            paths.push(candidate);
        }
    }
    if cfg!(debug_assertions)
        && let Some(repo_root) = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(Path::parent)
    {
        let candidate = binary::bundled_path(repo_root);
        if !paths.contains(&candidate) {
            paths.push(candidate);
        }
    }
    paths
}

fn unsupported_status(data_dir: &Path) -> DaemonStatus {
    DaemonStatus {
        phase: DaemonPhase::Unsupported,
        server_id: None,
        pid: None,
        listen: None,
        version: None,
        started_at_ms: None,
        data_dir: data_dir.to_string_lossy().into_owned(),
        reattached: false,
        upgrade_waiting: false,
        owned: false,
        failure: None,
    }
}

fn unsupported_error() -> JsError {
    JsError::Error("this platform does not run a built-in Ait daemon".to_owned())
        .with_code("core_unsupported")
        .with("retryable", false)
}

fn manager_error_to_js(error: ManagerError) -> JsError {
    JsError::Error(error.message)
        .with_code(error.code)
        .with("retryable", error.retryable)
}

#[cfg(test)]
mod tests;
