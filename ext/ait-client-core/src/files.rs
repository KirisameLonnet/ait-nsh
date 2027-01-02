//! Host-side file scopes shared by reads, writes and subscriptions.

use nsh_core::prelude::JsObject;

use crate::CoreError;

/// The scope and path sent to the workspace's Host for an explicitly opened file.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct FileTarget {
    /// The workspace, home or filesystem root on that Host.
    pub cwd: String,
    /// The requested path, resolved by the Host.
    pub path: String,
}

pub(crate) fn resolve(workspace_root: &str, path: &str) -> Result<FileTarget, CoreError> {
    let path = path.trim();
    let workspace_root = workspace_root.trim();
    if path.is_empty() || path.contains('\0') || workspace_root.contains('\0') {
        return Err(CoreError::invalid_input("A valid file path is required."));
    }
    let cwd = if path == "~" || path.starts_with("~/") {
        "~"
    } else if let Some(root) = filesystem_root(path) {
        if filesystem_root(workspace_root).is_some() && within(path, workspace_root) {
            workspace_root
        } else {
            root
        }
    } else if path.starts_with("\\\\") || filesystem_root(workspace_root).is_none() {
        return Err(CoreError::invalid_input(
            "An absolute file or workspace path is required.",
        ));
    } else {
        workspace_root
    };
    Ok(FileTarget {
        cwd: cwd.to_owned(),
        path: path.to_owned(),
    })
}

fn filesystem_root(path: &str) -> Option<&str> {
    if path.starts_with('/') {
        return Some("/");
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
    {
        return Some(&path[..3]);
    }
    let unc = path.strip_prefix("\\\\")?;
    let (server, rest) = unc.split_once('\\')?;
    let share = rest.split('\\').next()?;
    if server.is_empty() || share.is_empty() {
        return None;
    }
    Some(&path[..2 + server.len() + 1 + share.len()])
}

fn normalized(path: &str) -> String {
    let mut path = path.replace('\\', "/");
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    if path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic() {
        path[..1].make_ascii_uppercase();
    }
    path
}

fn within(path: &str, root: &str) -> bool {
    let path = normalized(path);
    let root = normalized(root);
    path == root
        || (root == "/" && path.starts_with('/'))
        || path
            .strip_prefix(&root)
            .is_some_and(|rest| rest.starts_with('/'))
}

#[cfg(test)]
mod tests;
