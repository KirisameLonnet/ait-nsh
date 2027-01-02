//! Sending messages, and the queue of those that wait for their turn.

use std::rc::Rc;

use ait_wire::id::new_id;
use serde_json::{Value, json};

use super::wire::{Optimistic, inline_image_data_uris, number, text};
use super::{
    AgentRuntime, QueueAction, QueueOwner, QueuedMessage, WithdrawnMessage, outcome_unknown,
};
use crate::composer::{AttachmentRecord, Outgoing, Placement, SendReceipt, views};
use crate::time::{self, now_ms};
use crate::{AgentStatus, AttachmentKind, CoreError, DeliveryState, SendBehavior};

/// A message this device keeps for a host without a queue.
pub(super) struct Waiting {
    pub(super) item: QueuedMessage,
    outgoing: Outgoing,
}

/// The `nextTurn` of an `inputQueue`, keeping what only this device knows about an item.
pub(super) fn parse_queue(queue: &Value, old: &[QueuedMessage]) -> Vec<QueuedMessage> {
    let Some(items) = queue.get("nextTurn").and_then(Value::as_array) else {
        return Vec::new();
    };
    let count = |item: &Value, key: &str| {
        number(item, key)
            .and_then(|count| u32::try_from(count).ok())
            .unwrap_or(0)
    };
    items
        .iter()
        .filter_map(|item| {
            let message_id = text(item, "messageId")?.to_owned();
            let kept = old.iter().find(|kept| kept.message_id == message_id);
            Some(QueuedMessage {
                text: text(item, "text")?.to_owned(),
                image_count: count(item, "imageCount"),
                attachment_count: count(item, "attachmentCount"),
                editing: kept.and_then(|kept| kept.editing.clone()),
                pending: kept.and_then(|kept| kept.pending),
                retry: item.get("startRetry").and_then(|retry| {
                    Some(format!(
                        "{}/{}",
                        number(retry, "attempt")?,
                        number(retry, "maxAttempts")?
                    ))
                }),
                message_id,
            })
        })
        .collect()
}

const fn behavior_name(behavior: SendBehavior) -> &'static str {
    match behavior {
        SendBehavior::Interrupt => "interrupt",
        SendBehavior::Steer => "steer",
        SendBehavior::Queue => "queue",
    }
}

impl AgentRuntime {
    fn running(&self) -> bool {
        self.inner
            .borrow()
            .agent
            .as_ref()
            .is_some_and(|agent| agent.status == AgentStatus::Running)
    }

    /// Takes the host's queue.
    pub(super) fn set_queue(&self, queue: &Value) {
        let mut inner = self.inner.borrow_mut();
        inner.queue_items = parse_queue(queue, &inner.queue_items);
    }

    fn set_delivery(self: &Rc<Self>, message_id: &str, delivery: DeliveryState) {
        for sent in &mut self.inner.borrow_mut().timeline.outbox {
            if sent.message_id == message_id {
                sent.delivery = delivery;
            }
        }
        self.schedule_timeline_flush();
    }

    fn drop_optimistic(self: &Rc<Self>, message_id: &str) {
        self.inner
            .borrow_mut()
            .timeline
            .outbox
            .retain(|sent| sent.message_id != message_id);
        self.schedule_timeline_flush();
    }

    /// Sends a message, or keeps it here when the host has no queue for it.
    pub(crate) async fn send_message(
        self: &Rc<Self>,
        outgoing: Outgoing,
        behavior: SendBehavior,
    ) -> Result<SendReceipt, CoreError> {
        let owner = self.queue_owner();
        if owner == QueueOwner::Local && behavior == SendBehavior::Queue && self.running() {
            return Ok(self.keep_waiting(outgoing));
        }
        // A host without a queue knows no other way to take a message mid-turn.
        let behavior = match behavior {
            SendBehavior::Queue if owner == QueueOwner::Local => SendBehavior::Interrupt,
            behavior => behavior,
        };
        self.deliver(new_id(), &outgoing, behavior).await
    }

    fn keep_waiting(self: &Rc<Self>, outgoing: Outgoing) -> SendReceipt {
        let message_id = new_id();
        let images = outgoing.count(AttachmentKind::Image);
        let count = u32::try_from(outgoing.records.len()).unwrap_or(u32::MAX);
        {
            let mut inner = self.inner.borrow_mut();
            inner
                .attachment_cache
                .insert(message_id.clone(), outgoing.records.clone());
            inner.local_queue.push(Waiting {
                item: QueuedMessage {
                    message_id: message_id.clone(),
                    text: outgoing.text.clone(),
                    image_count: images,
                    attachment_count: count.saturating_sub(images),
                    editing: None,
                    pending: None,
                    retry: None,
                },
                outgoing,
            });
        }
        self.schedule_screen_flush();
        SendReceipt {
            message_id,
            placement: Placement::Queued,
        }
    }

    async fn deliver(
        self: &Rc<Self>,
        message_id: String,
        outgoing: &Outgoing,
        behavior: SendBehavior,
    ) -> Result<SendReceipt, CoreError> {
        {
            let mut inner = self.inner.borrow_mut();
            inner
                .attachment_cache
                .insert(message_id.clone(), outgoing.records.clone());
            let image_sources = inline_image_data_uris(&outgoing.images);
            let image_count = u32::try_from(image_sources.len())
                .unwrap_or(u32::MAX)
                .max(outgoing.count(AttachmentKind::Image));
            inner.timeline.outbox.push(Optimistic {
                message_id: message_id.clone(),
                text: outgoing.text.clone(),
                image_count,
                image_sources,
                at_ms: now_ms(),
                delivery: DeliveryState::Sending,
            });
        }
        self.schedule_timeline_flush();

        let mut params = json!({
            "agentId": self.agent_id,
            "messageId": message_id,
            "text": outgoing.text,
            "activeTurnBehavior": behavior_name(behavior),
        });
        if !outgoing.images.is_empty() {
            params["images"] = Value::Array(outgoing.images.clone());
        }
        if !outgoing.attachments.is_empty() {
            params["attachments"] = Value::Array(outgoing.attachments.clone());
        }

        let answer = self
            .host
            .request("agent.message.send.request", params, None)
            .await;
        let answer = match answer {
            Ok(answer) => answer,
            Err(error) => {
                // Only a message that surely did not arrive is taken back.
                if outcome_unknown(&error) {
                    self.set_delivery(&message_id, DeliveryState::Uncertain);
                } else {
                    self.drop_optimistic(&message_id);
                }
                return Err(error);
            }
        };
        if answer.get("accepted").and_then(Value::as_bool) != Some(true) {
            self.drop_optimistic(&message_id);
            let reason = text(&answer, "error").unwrap_or("The host declined the message.");
            return Err(CoreError::new("message_rejected", reason, false));
        }
        let placement = match text(&answer, "placement") {
            Some("steering") => Placement::Steering,
            Some("queued") => Placement::Queued,
            _ => Placement::Started,
        };
        if placement == Placement::Queued {
            // The queue shows it until its turn starts.
            self.drop_optimistic(&message_id);
        } else {
            self.set_delivery(&message_id, DeliveryState::Delivered);
        }
        Ok(SendReceipt {
            message_id: text(&answer, "messageId").map_or(message_id, str::to_owned),
            placement,
        })
    }

    /// Sends a message kept here; it returns to the head when that fails surely.
    async fn send_waiting(self: &Rc<Self>, waiting: Waiting) -> Result<(), CoreError> {
        let sent = self
            .deliver(
                waiting.item.message_id.clone(),
                &waiting.outgoing,
                SendBehavior::Interrupt,
            )
            .await;
        match sent {
            Ok(_) => Ok(()),
            Err(error) => {
                {
                    let mut inner = self.inner.borrow_mut();
                    // An unknown outcome is never sent again; its row says so.
                    if !outcome_unknown(&error) {
                        inner.local_queue.insert(0, waiting);
                    }
                    inner.queue_error = Some(error.clone());
                }
                self.schedule_screen_flush();
                Err(error)
            }
        }
    }

    pub(super) fn drain_local_queue(self: &Rc<Self>) {
        let next = {
            let mut inner = self.inner.borrow_mut();
            (!inner.local_queue.is_empty()).then(|| inner.local_queue.remove(0))
        };
        let Some(next) = next else {
            return;
        };
        self.schedule_screen_flush();
        let runtime = Rc::clone(self);
        time::spawn_local(async move {
            // The failure is shown on the queue.
            let _ = runtime.send_waiting(next).await;
        });
    }

    fn edit_item(&self, message_id: &str, edit: impl Fn(&mut QueuedMessage)) -> bool {
        let mut inner = self.inner.borrow_mut();
        let inner = &mut *inner;
        let mut found = false;
        for item in inner.queue_items.iter_mut().chain(
            inner
                .local_queue
                .iter_mut()
                .map(|waiting| &mut waiting.item),
        ) {
            if item.message_id == message_id {
                edit(item);
                found = true;
            }
        }
        found
    }

    pub(crate) fn begin_queue_edit(self: &Rc<Self>, message_id: &str) {
        if self.edit_item(message_id, |item| item.editing = Some(item.text.clone())) {
            self.schedule_screen_flush();
        }
    }

    pub(crate) fn set_queue_edit(self: &Rc<Self>, message_id: &str, draft: &str) {
        if self.edit_item(message_id, |item| item.editing = Some(draft.to_owned())) {
            self.schedule_screen_flush();
        }
    }

    /// Asks the host to change its queue and takes the queue it answers with. `Ok(false)`: the
    /// item was gone, which means it was already sent.
    pub(super) async fn update_queue(
        self: &Rc<Self>,
        message_id: &str,
        action: QueueAction,
        draft: Option<&str>,
    ) -> Result<bool, CoreError> {
        let mut params = json!({
            "agentId": self.agent_id,
            "messageId": message_id,
            "action": match action {
                QueueAction::Edit => "edit",
                QueueAction::Remove => "remove",
                QueueAction::Steer => "steer",
            },
        });
        if let Some(draft) = draft {
            params["text"] = json!(draft);
        }
        self.edit_item(message_id, |item| item.pending = Some(action));
        self.schedule_screen_flush();
        let answer = self
            .host
            .request("agent.queue.update.request", params, None)
            .await;
        self.edit_item(message_id, |item| item.pending = None);
        let mut not_found = None;
        let outcome = answer.and_then(|answer| {
            let code = text(&answer, "code");
            let accepted = answer.get("accepted").and_then(Value::as_bool) == Some(true);
            if let Some(queue) = answer.get("queue")
                && (accepted || code == Some("queue-item-not-found"))
            {
                self.set_queue(queue);
            }
            if accepted {
                Ok(true)
            } else if code == Some("queue-item-not-found") {
                not_found = Some(CoreError::new(
                    "queue-item-not-found",
                    text(&answer, "error").unwrap_or("The message was already sent."),
                    false,
                ));
                Ok(false)
            } else {
                Err(CoreError::new(
                    code.unwrap_or("queue_update_rejected"),
                    text(&answer, "error").unwrap_or("The host did not change the queue."),
                    false,
                ))
            }
        });
        self.inner.borrow_mut().queue_error = outcome.as_ref().err().cloned().or(not_found);
        self.schedule_screen_flush();
        outcome
    }

    fn host_item(&self, message_id: &str) -> Result<QueuedMessage, CoreError> {
        self.inner
            .borrow()
            .queue_items
            .iter()
            .find(|item| item.message_id == message_id)
            .cloned()
            .ok_or_else(|| unknown_message(message_id))
    }

    fn take_waiting(&self, message_id: &str) -> Result<Waiting, CoreError> {
        let mut inner = self.inner.borrow_mut();
        let position = inner
            .local_queue
            .iter()
            .position(|waiting| waiting.item.message_id == message_id)
            .ok_or_else(|| unknown_message(message_id))?;
        Ok(inner.local_queue.remove(position))
    }

    fn writable_queue(&self) -> Result<QueueOwner, CoreError> {
        let owner = self.queue_owner();
        // A queue of this client ends in a send; the Host's has its own method.
        let method = match owner {
            QueueOwner::Host => "agent.queue.update.request",
            QueueOwner::Local => "agent.message.send.request",
        };
        if !self.may(method) {
            return Err(CoreError::read_only("This agent session is read-only."));
        }
        Ok(owner)
    }

    pub(crate) async fn end_queue_edit(
        self: &Rc<Self>,
        message_id: String,
        save: bool,
    ) -> Result<(), CoreError> {
        let owner = self.writable_queue()?;
        if save && owner == QueueOwner::Host {
            let item = self.host_item(&message_id)?;
            let draft = item.editing.unwrap_or(item.text);
            self.update_queue(&message_id, QueueAction::Edit, Some(&draft))
                .await?;
        }
        self.edit_item(&message_id, |item| {
            if let Some(draft) = item.editing.take()
                && save
                && owner == QueueOwner::Local
            {
                item.text = draft;
            }
        });
        if let Some(waiting) = self
            .inner
            .borrow_mut()
            .local_queue
            .iter_mut()
            .find(|waiting| waiting.item.message_id == message_id)
        {
            waiting.outgoing.text.clone_from(&waiting.item.text);
        }
        self.schedule_screen_flush();
        Ok(())
    }

    pub(crate) async fn withdraw_queued(
        self: &Rc<Self>,
        message_id: String,
    ) -> Result<WithdrawnMessage, CoreError> {
        if self.writable_queue()? == QueueOwner::Local {
            let waiting = self.take_waiting(&message_id)?;
            self.schedule_screen_flush();
            let views = waiting.outgoing.views();
            self.to_composer(waiting.item.text.clone(), waiting.outgoing.records);
            return Ok(WithdrawnMessage {
                text: waiting.item.text,
                attachments: views,
            });
        }
        let item = self.host_item(&message_id)?;
        if !self
            .update_queue(&message_id, QueueAction::Remove, None)
            .await?
        {
            // Already sent: nothing comes back, or it would be sent twice. The screen's queue
            // and error say what happened, as in the app.
            return Ok(WithdrawnMessage {
                text: String::new(),
                attachments: Vec::new(),
            });
        }
        let records = self
            .inner
            .borrow_mut()
            .attachment_cache
            .remove(&message_id)
            .unwrap_or_default();
        let attachments = views(&records);
        self.to_composer(item.text.clone(), records);
        Ok(WithdrawnMessage {
            text: item.text,
            attachments,
        })
    }

    /// A withdrawn message returns to the composer, with what it carried.
    fn to_composer(&self, message: String, records: Vec<AttachmentRecord>) {
        let composer = self.inner.borrow().composer.clone();
        if let Some(composer) = composer
            && !composer.is_disposed()
        {
            composer.with(|composer| composer.give_back(message, records));
        }
    }

    /// Steers one queued message, or all of them in order, stopping at the first failure.
    pub(crate) async fn steer_queued(
        self: &Rc<Self>,
        message_id: Option<String>,
    ) -> Result<(), CoreError> {
        let owner = self.writable_queue()?;
        let ids = message_id.map_or_else(
            || {
                self.screen()
                    .queue
                    .items
                    .into_iter()
                    .map(|item| item.message_id)
                    .collect()
            },
            |id| vec![id],
        );
        for id in ids {
            if owner == QueueOwner::Local {
                let waiting = self.take_waiting(&id)?;
                self.schedule_screen_flush();
                self.send_waiting(waiting).await?;
            } else {
                self.update_queue(&id, QueueAction::Steer, None).await?;
            }
        }
        Ok(())
    }
}

fn unknown_message(message_id: &str) -> CoreError {
    CoreError::invalid_input(format!("Unknown queued message `{message_id}`."))
}
