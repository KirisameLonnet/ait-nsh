use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use uuid::Uuid;

use super::{account_shell, lookup, parse, question};
use crate::desktop::environment::Environment;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ait-desktop-host-shell-{tag}-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn parses_account_shell_from_passwd() {
    let passwd = "\
root:x:0:0:root:/root:/bin/bash\n\
nobody:x:65534:65534:nobody:/:/usr/bin/false\n\
alice:x:1000:1000:Alice:/home/alice:/usr/bin/zsh\n\
relative:x:1001:1001:Rel:/home/rel:bin/sh\n";
    assert_eq!(account_shell(passwd, 1000), Some("/usr/bin/zsh"));
    assert_eq!(account_shell(passwd, 65534), None);
    assert_eq!(account_shell(passwd, 1001), None);
    assert_eq!(account_shell(passwd, 9999), None);
}

#[test]
fn builds_shell_specific_questions() {
    let (pwsh_cmd, pwsh_attempts) = question("/usr/bin/pwsh", "MARK");
    assert!(pwsh_cmd.starts_with("& /bin/sh"));
    assert_eq!(pwsh_attempts.len(), 1);
    assert_eq!(pwsh_attempts[0].arguments, &["-Login", "-Command"]);

    let (nu_cmd, _) = question("/usr/bin/nu", "MARK");
    assert!(nu_cmd.starts_with("^/bin/sh"));

    let (xonsh_cmd, _) = question("/usr/bin/xonsh", "MARK");
    assert!(xonsh_cmd.contains("os.environ.items()"));

    let (_, tcsh_attempts) = question("/bin/tcsh", "MARK");
    assert_eq!(tcsh_attempts.len(), 2);
    assert_eq!(tcsh_attempts[1].argv0.as_deref(), Some("-tcsh"));

    let (bash_cmd, bash_attempts) = question("/bin/bash", "MARK");
    assert!(bash_cmd.contains("MARK"));
    assert_eq!(bash_attempts.len(), 2);
    assert_eq!(bash_attempts[0].arguments, &["-i", "-l", "-c"]);
    assert_eq!(bash_attempts[1].arguments, &["-l", "-c"]);
}

#[test]
fn parses_marked_nul_environment_and_strips_transient_vars() {
    let mut output = Vec::new();
    output.extend_from_slice(b"echoed prompt MARK noise\nMARK");
    output.extend_from_slice(b"PATH=/opt/bin:/usr/bin\0");
    output.extend_from_slice(b"MULTI=line1\nline2\0");
    output.extend_from_slice(b"XDG_RUNTIME_DIR=/run/user/1000\0");
    output.extend_from_slice(b"PWD=/tmp\0");
    output.extend_from_slice(b"OLDPWD=/\0");
    output.extend_from_slice(b"SHLVL=2\0");
    output.extend_from_slice(b"_=/usr/bin/env\0");
    output.extend_from_slice(b"=invalid\0");
    output.extend_from_slice(b"MARKtrailing\n");

    let vars = parse(&output, "MARK").expect("parse marked env");
    assert_eq!(
        vars,
        vec![
            (OsString::from("PATH"), OsString::from("/opt/bin:/usr/bin")),
            (OsString::from("MULTI"), OsString::from("line1\nline2")),
        ]
    );

    assert!(parse(b"no marks at all", "MARK").is_err());
    assert!(parse(b"MARKXDG_RUNTIME_DIR=/tmp\0MARK", "MARK").is_err());
}

#[tokio::test]
async fn lookup_runs_fake_login_shell_and_falls_back_from_interactive_failure() {
    let temp = TempDir::new("fake-shell");
    let script = temp.0.join("fake-sh");
    // Fail on `-i` (interactive), succeed on `-l -c` by exporting a custom variable and running cmd.
    fs::write(
        &script,
        "#!/bin/sh\n\
         if [ \"$1\" = \"-i\" ]; then\n\
           echo 'interactive failed' >&2\n\
           exit 1\n\
         fi\n\
         export AIT_SHELL_PROBE_OK=from_login_shell\n\
         shift 2\n\
         exec /bin/sh -c \"$1\"\n",
    )
    .expect("write fake shell");
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).expect("chmod fake shell");

    let mut inherited = Environment::default();
    inherited.set("SHELL", script.as_os_str());
    inherited.set("PATH", "/usr/bin:/bin");

    let found = lookup(&inherited).await.expect("login shell lookup");
    assert_eq!(
        found.shell.as_deref(),
        Some(script.to_string_lossy().as_ref())
    );
    assert!(found.variables.contains(&(
        OsString::from("AIT_SHELL_PROBE_OK"),
        OsString::from("from_login_shell"),
    )));
}
