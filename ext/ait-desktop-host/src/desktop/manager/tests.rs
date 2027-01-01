use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use uuid::Uuid;

use super::{DaemonManager, ManagerConfig, classify_exit};
use crate::desktop::environment::{Environment, UserEnvironment};
use crate::desktop::log;
use crate::desktop::paths::DataDir;
use crate::desktop::process;
use crate::desktop::record::{Record, Token};
use crate::desktop::settings::{FILE_NAME as SETTINGS_FILE, SettingsStore};
use crate::desktop::timestamp;
use crate::{DaemonFailureCode, DaemonPhase, DaemonSettings, StopConfirmation};

const FAKE_AITD_JS: &str = r#"#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const args = process.argv.slice(2);
const version = process.env.FAKE_VERSION || "0.4.3";
if (args.includes("--version")) {
  process.stdout.write(`aitd ${version}\n`);
  process.exit(0);
}

let dataDir = "";
let listenArg = "127.0.0.1:0";
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--data-dir") dataDir = args[++i];
  if (args[i] === "--listen") listenArg = args[++i];
}

const behavior = process.env.FAKE_BEHAVIOR || "normal";
if (behavior === "ignore_term") {
  process.on("SIGTERM", () => {});
}
const lostPort = path.join(dataDir, "port-lost");
if (behavior === "addr_in_use_once" && !fs.existsSync(lostPort)) {
  fs.writeFileSync(lostPort, "1");
  process.stderr.write("ERROR failed to bind: Address already in use (os error 98)\n");
  process.exit(1);
}
if (behavior === "addr_in_use") {
  process.stderr.write("ERROR failed to bind: Address already in use (os error 98)\n");
  process.exit(1);
}
if (behavior === "crash_fast") {
  process.stderr.write("ERROR fatal startup error\n");
  process.exit(1);
}
if (behavior === "hang_ready") {
  process.stderr.write("INFO booting slowly...\n");
  setInterval(() => {}, 60_000);
  return;
}

const token = process.env.AIT_SERVER_TOKEN || "t".repeat(48);
if (process.env.FAKE_SKIP_TOKEN !== "1") {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "local-api.token"), `${token}\n`, { mode: 0o600 });
}

const [host, portStr] = listenArg.split(":");
const port = Number(portStr || "0");
const serverId = process.env.FAKE_SERVER_ID || "srv_fake_local";
const reportedPid = process.env.FAKE_REPORT_PID ? Number(process.env.FAKE_REPORT_PID) : process.pid;
const busyFile = process.env.FAKE_BUSY_FILE || "";
const refuseUntilFile = process.env.FAKE_REFUSE_UNTIL_FILE || "";
const ignoreShutdown = process.env.FAKE_IGNORE_SHUTDOWN === "1";

function sendFrame(socket, text) {
  const payload = Buffer.from(text, "utf8");
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function handleMessage(socket, msg) {
  if (msg.type === "hello") {
    sendFrame(
      socket,
      JSON.stringify({
        type: "server_info",
        info: {
          server_id: serverId,
          version,
          protocol: { major: 1, minor: 0 },
          features: ["terminal-host-v1"],
          implemented_capabilities: [
            "daemon.get_status.request",
            "server.shutdown.request",
            "agent.list.request",
            "terminal.list.request",
          ],
        },
        negotiated_capabilities: msg.capabilities || [],
      }),
    );
    return;
  }
  if (msg.type !== "request") return;
  if (msg.method === "daemon.get_status.request") {
    sendFrame(
      socket,
      JSON.stringify({
        type: "response",
        request_id: msg.request_id,
        result: { pid: reportedPid },
      }),
    );
  } else if (msg.method === "server.shutdown.request") {
    sendFrame(
      socket,
      JSON.stringify({ type: "response", request_id: msg.request_id, result: {} }),
    );
    if (!ignoreShutdown) {
      setTimeout(() => process.exit(0), 10);
    }
  } else if (msg.method === "agent.list.request") {
    const busy = busyFile && fs.existsSync(busyFile);
    sendFrame(
      socket,
      JSON.stringify({
        type: "response",
        request_id: msg.request_id,
        result: {
          entries: busy ? [{ agent: { id: "agent_busy", status: "running" }, project: null }] : [],
          pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
        },
      }),
    );
  } else if (msg.method === "terminal.list.request") {
    sendFrame(
      socket,
      JSON.stringify({
        type: "response",
        request_id: msg.request_id,
        result: { terminals: [] },
      }),
    );
  }
}

const server = net.createServer((socket) => {
  let buf = Buffer.alloc(0);
  let upgraded = false;
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const idx = buf.indexOf("\r\n\r\n");
      if (idx === -1) return;
      const head = buf.subarray(0, idx).toString("utf8");
      buf = buf.subarray(idx + 4);
      if (refuseUntilFile && !fs.existsSync(refuseUntilFile)) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      if (!head.includes(`Authorization: Bearer ${token}`)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      upgraded = true;
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n");
    }
    while (buf.length >= 2) {
      const second = buf[1];
      const masked = (second & 0x80) !== 0;
      let len = second & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      const need = offset + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = Buffer.from(buf.subarray(offset + (masked ? 4 : 0), need));
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= mask[i % 4];
        }
      }
      buf = buf.subarray(need);
      try {
        handleMessage(socket, JSON.parse(payload.toString("utf8")));
      } catch {
        socket.destroy();
      }
    }
  });
});

server.on("error", (err) => {
  process.stderr.write(`ERROR bind failed: ${err.message}\n`);
  process.exit(1);
});

server.listen(port, host, () => {
  const addr = server.address();
  process.stderr.write(`2026-12-31T06:54:49.798Z INFO daemon ready listen=${addr.address}:${addr.port} \n`);
});
"#;

struct TestSandbox {
    root: PathBuf,
    data_dir: DataDir,
    settings_path: PathBuf,
    fake_shell: PathBuf,
    fake_aitd: PathBuf,
    pids_to_clean: Vec<u32>,
}

impl TestSandbox {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ait-desktop-host-mgr-{tag}-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&root).expect("create sandbox root");
        let data_root = root.join("data");
        fs::create_dir_all(&data_root).expect("create sandbox data dir");
        let settings_path = root.join(SETTINGS_FILE);

        let fake_shell = root.join("fake-sh");
        let fake_aitd = root.join("fake-aitd");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::write(&fake_shell, "#!/bin/sh\nshift 2\nexec /bin/sh -c \"$1\"\n")
                .expect("write fake shell");
            fs::set_permissions(&fake_shell, fs::Permissions::from_mode(0o755))
                .expect("chmod fake shell");

            fs::write(&fake_aitd, FAKE_AITD_JS).expect("write fake aitd");
            fs::set_permissions(&fake_aitd, fs::Permissions::from_mode(0o755))
                .expect("chmod fake aitd");
        }

        Self {
            root,
            data_dir: DataDir::new(data_root),
            settings_path,
            fake_shell,
            fake_aitd,
            pids_to_clean: Vec::new(),
        }
    }

    fn base_env(&self, extra: &[(&str, &str)]) -> Arc<UserEnvironment> {
        let mut env = Environment::default();
        env.set("PATH", "/usr/local/bin:/usr/bin:/bin");
        env.set("SHELL", self.fake_shell.as_os_str());
        for (k, v) in extra {
            env.set(*k, *v);
        }
        Arc::new(UserEnvironment::new(env))
    }

    fn fast_config() -> ManagerConfig {
        ManagerConfig {
            startup_timeout: Duration::from_secs(5),
            log_poll_interval: Duration::from_millis(10),
            stop_grace: Duration::from_millis(200),
            kill_grace: Duration::from_secs(2),
            reverify_timeout: Duration::from_secs(1),
            idle_check_timeout: Duration::from_secs(2),
            maintenance_interval: Duration::from_secs(60),
            exit_poll_interval: Duration::from_millis(10),
        }
    }

    fn manager(
        &self,
        settings: DaemonSettings,
        extra_env: &[(&str, &str)],
        bundled: Vec<PathBuf>,
        config: ManagerConfig,
    ) -> Arc<DaemonManager> {
        let store = SettingsStore::load(Some(self.settings_path.clone()));
        store.set(settings).expect("seed settings");
        DaemonManager::new(
            self.data_dir.clone(),
            self.base_env(extra_env),
            store,
            bundled,
            config,
        )
    }

    fn track_pid(&mut self, pid: Option<u32>) {
        if let Some(pid) = pid {
            self.pids_to_clean.push(pid);
        }
    }
}

impl Drop for TestSandbox {
    fn drop(&mut self) {
        #[cfg(unix)]
        for &pid in &self.pids_to_clean {
            if let Ok(raw) = i32::try_from(pid)
                && let Some(unix_pid) = rustix::process::Pid::from_raw(raw)
            {
                let _ = rustix::process::kill_process(unix_pid, rustix::process::Signal::KILL);
            }
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn copy_script(src: &Path, dst: &Path) {
    fs::copy(src, dst).expect("copy fake aitd");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dst, fs::Permissions::from_mode(0o755)).expect("chmod copy");
    }
}

#[test]
fn classifies_address_in_use_vs_generic_exit() {
    assert_eq!(
        classify_exit("ERROR failed: Address already in use (os error 98)"),
        DaemonFailureCode::AddressInUse
    );
    assert_eq!(
        classify_exit("bind failed: EADDRINUSE"),
        DaemonFailureCode::AddressInUse
    );
    assert_eq!(classify_exit("unexpected panic"), DaemonFailureCode::Exited);
}

#[cfg(unix)]
#[tokio::test]
async fn starts_validates_confirmation_restarts_and_stops_cleanly() {
    let mut sb = TestSandbox::new("lifecycle");
    let mgr = sb.manager(
        DaemonSettings {
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_VERSION", "0.4.3"), ("FAKE_SERVER_ID", "srv_life")],
        Vec::new(),
        TestSandbox::fast_config(),
    );

    let updates = mgr.subscribe();
    let started = mgr.start().await.expect("start daemon");
    sb.track_pid(started.pid);

    assert_eq!(started.phase, DaemonPhase::Running);
    assert_eq!(started.server_id.as_deref(), Some("srv_life"));
    assert_eq!(started.version.as_deref(), Some("0.4.3"));
    assert!(!started.reattached);
    assert!(!started.upgrade_waiting);
    assert!(started.listen.is_some());
    assert!(mgr.active_daemon().is_some());
    assert!(updates.has_changed().expect("watch open"));

    let log_text = mgr.read_log(Some(4096)).await.expect("read log");
    assert!(log_text.contains("daemon ready listen="));

    // Handover record was persisted under our app marker.
    let pid1 = started.pid.expect("pid1");
    let started_at1 = started.started_at_ms.expect("started_at1");
    assert!(Record::still_ours(&sb.data_dir, pid1));

    // Wrong confirmation is rejected without stopping the daemon.
    let wrong = mgr
        .stop(StopConfirmation {
            pid: pid1 + 1,
            started_at_ms: started_at1,
        })
        .await
        .expect_err("wrong pid rejected");
    assert_eq!(wrong.code, "core_invalid_input");
    assert!(process::is_alive(pid1).await);

    // Restart replaces the daemon with a new PID.
    let restarted = mgr
        .restart(StopConfirmation {
            pid: pid1,
            started_at_ms: started_at1,
        })
        .await
        .expect("restart daemon");
    let pid2 = restarted.pid.expect("pid2");
    sb.track_pid(Some(pid2));
    assert_ne!(pid1, pid2);
    assert_eq!(restarted.phase, DaemonPhase::Running);
    assert!(!process::is_alive(pid1).await);

    // Stop with matching confirmation ends the process and clears active_daemon.
    let stopped = mgr
        .stop(StopConfirmation {
            pid: pid2,
            started_at_ms: restarted.started_at_ms.expect("started_at2"),
        })
        .await
        .expect("stop daemon");
    assert_eq!(stopped.phase, DaemonPhase::Stopped);
    assert_eq!(mgr.active_daemon(), None);
    assert!(!process::is_alive(pid2).await);
    assert!(Record::read(&sb.data_dir).is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn escalates_to_sigkill_when_daemon_ignores_sigterm() {
    let mut sb = TestSandbox::new("sigkill");
    let mgr = sb.manager(
        DaemonSettings {
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_BEHAVIOR", "ignore_term")],
        Vec::new(),
        TestSandbox::fast_config(),
    );

    let running = mgr.start().await.expect("start stubborn daemon");
    let pid = running.pid.expect("pid");
    sb.track_pid(Some(pid));

    let stopped = mgr
        .stop(StopConfirmation {
            pid,
            started_at_ms: running.started_at_ms.expect("started_at"),
        })
        .await
        .expect("stop via sigkill escalation");
    assert_eq!(stopped.phase, DaemonPhase::Stopped);
    assert!(!process::is_alive(pid).await);
}

#[cfg(unix)]
#[tokio::test]
async fn reports_binary_missing_address_in_use_token_unreadable_and_not_ready() {
    // 1. BinaryMissing
    let sb1 = TestSandbox::new("missing-bin");
    let mgr1 = sb1.manager(
        DaemonSettings {
            binary_path: Some(
                sb1.root
                    .join("does-not-exist")
                    .to_string_lossy()
                    .into_owned(),
            ),
            ..DaemonSettings::default()
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let err = mgr1.start().await.expect_err("binary missing");
    assert_eq!(err.code, "binary_missing");
    assert_eq!(mgr1.status().phase, DaemonPhase::Failed);
    assert_eq!(
        mgr1.status().failure.as_ref().map(|f| f.code),
        Some(DaemonFailureCode::BinaryMissing)
    );

    // 2. AddressInUse (real occupied loopback port)
    let occupant = TcpListener::bind("127.0.0.1:0").expect("bind occupant");
    let busy_addr = occupant.local_addr().expect("occupant addr");
    let sb2 = TestSandbox::new("addr-in-use");
    let mgr2 = sb2.manager(
        DaemonSettings {
            listen: busy_addr.to_string(),
            binary_path: Some(sb2.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_BEHAVIOR", "addr_in_use")],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let err = mgr2.start().await.expect_err("address in use");
    assert_eq!(err.code, "address_in_use");
    assert_eq!(
        mgr2.status().failure.as_ref().map(|f| f.code),
        Some(DaemonFailureCode::AddressInUse)
    );
    drop(occupant);

    // 3. TokenUnreadable
    let mut sb3 = TestSandbox::new("no-token");
    let mgr3 = sb3.manager(
        DaemonSettings {
            binary_path: Some(sb3.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_SKIP_TOKEN", "1")],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let err = mgr3.start().await.expect_err("token unreadable");
    sb3.track_pid(mgr3.status().pid);
    assert_eq!(err.code, "token_unreadable");
    assert_eq!(
        mgr3.status().failure.as_ref().map(|f| f.code),
        Some(DaemonFailureCode::TokenUnreadable)
    );
    mgr3.prepare_quit().await;

    // 4. NotReady timeout preserves live child (same PID on retry)
    let mut sb4 = TestSandbox::new("not-ready");
    let mut short_cfg = TestSandbox::fast_config();
    short_cfg.startup_timeout = Duration::from_millis(120);
    let mgr4 = sb4.manager(
        DaemonSettings {
            binary_path: Some(sb4.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_BEHAVIOR", "hang_ready")],
        Vec::new(),
        short_cfg,
    );
    let err = mgr4.start().await.expect_err("not ready");
    let hanging_pid = mgr4.status().pid.expect("live child pid kept");
    sb4.track_pid(Some(hanging_pid));
    assert_eq!(err.code, "not_ready");
    assert_eq!(
        mgr4.status().failure.as_ref().map(|f| f.code),
        Some(DaemonFailureCode::NotReady)
    );
    assert!(process::is_alive(hanging_pid).await);
    mgr4.prepare_quit().await;
    assert!(!process::is_alive(hanging_pid).await);
}

#[cfg(unix)]
#[tokio::test]
async fn hands_over_on_quit_reattaches_and_retries_pending_reattach() {
    let mut sb = TestSandbox::new("reattach");
    let allow_file = sb.root.join("allow-connect");
    fs::write(&allow_file, "ok").expect("create allow file");

    let mgr1 = sb.manager(
        DaemonSettings {
            keep_running_after_quit: true,
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[
            ("FAKE_REFUSE_UNTIL_FILE", &allow_file.to_string_lossy()),
            ("FAKE_SERVER_ID", "srv_kept"),
        ],
        Vec::new(),
        TestSandbox::fast_config(),
    );

    let first = mgr1.start().await.expect("start first");
    let kept_pid = first.pid.expect("kept pid");
    sb.track_pid(Some(kept_pid));

    // Hand over on quit: daemon remains alive and desktop-daemon.json stays present.
    mgr1.prepare_quit().await;
    assert!(process::is_alive(kept_pid).await);
    assert!(Record::still_ours(&sb.data_dir, kept_pid));

    // Simulate daemon temporarily refusing probes (503) -> stays Reattaching, never spawns a 2nd.
    fs::remove_file(&allow_file).expect("remove allow file");
    let mgr2 = sb.manager(
        DaemonSettings {
            keep_running_after_quit: false,
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let err = mgr2.start().await.expect_err("reattach pending");
    assert_eq!(err.code, "not_ready");
    assert_eq!(mgr2.status().phase, DaemonPhase::Reattaching);
    assert_eq!(mgr2.status().pid, Some(kept_pid));
    assert!(Record::still_ours(&sb.data_dir, kept_pid));

    // Once the daemon answers again, maintenance_tick completes adoption into Running.
    fs::write(&allow_file, "ok").expect("restore allow file");
    mgr2.maintenance_tick().await;
    let adopted = mgr2.status();
    assert_eq!(adopted.phase, DaemonPhase::Running);
    assert_eq!(adopted.pid, Some(kept_pid));
    assert_eq!(adopted.server_id.as_deref(), Some("srv_kept"));
    assert!(adopted.reattached);
    assert!(mgr2.active_daemon().is_some());

    // Now quit with keep_running_after_quit = false stops the adopted daemon cleanly.
    mgr2.prepare_quit().await;
    assert!(!process::is_alive(kept_pid).await);
}

#[cfg(unix)]
#[tokio::test]
async fn detects_pid_mismatch_without_killing_innocent_pid() {
    let mut sb = TestSandbox::new("pid-mismatch");
    // Launch a fake daemon that reports a DIFFERENT PID (e.g. 999_999) in get_status.
    let mgr1 = sb.manager(
        DaemonSettings {
            keep_running_after_quit: true,
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_REPORT_PID", "999999")],
        Vec::new(),
        TestSandbox::fast_config(),
    );

    let running = mgr1.start().await.expect("start daemon");
    let real_pid = running.pid.expect("real pid");
    sb.track_pid(Some(real_pid));
    mgr1.prepare_quit().await;

    // A fresh manager probes desktop-daemon.json (which recorded `real_pid`), gets `999999`.
    let mgr2 = sb.manager(
        DaemonSettings {
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let err = mgr2.start().await.expect_err("pid mismatch");
    assert_eq!(err.code, "pid_mismatch");
    assert_eq!(mgr2.status().phase, DaemonPhase::Failed);
    assert_eq!(
        mgr2.status().failure.as_ref().map(|f| f.code),
        Some(DaemonFailureCode::PidMismatch)
    );
    // Must not signal the recorded PID on mismatch.
    assert!(process::is_alive(real_pid).await);
}

#[cfg(unix)]
#[tokio::test]
async fn adopts_foreign_ait_desktop_daemon_without_stopping_or_overwriting_it() {
    let mut sb = TestSandbox::new("foreign-d1");
    let mgr1 = sb.manager(
        DaemonSettings {
            keep_running_after_quit: true,
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let running = mgr1.start().await.expect("start");
    let pid = running.pid.expect("pid");
    let listen = running.listen.clone().expect("listen");
    sb.track_pid(Some(pid));
    mgr1.prepare_quit().await;

    // Rewrite desktop-daemon.json WITHOUT `"app":"dev.ait.client"` to simulate Ait Desktop.
    let token = Token::read(&sb.data_dir).expect("token");
    let foreign_json = format!(
        r#"{{"pid":{pid},"token":"{}","listen":"{listen}","configuredListen":"127.0.0.1:0","startedAt":"{}"}}"#,
        token.expose(),
        timestamp::format(timestamp::now_ms()),
    );
    fs::write(sb.data_dir.record(), &foreign_json).expect("write foreign record");

    let mgr2 = sb.manager(
        DaemonSettings {
            keep_running_after_quit: false,
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let adopted = mgr2.start().await.expect("adopt foreign daemon");
    assert_eq!(adopted.phase, DaemonPhase::Running);
    assert!(adopted.reattached);
    assert!(!adopted.upgrade_waiting);

    // Explicit stop must refuse to stop another app's daemon.
    let refused = mgr2
        .stop(StopConfirmation {
            pid,
            started_at_ms: adopted.started_at_ms.expect("started_at"),
        })
        .await
        .expect_err("foreign daemon stop refused");
    assert_eq!(refused.code, "core_invalid_input");
    assert!(process::is_alive(pid).await);

    // prepare_quit leaves the foreign daemon running and its record intact.
    mgr2.prepare_quit().await;
    assert!(process::is_alive(pid).await);
    assert_eq!(
        fs::read_to_string(sb.data_dir.record()).expect("foreign record preserved"),
        foreign_json
    );
}

#[cfg(unix)]
#[tokio::test]
async fn connect_only_adopts_a_running_daemon_and_never_starts_or_stops_one() {
    let mut sb = TestSandbox::new("connect-only");
    let connect_only = sb.manager(
        DaemonSettings {
            enabled: false,
            ..DaemonSettings::default()
        },
        &[],
        vec![sb.fake_aitd.clone()],
        TestSandbox::fast_config(),
    );

    // Nothing runs: nothing is started, now or on a tick.
    connect_only.connect_only().await;
    connect_only.maintenance_tick().await;
    assert_eq!(connect_only.status().pid, None);
    assert_eq!(connect_only.active_daemon(), None);
    assert!(Record::read(&sb.data_dir).is_none());

    let owner = sb.manager(
        DaemonSettings {
            keep_running_after_quit: true,
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_SERVER_ID", "srv_other")],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let pid = owner.start().await.expect("start").pid.expect("pid");
    sb.track_pid(Some(pid));
    owner.prepare_quit().await;

    // The next tick adopts it as somebody else's, even if the record carries our marker.
    connect_only.maintenance_tick().await;
    let adopted = connect_only.status();
    assert_eq!(adopted.phase, DaemonPhase::Running);
    assert_eq!(adopted.pid, Some(pid));
    assert!(!adopted.owned);
    assert!(connect_only.active_daemon().is_some());

    connect_only.prepare_quit().await;
    assert!(process::is_alive(pid).await);
    assert!(Record::still_ours(&sb.data_dir, pid));
}

#[cfg(unix)]
#[tokio::test]
async fn defers_upgrade_until_adopted_daemon_is_idle() {
    let mut sb = TestSandbox::new("upgrade");
    let busy_file = sb.root.join("agent-busy");
    fs::write(&busy_file, "1").expect("mark busy");

    let old_bin = sb.root.join("old-aitd");
    let new_bin = sb.root.join("new-aitd");
    copy_script(&sb.fake_aitd, &old_bin);
    copy_script(&sb.fake_aitd, &new_bin);

    // Start version 0.4.2 and hand it over on quit.
    let mgr_old = sb.manager(
        DaemonSettings {
            keep_running_after_quit: true,
            ..DaemonSettings::default()
        },
        &[
            ("FAKE_VERSION", "0.4.2"),
            ("FAKE_BUSY_FILE", &busy_file.to_string_lossy()),
        ],
        vec![old_bin],
        TestSandbox::fast_config(),
    );
    let old_status = mgr_old.start().await.expect("start old");
    let old_pid = old_status.pid.expect("old pid");
    sb.track_pid(Some(old_pid));
    assert_eq!(old_status.version.as_deref(), Some("0.4.2"));
    mgr_old.prepare_quit().await;

    // New app bundles version 0.4.3 -> adopts 0.4.2 with `upgrade_waiting = true`.
    let mgr_new = sb.manager(
        DaemonSettings {
            keep_running_after_quit: false,
            ..DaemonSettings::default()
        },
        &[("FAKE_VERSION", "0.4.3")],
        vec![new_bin],
        TestSandbox::fast_config(),
    );
    let adopted = mgr_new.start().await.expect("adopt older version");
    assert_eq!(adopted.pid, Some(old_pid));
    assert!(adopted.upgrade_waiting);

    // While agent is busy, maintenance_tick must NOT restart it.
    mgr_new.maintenance_tick().await;
    assert_eq!(mgr_new.status().pid, Some(old_pid));
    assert!(mgr_new.status().upgrade_waiting);

    // Once idle, maintenance_tick upgrades it to 0.4.3 with a fresh PID.
    fs::remove_file(&busy_file).expect("mark idle");
    mgr_new.maintenance_tick().await;
    let upgraded = mgr_new.status();
    let new_pid = upgraded.pid.expect("new pid");
    sb.track_pid(Some(new_pid));
    assert_ne!(new_pid, old_pid);
    assert_eq!(upgraded.version.as_deref(), Some("0.4.3"));
    assert!(!upgraded.upgrade_waiting);
    assert!(!upgraded.reattached);

    mgr_new.prepare_quit().await;
    assert!(!process::is_alive(new_pid).await);
}

#[cfg(unix)]
#[tokio::test]
async fn detects_unexpected_daemon_crash_and_rotates_oversized_log() {
    let mut sb = TestSandbox::new("crash-and-rotate");

    // Pre-populate daemon.log above ROTATE_BYTES so start() rotates it to daemon.log.1.
    let big = vec![b'a'; usize::try_from(log::ROTATE_BYTES + 16).expect("usize")];
    fs::write(sb.data_dir.log(), big).expect("write oversized log");

    let mgr = sb.manager(
        DaemonSettings {
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );

    let mut rx = mgr.subscribe();
    let running = mgr.start().await.expect("start");
    let pid = running.pid.expect("pid");
    sb.track_pid(Some(pid));

    // Confirm log was rotated.
    let rotated = sb.data_dir.root().join("daemon.log.1");
    assert!(rotated.exists());

    // Kill the daemon externally; exit watcher should transition status to Failed(Exited).
    process::kill(pid).await;
    let failed = tokio::time::timeout(
        Duration::from_secs(5),
        rx.wait_for(|update| update.status.phase == DaemonPhase::Failed),
    )
    .await
    .expect("crash observed in time")
    .expect("watch open")
    .status
    .clone();
    assert_eq!(
        failed.failure.as_ref().map(|f| f.code),
        Some(DaemonFailureCode::Exited)
    );
    assert_eq!(mgr.active_daemon(), None);
}

#[cfg(unix)]
#[tokio::test]
async fn retries_with_another_port_when_the_picked_one_is_taken() {
    let mut sb = TestSandbox::new("port-lost");
    let mgr = sb.manager(
        DaemonSettings {
            binary_path: Some(sb.fake_aitd.to_string_lossy().into_owned()),
            ..DaemonSettings::default()
        },
        &[("FAKE_BEHAVIOR", "addr_in_use_once")],
        Vec::new(),
        TestSandbox::fast_config(),
    );
    let running = mgr.start().await.expect("second attempt starts");
    sb.track_pid(running.pid);
    assert_eq!(running.phase, DaemonPhase::Running);
    assert!(sb.data_dir.root().join("port-lost").exists());
    mgr.prepare_quit().await;
}

#[cfg(unix)]
#[tokio::test]
async fn set_settings_disables_reenables_and_restarts_on_listen_change() {
    let mut sb = TestSandbox::new("set-settings");
    let bin = sb.fake_aitd.to_string_lossy().into_owned();
    let mgr = sb.manager(
        DaemonSettings {
            enabled: true,
            listen: "127.0.0.1:0".to_owned(),
            keep_running_after_quit: false,
            binary_path: Some(bin.clone()),
        },
        &[],
        Vec::new(),
        TestSandbox::fast_config(),
    );

    let first = mgr.start().await.expect("start");
    let pid1 = first.pid.expect("pid1");
    sb.track_pid(Some(pid1));

    // Find a free port to switch to.
    let probe_listener = TcpListener::bind("127.0.0.1:0").expect("bind free");
    let new_addr = probe_listener.local_addr().expect("addr");
    drop(probe_listener);

    let switched = mgr
        .set_settings(DaemonSettings {
            enabled: true,
            listen: new_addr.to_string(),
            keep_running_after_quit: false,
            binary_path: Some(bin.clone()),
        })
        .await
        .expect("switch listen");
    let pid2 = switched.pid.expect("pid2");
    sb.track_pid(Some(pid2));
    assert_ne!(pid1, pid2);
    assert_eq!(
        switched.listen.as_deref(),
        Some(new_addr.to_string().as_str())
    );

    // Disabling stops the daemon and sets phase to Disabled.
    let disabled = mgr
        .set_settings(DaemonSettings {
            enabled: false,
            listen: new_addr.to_string(),
            keep_running_after_quit: false,
            binary_path: Some(bin),
        })
        .await
        .expect("disable");
    assert_eq!(disabled.phase, DaemonPhase::Disabled);
    assert!(!process::is_alive(pid2).await);

    // Invalid listen address is rejected.
    let invalid = mgr
        .set_settings(DaemonSettings {
            listen: "bad-address".to_owned(),
            ..DaemonSettings::default()
        })
        .await
        .expect_err("invalid listen rejected");
    assert_eq!(invalid.code, "core_invalid_input");

    // Ensure unused SocketAddr import warning does not happen by checking parsed addr.
    assert_eq!(
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), new_addr.port()),
        new_addr
    );
}

#[cfg(unix)]
mod real;
