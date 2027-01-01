//! What a host's events change.

use std::rc::Rc;

use serde_json::Value;

use super::{HostRuntime, STRAY_FRAMES, directory_index};
use crate::host::directory::{Directory, Update};
use crate::net::{DaemonEvent, IncomingTerminalFrame};
use crate::time::{self, parse_rfc3339_ms};
use crate::{AttentionNotice, AttentionReason};

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

impl HostRuntime {
    /// Takes one event of the connection in use.
    pub(super) fn dispatch(self: &Rc<Self>, event: DaemonEvent) {
        match event {
            DaemonEvent::Event { method, params } => self.on_protocol_event(&method, &params),
            DaemonEvent::HostCall(call) => self.link_host_call(&call),
            DaemonEvent::Terminal(frame) => self.on_frame(frame),
            DaemonEvent::Closed(_) => {}
        }
    }

    fn on_frame(&self, frame: IncomingTerminalFrame) {
        let terminal = self
            .terminal_runtimes()
            .into_iter()
            .find(|terminal| terminal.slot() == Some(frame.slot));
        if let Some(terminal) = terminal {
            terminal.on_binary_frame(&frame);
            return;
        }
        let mut state = self.state.borrow_mut();
        if state.stray_frames.len() == STRAY_FRAMES {
            state.stray_frames.pop_front();
        }
        state.stray_frames.push_back(frame);
    }

    fn on_protocol_event(self: &Rc<Self>, method: &str, params: &Value) {
        if let Some(directory) = Directory::of_event(method) {
            self.on_directory_event(directory, params);
        }
        let agent = || {
            text(params, "agentId").and_then(|id| self.sessions.borrow().agents.get(id).cloned())
        };
        match method {
            "agent.stream" => {
                if let Some(agent) = agent() {
                    agent.on_stream_event(params);
                }
            }
            "agent.permission.request" => {
                if let Some(agent) = agent() {
                    agent.on_permission_request(params);
                }
            }
            "agent.timeline.replacement" => {
                if let Some(agent) = agent() {
                    agent.on_timeline_replacement();
                }
            }
            "agent.provider_subagents.update" => self.on_subagent_update(params),
            "agent.permission.resolved" => {
                if let (Some(agent), Some(request_id)) = (agent(), text(params, "requestId")) {
                    agent.on_permission_resolved(request_id);
                }
            }
            "agent.attention.required" => self.on_attention(params),
            "terminal.stream.exit" => {
                let terminal = text(params, "terminalId")
                    .and_then(|id| self.sessions.borrow().terminals.get(id).cloned());
                if let Some(terminal) = terminal {
                    terminal.on_exit(text(params, "error").map(str::to_owned));
                }
            }
            _ => {}
        }
        self.subscription_event(method, params);
        // Cloned: a listener may add or remove listeners.
        let listeners = self.event_listeners.borrow().get(method).cloned();
        if let Some(listeners) = listeners {
            listeners.emit(params);
        }
        self.link_event(method, params);
    }

    fn on_subagent_update(&self, params: &Value) {
        let descriptor = params.get("subagent").unwrap_or(params);
        let parent = text(descriptor, "parentAgentId");
        let id = text(params, "subagentId").or_else(|| text(descriptor, "id"));
        let (Some(parent), Some(id)) = (parent, id) else {
            return;
        };
        let session = self
            .sessions
            .borrow()
            .agents
            .get(&format!("{parent}/{id}"))
            .cloned();
        if let Some(session) = session {
            session.on_subagent_update(params);
        }
    }

    fn on_directory_event(self: &Rc<Self>, directory: Directory, params: &Value) {
        let update =
            self.directories.borrow_mut()[directory_index(directory)].update(directory, params);
        match update {
            Update::Nothing => {}
            Update::Apply(change) => self.apply(directory, change),
            Update::Stale => {
                let list = self.begin_list(directory);
                let epoch = self.state.borrow().epoch;
                let host = self.clone();
                time::spawn_local(async move {
                    host.list(epoch, directory, list).await;
                });
            }
        }
    }

    fn on_attention(&self, params: &Value) {
        let Some(core) = self.core.upgrade() else {
            return;
        };
        let Some(agent_id) = text(params, "agentId") else {
            return;
        };
        let reason = match text(params, "reason") {
            Some("finished") => AttentionReason::Finished,
            Some("error") => AttentionReason::Error,
            Some("permission") => AttentionReason::Permission,
            _ => return,
        };
        let notification = params.get("notification");
        let field = |key: &str| {
            notification
                .and_then(|notification| text(notification, key))
                .unwrap_or_default()
                .to_owned()
        };
        let workspace_id = notification
            .and_then(|notification| notification.get("data"))
            .and_then(|data| text(data, "workspaceId"))
            .map(str::to_owned)
            .or_else(|| {
                self.tree_agent(agent_id)
                    .and_then(|agent| agent.workspace_id)
            });
        let flag = |key: &str| params.get(key).and_then(Value::as_bool) == Some(true);
        core.attention(&AttentionNotice {
            server_id: self.server_id.clone(),
            agent_id: agent_id.to_owned(),
            workspace_id,
            reason,
            should_notify: flag("shouldNotify") && !flag("muted"),
            title: field("title"),
            body: field("body"),
            at_ms: text(params, "timestamp")
                .and_then(parse_rfc3339_ms)
                .unwrap_or_else(crate::time::now_ms),
        });
    }
}
