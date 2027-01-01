use std::collections::{BTreeMap, BTreeSet};

use nsh_core::{JsonValue, prelude::*};
use serde_json::Value;

/// A project of a host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ProjectView {
    /// `serverId/projectId`: unique over all hosts.
    pub key: String,
    /// Its host.
    pub server_id: String,
    /// Its id at the host.
    pub project_id: String,
    /// Its name.
    pub name: String,
    /// Its directory at the host.
    pub root_path: String,
    /// The host's own object, for fields the core does not read.
    pub wire: JsonValue,
}

/// A workspace's status, as the host sorts them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum WorkspaceStatus {
    /// An agent waits for an answer.
    #[prop(rename = "needs_input")]
    NeedsInput,
    /// An agent's turn failed.
    Failed,
    /// An agent works.
    Running,
    /// An agent finished and nobody looked yet.
    Attention,
    /// Nothing happens.
    Done,
}

/// Where a workspace's files are.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum WorkspaceKind {
    /// A directory without Git.
    Directory,
    /// The project's own checkout.
    #[prop(rename = "local_checkout")]
    LocalCheckout,
    /// A checkout of its own that the host made.
    Worktree,
}

/// A workspace of a host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WorkspaceView {
    /// `serverId/workspaceId`: unique over all hosts.
    pub key: String,
    /// Its host.
    pub server_id: String,
    /// Its id at the host.
    pub workspace_id: String,
    /// The project it belongs to.
    pub project_id: String,
    /// That project's name.
    pub project_name: String,
    /// Its name: the branch or the directory.
    pub name: String,
    /// The title the user or an agent gave it.
    #[prop(nullable)]
    pub title: Option<String>,
    /// Where its files are at the host.
    pub directory: String,
    /// What that directory is.
    pub kind: WorkspaceKind,
    /// The most urgent state of its agents.
    pub status: WorkspaceStatus,
    /// Its labels.
    pub labels: Vec<String>,
    /// The user keeps it at the top.
    pub pinned: bool,
    /// It is being archived.
    pub archiving: bool,
    /// The user may look but not change it.
    pub read_only: bool,
    /// Lines added since its base.
    #[prop(nullable)]
    pub additions: Option<u32>,
    /// Lines removed since its base.
    #[prop(nullable)]
    pub deletions: Option<u32>,
    /// When something last happened in it, in epoch milliseconds.
    pub activity_at_ms: f64,
    /// The host's own object (`scripts`, `gitRuntime`, `forge`, ...).
    pub wire: JsonValue,
}

/// An agent's status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AgentStatus {
    /// Its provider is starting.
    Initializing,
    /// It waits for a message.
    Idle,
    /// A turn runs.
    Running,
    /// Its last turn failed.
    Error,
    /// Its session ended.
    Closed,
}

/// Tokens and context of an agent.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AgentUsage {
    /// Tokens in its context.
    #[prop(nullable)]
    pub context_used_tokens: Option<f64>,
    /// Tokens its context can hold.
    #[prop(nullable)]
    pub context_max_tokens: Option<f64>,
    /// What it cost so far, in US dollars.
    #[prop(nullable)]
    pub total_cost_usd: Option<f64>,
}

/// An agent of a host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AgentView {
    /// `serverId/agentId`: unique over all hosts.
    pub key: String,
    /// Its host.
    pub server_id: String,
    /// Its id at the host.
    pub agent_id: String,
    /// The workspace it works in.
    #[prop(nullable)]
    pub workspace_id: Option<String>,
    /// The agent that started it.
    #[prop(nullable)]
    pub parent_agent_id: Option<String>,
    /// The provider that runs it.
    pub provider: String,
    /// The model in use.
    #[prop(nullable)]
    pub model: Option<String>,
    /// The mode in use.
    #[prop(nullable)]
    pub mode_id: Option<String>,
    /// How much it thinks, as one of the model's options.
    #[prop(nullable)]
    pub thinking_option_id: Option<String>,
    /// The directory it works in.
    pub cwd: String,
    /// Its title.
    #[prop(nullable)]
    pub title: Option<String>,
    /// What it does.
    pub status: AgentStatus,
    /// When the running turn began.
    #[prop(nullable)]
    pub turn_started_at_ms: Option<f64>,
    /// How many answers it waits for.
    pub pending_permissions: u32,
    /// How many messages wait in its queue.
    pub queued: u32,
    /// It asks the user to look.
    pub requires_attention: bool,
    /// It was put away.
    pub archived: bool,
    /// Its tokens and cost, when the provider tells.
    #[prop(nullable)]
    pub usage: Option<AgentUsage>,
    /// Why its last turn failed.
    #[prop(nullable)]
    pub last_error: Option<String>,
    /// When it last changed, in epoch milliseconds.
    pub updated_at_ms: f64,
    /// The host's own object (`capabilities`, `availableModes`, `features`, ...).
    pub wire: JsonValue,
}

/// Everything of every host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TreeSnapshot {
    /// What the next patch builds on.
    pub revision: f64,
    /// The projects of every host.
    pub projects: Vec<ProjectView>,
    /// The workspaces of every host.
    pub workspaces: Vec<WorkspaceView>,
    /// The agents of every host.
    pub agents: Vec<AgentView>,
    /// Hosts whose workspaces and agents were read: what they lack does not exist.
    pub listed: Vec<String>,
}

/// A frame's changes: apply when `baseRevision` is the revision you have, else read `Core.tree()`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TreePatch {
    /// The revision it changes.
    pub base_revision: f64,
    /// The revision after it.
    pub revision: f64,
    /// Projects that are new or changed, whole.
    pub projects: Vec<ProjectView>,
    /// Workspaces that are new or changed, whole.
    pub workspaces: Vec<WorkspaceView>,
    /// Agents that are new or changed, whole.
    pub agents: Vec<AgentView>,
    /// Keys that went.
    pub removed_projects: Vec<String>,
    /// Keys of workspaces that went.
    pub removed_workspaces: Vec<String>,
    /// Keys of agents that went.
    pub removed_agents: Vec<String>,
    /// `TreeSnapshot.listed` as it is now.
    pub listed: Vec<String>,
}

/// Aggregated multi-host directory tree with incremental revisioned patch coalescing.
#[derive(Debug, Default)]
pub(crate) struct TreeState {
    revision: u64,
    projects: BTreeMap<String, ProjectView>,
    workspaces: BTreeMap<String, WorkspaceView>,
    agents: BTreeMap<String, AgentView>,
    pending_base: Option<u64>,
    dirty_projects: BTreeSet<String>,
    dirty_workspaces: BTreeSet<String>,
    dirty_agents: BTreeSet<String>,
    removed_projects: BTreeSet<String>,
    removed_workspaces: BTreeSet<String>,
    removed_agents: BTreeSet<String>,
    listed: BTreeSet<String>,
    listed_changed: bool,
}

impl TreeState {
    /// Returns the full current tree snapshot.
    #[must_use]
    pub(crate) fn snapshot(&self) -> TreeSnapshot {
        #[expect(
            clippy::cast_precision_loss,
            reason = "revision counter fits well within IEEE-754 f64 safe integer range"
        )]
        let revision = self.revision as f64;
        TreeSnapshot {
            revision,
            projects: self.projects.values().cloned().collect(),
            workspaces: self.workspaces.values().cloned().collect(),
            agents: self.agents.values().cloned().collect(),
            listed: self.listed.iter().cloned().collect(),
        }
    }

    /// Looks up one agent by `(server_id, agent_id)`.
    #[must_use]
    pub(crate) fn agent(&self, server_id: &str, agent_id: &str) -> Option<AgentView> {
        let key = format!("{server_id}/{agent_id}");
        self.agents.get(&key).cloned()
    }

    /// Replaces all projects for `server_id`, recording added/updated/removed diffs.
    pub(crate) fn replace_host_projects(
        &mut self,
        server_id: &str,
        next: Vec<ProjectView>,
    ) -> bool {
        let prefix = format!("{server_id}/");
        let existing_keys: Vec<String> = self
            .projects
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        let next_keys: BTreeSet<String> = next.iter().map(|p| p.key.clone()).collect();
        let mut changed = false;

        for old_key in existing_keys {
            if !next_keys.contains(&old_key) {
                self.mark_pending_base();
                self.projects.remove(&old_key);
                self.dirty_projects.remove(&old_key);
                self.removed_projects.insert(old_key);
                changed = true;
            }
        }
        for project in next {
            if self.upsert_project(project) {
                changed = true;
            }
        }
        changed
    }

    /// Replaces all workspaces for `server_id`.
    pub(crate) fn replace_host_workspaces(
        &mut self,
        server_id: &str,
        next: Vec<WorkspaceView>,
    ) -> bool {
        let prefix = format!("{server_id}/");
        let existing_keys: Vec<String> = self
            .workspaces
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        let next_keys: BTreeSet<String> = next.iter().map(|w| w.key.clone()).collect();
        let mut changed = false;

        for old_key in existing_keys {
            if !next_keys.contains(&old_key) {
                self.mark_pending_base();
                self.workspaces.remove(&old_key);
                self.dirty_workspaces.remove(&old_key);
                self.removed_workspaces.insert(old_key);
                changed = true;
            }
        }
        for workspace in next {
            if self.upsert_workspace(workspace) {
                changed = true;
            }
        }
        changed
    }

    /// Replaces all agents for `server_id`.
    pub(crate) fn replace_host_agents(&mut self, server_id: &str, next: Vec<AgentView>) -> bool {
        let prefix = format!("{server_id}/");
        let existing_keys: Vec<String> = self
            .agents
            .keys()
            .filter(|k| k.starts_with(&prefix))
            .cloned()
            .collect();
        let next_keys: BTreeSet<String> = next.iter().map(|a| a.key.clone()).collect();
        let mut changed = false;

        for old_key in existing_keys {
            if !next_keys.contains(&old_key) {
                self.mark_pending_base();
                self.agents.remove(&old_key);
                self.dirty_agents.remove(&old_key);
                self.removed_agents.insert(old_key);
                changed = true;
            }
        }
        for agent in next {
            if self.upsert_agent(agent) {
                changed = true;
            }
        }
        changed
    }

    /// Upserts a single project.
    pub(crate) fn upsert_project(&mut self, project: ProjectView) -> bool {
        if self.projects.get(&project.key) == Some(&project) {
            return false;
        }
        self.mark_pending_base();
        let key = project.key.clone();
        self.removed_projects.remove(&key);
        self.projects.insert(key.clone(), project);
        self.dirty_projects.insert(key);
        true
    }

    /// Upserts a single workspace.
    pub(crate) fn upsert_workspace(&mut self, workspace: WorkspaceView) -> bool {
        if self.workspaces.get(&workspace.key) == Some(&workspace) {
            return false;
        }
        self.mark_pending_base();
        let key = workspace.key.clone();
        self.removed_workspaces.remove(&key);
        self.workspaces.insert(key.clone(), workspace);
        self.dirty_workspaces.insert(key);
        true
    }

    /// Upserts a single agent.
    pub(crate) fn upsert_agent(&mut self, agent: AgentView) -> bool {
        if self.agents.get(&agent.key) == Some(&agent) {
            return false;
        }
        self.mark_pending_base();
        let key = agent.key.clone();
        self.removed_agents.remove(&key);
        self.agents.insert(key.clone(), agent);
        self.dirty_agents.insert(key);
        true
    }

    /// Records that the workspaces and agents of `server_id` were read.
    pub(crate) fn set_listed(&mut self, server_id: &str) {
        if self.listed.insert(server_id.to_owned()) {
            self.mark_pending_base();
            self.listed_changed = true;
        }
    }

    /// Removes all projects, workspaces, and agents belonging to `server_id`.
    pub(crate) fn remove_host(&mut self, server_id: &str) -> bool {
        let p = self.replace_host_projects(server_id, Vec::new());
        let w = self.replace_host_workspaces(server_id, Vec::new());
        let a = self.replace_host_agents(server_id, Vec::new());
        if self.listed.remove(server_id) {
            self.mark_pending_base();
            self.listed_changed = true;
        }
        p || w || a
    }

    /// Flushes accumulated mutations into one [`TreePatch`] and advances `revision`.
    pub(crate) fn flush_patch(&mut self) -> Option<TreePatch> {
        let base = self.pending_base.take()?;
        if self.dirty_projects.is_empty()
            && self.dirty_workspaces.is_empty()
            && self.dirty_agents.is_empty()
            && self.removed_projects.is_empty()
            && self.removed_workspaces.is_empty()
            && self.removed_agents.is_empty()
            && !std::mem::take(&mut self.listed_changed)
        {
            return None;
        }
        self.listed_changed = false;
        self.revision = self.revision.saturating_add(1);
        let projects = std::mem::take(&mut self.dirty_projects)
            .into_iter()
            .filter_map(|k| self.projects.get(&k).cloned())
            .collect();
        let workspaces = std::mem::take(&mut self.dirty_workspaces)
            .into_iter()
            .filter_map(|k| self.workspaces.get(&k).cloned())
            .collect();
        let agents = std::mem::take(&mut self.dirty_agents)
            .into_iter()
            .filter_map(|k| self.agents.get(&k).cloned())
            .collect();
        let removed_projects = std::mem::take(&mut self.removed_projects)
            .into_iter()
            .collect();
        let removed_workspaces = std::mem::take(&mut self.removed_workspaces)
            .into_iter()
            .collect();
        let removed_agents = std::mem::take(&mut self.removed_agents)
            .into_iter()
            .collect();

        #[expect(
            clippy::cast_precision_loss,
            reason = "revision counter fits well within IEEE-754 f64 safe integer range"
        )]
        Some(TreePatch {
            base_revision: base as f64,
            revision: self.revision as f64,
            projects,
            workspaces,
            agents,
            removed_projects,
            removed_workspaces,
            removed_agents,
            listed: self.listed.iter().cloned().collect(),
        })
    }

    fn mark_pending_base(&mut self) {
        if self.pending_base.is_none() {
            self.pending_base = Some(self.revision);
        }
    }
}

/// A non-empty string field.
fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn count(value: Option<&Value>) -> Option<u32> {
    value
        .and_then(Value::as_u64)
        .map(|number| u32::try_from(number).unwrap_or(u32::MAX))
}

/// Parses a wire JSON project object into a [`ProjectView`].
#[must_use]
pub(crate) fn parse_project_view(server_id: &str, value: &Value) -> Option<ProjectView> {
    let project_id = text(value, "projectId")?;
    Some(ProjectView {
        key: format!("{server_id}/{project_id}"),
        server_id: server_id.to_owned(),
        name: text(value, "projectDisplayName").unwrap_or_else(|| project_id.clone()),
        root_path: text(value, "projectRootPath").unwrap_or_default(),
        project_id,
        wire: value.clone(),
    })
}

/// Parses a wire JSON workspace object into a [`WorkspaceView`].
#[must_use]
pub(crate) fn parse_workspace_view(
    server_id: &str,
    value: &Value,
    read_only_host: bool,
) -> Option<WorkspaceView> {
    let workspace_id = text(value, "id")?;
    let project_id = text(value, "projectId").unwrap_or_default();
    let kind = match value.get("workspaceKind").and_then(Value::as_str) {
        Some("local_checkout") => WorkspaceKind::LocalCheckout,
        Some("worktree") => WorkspaceKind::Worktree,
        _ => WorkspaceKind::Directory,
    };
    let status = match value.get("status").and_then(Value::as_str) {
        Some("needs_input") => WorkspaceStatus::NeedsInput,
        Some("failed") => WorkspaceStatus::Failed,
        Some("running") => WorkspaceStatus::Running,
        Some("attention") => WorkspaceStatus::Attention,
        _ => WorkspaceStatus::Done,
    };
    let labels = value
        .get("labels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|label| label.as_str().map(str::to_owned))
        .collect();
    let diff = value.get("diffStat");
    let present = |key: &str| value.get(key).is_some_and(|field| !field.is_null());
    Some(WorkspaceView {
        key: format!("{server_id}/{workspace_id}"),
        server_id: server_id.to_owned(),
        project_name: text(value, "projectDisplayName").unwrap_or_else(|| project_id.clone()),
        project_id,
        name: text(value, "name").unwrap_or_else(|| workspace_id.clone()),
        workspace_id,
        title: text(value, "title"),
        directory: text(value, "workspaceDirectory").unwrap_or_default(),
        kind,
        status,
        labels,
        pinned: present("pinnedAt"),
        archiving: present("archivingAt"),
        read_only: read_only_host
            || value
                .get("readOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        additions: count(diff.and_then(|diff| diff.get("additions"))),
        deletions: count(diff.and_then(|diff| diff.get("deletions"))),
        activity_at_ms: parse_timestamp_ms(
            value
                .get("activityAt")
                .filter(|at| !at.is_null())
                .or_else(|| value.get("statusEnteredAt")),
        ),
        wire: value.clone(),
    })
}

/// Parses a wire JSON agent object into an [`AgentView`].
#[must_use]
pub(crate) fn parse_agent_view(server_id: &str, value: &Value) -> Option<AgentView> {
    let agent_id = text(value, "id")?;
    let status = match value.get("status").and_then(Value::as_str) {
        Some("initializing") => AgentStatus::Initializing,
        Some("running") => AgentStatus::Running,
        Some("error") => AgentStatus::Error,
        Some("closed") => AgentStatus::Closed,
        _ => AgentStatus::Idle,
    };
    let length = |value: Option<&Value>| value.and_then(Value::as_array).map_or(0, Vec::len);
    let queue = value.get("inputQueue");
    let queued = length(queue.and_then(|queue| queue.get("nextTurn")))
        + length(queue.and_then(|queue| queue.get("nextStep")));
    let usage = value
        .get("lastUsage")
        .filter(|usage| usage.is_object())
        .map(|usage| AgentUsage {
            context_used_tokens: usage.get("contextWindowUsedTokens").and_then(Value::as_f64),
            context_max_tokens: usage.get("contextWindowMaxTokens").and_then(Value::as_f64),
            total_cost_usd: usage.get("totalCostUsd").and_then(Value::as_f64),
        });
    Some(AgentView {
        key: format!("{server_id}/{agent_id}"),
        server_id: server_id.to_owned(),
        agent_id,
        workspace_id: text(value, "workspaceId"),
        parent_agent_id: text(value, "parentAgentId"),
        provider: text(value, "provider").unwrap_or_else(|| "unknown".to_owned()),
        model: text(value, "model"),
        mode_id: text(value, "currentModeId"),
        thinking_option_id: text(value, "thinkingOptionId"),
        cwd: text(value, "cwd").unwrap_or_default(),
        title: text(value, "title"),
        status,
        turn_started_at_ms: value
            .get("activeTurn")
            .and_then(|turn| turn.get("startedAt"))
            .and_then(opt_timestamp_ms),
        pending_permissions: u32::try_from(length(value.get("pendingPermissions")))
            .unwrap_or(u32::MAX),
        queued: u32::try_from(queued).unwrap_or(u32::MAX),
        requires_attention: value
            .get("requiresAttention")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        archived: value.get("archivedAt").is_some_and(|at| !at.is_null()),
        usage,
        last_error: text(value, "lastError"),
        updated_at_ms: parse_timestamp_ms(value.get("updatedAt")),
        wire: value.clone(),
    })
}

pub(crate) fn opt_timestamp_ms(value: &Value) -> Option<f64> {
    if let Some(n) = value.as_f64() {
        return Some(n);
    }
    value.as_str().and_then(crate::time::parse_rfc3339_ms)
}

pub(crate) fn parse_timestamp_ms(value: Option<&Value>) -> f64 {
    value.and_then(opt_timestamp_ms).unwrap_or(0.0)
}

#[cfg(test)]
mod tests;
