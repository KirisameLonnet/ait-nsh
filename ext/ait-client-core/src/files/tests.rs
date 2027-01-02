use super::resolve;

#[test]
fn keeps_relative_paths_scoped_to_the_workspace() {
    for path in ["src/app.ts", "../other-worktree/report.md", "."] {
        let target = resolve("/repo", path).expect("valid workspace path");
        assert_eq!(target.cwd, "/repo");
        assert_eq!(target.path, path);
    }
}

#[test]
fn uses_the_workspace_for_absolute_files_within_it() {
    for (root, path) in [
        ("/repo", "/repo/src/app.ts"),
        ("/repo/", "/repo"),
        ("/", "/etc/hosts"),
        ("C:/repo", "c:\\repo\\src\\app.ts"),
        (
            "\\\\server\\share\\repo",
            "\\\\server\\share\\repo\\report.md",
        ),
    ] {
        let target = resolve(root, path).expect("valid absolute file path");
        assert_eq!(target.cwd, root);
        assert_eq!(target.path, path);
    }
}

#[test]
fn opens_other_worktrees_using_the_hosts_filesystem_root() {
    for (root, path, cwd) in [
        ("/repo", "/other-worktree/report.md", "/"),
        ("/repo", "/repo-other/report.md", "/"),
        ("D:/repo", "C:/Users/test/report.md", "C:/"),
        ("D:\\repo", "C:\\Users\\test\\report.md", "C:\\"),
        ("/repo", "\\\\server\\share\\report.md", "\\\\server\\share"),
        ("", "/tmp/report.md", "/"),
    ] {
        let target = resolve(root, path).expect("valid external file path");
        assert_eq!(target.cwd, cwd);
        assert_eq!(target.path, path);
    }
}

#[test]
fn home_paths_use_the_hosts_home() {
    for path in ["~", "~/report.md"] {
        let target = resolve("/repo", path).expect("valid home path");
        assert_eq!(target.cwd, "~");
        assert_eq!(target.path, path);
    }
}

#[test]
fn refuses_invalid_or_unrooted_targets() {
    for (root, path) in [
        ("/repo", "  "),
        ("/repo", "a\0b"),
        ("/repo\0", "app.ts"),
        ("", "app.ts"),
        ("relative/repo", "app.ts"),
        ("/repo", "\\\\server"),
        ("/repo", "\\\\server\\"),
    ] {
        let error = resolve(root, path).expect_err("invalid target must fail");
        assert_eq!(error.code, "core_invalid_input");
    }
}
