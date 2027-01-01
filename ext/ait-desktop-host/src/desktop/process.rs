//! Processes: detached starts, their ends, and signals that cannot hit a stranger.

use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, watch};
use tokio::task::JoinHandle;

/// Clock adjustments shortly after boot must not make a live process look older than the boot.
#[cfg(unix)]
const BOOT_TOLERANCE_MS: u64 = 60_000;

/// Programs that start a new session and then become the program they are given, so its PID is
/// the one that was started. The standard library can only make a new process group, and doing
/// it between `fork` and `exec` takes `unsafe` code.
#[cfg(unix)]
const SESSION_LAUNCHERS: [(&str, &[&str]); 3] = [
    ("/usr/bin/setsid", &[]),
    ("/bin/setsid", &[]),
    (
        "/usr/bin/perl",
        &[
            "-MPOSIX",
            "-e",
            "POSIX::setsid() != -1 or die $!; exec { $ARGV[0] } @ARGV or die $!",
        ],
    ),
];

/// A command that runs `program` away from the app's terminal, so that neither closing it nor an
/// interrupt there reaches the program.
///
/// # Arguments
///
/// * `program` - An absolute path: a launcher would search its own `PATH`.
#[cfg(unix)]
pub fn detached(program: &Path) -> Command {
    let launcher = SESSION_LAUNCHERS
        .iter()
        .find(|(path, _)| Path::new(path).exists());
    if let Some((path, arguments)) = launcher {
        let mut command = Command::new(path);
        command.args(*arguments).arg(program);
        return command;
    }
    let mut command = Command::new(program);
    command.process_group(0);
    command
}

/// A command that runs `program` without a console and out of reach of the app's.
#[cfg(windows)]
pub fn detached(program: &Path) -> Command {
    use windows_sys::Win32::System::Threading::{
        CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, DETACHED_PROCESS,
    };

    let mut command = Command::new(program);
    command.creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS | CREATE_NO_WINDOW);
    command
}

/// A command for a helper whose window, on Windows, would flash up.
pub fn helper(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    command.kill_on_drop(true);
    command
}

/// Finds an executable file of this name in the directories of `path`.
pub fn find_in_path(name: &str, path: Option<&OsString>) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(path?)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(&file))
        .find(|candidate| is_executable(candidate))
}

/// Whether `path` is a file the system would run.
pub fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    let runnable = std::os::unix::fs::PermissionsExt::mode(&metadata.permissions()) & 0o111 != 0;
    #[cfg(windows)]
    let runnable = true;
    metadata.is_file() && runnable
}

/// Whether the user's process `pid` runs. One that belongs to somebody else took the PID over.
#[cfg(unix)]
#[cfg_attr(
    not(test),
    expect(clippy::unused_async, reason = "Windows has to ask another program")
)]
pub async fn is_alive(pid: u32) -> bool {
    unix_pid(pid).is_some_and(|pid| rustix::process::test_kill_process(pid).is_ok())
}

/// Whether process `pid` runs.
#[cfg(windows)]
pub async fn is_alive(pid: u32) -> bool {
    let filter = format!("PID eq {pid}");
    let listed = helper("tasklist.exe")
        .args(["/FI", &filter, "/FO", "CSV", "/NH"])
        .output()
        .await;
    listed
        .is_ok_and(|output| String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\"")))
}

/// Ends process `pid` at once. Only for a PID that just proved to be the daemon's.
#[cfg(unix)]
#[expect(clippy::unused_async, reason = "Windows has to ask another program")]
pub async fn kill(pid: u32) {
    if let Some(pid) = unix_pid(pid) {
        // It may have ended meanwhile; the caller waits for the end either way.
        let _ = rustix::process::kill_process(pid, rustix::process::Signal::KILL);
    }
}

/// Ends process `pid` at once. Only for a PID that just proved to be the daemon's.
#[cfg(windows)]
pub async fn kill(pid: u32) {
    // It may have ended meanwhile; the caller waits for the end either way.
    let _ = helper("taskkill.exe")
        .args(["/F", "/PID", &pid.to_string()])
        .output()
        .await;
}

#[cfg(unix)]
fn unix_pid(pid: u32) -> Option<rustix::process::Pid> {
    rustix::process::Pid::from_raw(i32::try_from(pid).ok()?)
}

/// Waits until process `pid`, which is no child of this one, is gone.
pub async fn gone(pid: u32, poll: Duration) {
    while is_alive(pid).await {
        tokio::time::sleep(poll).await;
    }
}

/// Whether something started at `started_at_ms` cannot have survived the last boot. Unknown boot
/// times count as survival: the daemon still has to prove itself.
pub async fn is_before_boot(started_at_ms: u64) -> bool {
    #[cfg(unix)]
    let boot = boot_time_ms()
        .await
        .map(|boot| boot.saturating_sub(BOOT_TOLERANCE_MS));
    #[cfg(windows)]
    let boot: Option<u64> = std::future::ready(None).await;
    boot.is_some_and(|boot| started_at_ms < boot)
}

#[cfg(target_os = "linux")]
async fn boot_time_ms() -> Option<u64> {
    let stat = tokio::fs::read_to_string("/proc/stat").await.ok()?;
    let line = stat.lines().find_map(|line| line.strip_prefix("btime "))?;
    line.trim().parse::<u64>().ok()?.checked_mul(1000)
}

/// Reads `{ sec = 1798700000, usec = 0 } …`.
#[cfg(target_os = "macos")]
async fn boot_time_ms() -> Option<u64> {
    let output = helper("/usr/sbin/sysctl")
        .args(["-n", "kern.boottime"])
        .output()
        .await
        .ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let seconds = text.split_once("sec = ")?.1.split_once(',')?.0;
    seconds.trim().parse::<u64>().ok()?.checked_mul(1000)
}

/// Says how a process ended.
pub fn describe(status: ExitStatus) -> String {
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return format!("signal {signal}");
    }
    status.code().map_or_else(
        || "an unknown status".to_owned(),
        |code| format!("code {code}"),
    )
}

#[derive(Debug, Clone, Copy)]
enum Order {
    #[cfg(unix)]
    Terminate,
    Kill,
}

/// A process this app started. One task owns the child and both reaps and signals it, so a
/// signal cannot reach another process that took the PID over. Dropping this leaves the process
/// running.
#[derive(Debug)]
pub struct Owned {
    pid: u32,
    orders: mpsc::UnboundedSender<Order>,
    end: watch::Receiver<Option<String>>,
}

impl Owned {
    /// Starts `command`.
    pub fn spawn(command: &mut Command) -> io::Result<Self> {
        let mut child = command.spawn()?;
        let pid = child
            .id()
            .ok_or_else(|| io::Error::other("the process has no PID"))?;
        let (orders, mut received) = mpsc::unbounded_channel();
        let (ended, end) = watch::channel(None);
        tokio::spawn(async move {
            let status = attend(&mut child, &mut received).await;
            let how = status.map_or_else(|error| error.to_string(), describe);
            ended.send_replace(Some(how));
        });
        Ok(Self { pid, orders, end })
    }

    /// Its PID.
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// How it ended; `None` while it runs.
    pub fn end(&self) -> Option<String> {
        self.end.borrow().clone()
    }

    /// Waits for its end and tells how it came.
    pub fn ended(&self) -> impl Future<Output = String> + Send + 'static {
        let mut end = self.end.clone();
        async move {
            match end.wait_for(Option::is_some).await {
                Ok(how) => how.clone().unwrap_or_default(),
                Err(_) => "an unknown status".to_owned(),
            }
        }
    }

    /// Asks it to end.
    #[cfg(unix)]
    pub fn terminate(&self) {
        // Nobody receives once the process has ended.
        let _ = self.orders.send(Order::Terminate);
    }

    /// Ends it.
    pub fn kill(&self) {
        // Nobody receives once the process has ended.
        let _ = self.orders.send(Order::Kill);
    }
}

async fn attend(
    child: &mut Child,
    orders: &mut mpsc::UnboundedReceiver<Order>,
) -> io::Result<ExitStatus> {
    loop {
        tokio::select! {
            status = child.wait() => return status,
            Some(order) = orders.recv() => obey(child, order),
            else => return child.wait().await,
        }
    }
}

fn obey(child: &mut Child, order: Order) {
    match order {
        #[cfg(unix)]
        Order::Terminate => {
            // The child has a PID until it is reaped, which only this task does.
            if let Some(pid) = child.id().and_then(unix_pid) {
                let _ = rustix::process::kill_process(pid, rustix::process::Signal::TERM);
            }
        }
        Order::Kill => {
            // It fails only for a process that has ended, which the wait reports.
            let _ = child.start_kill();
        }
    }
}

/// The last bytes a program wrote to its stderr.
#[derive(Debug)]
pub struct StderrTail {
    text: Arc<Mutex<Vec<u8>>>,
    reader: JoinHandle<()>,
}

impl StderrTail {
    /// Reads `stream` to its end, keeping its last `limit` bytes.
    pub fn collect(mut stream: impl AsyncRead + Unpin + Send + 'static, limit: usize) -> Self {
        let text = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&text);
        let reader = tokio::spawn(async move {
            let mut chunk = [0; 1024];
            while let Ok(read @ 1..) = stream.read(&mut chunk).await {
                let mut kept = kept.lock().unwrap_or_else(PoisonError::into_inner);
                kept.extend_from_slice(&chunk[..read]);
                let excess = kept.len().saturating_sub(limit);
                kept.drain(..excess);
            }
        });
        Self { text, reader }
    }

    /// What was kept, after waiting at most `patience` for the end of the stream: a process the
    /// program left behind can hold it open.
    pub async fn finish(mut self, patience: Duration) -> String {
        let _ = tokio::time::timeout(patience, &mut self.reader).await;
        let text = self.text.lock().unwrap_or_else(PoisonError::into_inner);
        String::from_utf8_lossy(&text).trim().to_owned()
    }
}

impl Drop for StderrTail {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

#[cfg(test)]
mod tests;
