//! Serialized lifecycle supervisor for this machine's local `aitd` daemon.
//!
//! All mutating operations (`start`, `stop`, `restart`, `set_settings`, `prepare_quit`, and
//! periodic reattach/upgrade checks) run strictly in order on one async queue, while status
//! reads stay synchronous through a `watch` channel.

use std::io;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use thiserror::Error;
use tokio::sync::{Mutex, watch};
use tokio::task::JoinHandle;
use tokio::time::{Instant, MissedTickBehavior};

use super::binary;
use super::environment::{Environment, LISTEN_VARIABLE, TOKEN_VARIABLE, UserEnvironment};
use super::listen;
use super::log::{self, Follower};
use super::paths::DataDir;
use super::probe::{Endpoint, Identity};
use super::process::{self, Owned};
use super::record::{Record, Token};
use super::settings::{self, SettingsStore};
use super::timestamp;
use crate::{
    DaemonBinary, DaemonFailure, DaemonFailureCode, DaemonPhase, DaemonSettings, DaemonStatus,
    ShellEnvReport, StopConfirmation,
};

/// Default bytes returned by `read_log` when the caller omits `max_bytes`.
const DEFAULT_LOG_BYTES: u64 = 64 * 1024;
/// Upper bound on `read_log` so a single JS call never allocates unbounded memory.
const MAX_LOG_BYTES: u64 = 1024 * 1024;
/// Log tail included in [`DaemonFailure::log_tail`].
const FAILURE_LOG_TAIL_BYTES: u64 = 8 * 1024;
/// Timeout for a graceful `server.shutdown.request` RPC to an adopted daemon.
const SHUTDOWN_RPC_TIMEOUT: Duration = Duration::from_secs(5);
/// Starts tried when the system picks the port and another process takes it first.
const PORT_ATTEMPTS: u32 = 3;

/// Timing parameters for [`DaemonManager`]. Production uses the defaults; tests shorten them
/// so process integration tests finish without real-time sleeps in test code.
#[derive(Debug, Clone, Copy)]
pub struct ManagerConfig {
    /// Total deadline for a daemon to report ready and answer `hello` (or `identify`).
    pub startup_timeout: Duration,
    /// Interval between incremental polls of `daemon.log` during startup.
    pub log_poll_interval: Duration,
    /// Grace period after `SIGTERM` or `server.shutdown.request` before escalating to `SIGKILL`.
    pub stop_grace: Duration,
    /// Grace period after `SIGKILL` while waiting for the process to disappear.
    pub kill_grace: Duration,
    /// Timeout for re-verifying an adopted daemon's PID right before sending `SIGKILL`.
    pub reverify_timeout: Duration,
    /// Timeout for checking whether an adopted daemon is idle before a deferred upgrade.
    pub idle_check_timeout: Duration,
    /// Period between background reattach retries and deferred-upgrade checks.
    pub maintenance_interval: Duration,
    /// Poll interval while waiting for a non-child (reattached) PID to exit.
    pub exit_poll_interval: Duration,
}

impl Default for ManagerConfig {
    fn default() -> Self {
        Self {
            startup_timeout: Duration::from_secs(30),
            log_poll_interval: Duration::from_millis(25),
            stop_grace: Duration::from_secs(15),
            kill_grace: Duration::from_secs(5),
            // `daemon.get_status.request` probes every provider: 5 to 7 s with the real daemon.
            reverify_timeout: Duration::from_secs(20),
            idle_check_timeout: Duration::from_secs(5),
            maintenance_interval: Duration::from_secs(30),
            exit_poll_interval: Duration::from_millis(50),
        }
    }
}

/// Active local daemon endpoint handed to `ait-client-core`'s bridge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveDaemon {
    /// Loopback connect address (`127.0.0.1:<port>`).
    pub connect_address: String,
    /// API credential; never serialized to TSX.
    pub token: Token,
    /// Stable host identity reported by the daemon's handshake.
    pub server_id: String,
}

/// Snapshot published whenever the daemon status or its active core endpoint changes.
#[derive(Debug, Clone, PartialEq)]
pub struct StatusUpdate {
    /// User-visible daemon state.
    pub status: DaemonStatus,
    /// Present only while the daemon is `Running` and reachable by the core.
    pub active: Option<ActiveDaemon>,
}

/// Why a lifecycle operation failed.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{message}")]
pub struct ManagerError {
    /// Stable error code (`core_*` or [`DaemonFailureCode`] wire name).
    pub code: &'static str,
    /// Human-readable explanation.
    pub message: String,
    /// Whether retrying later may succeed.
    pub retryable: bool,
}

impl ManagerError {
    fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: "core_invalid_input",
            message: message.into(),
            retryable: false,
        }
    }

    fn from_failure(code: DaemonFailureCode, message: impl Into<String>) -> Self {
        let (wire, retryable) = failure_code_meta(code);
        Self {
            code: wire,
            message: message.into(),
            retryable,
        }
    }
}

const fn failure_code_meta(code: DaemonFailureCode) -> (&'static str, bool) {
    match code {
        DaemonFailureCode::BinaryMissing => ("binary_missing", false),
        DaemonFailureCode::SpawnFailed => ("spawn_failed", true),
        DaemonFailureCode::Exited => ("exited", true),
        DaemonFailureCode::NotReady => ("not_ready", true),
        DaemonFailureCode::TokenUnreadable => ("token_unreadable", false),
        DaemonFailureCode::PidMismatch => ("pid_mismatch", false),
        DaemonFailureCode::AddressInUse => ("address_in_use", false),
    }
}

/// How this app relates to the running daemon process.
#[derive(Debug)]
enum ProcessHandle {
    /// A child spawned by this process.
    Child {
        /// Owned process handle (never killed on drop).
        owned: Owned,
        /// Log follower while waiting for `daemon ready`; cleared once ready.
        follower: Option<Follower>,
        /// Credential from `AIT_SERVER_TOKEN`, if provided before launch.
        env_token: Option<Token>,
        /// Version reported by `--version` on the launched binary.
        binary_version: Option<String>,
        /// Background watcher that reports unexpected crashes.
        watcher: Option<JoinHandle<()>>,
    },
    /// A daemon started by an earlier run or external launcher and adopted via probe.
    Adopted {
        /// Process ID verified by `daemon.get_status.request`.
        pid: u32,
        /// Whether `desktop-daemon.json` marked this daemon as ours (`dev.ait.client`).
        /// External daemons (Ait Desktop or standalone CLI) are never stopped or upgraded.
        ours: bool,
    },
}

impl ProcessHandle {
    fn pid(&self) -> u32 {
        match self {
            Self::Child { owned, .. } => owned.pid(),
            Self::Adopted { pid, .. } => *pid,
        }
    }

    fn is_ours(&self) -> bool {
        match self {
            Self::Child { .. } => true,
            Self::Adopted { ours, .. } => *ours,
        }
    }

    fn abort_watcher(&mut self) {
        if let Self::Child { watcher, .. } = self
            && let Some(handle) = watcher.take()
        {
            handle.abort();
        }
    }
}

/// State of an unverified handover record or held lock awaiting a maintenance retry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingReattach {
    None,
    Pending { ours: bool },
}

impl PendingReattach {
    const fn is_pending(self) -> bool {
        matches!(self, Self::Pending { .. })
    }

    const fn is_ours(self) -> bool {
        matches!(self, Self::Pending { ours: true })
    }
}

/// Mutable state protected by the serialized operation lock.
struct Inner {
    /// The app opened without a daemon program of its own; see [`DaemonManager::boot`].
    adopt_only: bool,
    generation: u64,
    handle: Option<ProcessHandle>,
    token: Option<Token>,
    listen: Option<SocketAddr>,
    configured: Option<SocketAddr>,
    started_at_ms: Option<u64>,
    server_id: Option<String>,
    version: Option<String>,
    reattached: bool,
    upgrade_waiting: bool,
    /// A handover record or held lock could not be verified yet; retry on maintenance tick.
    pending_reattach: PendingReattach,
    /// Background 30-second maintenance task, if running.
    maintenance: Option<JoinHandle<()>>,
}

impl Inner {
    const fn new() -> Self {
        Self {
            adopt_only: false,
            generation: 0,
            handle: None,
            token: None,
            listen: None,
            configured: None,
            started_at_ms: None,
            server_id: None,
            version: None,
            reattached: false,
            upgrade_waiting: false,
            pending_reattach: PendingReattach::None,
            maintenance: None,
        }
    }

    fn clear_process(&mut self) {
        if let Some(mut handle) = self.handle.take() {
            handle.abort_watcher();
        }
        self.token = None;
        self.listen = None;
        self.configured = None;
        self.started_at_ms = None;
        self.server_id = None;
        self.version = None;
        self.reattached = false;
        self.upgrade_waiting = false;
    }
}

/// Serialized lifecycle manager for the local `aitd` daemon.
pub struct DaemonManager {
    data_dir: DataDir,
    environment: Arc<UserEnvironment>,
    settings: SettingsStore,
    bundled: Vec<PathBuf>,
    config: ManagerConfig,
    inner: Mutex<Inner>,
    updates: watch::Sender<StatusUpdate>,
}

impl std::fmt::Debug for DaemonManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DaemonManager")
            .field("data_dir", &self.data_dir)
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl DaemonManager {
    /// Creates a manager bound to `data_dir`, `environment`, `settings`, and bundled binary paths.
    pub fn new(
        data_dir: DataDir,
        environment: Arc<UserEnvironment>,
        settings: SettingsStore,
        bundled: Vec<PathBuf>,
        config: ManagerConfig,
    ) -> Arc<Self> {
        let initial_phase = if settings.get().enabled {
            DaemonPhase::Stopped
        } else {
            DaemonPhase::Disabled
        };
        let initial = StatusUpdate {
            status: empty_status(initial_phase, data_dir.root()),
            active: None,
        };
        let (updates, _) = watch::channel(initial);
        Arc::new(Self {
            data_dir,
            environment,
            settings,
            bundled,
            config,
            inner: Mutex::new(Inner::new()),
            updates,
        })
    }

    /// The daemon's data directory.
    pub fn data_dir(&self) -> &DataDir {
        &self.data_dir
    }

    /// Current status snapshot (synchronous, never blocks).
    pub fn status(&self) -> DaemonStatus {
        self.updates.borrow().status.clone()
    }

    /// Current active core endpoint, if running.
    pub fn active_daemon(&self) -> Option<ActiveDaemon> {
        self.updates.borrow().active.clone()
    }

    /// Subscribes to future status updates. Does not immediately mark the current value changed.
    pub fn subscribe(&self) -> watch::Receiver<StatusUpdate> {
        self.updates.subscribe()
    }

    /// Current persisted settings.
    pub fn settings(&self) -> DaemonSettings {
        self.settings.get()
    }

    /// Login-shell environment diagnostic report (only `PATH` is exposed).
    pub fn shell_env(&self) -> ShellEnvReport {
        self.environment.report()
    }

    /// Locates the `aitd` binary according to settings, `AITD_BIN`, bundled assets, and `PATH`.
    pub async fn locate_binary(&self) -> Option<DaemonBinary> {
        let env = self.environment.resolve().await;
        let current = self.settings.get();
        let list = binary::candidates(current.binary_path.as_deref(), env, &self.bundled);
        binary::locate(list, env).await
    }

    /// Reads the tail of `daemon.log`.
    pub async fn read_log(&self, max_bytes: Option<u32>) -> io::Result<String> {
        let limit = max_bytes
            .map_or(DEFAULT_LOG_BYTES, u64::from)
            .min(MAX_LOG_BYTES);
        let path = self.data_dir.log();
        tokio::task::spawn_blocking(move || log::tail(&path, limit))
            .await
            .map_err(io::Error::other)?
    }

    /// Starts or adopts the daemon as the app opens, when management is enabled. Without a
    /// program of this app's own (bundled, or named in the settings or by variable) it starts
    /// none and only adopts a running one, here and again on each maintenance tick.
    pub async fn boot(self: &Arc<Self>) {
        let mut inner = self.inner.lock().await;
        let current = self.settings.get();
        if !current.enabled {
            return;
        }
        inner.adopt_only = current.binary_path.is_none()
            && self
                .environment
                .inherited()
                .get(super::environment::BINARY_VARIABLE)
                .is_none()
            && !self.bundled.iter().any(|path| process::is_executable(path));
        // Failures reach the views through `status()`.
        if inner.adopt_only {
            let _ = self
                .try_reattach(&mut inner, self.effective_listen(&current))
                .await;
        } else {
            let _ = self.launch_locked(&mut inner).await;
        }
    }

    /// Starts the periodic background maintenance task (reattach retries and deferred upgrades).
    pub async fn start_maintenance(self: &Arc<Self>) {
        let mut inner = self.inner.lock().await;
        if inner.maintenance.is_some() {
            return;
        }
        let weak = Arc::downgrade(self);
        let period = self.config.maintenance_interval;
        inner.maintenance = Some(tokio::spawn(async move {
            let mut interval = tokio::time::interval(period);
            interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
            // The first tick fires immediately; wait one full period before running maintenance.
            interval.tick().await;
            loop {
                interval.tick().await;
                let Some(manager) = weak.upgrade() else {
                    break;
                };
                manager.maintenance_tick().await;
            }
        }));
    }

    /// Runs one maintenance pass: retries pending reattachment or upgrades an idle older daemon.
    pub async fn maintenance_tick(self: &Arc<Self>) {
        let mut inner = self.inner.lock().await;
        if !self.settings.get().enabled {
            return;
        }
        if inner.adopt_only {
            self.reap_dead_handle(&mut inner).await;
            if inner.handle.is_none() {
                let configured = self.effective_listen(&self.settings.get());
                let _ = self.try_reattach(&mut inner, configured).await;
                return;
            }
        }
        if inner.pending_reattach.is_pending() {
            let configured = self.effective_listen(&self.settings.get());
            let _ = self.try_reattach(&mut inner, configured).await;
            return;
        }
        if inner.upgrade_waiting
            && let Some(ProcessHandle::Adopted { pid, ours: true }) = inner.handle
            && let (Some(addr), Some(token)) = (inner.listen, inner.token.clone())
        {
            if !Record::still_ours(&self.data_dir, pid) {
                inner.upgrade_waiting = false;
                if let Some(ProcessHandle::Adopted { ours, .. }) = &mut inner.handle {
                    *ours = false;
                }
                self.publish_running(&inner);
                return;
            }
            let endpoint = Endpoint {
                address: listen::connect_address(addr),
                token,
            };
            let idle = endpoint
                .is_idle(self.config.idle_check_timeout)
                .await
                .unwrap_or(false);
            if idle {
                self.terminate_locked(&mut inner).await;
                let _ = self.launch_locked(&mut inner).await;
            }
        }
    }

    /// Starts the daemon or adopts one that already holds the data directory.
    pub async fn start(self: &Arc<Self>) -> Result<DaemonStatus, ManagerError> {
        let mut inner = self.inner.lock().await;
        if !self.settings.get().enabled {
            return Err(ManagerError::invalid(
                "local daemon management is disabled in settings",
            ));
        }
        self.launch_locked(&mut inner).await
    }

    /// Stops the daemon instance confirmed by the user.
    pub async fn stop(
        self: &Arc<Self>,
        confirmation: StopConfirmation,
    ) -> Result<DaemonStatus, ManagerError> {
        let mut inner = self.inner.lock().await;
        self.verify_confirmation(&inner, &confirmation)?;
        if let Some(handle) = &inner.handle
            && !handle.is_ours()
        {
            return Err(ManagerError::invalid(
                "the running daemon is managed by another application and will not be stopped",
            ));
        }
        self.publish_stopping(&inner);
        self.terminate_locked(&mut inner).await;
        if inner.pending_reattach.is_ours() {
            Record::remove(&self.data_dir);
        }
        inner.pending_reattach = PendingReattach::None;
        let phase = if self.settings.get().enabled {
            DaemonPhase::Stopped
        } else {
            DaemonPhase::Disabled
        };
        let status = empty_status(phase, self.data_dir.root());
        self.publish(status.clone(), None);
        Ok(status)
    }

    /// Stops the confirmed daemon instance and launches a fresh one.
    pub async fn restart(
        self: &Arc<Self>,
        confirmation: StopConfirmation,
    ) -> Result<DaemonStatus, ManagerError> {
        let mut inner = self.inner.lock().await;
        if !self.settings.get().enabled {
            return Err(ManagerError::invalid(
                "local daemon management is disabled in settings",
            ));
        }
        self.verify_confirmation(&inner, &confirmation)?;
        if let Some(handle) = &inner.handle
            && !handle.is_ours()
        {
            return Err(ManagerError::invalid(
                "the running daemon is managed by another application and will not be restarted",
            ));
        }
        self.publish_stopping(&inner);
        self.terminate_locked(&mut inner).await;
        if inner.pending_reattach.is_ours() {
            Record::remove(&self.data_dir);
        }
        inner.pending_reattach = PendingReattach::None;
        self.launch_locked(&mut inner).await
    }

    /// Validates, persists, and applies updated daemon settings.
    pub async fn set_settings(
        self: &Arc<Self>,
        next: DaemonSettings,
    ) -> Result<DaemonStatus, ManagerError> {
        let normalized = settings::normalize(next)
            .ok_or_else(|| ManagerError::invalid("invalid listen address in daemon settings"))?;
        let mut inner = self.inner.lock().await;
        let previous = self.settings.get();
        self.settings
            .set(normalized.clone())
            .map_err(|error| ManagerError {
                code: "core_io_error",
                message: format!("failed to save daemon settings: {error}"),
                retryable: false,
            })?;

        if !normalized.enabled {
            if inner.handle.as_ref().is_some_and(ProcessHandle::is_ours) {
                self.publish_stopping(&inner);
                self.terminate_locked(&mut inner).await;
            } else {
                inner.clear_process();
            }
            inner.pending_reattach = PendingReattach::None;
            let status = empty_status(DaemonPhase::Disabled, self.data_dir.root());
            self.publish(status.clone(), None);
            return Ok(status);
        }

        let listen_changed = previous.listen != normalized.listen;
        let binary_changed = previous.binary_path != normalized.binary_path;
        let running = self.status().phase == DaemonPhase::Running;

        if !previous.enabled || (!running && inner.handle.is_none()) {
            return self.launch_locked(&mut inner).await;
        }

        if (listen_changed || binary_changed)
            && inner.handle.as_ref().is_some_and(ProcessHandle::is_ours)
        {
            self.publish_stopping(&inner);
            self.terminate_locked(&mut inner).await;
            return self.launch_locked(&mut inner).await;
        }

        Ok(self.status())
    }

    /// Hands over or stops the daemon before the app quits.
    pub async fn prepare_quit(self: &Arc<Self>) {
        let mut inner = self.inner.lock().await;
        if let Some(task) = inner.maintenance.take() {
            task.abort();
        }
        let keep = self.settings.get().keep_running_after_quit;
        let ours = inner.handle.as_ref().is_some_and(ProcessHandle::is_ours);
        if !ours {
            // Never signal or overwrite a daemon owned by Ait Desktop or started externally.
            inner.clear_process();
            self.publish(
                empty_status(DaemonPhase::Stopped, self.data_dir.root()),
                None,
            );
            return;
        }

        if keep && self.retain_locked(&mut inner).await {
            self.publish(
                empty_status(DaemonPhase::Stopped, self.data_dir.root()),
                None,
            );
            return;
        }

        self.publish_stopping(&inner);
        self.terminate_locked(&mut inner).await;
        self.publish(
            empty_status(DaemonPhase::Stopped, self.data_dir.root()),
            None,
        );
    }

    fn verify_confirmation(
        &self,
        inner: &Inner,
        confirmation: &StopConfirmation,
    ) -> Result<(), ManagerError> {
        let status = self.status();
        let pid_matches = status.pid == Some(confirmation.pid);
        let started_matches = status
            .started_at_ms
            .is_some_and(|actual| (actual - confirmation.started_at_ms).abs() < 1.0);
        let has_target = inner.handle.is_some() || inner.pending_reattach.is_pending();
        if !has_target || !pid_matches || !started_matches {
            return Err(ManagerError::invalid(
                "daemon instance changed since confirmation; inspect current status before stopping",
            ));
        }
        Ok(())
    }

    fn effective_listen(&self, current: &DaemonSettings) -> SocketAddr {
        self.environment
            .inherited()
            .text(LISTEN_VARIABLE)
            .and_then(listen::parse)
            .or_else(|| listen::parse(&current.listen))
            .unwrap_or_else(|| listen::parse(listen::DEFAULT).expect("default listen is valid"))
    }

    async fn launch_locked(
        self: &Arc<Self>,
        inner: &mut Inner,
    ) -> Result<DaemonStatus, ManagerError> {
        self.reap_dead_handle(inner).await;

        if inner.handle.is_some() && self.status().phase == DaemonPhase::Running {
            return Ok(self.status());
        }

        // If we already spawned a child whose readiness probe failed earlier, keep waiting on
        // that same child instead of starting a second competitor.
        if matches!(inner.handle, Some(ProcessHandle::Child { .. })) {
            return self.connect_child_locked(inner).await;
        }

        let current_settings = self.settings.get();
        let configured = self.effective_listen(&current_settings);

        if let Some(result) = self.try_reattach(inner, configured).await {
            return result;
        }

        let mut attempt = 1;
        loop {
            let result = self
                .spawn_locked(inner, &current_settings, configured)
                .await;
            // Port zero is picked before the daemon binds it, so it can be lost in between.
            let lost = configured.port() == 0
                && inner.handle.is_none()
                && matches!(&result, Err(error) if error.code
                    == failure_code_meta(DaemonFailureCode::AddressInUse).0);
            if !lost || attempt == PORT_ATTEMPTS {
                return result;
            }
            attempt += 1;
        }
    }

    async fn reap_dead_handle(&self, inner: &mut Inner) {
        let dead = match &inner.handle {
            Some(ProcessHandle::Child { owned, .. }) => owned.end().is_some(),
            Some(ProcessHandle::Adopted { pid, .. }) => !process::is_alive(*pid).await,
            None => false,
        };
        if dead {
            inner.clear_process();
            self.publish(
                empty_status(DaemonPhase::Stopped, self.data_dir.root()),
                None,
            );
        }
    }

    /// Attempts to reattach to an existing daemon from `desktop-daemon.json` or an active
    /// `instance.lock`. Returns `None` when it is safe to spawn a new daemon.
    async fn try_reattach(
        self: &Arc<Self>,
        inner: &mut Inner,
        configured: SocketAddr,
    ) -> Option<Result<DaemonStatus, ManagerError>> {
        if let Some(record) = Record::read(&self.data_dir) {
            return self.reattach_from_record(inner, record, configured).await;
        }
        if self.data_dir.is_held() {
            return Some(self.reattach_from_lock(inner, configured).await);
        }
        inner.pending_reattach = PendingReattach::None;
        None
    }

    async fn reattach_from_record(
        self: &Arc<Self>,
        inner: &mut Inner,
        record: Record,
        configured: SocketAddr,
    ) -> Option<Result<DaemonStatus, ManagerError>> {
        if !process::is_alive(record.pid).await
            || process::is_before_boot(record.started_at_ms).await
        {
            Record::remove(&self.data_dir);
            inner.pending_reattach = PendingReattach::None;
            return None;
        }

        self.publish_reattaching(
            Some(record.pid),
            Some(record.listen),
            Some(record.started_at_ms),
        );
        let endpoint = Endpoint {
            address: listen::connect_address(record.listen),
            token: record.token.clone(),
        };
        match endpoint.identify(self.config.startup_timeout).await {
            Ok((identity, reported_pid)) => {
                if reported_pid != record.pid {
                    if record.ours {
                        Record::remove(&self.data_dir);
                    }
                    inner.pending_reattach = PendingReattach::None;
                    let error = self.fail_with(
                        inner,
                        DaemonFailureCode::PidMismatch,
                        format!(
                            "expected daemon PID {} at {}, but PID {} answered",
                            record.pid, record.listen, reported_pid
                        ),
                    );
                    return Some(Err(error));
                }

                inner.pending_reattach = PendingReattach::None;

                if record.ours && record.configured != configured {
                    // The listen address changed while our app was closed; stop and respawn.
                    self.terminate_retained(record.pid, record.listen, &record.token)
                        .await;
                    Record::remove(&self.data_dir);
                    return None;
                }

                let upgrade_waiting = if record.ours {
                    self.is_upgrade_needed(&identity).await
                } else {
                    false
                };
                self.adopt_verified(inner, record, identity, upgrade_waiting);
                Some(Ok(self.status()))
            }
            Err(error) => {
                // Keep the record intact and never spawn a second daemon while the PID is alive.
                inner.pending_reattach = PendingReattach::Pending { ours: record.ours };
                self.publish_reattaching(
                    Some(record.pid),
                    Some(record.listen),
                    Some(record.started_at_ms),
                );
                Some(Err(ManagerError::from_failure(
                    DaemonFailureCode::NotReady,
                    format!("kept daemon PID {} did not answer: {error}", record.pid),
                )))
            }
        }
    }

    async fn reattach_from_lock(
        self: &Arc<Self>,
        inner: &mut Inner,
        configured: SocketAddr,
    ) -> Result<DaemonStatus, ManagerError> {
        let ready = log::last_ready(&self.data_dir.log());
        let address = ready
            .map(|entry| entry.listen)
            .or_else(|| (configured.port() != 0).then_some(configured))
            .unwrap_or(listen::STANDALONE);
        let started_at_ms = ready.and_then(|entry| entry.at_ms);

        let token = match self.read_token(None) {
            Ok(token) => token,
            Err(error) => {
                inner.pending_reattach = PendingReattach::Pending { ours: false };
                return Err(self.fail_with(
                    inner,
                    DaemonFailureCode::TokenUnreadable,
                    format!(
                        "data directory is locked by a daemon, but token cannot be read: {error}"
                    ),
                ));
            }
        };

        self.publish_reattaching(None, Some(address), started_at_ms);
        let endpoint = Endpoint {
            address: listen::connect_address(address),
            token: token.clone(),
        };
        match endpoint.identify(self.config.startup_timeout).await {
            Ok((identity, pid)) => {
                inner.pending_reattach = PendingReattach::None;
                let record = Record {
                    pid,
                    token,
                    listen: address,
                    configured: address,
                    started_at_ms: started_at_ms.unwrap_or_else(timestamp::now_ms),
                    ours: false,
                };
                self.adopt_verified(inner, record, identity, false);
                Ok(self.status())
            }
            Err(error) => {
                inner.pending_reattach = PendingReattach::Pending { ours: false };
                self.publish_reattaching(None, Some(address), started_at_ms);
                Err(ManagerError::from_failure(
                    DaemonFailureCode::NotReady,
                    format!("daemon holding data directory did not answer: {error}"),
                ))
            }
        }
    }

    fn adopt_verified(
        &self,
        inner: &mut Inner,
        record: Record,
        identity: Identity,
        upgrade_waiting: bool,
    ) {
        inner.clear_process();
        inner.generation = inner.generation.wrapping_add(1);
        inner.handle = Some(ProcessHandle::Adopted {
            pid: record.pid,
            ours: record.ours,
        });
        inner.token = Some(record.token);
        inner.listen = Some(record.listen);
        inner.configured = Some(record.configured);
        inner.started_at_ms = Some(record.started_at_ms);
        inner.server_id = Some(identity.server_id);
        inner.version = identity.version;
        inner.reattached = true;
        inner.upgrade_waiting = upgrade_waiting;
        self.publish_running(inner);
    }

    async fn is_upgrade_needed(&self, identity: &Identity) -> bool {
        let current = self.settings.get();
        if current.binary_path.is_some()
            || self
                .environment
                .inherited()
                .get(super::environment::BINARY_VARIABLE)
                .is_some()
        {
            return false;
        }
        let Some(candidate) = self.locate_binary().await else {
            return false;
        };
        match (candidate.version.as_deref(), identity.version.as_deref()) {
            (Some(target), Some(running)) => target != running,
            (Some(_), None) => true,
            _ => false,
        }
    }

    fn prepare_spawn_resources(
        &self,
        inner: &mut Inner,
        configured: SocketAddr,
    ) -> Result<(SocketAddr, Follower, std::fs::File), ManagerError> {
        if let Err(error) = self.data_dir.create() {
            return Err(self.fail_with(
                inner,
                DaemonFailureCode::SpawnFailed,
                format!("failed to create daemon data directory: {error}"),
            ));
        }

        let listen_address = match listen::concrete(configured) {
            Ok(address) => address,
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
                return Err(self.fail_with(
                    inner,
                    DaemonFailureCode::AddressInUse,
                    format!("address {configured} is already in use: {error}"),
                ));
            }
            Err(error) => {
                return Err(self.fail_with(
                    inner,
                    DaemonFailureCode::SpawnFailed,
                    format!("failed to reserve listen address {configured}: {error}"),
                ));
            }
        };

        let log_path = self.data_dir.log();
        log::rotate(&log_path, log::ROTATE_BYTES);
        let follower = Follower::new(log_path.clone());
        let log_file = match log::open(&log_path) {
            Ok(file) => file,
            Err(error) => {
                return Err(self.fail_with(
                    inner,
                    DaemonFailureCode::SpawnFailed,
                    format!("failed to open daemon.log: {error}"),
                ));
            }
        };
        Ok((listen_address, follower, log_file))
    }

    fn build_daemon_command(
        &self,
        binary_path: &Path,
        listen_address: SocketAddr,
        log_file: std::fs::File,
        env: &Environment,
    ) -> (tokio::process::Command, Option<Token>) {
        let env_token = env.text(TOKEN_VARIABLE).and_then(Token::parse);
        let mut daemon_env = env.for_daemon();
        if let Some(token) = &env_token {
            daemon_env.set(TOKEN_VARIABLE, token.expose());
        }

        let mut command = process::detached(binary_path);
        command
            .arg("--data-dir")
            .arg(self.data_dir.root())
            .arg("--listen")
            .arg(listen_address.to_string())
            .arg("--log-level")
            .arg("info")
            .env_clear()
            .envs(daemon_env.iter())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::from(log_file));
        (command, env_token)
    }

    async fn spawn_locked(
        self: &Arc<Self>,
        inner: &mut Inner,
        current_settings: &DaemonSettings,
        configured: SocketAddr,
    ) -> Result<DaemonStatus, ManagerError> {
        let env = self.environment.resolve().await;
        let candidates =
            binary::candidates(current_settings.binary_path.as_deref(), env, &self.bundled);
        let Some(binary) = binary::locate(candidates, env).await else {
            return Err(self.fail_with(
                inner,
                DaemonFailureCode::BinaryMissing,
                "could not locate an executable aitd binary".to_owned(),
            ));
        };

        let (listen_address, follower, log_file) =
            self.prepare_spawn_resources(inner, configured)?;
        let (mut command, env_token) =
            self.build_daemon_command(Path::new(&binary.path), listen_address, log_file, env);

        let owned = match Owned::spawn(&mut command) {
            Ok(owned) => owned,
            Err(error) => {
                return Err(self.fail_with(
                    inner,
                    DaemonFailureCode::SpawnFailed,
                    format!("failed to spawn {}: {error}", binary.path),
                ));
            }
        };

        let pid = owned.pid();
        let started_at_ms = timestamp::now_ms();
        let generation = inner.generation.wrapping_add(1);
        let watcher = self.spawn_exit_watcher(generation, owned.ended());

        inner.clear_process();
        inner.generation = generation;
        inner.listen = Some(listen_address);
        inner.configured = Some(configured);
        inner.started_at_ms = Some(started_at_ms);
        inner.reattached = false;
        inner.upgrade_waiting = false;
        inner.handle = Some(ProcessHandle::Child {
            owned,
            follower: Some(follower),
            env_token,
            binary_version: binary.version,
            watcher: Some(watcher),
        });

        self.publish(
            DaemonStatus {
                phase: DaemonPhase::Starting,
                server_id: None,
                pid: Some(pid),
                listen: Some(listen_address.to_string()),
                version: None,
                started_at_ms: Some(u64_to_f64(started_at_ms)),
                data_dir: self.data_dir.root().to_string_lossy().into_owned(),
                reattached: false,
                upgrade_waiting: false,
                owned: true,
                failure: None,
            },
            None,
        );

        self.connect_child_locked(inner).await
    }

    async fn connect_child_locked(
        self: &Arc<Self>,
        inner: &mut Inner,
    ) -> Result<DaemonStatus, ManagerError> {
        let deadline = Instant::now() + self.config.startup_timeout;
        let ready_address = self.wait_for_ready_log(inner, deadline).await?;
        inner.listen = Some(ready_address);

        let env_token = match &inner.handle {
            Some(ProcessHandle::Child { env_token, .. }) => env_token.clone(),
            _ => None,
        };
        let token = match self.read_token(env_token) {
            Ok(token) => token,
            Err(error) => {
                return Err(self.fail_preserving_live_child(
                    inner,
                    DaemonFailureCode::TokenUnreadable,
                    format!("failed to read local-api.token: {error}"),
                ));
            }
        };

        let remaining = deadline
            .saturating_duration_since(Instant::now())
            .max(Duration::from_millis(1));
        let endpoint = Endpoint {
            address: listen::connect_address(ready_address),
            token: token.clone(),
        };
        let identity = match endpoint.hello(remaining).await {
            Ok(identity) => identity,
            Err(error) => {
                if let Some(how) = child_exit_reason(inner.handle.as_ref()) {
                    let tail = self.current_log_tail();
                    let code = classify_exit(&tail);
                    inner.clear_process();
                    return Err(self.fail_with(
                        inner,
                        code,
                        format!("daemon exited during handshake ({how})"),
                    ));
                }
                return Err(self.fail_preserving_live_child(
                    inner,
                    DaemonFailureCode::NotReady,
                    format!("daemon handshake failed: {error}"),
                ));
            }
        };

        if let Some(how) = child_exit_reason(inner.handle.as_ref()) {
            let tail = self.current_log_tail();
            let code = classify_exit(&tail);
            inner.clear_process();
            return Err(self.fail_with(
                inner,
                code,
                format!("daemon exited right after handshake ({how})"),
            ));
        }

        let pid = inner.handle.as_ref().map_or(0, ProcessHandle::pid);
        let configured = inner.configured.unwrap_or(ready_address);
        let started_at_ms = inner.started_at_ms.unwrap_or_else(timestamp::now_ms);
        let binary_version = match &inner.handle {
            Some(ProcessHandle::Child { binary_version, .. }) => binary_version.clone(),
            _ => None,
        };

        inner.token = Some(token.clone());
        inner.server_id = Some(identity.server_id);
        inner.version = identity.version.or(binary_version);

        // Persist the handover record immediately so crashes or handovers preserve identity.
        let record = Record {
            pid,
            token,
            listen: ready_address,
            configured,
            started_at_ms,
            ours: true,
        };
        let _ = record.write(&self.data_dir);

        self.publish_running(inner);
        Ok(self.status())
    }

    async fn wait_for_ready_log(
        &self,
        inner: &mut Inner,
        deadline: Instant,
    ) -> Result<SocketAddr, ManagerError> {
        let current_listen = inner.listen;
        let ended_future = match &inner.handle {
            Some(ProcessHandle::Child { follower: None, .. }) => {
                if let Some(address) = current_listen {
                    return Ok(address);
                }
                return Err(self.fail_preserving_live_child(
                    inner,
                    DaemonFailureCode::NotReady,
                    "daemon has no listen address".to_owned(),
                ));
            }
            Some(ProcessHandle::Child { owned, .. }) => owned.ended(),
            _ => {
                return Err(ManagerError::from_failure(
                    DaemonFailureCode::NotReady,
                    "no daemon process is starting",
                ));
            }
        };
        tokio::pin!(ended_future);

        loop {
            if let Some(ProcessHandle::Child {
                owned,
                follower: Some(follower),
                ..
            }) = &mut inner.handle
            {
                if let Some(ready) = follower.poll() {
                    if let Some(ProcessHandle::Child { follower, .. }) = &mut inner.handle {
                        *follower = None;
                    }
                    return Ok(ready.listen);
                }
                if let Some(how) = owned.end() {
                    let _ = follower.poll();
                    let snippet = follower.text().to_owned();
                    let code = classify_exit(&snippet);
                    inner.clear_process();
                    return Err(self.fail_with(
                        inner,
                        code,
                        format!("daemon exited before ready ({how})"),
                    ));
                }
            }

            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(self.fail_preserving_live_child(
                    inner,
                    DaemonFailureCode::NotReady,
                    "timed out waiting for daemon ready log".to_owned(),
                ));
            }

            let wait = remaining.min(self.config.log_poll_interval);
            tokio::select! {
                how = &mut ended_future => {
                    let snippet = match &mut inner.handle {
                        Some(ProcessHandle::Child { follower: Some(follower), .. }) => {
                            let _ = follower.poll();
                            follower.text().to_owned()
                        }
                        _ => self.current_log_tail(),
                    };
                    let code = classify_exit(&snippet);
                    inner.clear_process();
                    return Err(self.fail_with(
                        inner,
                        code,
                        format!("daemon exited before ready ({how})"),
                    ));
                }
                () = tokio::time::sleep(wait) => {}
            }
        }
    }

    fn spawn_exit_watcher(
        self: &Arc<Self>,
        generation: u64,
        ended: impl std::future::Future<Output = String> + Send + 'static,
    ) -> JoinHandle<()> {
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            let how = ended.await;
            let Some(manager) = weak.upgrade() else {
                return;
            };
            let mut inner = manager.inner.lock().await;
            if inner.generation != generation {
                return;
            }
            let pid = inner.handle.as_ref().map(ProcessHandle::pid);
            if let Some(pid) = pid
                && Record::still_ours(&manager.data_dir, pid)
            {
                Record::remove(&manager.data_dir);
            }
            inner.clear_process();
            let _ = manager.fail_with(
                &mut inner,
                DaemonFailureCode::Exited,
                format!("daemon exited unexpectedly ({how})"),
            );
        })
    }

    async fn retain_locked(&self, inner: &mut Inner) -> bool {
        let (pid, starting) = match &inner.handle {
            Some(ProcessHandle::Child {
                owned, follower, ..
            }) => (owned.pid(), follower.is_some()),
            Some(ProcessHandle::Adopted { pid, ours: true }) => (*pid, false),
            _ => return false,
        };
        if starting || !process::is_alive(pid).await {
            return false;
        }
        let Some(token) = inner
            .token
            .clone()
            .or_else(|| Token::read(&self.data_dir).ok())
        else {
            return false;
        };
        let (Some(listen), Some(configured), Some(started_at_ms)) =
            (inner.listen, inner.configured, inner.started_at_ms)
        else {
            return false;
        };
        if Record::read(&self.data_dir).is_some() && !Record::still_ours(&self.data_dir, pid) {
            // Another app (Ait Desktop) took ownership; do not overwrite its record.
            inner.clear_process();
            return true;
        }
        let record = Record {
            pid,
            token,
            listen,
            configured,
            started_at_ms,
            ours: true,
        };
        if record.write(&self.data_dir).is_err() {
            return false;
        }
        inner.generation = inner.generation.wrapping_add(1);
        inner.clear_process();
        true
    }

    async fn terminate_locked(&self, inner: &mut Inner) {
        inner.generation = inner.generation.wrapping_add(1);
        let handle = inner.handle.take();
        let listen = inner.listen;
        let token = inner.token.clone();
        inner.clear_process();

        match handle {
            Some(ProcessHandle::Child {
                owned, mut watcher, ..
            }) => {
                if let Some(task) = watcher.take() {
                    task.abort();
                }
                let pid = owned.pid();
                if Record::read(&self.data_dir).is_some()
                    && !Record::still_ours(&self.data_dir, pid)
                {
                    return;
                }
                self.terminate_owned(&owned).await;
                Record::remove(&self.data_dir);
            }
            Some(ProcessHandle::Adopted { pid, ours: true }) => {
                if Record::read(&self.data_dir).is_some()
                    && !Record::still_ours(&self.data_dir, pid)
                {
                    return;
                }
                if let (Some(addr), Some(token)) = (listen, token) {
                    self.terminate_retained(pid, addr, &token).await;
                }
                Record::remove(&self.data_dir);
            }
            Some(ProcessHandle::Adopted { ours: false, .. }) | None => {}
        }
    }

    async fn terminate_owned(&self, owned: &Owned) {
        if owned.end().is_some() {
            return;
        }
        let ended = owned.ended();
        tokio::pin!(ended);
        #[cfg(unix)]
        {
            owned.terminate();
            if tokio::time::timeout(self.config.stop_grace, &mut ended)
                .await
                .is_ok()
            {
                return;
            }
        }
        owned.kill();
        let _ = tokio::time::timeout(self.config.kill_grace, &mut ended).await;
    }

    async fn terminate_retained(&self, pid: u32, listen_addr: SocketAddr, token: &Token) {
        if !process::is_alive(pid).await {
            return;
        }
        let endpoint = Endpoint {
            address: listen::connect_address(listen_addr),
            token: token.clone(),
        };
        let _ = endpoint.shut_down(SHUTDOWN_RPC_TIMEOUT).await;
        if tokio::time::timeout(
            self.config.stop_grace,
            process::gone(pid, self.config.exit_poll_interval),
        )
        .await
        .is_ok()
        {
            return;
        }
        // Re-verify PID before sending SIGKILL so a recycled PID is never signalled.
        if let Ok((_, verified_pid)) = endpoint.identify(self.config.reverify_timeout).await
            && verified_pid == pid
        {
            process::kill(pid).await;
            let _ = tokio::time::timeout(
                self.config.kill_grace,
                process::gone(pid, self.config.exit_poll_interval),
            )
            .await;
        }
    }

    fn read_token(&self, env_token: Option<Token>) -> io::Result<Token> {
        if let Some(token) = env_token {
            return Ok(token);
        }
        if let Some(token) = self
            .environment
            .inherited()
            .text(TOKEN_VARIABLE)
            .and_then(Token::parse)
        {
            return Ok(token);
        }
        Token::read(&self.data_dir)
    }

    fn current_log_tail(&self) -> String {
        log::tail(&self.data_dir.log(), FAILURE_LOG_TAIL_BYTES).unwrap_or_default()
    }

    fn publish_running(&self, inner: &Inner) {
        let listen_addr = inner.listen;
        let status = DaemonStatus {
            phase: DaemonPhase::Running,
            server_id: inner.server_id.clone(),
            pid: inner.handle.as_ref().map(ProcessHandle::pid),
            listen: listen_addr.map(|addr| addr.to_string()),
            version: inner.version.clone(),
            started_at_ms: inner.started_at_ms.map(u64_to_f64),
            data_dir: self.data_dir.root().to_string_lossy().into_owned(),
            reattached: inner.reattached,
            upgrade_waiting: inner.upgrade_waiting,
            owned: inner.handle.as_ref().is_some_and(ProcessHandle::is_ours),
            failure: None,
        };
        let active = match (listen_addr, inner.token.clone(), inner.server_id.clone()) {
            (Some(addr), Some(token), Some(server_id)) => Some(ActiveDaemon {
                connect_address: listen::connect_address(addr).to_string(),
                token,
                server_id,
            }),
            _ => None,
        };
        self.publish(status, active);
    }

    fn publish_stopping(&self, inner: &Inner) {
        let status = DaemonStatus {
            phase: DaemonPhase::Stopping,
            server_id: inner.server_id.clone(),
            pid: inner.handle.as_ref().map(ProcessHandle::pid),
            listen: inner.listen.map(|addr| addr.to_string()),
            version: inner.version.clone(),
            started_at_ms: inner.started_at_ms.map(u64_to_f64),
            data_dir: self.data_dir.root().to_string_lossy().into_owned(),
            reattached: inner.reattached,
            upgrade_waiting: false,
            owned: inner.handle.as_ref().is_some_and(ProcessHandle::is_ours),
            failure: None,
        };
        self.publish(status, None);
    }

    fn publish_reattaching(
        &self,
        pid: Option<u32>,
        listen_addr: Option<SocketAddr>,
        started_at_ms: Option<u64>,
    ) {
        let status = DaemonStatus {
            phase: DaemonPhase::Reattaching,
            server_id: None,
            pid,
            listen: listen_addr.map(|addr| addr.to_string()),
            version: None,
            started_at_ms: started_at_ms.map(u64_to_f64),
            data_dir: self.data_dir.root().to_string_lossy().into_owned(),
            reattached: true,
            upgrade_waiting: false,
            owned: false,
            failure: None,
        };
        self.publish(status, None);
    }

    fn fail_with(
        &self,
        inner: &mut Inner,
        code: DaemonFailureCode,
        message: String,
    ) -> ManagerError {
        let log_tail = self.current_log_tail();
        let status = DaemonStatus {
            phase: DaemonPhase::Failed,
            server_id: inner.server_id.clone(),
            pid: inner.handle.as_ref().map(ProcessHandle::pid),
            listen: inner.listen.map(|addr| addr.to_string()),
            version: inner.version.clone(),
            started_at_ms: inner.started_at_ms.map(u64_to_f64),
            data_dir: self.data_dir.root().to_string_lossy().into_owned(),
            reattached: inner.reattached,
            upgrade_waiting: false,
            owned: inner.handle.as_ref().is_some_and(ProcessHandle::is_ours),
            failure: Some(DaemonFailure {
                code,
                message: message.clone(),
                log_tail,
            }),
        };
        self.publish(status, None);
        ManagerError::from_failure(code, message)
    }

    fn fail_preserving_live_child(
        &self,
        inner: &mut Inner,
        code: DaemonFailureCode,
        message: String,
    ) -> ManagerError {
        if child_exit_reason(inner.handle.as_ref()).is_some() {
            inner.clear_process();
        }
        self.fail_with(inner, code, message)
    }

    fn publish(&self, status: DaemonStatus, active: Option<ActiveDaemon>) {
        self.updates.send_replace(StatusUpdate { status, active });
    }
}

fn child_exit_reason(handle: Option<&ProcessHandle>) -> Option<String> {
    match handle {
        Some(ProcessHandle::Child { owned, .. }) => owned.end(),
        _ => None,
    }
}

fn classify_exit(log_text: &str) -> DaemonFailureCode {
    let lower = log_text.to_ascii_lowercase();
    if lower.contains("address already in use")
        || lower.contains("eaddrinuse")
        || lower.contains("addrinuse")
        || lower.contains("only one usage of each socket address")
    {
        DaemonFailureCode::AddressInUse
    } else {
        DaemonFailureCode::Exited
    }
}

fn empty_status(phase: DaemonPhase, data_dir: &Path) -> DaemonStatus {
    DaemonStatus {
        phase,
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

#[expect(
    clippy::cast_precision_loss,
    reason = "epoch milliseconds fit in f64 without precision loss for hundreds of thousands of years"
)]
const fn u64_to_f64(value: u64) -> f64 {
    value as f64
}

/// Builds an initial `Environment` snapshot for production runtime use.
pub fn inherited_environment() -> Environment {
    Environment::inherited()
}

#[cfg(test)]
mod tests;
