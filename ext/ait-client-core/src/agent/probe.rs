//! Sends every agent request this core builds, for a test against a real daemon.

use std::rc::Rc;

use serde_json::{Value, json};

use super::AgentRuntime;
use super::timeline::Page;
use crate::composer::{ComposerRuntime, DraftConfig, Outgoing};
use crate::{CoreError, RewindMode, SendBehavior};

/// What the daemon answered to one request.
pub(crate) type Probed = (&'static str, Result<(), CoreError>);

impl AgentRuntime {
    /// Drives each write and query of this session once. The session's agent need not exist:
    /// then each answer must be a refusal of the agent, not of the parameters.
    pub(crate) async fn probe(self: &Rc<Self>) -> Vec<Probed> {
        let mut seen = Vec::new();
        seen.push((
            "agent.timeline.get.request tail",
            payload(self.fetch_page(Page::Tail, 40).await),
        ));
        self.inner.borrow_mut().timeline.assume_epoch("probe");
        for (name, page) in [
            ("agent.timeline.get.request after", Page::After(1)),
            ("agent.timeline.get.request before", Page::Before(2)),
        ] {
            seen.push((name, payload(self.fetch_page(page, 40).await)));
        }
        seen.push((
            "agent.timeline.search.request",
            self.search("text".to_owned(), Some("1".to_owned()))
                .await
                .map(drop),
        ));
        let subscription = self
            .host
            .request(
                "agent.timeline.set_subscription.request",
                json!({ "agentIds": [self.agent_id] }),
                None,
            )
            .await;
        seen.push((
            "agent.timeline.set_subscription.request",
            payload(subscription),
        ));
        seen.push((
            "agent.commands.list.v2.request",
            payload(
                ComposerRuntime::for_agent(Rc::clone(&self.host), self)
                    .probe_commands()
                    .await,
            ),
        ));
        let draft = DraftConfig {
            cwd: "/nowhere".to_owned(),
            provider: "claude".to_owned(),
            model: Some("model".to_owned()),
            mode_id: Some("mode".to_owned()),
        };
        seen.push((
            "agent.commands.list.v2.request draftConfig",
            payload(
                ComposerRuntime::for_draft(Rc::clone(&self.host), self.agent_id.clone(), draft)
                    .probe_commands()
                    .await,
            ),
        ));
        seen.push(("agent.cancel.request", self.stop(Some(true)).await));
        seen.push((
            "agent.rewind.request",
            self.rewind("message".to_owned(), RewindMode::Conversation)
                .await
                .map(drop),
        ));
        let message = Outgoing {
            text: "hello".to_owned(),
            images: vec![json!({ "data": "aGk=", "mimeType": "image/png" })],
            attachments: vec![json!({
                "type": "text", "mimeType": "text/plain", "text": "note"
            })],
            records: Vec::new(),
        };
        seen.push((
            "agent.message.send.request",
            self.send_message(message, SendBehavior::Steer)
                .await
                .map(drop),
        ));
        self.probe_queue(&mut seen).await;
        self.probe_permissions(&mut seen).await;
        seen
    }

    async fn probe_queue(self: &Rc<Self>, seen: &mut Vec<Probed>) {
        use super::QueueAction::{Edit, Remove, Steer};
        for (name, action, draft) in [
            ("agent.queue.update.request edit", Edit, Some("text")),
            ("agent.queue.update.request remove", Remove, None),
            ("agent.queue.update.request steer", Steer, None),
        ] {
            let outcome = self.update_queue("message", action, draft).await;
            seen.push((name, outcome.map(drop)));
        }
    }

    async fn probe_permissions(self: &Rc<Self>, seen: &mut Vec<Probed>) {
        let request = |id: &str, kind: &str| {
            json!({ "request": {
                "id": id, "provider": "claude", "name": "Bash", "kind": kind,
                "requestingAgentId": "child", "ownerAgentId": self.agent_id,
                "input": { "questions": [{
                    "header": "H", "question": "Q?", "options": [{ "label": "A" }]
                }]}
            }})
        };
        self.on_permission_request(&request("tool", "tool"));
        seen.push((
            "agent.permission.resolve.request allow",
            self.answer_permission("tool".to_owned(), "accept".to_owned(), None)
                .await,
        ));
        self.on_permission_request(&request("deny", "tool"));
        seen.push((
            "agent.permission.resolve.request deny",
            self.answer_permission("deny".to_owned(), "reject".to_owned(), None)
                .await,
        ));
        self.on_permission_request(&request("ask", "question"));
        let answer = crate::QuestionAnswer {
            name: "H".to_owned(),
            options: vec![0],
            other: None,
        };
        seen.push((
            "agent.permission.resolve.request answers",
            self.answer_question("ask".to_owned(), vec![answer]).await,
        ));
        self.on_permission_request(&request("check", "tool"));
        seen.push((
            "agent.get.request",
            self.check_permission("check".to_owned()).await,
        ));
        let parent = json!({ "parentAgentId": self.agent_id });
        seen.push((
            "agent.provider_subagents.list.request",
            payload(
                self.host
                    .request("agent.provider_subagents.list.request", parent, None)
                    .await,
            ),
        ));
        let child = AgentRuntime::new(
            Rc::clone(&self.host),
            "child".to_owned(),
            Some(self.agent_id.clone()),
            true,
            None,
        );
        seen.push((
            "agent.provider_subagents.timeline.get.request",
            child.fetch_page(Page::Tail, 40).await.map(drop),
        ));
    }
}

fn payload(answer: Result<Value, CoreError>) -> Result<(), CoreError> {
    answer.and_then(|answer| match answer.get("error").and_then(Value::as_str) {
        Some(error) => Err(CoreError::new("payload_error", error, false)),
        None => Ok(()),
    })
}
