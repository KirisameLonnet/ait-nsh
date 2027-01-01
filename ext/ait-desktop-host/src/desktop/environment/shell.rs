//! Asks the user's login shell for its environment, as Ait Desktop and VS Code do.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{Child, Command};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

use super::{Environment, Found, LookupError};
use crate::desktop::process::{self, StderrTail};

const TIMEOUT: Duration = Duration::from_secs(30);
const TIMEOUT_VARIABLE: &str = "AIT_SHELL_ENV_TIMEOUT_MS";
/// Jobs that startup files leave behind may hold stdout open after the shell ended.
const DRAIN: Duration = Duration::from_millis(250);
const STDERR_BYTES: usize = 2000;
const OUTPUT_BYTES: usize = 8 * 1024 * 1024;
/// Belong to the asked shell or to the session, not to the programs that are started later.
const TRANSIENT: [&str; 5] = ["XDG_RUNTIME_DIR", "PWD", "OLDPWD", "SHLVL", "_"];

/// How one kind of shell is asked.
struct Attempt {
    /// The name that makes a `csh` a login shell.
    argv0: Option<String>,
    arguments: &'static [&'static str],
}

impl Attempt {
    const fn new(arguments: &'static [&'static str]) -> Self {
        Self {
            argv0: None,
            arguments,
        }
    }
}

/// The variables of the user's login shell.
pub(super) async fn lookup(inherited: &Environment) -> Result<Found, LookupError> {
    let shell = user_shell(inherited);
    let mark = Uuid::new_v4().simple().to_string();
    let (command, attempts) = question(&shell, &mark);
    let started = Instant::now();
    let total = total_timeout(inherited);
    let mut failure = String::from("no time was left to ask the shell");
    let last = attempts.len() - 1;
    for (index, attempt) in attempts.iter().enumerate() {
        // Interactive startup files may hang: the attempt without them needs its share.
        let share = if index < last { total / 2 } else { total };
        let result = ask(inherited, &shell, attempt, &command, started + share).await;
        match result.and_then(|output| parse(&output, &mark)) {
            Ok(variables) => {
                return Ok(Found {
                    variables,
                    shell: Some(shell),
                });
            }
            Err(error) => failure = error,
        }
    }
    Err(LookupError {
        message: failure,
        shell: Some(shell),
    })
}

fn total_timeout(inherited: &Environment) -> Duration {
    inherited
        .text(TIMEOUT_VARIABLE)
        .and_then(|value| value.parse().ok())
        .filter(|milliseconds| *milliseconds > 0)
        .map_or(TIMEOUT, Duration::from_millis)
}

/// `SHELL`, else the shell of the user's account, else the system's usual one.
fn user_shell(inherited: &Environment) -> String {
    if let Some(shell) = inherited.text("SHELL") {
        return shell.to_owned();
    }
    let accounts = std::fs::read_to_string("/etc/passwd").unwrap_or_default();
    account_shell(&accounts, rustix::process::getuid().as_raw())
        .unwrap_or(if cfg!(target_os = "macos") {
            "/bin/zsh"
        } else {
            "/bin/bash"
        })
        .to_owned()
}

fn account_shell(accounts: &str, user: u32) -> Option<&str> {
    accounts
        .lines()
        .map(|line| line.split(':').collect::<Vec<_>>())
        .find(|fields| fields.get(2).and_then(|id| id.parse().ok()) == Some(user))
        .and_then(|fields| fields.get(6).copied())
        .filter(|shell| shell.starts_with('/') && !shell.ends_with("/false"))
}

/// The command that prints the environment between two marks, and the ways to run it.
///
/// The variables end with a NUL each, as they may hold line breaks. `/bin/sh` runs the actual
/// script, so only its quoting has to suit every shell: no single quote, no doubled backslash.
fn question(shell: &str, mark: &str) -> (String, Vec<Attempt>) {
    const LOGIN: [Attempt; 2] = [
        Attempt::new(&["-i", "-l", "-c"]),
        Attempt::new(&["-l", "-c"]),
    ];
    let name = Path::new(shell)
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or_default();
    // An `env` that has no `-0` prints nothing before it fails.
    let script = format!(
        "/bin/sh -c 'printf %s {mark}; /usr/bin/env -0 2>/dev/null || \
         perl -e \"print map {{ \\$_ . chr(61) . \\$ENV{{\\$_}} . chr(0) }} keys %ENV\"; \
         printf %s {mark}'"
    );
    match name {
        "pwsh" | "pwsh-preview" | "powershell" => (
            // Double quotes do not survive the way from here to a program.
            format!("& /bin/sh -c 'printf %s {mark}; /usr/bin/env -0; printf %s {mark}'"),
            vec![Attempt::new(&["-Login", "-Command"])],
        ),
        "nu" => (format!("^{script}"), LOGIN.into()),
        "xonsh" => (
            format!(
                "import os; print('{mark}' + ''.join(k + '=' + v + chr(0) \
                 for k, v in os.environ.items()) + '{mark}')"
            ),
            LOGIN.into(),
        ),
        "tcsh" | "csh" => (
            script,
            vec![
                Attempt::new(&["-ic"]),
                Attempt {
                    argv0: Some(format!("-{name}")),
                    arguments: &["-c"],
                },
            ],
        ),
        _ => (script, LOGIN.into()),
    }
}

/// Runs the shell once and gives its output, or says why there is none.
async fn ask(
    inherited: &Environment,
    shell: &str,
    attempt: &Attempt,
    command: &str,
    deadline: Instant,
) -> Result<Vec<u8>, String> {
    // An interactive shell takes the terminal it finds over, which would stop an app that was
    // started from one: it gets a session without a terminal.
    let mut process = if let Some(argv0) = &attempt.argv0 {
        let mut process = Command::new(shell);
        process.arg0(argv0).process_group(0);
        process
    } else {
        process::detached(Path::new(shell))
    };
    process
        .args(attempt.arguments)
        .arg(command)
        .env_clear()
        .envs(inherited.iter())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = process
        .spawn()
        .map_err(|error| format!("{shell} did not start: {error}"))?;
    let (Some(mut stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return Err(format!("{shell} has no output"));
    };
    let stderr = StderrTail::collect(stderr, STDERR_BYTES);
    let ended = timeout_at(deadline, read_answer(&mut child, &mut stdout)).await;
    match ended {
        Ok(Ok((status, output))) if status.success() => Ok(output),
        Ok(Ok((status, _))) => Err(with_detail(
            &format!("{shell} ended with {}", process::describe(status)),
            &stderr.finish(DRAIN).await,
        )),
        Ok(Err(error)) => Err(format!("{shell} could not be read: {error}")),
        Err(_) => {
            kill_session(&mut child);
            Err(with_detail(
                &format!("{shell} did not answer in time"),
                &stderr.finish(DRAIN).await,
            ))
        }
    }
}

fn with_detail(message: &str, detail: &str) -> String {
    if detail.is_empty() {
        message.to_owned()
    } else {
        format!("{message}: {detail}")
    }
}

/// Ends the shell and what it is waiting for. It leads its own process group.
fn kill_session(child: &mut Child) {
    let group = child
        .id()
        .and_then(|pid| i32::try_from(pid).ok())
        .and_then(rustix::process::Pid::from_raw);
    if let Some(group) = group {
        let _ = rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
    }
    // When the shell has no group of its own yet, this still ends it.
    let _ = child.start_kill();
}

/// Reads stdout until it ends, or until shortly after the shell did.
async fn read_answer(
    child: &mut Child,
    stdout: &mut (impl AsyncRead + Unpin),
) -> std::io::Result<(ExitStatus, Vec<u8>)> {
    let mut output = Vec::new();
    let status = loop {
        tokio::select! {
            read = stdout.read_buf(&mut output) => match read? {
                0 => return Ok((child.wait().await?, output)),
                _ if output.len() > OUTPUT_BYTES => {
                    return Err(std::io::Error::other("it wrote too much"));
                }
                _ => {}
            },
            status = child.wait() => break status?,
        }
    };
    let rest = async {
        while let Ok(1..) = stdout.read_buf(&mut output).await {
            if output.len() > OUTPUT_BYTES {
                break;
            }
        }
    };
    // What came by then is all there is to have.
    let _ = tokio::time::timeout(DRAIN, rest).await;
    Ok((status, output))
}

/// Takes the variables from between the last two marks: the shell may have echoed the command.
fn parse(output: &[u8], mark: &str) -> Result<Vec<(OsString, OsString)>, String> {
    let missing = || "the shell did not print its environment".to_owned();
    let mark = mark.as_bytes();
    let end = rfind(output, mark).ok_or_else(missing)?;
    let start = rfind(&output[..end], mark).ok_or_else(missing)? + mark.len();
    let variables: Vec<_> = output[start..end]
        .split(|byte| *byte == 0)
        .filter_map(|entry| {
            let equals = entry.iter().position(|byte| *byte == b'=')?;
            let name = OsStr::from_bytes(&entry[..equals]);
            let kept = !name.is_empty() && !TRANSIENT.iter().any(|transient| name == *transient);
            kept.then(|| {
                (
                    name.to_owned(),
                    OsString::from_vec(entry[equals + 1..].to_vec()),
                )
            })
        })
        .collect();
    if variables.is_empty() {
        return Err(missing());
    }
    Ok(variables)
}

fn rfind(text: &[u8], part: &[u8]) -> Option<usize> {
    text.windows(part.len()).rposition(|window| window == part)
}

#[cfg(test)]
mod tests;
