use serde_json::json;

use super::{parse_agent_view, parse_project_view, parse_workspace_view};
use crate::{AgentStatus, WorkspaceKind, WorkspaceStatus};

#[test]
fn views_read_the_fields_of_the_protocol() {
    let project = parse_project_view(
        "s",
        &json!({"projectId": "p", "projectDisplayName": "Name", "projectRootPath": "/r"}),
    )
    .expect("a project");
    assert_eq!(
        (
            project.key.as_str(),
            project.name.as_str(),
            project.root_path.as_str()
        ),
        ("s/p", "Name", "/r")
    );

    let workspace = parse_workspace_view(
        "s",
        &json!({
            "id": "w", "projectId": "p", "projectDisplayName": "Name", "name": "main",
            "workspaceDirectory": "/r/w", "workspaceKind": "worktree",
            "status": "needs_input", "pinnedAt": "2026-01-01T00:00:00Z", "archivingAt": null,
            "diffStat": {"additions": 3, "deletions": 1},
        }),
        false,
    )
    .expect("a workspace");
    assert_eq!(workspace.kind, WorkspaceKind::Worktree);
    assert_eq!(workspace.status, WorkspaceStatus::NeedsInput);
    assert_eq!(workspace.directory, "/r/w");
    assert_eq!((workspace.pinned, workspace.archiving), (true, false));
    assert_eq!(
        (workspace.additions, workspace.deletions),
        (Some(3), Some(1))
    );

    let agent = parse_agent_view(
        "s",
        &json!({
            "id": "a", "provider": "codex", "cwd": "/r", "status": "running",
            "currentModeId": "auto", "activeTurn": {"turnId": "t", "startedAt": "1970-01-01T00:00:01Z"},
            "pendingPermissions": [{}], "inputQueue": {"nextTurn": [{}], "nextStep": [{}]},
            "lastUsage": {"contextWindowUsedTokens": 5, "totalCostUsd": 0.5},
            "archivedAt": null,
        }),
    )
    .expect("an agent");
    assert_eq!(agent.status, AgentStatus::Running);
    assert_eq!(agent.mode_id.as_deref(), Some("auto"));
    assert_eq!(agent.turn_started_at_ms, Some(1000.0));
    assert_eq!(
        (agent.pending_permissions, agent.queued, agent.archived),
        (1, 2, false)
    );
    let usage = agent.usage.expect("usage");
    assert_eq!(usage.context_used_tokens, Some(5.0));
}
