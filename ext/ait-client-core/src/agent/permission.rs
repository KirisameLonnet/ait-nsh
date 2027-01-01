//! Permission requests and the questions among them.
//!
//! An answer goes out once. When the connection drops or the host stays silent the card turns
//! `uncertain`; only `check` or the host's resolution moves it on.

use std::rc::Rc;
use std::time::Duration;

use nsh_core::prelude::*;
use serde_json::{Value, json};

use super::wire::text;
use super::{
    AgentRuntime, AnswerPhase, PermissionAction, PermissionBehavior, PermissionKind,
    PermissionVariant, PermissionView, outcome_unknown,
};
use crate::question::{
    Question, QuestionFlowRuntime, answers_map, dismissed_with_answers, parse_questions,
};
use crate::time;
use crate::{CoreError, QuestionAnswer, QuestionFlow};

const SLOW_AFTER: Duration = Duration::from_secs(5);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(60);
const QUESTION_TIMEOUT: Duration = Duration::from_secs(5);

/// A request the agent waits on.
pub(super) struct Resident {
    pub(super) view: PermissionView,
    attempt: u64,
    flow: Option<(Instance<QuestionFlow>, QuestionFlowRuntime)>,
}

fn action(id: &str, label: &str, behavior: PermissionBehavior) -> PermissionAction {
    let deny = behavior == PermissionBehavior::Deny;
    PermissionAction {
        id: id.to_owned(),
        label: label.to_owned(),
        behavior,
        variant: if deny {
            PermissionVariant::Danger
        } else {
            PermissionVariant::Primary
        },
        intent: deny.then(|| "dismiss".to_owned()),
    }
}

fn parse_action(value: &Value) -> Option<PermissionAction> {
    let behavior = match text(value, "behavior")? {
        "deny" => PermissionBehavior::Deny,
        _ => PermissionBehavior::Allow,
    };
    Some(PermissionAction {
        id: text(value, "id")?.to_owned(),
        label: text(value, "label")?.to_owned(),
        behavior,
        variant: match text(value, "variant") {
            Some("danger") => PermissionVariant::Danger,
            Some("secondary") => PermissionVariant::Secondary,
            _ => PermissionVariant::Primary,
        },
        intent: text(value, "intent").map(str::to_owned),
    })
}

/// Reads an `AgentPermissionRequest`.
pub(super) fn parse_permission(agent_id: &str, request: &Value) -> Option<PermissionView> {
    let request_id = text(request, "id").filter(|id| !id.is_empty())?.to_owned();
    let kind = match text(request, "kind") {
        Some("tool") => PermissionKind::Tool,
        Some("plan") => PermissionKind::Plan,
        Some("question") => PermissionKind::Question,
        Some("mode") => PermissionKind::Mode,
        _ => PermissionKind::Other,
    };
    let detail = request.get("detail").cloned();
    let plan_text = (kind == PermissionKind::Plan)
        .then(|| {
            request
                .get("input")
                .and_then(|input| text(input, "plan"))
                .or_else(|| detail.as_ref().and_then(|detail| text(detail, "text")))
                .map(str::to_owned)
        })
        .flatten();
    let mut actions: Vec<PermissionAction> = request
        .get("actions")
        .and_then(Value::as_array)
        .map(|actions| actions.iter().filter_map(parse_action).collect())
        .unwrap_or_default();
    if actions.is_empty() {
        actions = vec![
            action("reject", "Deny", PermissionBehavior::Deny),
            action("accept", "Allow", PermissionBehavior::Allow),
        ];
    }
    Some(PermissionView {
        request_id,
        agent_id: agent_id.to_owned(),
        requesting_agent_id: text(request, "requestingAgentId").map(str::to_owned),
        kind,
        title: text(request, "title")
            .or_else(|| text(request, "name"))
            .unwrap_or("Permission required")
            .to_owned(),
        description: text(request, "description").map(str::to_owned),
        plan_text,
        detail,
        actions,
        phase: AnswerPhase::Open,
        error: None,
        wire: request.clone(),
    })
}

fn questions_of(view: &PermissionView) -> Option<Vec<Question>> {
    (view.kind == PermissionKind::Question)
        .then(|| view.wire.get("input").and_then(parse_questions))
        .flatten()
}

impl AgentRuntime {
    /// Takes a request: a new card, or newer content of one that keeps its phase.
    pub(super) fn keep_permission(&self, request: &Value) -> Option<String> {
        let mut view = parse_permission(&self.agent_id, request)?;
        let id = view.request_id.clone();
        let mut inner = self.inner.borrow_mut();
        if let Some(resident) = inner
            .permissions
            .iter_mut()
            .find(|resident| resident.view.request_id == id)
        {
            view.phase = resident.view.phase;
            view.error.clone_from(&resident.view.error);
            resident.view = view;
        } else {
            inner.permissions.push(Resident {
                view,
                attempt: 0,
                flow: None,
            });
        }
        Some(id)
    }

    /// Takes `agent.permission.request` or the stream's `permission_requested`.
    pub(crate) fn on_permission_request(self: &Rc<Self>, params: &Value) {
        let kept = params
            .get("request")
            .and_then(|request| self.keep_permission(request));
        if kept.is_some() {
            self.schedule_screen_flush();
        }
    }

    /// Makes the cards what the agent's snapshot lists.
    pub(super) fn seed_permissions(&self, pending: &[Value]) {
        let ids: Vec<String> = pending
            .iter()
            .filter_map(|request| self.keep_permission(request))
            .collect();
        self.inner
            .borrow_mut()
            .permissions
            .retain(|resident| ids.contains(&resident.view.request_id));
    }

    pub(crate) fn on_permission_resolved(self: &Rc<Self>, request_id: &str) {
        let removed = {
            let mut inner = self.inner.borrow_mut();
            let before = inner.permissions.len();
            inner
                .permissions
                .retain(|resident| resident.view.request_id != request_id);
            inner.permissions.len() != before
        };
        if removed {
            self.schedule_screen_flush();
        }
    }

    fn view_of(&self, request_id: &str) -> Result<PermissionView, CoreError> {
        self.inner
            .borrow()
            .permissions
            .iter()
            .find(|resident| resident.view.request_id == request_id)
            .map(|resident| resident.view.clone())
            .ok_or_else(|| CoreError::invalid_input(format!("Unknown permission `{request_id}`.")))
    }

    fn writable(&self) -> Result<(), CoreError> {
        if !self.may("agent.permission.resolve.request") {
            return Err(CoreError::read_only("This agent session is read-only."));
        }
        Ok(())
    }

    pub(crate) async fn answer_permission(
        self: &Rc<Self>,
        request_id: String,
        action_id: String,
        message: Option<String>,
    ) -> Result<(), CoreError> {
        self.writable()?;
        let view = self.view_of(&request_id)?;
        let action = view
            .actions
            .iter()
            .find(|action| action.id == action_id)
            .ok_or_else(|| CoreError::invalid_input(format!("Unknown action `{action_id}`.")))?;
        let response = match action.behavior {
            PermissionBehavior::Allow => {
                json!({ "behavior": "allow", "selectedActionId": action.id })
            }
            PermissionBehavior::Deny => json!({
                "behavior": "deny",
                "selectedActionId": action.id,
                "message": message.unwrap_or_else(|| "Denied by user".to_owned()),
            }),
        };
        self.resolve(&view, response, ANSWER_TIMEOUT).await
    }

    /// The `agent.permission.resolve.request` of a card. A child agent's request goes to the
    /// agent that owns it, naming the one that asked.
    fn resolve_params(&self, view: &PermissionView, response: Value) -> Value {
        let owner = text(&view.wire, "ownerAgentId");
        let requesting = view.requesting_agent_id.as_deref().or_else(|| {
            owner
                .filter(|owner| *owner != self.agent_id)
                .map(|_| &*self.agent_id)
        });
        let mut params = json!({
            "agentId": owner.unwrap_or(&self.agent_id),
            "requestId": view.request_id,
            "response": response,
        });
        if let Some(requesting) = requesting {
            params["requestingAgentId"] = json!(requesting);
        }
        params
    }

    async fn resolve(
        self: &Rc<Self>,
        view: &PermissionView,
        response: Value,
        timeout: Duration,
    ) -> Result<(), CoreError> {
        let id = view.request_id.clone();
        let attempt = {
            let mut inner = self.inner.borrow_mut();
            let resident = inner
                .permissions
                .iter_mut()
                .find(|resident| resident.view.request_id == id)
                .ok_or_else(|| CoreError::invalid_input(format!("Unknown permission `{id}`.")))?;
            if !matches!(
                resident.view.phase,
                AnswerPhase::Open | AnswerPhase::Rejected
            ) {
                return Err(CoreError::invalid_input(
                    "The answer is already on its way or its outcome is unknown.",
                ));
            }
            resident.attempt += 1;
            resident.attempt
        };
        let params = self.resolve_params(view, response);
        self.set_phase(&id, AnswerPhase::Submitting, None);
        if timeout > SLOW_AFTER {
            self.watch_slow(id.clone(), attempt);
        }
        let answer = self
            .host
            .request("agent.permission.resolve.request", params, Some(timeout))
            .await;
        match answer {
            Ok(_) => {
                self.on_permission_resolved(&id);
                Ok(())
            }
            Err(error) => {
                let phase = if outcome_unknown(&error) {
                    AnswerPhase::Uncertain
                } else {
                    AnswerPhase::Rejected
                };
                self.set_phase(&id, phase, Some(error.clone()));
                Err(error)
            }
        }
    }

    fn watch_slow(self: &Rc<Self>, request_id: String, attempt: u64) {
        let runtime = Rc::downgrade(self);
        time::spawn_local(async move {
            time::sleep(SLOW_AFTER).await;
            let Some(agent) = runtime.upgrade() else {
                return;
            };
            let waiting = agent.inner.borrow().permissions.iter().any(|resident| {
                resident.view.request_id == request_id
                    && resident.attempt == attempt
                    && resident.view.phase == AnswerPhase::Submitting
            });
            if waiting {
                agent.set_phase(&request_id, AnswerPhase::Slow, None);
            }
        });
    }

    fn set_phase(self: &Rc<Self>, request_id: &str, phase: AnswerPhase, error: Option<CoreError>) {
        let flow = {
            let mut inner = self.inner.borrow_mut();
            let Some(resident) = inner
                .permissions
                .iter_mut()
                .find(|resident| resident.view.request_id == request_id)
            else {
                return;
            };
            resident.view.phase = phase;
            resident.view.error.clone_from(&error);
            resident.flow.as_ref().map(|(_, flow)| flow.clone())
        };
        if let Some(flow) = flow {
            flow.sync_phase(phase, error);
        }
        self.schedule_screen_flush();
    }

    /// Answers under way have no known outcome once the connection is gone.
    pub(super) fn abandon_answers(self: &Rc<Self>) {
        let waiting: Vec<String> = self
            .inner
            .borrow()
            .permissions
            .iter()
            .filter(|resident| {
                matches!(
                    resident.view.phase,
                    AnswerPhase::Submitting | AnswerPhase::Slow
                )
            })
            .map(|resident| resident.view.request_id.clone())
            .collect();
        let error = CoreError::connection_lost("The connection was lost before the confirmation.");
        for id in waiting {
            self.set_phase(&id, AnswerPhase::Uncertain, Some(error.clone()));
        }
    }

    pub(crate) async fn check_permission(
        self: &Rc<Self>,
        request_id: String,
    ) -> Result<(), CoreError> {
        self.writable()?;
        let owner = self.view_of(&request_id)?;
        let answer = self
            .host
            .request(
                "agent.get.request",
                json!({ "agentId": text(&owner.wire, "ownerAgentId").unwrap_or(&self.agent_id) }),
                None,
            )
            .await?;
        let pending = answer
            .get("agent")
            .and_then(|agent| agent.get("pendingPermissions"))
            .and_then(Value::as_array);
        let Some(pending) = pending else {
            let error = text(&answer, "error").unwrap_or("The host does not know this agent.");
            return Err(CoreError::new("agent_not_found", error, false));
        };
        if pending
            .iter()
            .any(|request| text(request, "id") == Some(request_id.as_str()))
        {
            self.set_phase(&request_id, AnswerPhase::Open, None);
        } else {
            self.on_permission_resolved(&request_id);
        }
        Ok(())
    }

    pub(crate) fn question(self: &Rc<Self>, request_id: &str) -> Option<Instance<QuestionFlow>> {
        if !self.may("agent.permission.resolve.request") {
            return None;
        }
        let mut inner = self.inner.borrow_mut();
        let resident = inner
            .permissions
            .iter_mut()
            .find(|resident| resident.view.request_id == request_id)?;
        if let Some((object, _)) = &resident.flow
            && !object.is_disposed()
        {
            return Some(object.clone());
        }
        let questions = questions_of(&resident.view)?;

        let submit = Rc::downgrade(self);
        let dismiss = Rc::downgrade(self);
        let (submit_id, dismiss_id) = (request_id.to_owned(), request_id.to_owned());
        let flow = QuestionFlowRuntime::new(
            request_id.to_owned(),
            questions,
            resident.view.phase,
            resident.view.error.clone(),
            Rc::new(move |answers| {
                let agent = submit.upgrade();
                let id = submit_id.clone();
                Box::pin(async move {
                    agent
                        .ok_or_else(CoreError::not_started)?
                        .answer_question(id, answers)
                        .await
                })
            }),
            Rc::new(move || {
                let agent = dismiss.upgrade();
                let id = dismiss_id.clone();
                Box::pin(async move {
                    agent
                        .ok_or_else(CoreError::not_started)?
                        .dismiss_question(id)
                        .await
                })
            }),
        );
        let object = Instance::new(QuestionFlow::from_runtime(flow.clone()));
        resident.flow = Some((object.clone(), flow));
        Some(object)
    }

    fn questions(&self, request_id: &str) -> Result<(PermissionView, Vec<Question>), CoreError> {
        let view = self.view_of(request_id)?;
        let questions = questions_of(&view)
            .ok_or_else(|| CoreError::invalid_input("The request has no readable questions."))?;
        Ok((view, questions))
    }

    pub(crate) async fn answer_question(
        self: &Rc<Self>,
        request_id: String,
        answers: Vec<QuestionAnswer>,
    ) -> Result<(), CoreError> {
        self.writable()?;
        let (view, questions) = self.questions(&request_id)?;
        let answers = answers_map(&questions, &answers)?;
        let response = allow_with_answers(&view, answers);
        self.resolve(&view, response, QUESTION_TIMEOUT).await
    }

    pub(crate) async fn dismiss_question(
        self: &Rc<Self>,
        request_id: String,
    ) -> Result<(), CoreError> {
        self.writable()?;
        let (view, questions) = self.questions(&request_id)?;
        let response = match dismissed_with_answers(&questions) {
            Some(answers) => allow_with_answers(&view, answers),
            None => json!({ "behavior": "deny", "message": "Dismissed by user" }),
        };
        self.resolve(&view, response, QUESTION_TIMEOUT).await
    }
}

/// `allow` whose input is the request's own with the answers added.
fn allow_with_answers(view: &PermissionView, answers: Value) -> Value {
    let mut input = view.wire.get("input").cloned().unwrap_or_else(|| json!({}));
    input["answers"] = answers;
    json!({ "behavior": "allow", "updatedInput": input })
}
