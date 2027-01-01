use std::cell::RefCell;
use std::rc::Rc;

use nsh_core::prelude::*;
use serde_json::{Map, Value, json};

use crate::bridge::LocalFuture;
use crate::{AnswerPhase, CoreError};

/// A choice of a question.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QuestionOption {
    /// The choice.
    pub label: String,
    /// What it means.
    #[prop(nullable)]
    pub description: Option<String>,
    /// The user chose it.
    pub selected: bool,
}

/// A question of a questionnaire.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each is an independent field of the contract"
)]
pub struct QuestionView {
    /// Unique in the questionnaire (`q0`, `q1`, ...).
    pub name: String,
    /// A word or two for the step.
    pub header: String,
    /// The question itself.
    pub question: String,
    /// The choices; empty when only text answers it.
    pub options: Vec<QuestionOption>,
    /// Several choices may be selected.
    pub multi_select: bool,
    /// The user may answer in their own words.
    pub allow_other: bool,
    /// It may stay unanswered.
    pub allow_empty: bool,
    /// The user's own words may have several lines.
    pub multiline: bool,
    /// The hint of the text field.
    #[prop(nullable)]
    pub placeholder: Option<String>,
    /// The user's own words so far.
    pub other_text: String,
    /// It has an answer.
    pub answered: bool,
}

/// The answer to one question, for `answerQuestion`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QuestionAnswer {
    /// `QuestionView.name`.
    pub name: String,
    /// Indexes of the chosen options.
    pub options: Vec<u32>,
    /// The answer in the user's own words.
    pub other: Option<String>,
}

/// The questionnaire now.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QuestionFlowView {
    /// The permission it answers.
    pub request_id: String,
    /// The question that shows.
    pub index: u32,
    /// All questions, in order.
    pub questions: Vec<QuestionView>,
    /// There is a question before this one.
    pub can_go_back: bool,
    /// On the last question `next` submits.
    pub can_go_next: bool,
    /// There is no question after this one.
    pub is_last: bool,
    /// The text of the button that declines.
    pub dismiss_label: String,
    /// How far the answer is.
    pub phase: AnswerPhase,
    /// Why the host refused the answer.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

pub(crate) type QuestionSubmitFn =
    Rc<dyn Fn(Vec<QuestionAnswer>) -> LocalFuture<'static, Result<(), CoreError>>>;
pub(crate) type QuestionDismissFn = Rc<dyn Fn() -> LocalFuture<'static, Result<(), CoreError>>>;

/// A question of a request: what shows, and how its answer is encoded.
#[derive(Debug, Clone)]
pub(crate) struct Question {
    pub(crate) view: QuestionView,
    /// The key of its answer: `answerKey`, else the header.
    key: String,
    /// The answer is a list of labels.
    array: bool,
    dismiss_label: Option<String>,
}

impl Question {
    /// A free-form answer can be typed.
    fn takes_text(&self) -> bool {
        self.view.options.is_empty() || self.view.allow_other
    }

    fn ready(&self) -> bool {
        self.view.answered || self.view.allow_empty && self.takes_text()
    }

    fn recompute(&mut self) {
        let view = &mut self.view;
        view.answered =
            view.options.iter().any(|option| option.selected) || !view.other_text.trim().is_empty();
    }
}

struct QuestionFlowInner {
    request_id: String,
    index: usize,
    questions: Vec<Question>,
    phase: AnswerPhase,
    error: Option<CoreError>,
    next_listener_id: u64,
    listeners: Vec<(u64, Callback<QuestionFlowView>)>,
}

impl QuestionFlowInner {
    fn view(&self) -> QuestionFlowView {
        let len = self.questions.len();
        let index = self.index.min(len.saturating_sub(1));
        let is_last = index + 1 >= len;
        let editable = matches!(self.phase, AnswerPhase::Open | AnswerPhase::Rejected);
        let ready = if is_last {
            self.questions.iter().all(Question::ready)
        } else {
            self.questions.get(index).is_some_and(Question::ready)
        };
        QuestionFlowView {
            request_id: self.request_id.clone(),
            index: u32::try_from(index).unwrap_or(u32::MAX),
            questions: self
                .questions
                .iter()
                .map(|question| question.view.clone())
                .collect(),
            can_go_back: index > 0,
            can_go_next: editable && ready,
            is_last,
            dismiss_label: self
                .questions
                .iter()
                .find_map(|question| question.dismiss_label.clone())
                .unwrap_or_else(|| "Dismiss".to_owned()),
            phase: self.phase,
            error: self.error.clone(),
        }
    }

    fn collect_answers(&self) -> Vec<QuestionAnswer> {
        self.questions
            .iter()
            .map(|question| {
                let view = &question.view;
                let other = view.other_text.trim();
                QuestionAnswer {
                    name: view.name.clone(),
                    options: view
                        .options
                        .iter()
                        .zip(0..)
                        .filter(|(option, _)| option.selected)
                        .map(|(_, index)| index)
                        .collect(),
                    other: (!other.is_empty()).then(|| other.to_owned()),
                }
            })
            .collect()
    }
}

/// Shared runtime backing a [`QuestionFlow`] instance.
#[derive(Clone)]
pub(crate) struct QuestionFlowRuntime {
    inner: Rc<RefCell<QuestionFlowInner>>,
    submit_fn: QuestionSubmitFn,
    dismiss_fn: QuestionDismissFn,
}

impl QuestionFlowRuntime {
    /// Constructs a new flow runtime from parsed questions and submit/dismiss callbacks.
    pub(crate) fn new(
        request_id: String,
        questions: Vec<Question>,
        phase: AnswerPhase,
        error: Option<CoreError>,
        submit_fn: QuestionSubmitFn,
        dismiss_fn: QuestionDismissFn,
    ) -> Self {
        Self {
            inner: Rc::new(RefCell::new(QuestionFlowInner {
                request_id,
                index: 0,
                questions,
                phase,
                error,
                next_listener_id: 1,
                listeners: Vec::new(),
            })),
            submit_fn,
            dismiss_fn,
        }
    }

    pub(crate) fn sync_phase(&self, phase: AnswerPhase, error: Option<CoreError>) {
        self.change(|inner| {
            let changed = inner.phase != phase || inner.error != error;
            inner.phase = phase;
            inner.error = error;
            changed
        });
    }

    /// Applies a change and tells the listeners, outside the borrow.
    fn change(&self, change: impl FnOnce(&mut QuestionFlowInner) -> bool) {
        let told = {
            let mut inner = self.inner.borrow_mut();
            (change(&mut inner) && !inner.listeners.is_empty())
                .then(|| (inner.view(), inner.listeners.clone()))
        };
        if let Some((view, listeners)) = told {
            for (_, listener) in listeners {
                listener.post(view.clone());
            }
        }
    }

    /// Like `change`, while the answers may still be edited.
    fn edit(&self, name: &str, edit: impl FnOnce(&mut Question) -> bool) {
        self.change(|inner| {
            if !matches!(inner.phase, AnswerPhase::Open | AnswerPhase::Rejected) {
                return false;
            }
            let Some(at) = inner
                .questions
                .iter()
                .position(|question| question.view.name == name)
            else {
                return false;
            };
            let advance = edit(&mut inner.questions[at]);
            inner.questions[at].recompute();
            if advance && at == inner.index && at + 1 < inner.questions.len() {
                inner.index += 1;
            }
            true
        });
    }

    #[must_use]
    pub(crate) fn view(&self) -> QuestionFlowView {
        self.inner.borrow().view()
    }

    pub(crate) fn on_change(&self, listener: Callback<QuestionFlowView>) -> Stop {
        let id = {
            let mut inner = self.inner.borrow_mut();
            inner.next_listener_id += 1;
            let id = inner.next_listener_id;
            inner.listeners.push((id, listener));
            id
        };
        let inner = Rc::downgrade(&self.inner);
        Stop::new(move || {
            if let Some(inner) = inner.upgrade() {
                inner
                    .borrow_mut()
                    .listeners
                    .retain(|(other, _)| *other != id);
            }
        })
    }

    /// Selects or clears an option. One choice goes on to the next question.
    pub(crate) fn toggle(&self, name: &str, option: u32) {
        self.edit(name, |question| {
            let at = option as usize;
            let (multi, array) = (question.view.multi_select, question.array);
            let view = &mut question.view;
            let Some(was) = view.options.get(at).map(|option| option.selected) else {
                return false;
            };
            if multi {
                view.options[at].selected = !was;
            } else {
                for (index, option) in view.options.iter_mut().enumerate() {
                    option.selected = index == at && !(was && view.allow_empty);
                }
            }
            // Only a list answer holds both options and free text.
            if !(multi && array) && view.options[at].selected {
                view.other_text.clear();
            }
            !multi && view.options[at].selected
        });
    }

    pub(crate) fn set_other(&self, name: &str, text: String) {
        self.edit(name, |question| {
            if !question.takes_text() {
                return false;
            }
            if !(text.trim().is_empty() || question.view.multi_select && question.array) {
                for option in &mut question.view.options {
                    option.selected = false;
                }
            }
            question.view.other_text = text;
            false
        });
    }

    pub(crate) fn go_to(&self, index: u32) {
        self.change(|inner| {
            let target = index as usize;
            let reachable = target < inner.questions.len()
                && target != inner.index
                && (target < inner.index || inner.questions[..target].iter().all(Question::ready));
            if reachable {
                inner.index = target;
            }
            reachable
        });
    }

    /// Advances to the next step or submits all answers when on the last step.
    pub(crate) async fn next(&self) -> Result<(), CoreError> {
        let answers = {
            let inner = self.inner.borrow();
            if !matches!(inner.phase, AnswerPhase::Open | AnswerPhase::Rejected) {
                return Err(CoreError::invalid_input(
                    "Question permission is already being submitted.",
                ));
            }
            if inner.index + 1 < inner.questions.len() {
                if !inner.questions[inner.index].ready() {
                    return Err(CoreError::invalid_input(
                        "Current question requires an answer before continuing.",
                    ));
                }
                None
            } else {
                let answers = inner.collect_answers();
                answers_map(&inner.questions, &answers)?;
                Some(answers)
            }
        };
        if let Some(answers) = answers {
            return (self.submit_fn)(answers).await;
        }
        self.change(|inner| {
            inner.index += 1;
            true
        });
        Ok(())
    }

    pub(crate) async fn dismiss(&self) -> Result<(), CoreError> {
        (self.dismiss_fn)().await
    }
}

/// The steps of a `question` permission.
#[class]
pub struct QuestionFlow {
    runtime: QuestionFlowRuntime,
}

impl QuestionFlow {
    /// Creates a [`QuestionFlow`] backed by `runtime`.
    pub(crate) fn from_runtime(runtime: QuestionFlowRuntime) -> Self {
        Self { runtime }
    }
}

#[class]
impl QuestionFlow {
    /// The questionnaire now.
    pub fn view(&self) -> QuestionFlowView {
        self.runtime.view()
    }

    /// Hears its changes.
    pub fn on_change(&mut self, #[args(view)] listener: Callback<QuestionFlowView>) -> Stop {
        self.runtime.on_change(listener)
    }

    /// Selects or clears an option; one of a single choice goes on by itself.
    pub fn toggle(&mut self, name: String, option: u32) {
        self.runtime.toggle(&name, option);
    }

    /// The answer in the user's own words.
    pub fn set_other(&mut self, name: String, text: String) {
        self.runtime.set_other(&name, text);
    }

    /// Goes to a question, if the ones before are answered.
    pub fn go_to(&mut self, index: u32) {
        self.runtime.go_to(index);
    }

    /// Goes on, or sends the answers on the last question.
    pub async fn next(this: Instance<QuestionFlow>) -> Result<(), JsError> {
        let runtime = this.with(|flow| flow.runtime.clone());
        runtime.next().await.map_err(CoreError::into_js_error)
    }

    /// Declines to answer.
    pub async fn dismiss(this: Instance<QuestionFlow>) -> Result<(), JsError> {
        let runtime = this.with(|flow| flow.runtime.clone());
        runtime.dismiss().await.map_err(CoreError::into_js_error)
    }
}

fn parse_question(index: usize, value: &Value, taken: &[Question]) -> Option<Question> {
    let text = |key: &str| value.get(key).and_then(Value::as_str);
    let flag = |key: &str| value.get(key).and_then(Value::as_bool) == Some(true);
    let header = text("header")?.to_owned();
    let options = value
        .get("options")?
        .as_array()?
        .iter()
        .map(|option| {
            Some(QuestionOption {
                label: option.get("label")?.as_str()?.to_owned(),
                description: option
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                selected: false,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    let array = text("answerFormat") == Some("array");
    let key = text("answerKey")
        .filter(|_| array)
        .unwrap_or(&header)
        .to_owned();
    let name = if taken.iter().any(|other| other.view.name == key) {
        format!("{key}#{index}")
    } else {
        key.clone()
    };
    Some(Question {
        view: QuestionView {
            name,
            question: text("question")?.to_owned(),
            header,
            options,
            multi_select: flag("multiSelect"),
            allow_other: flag("allowOther") || flag("isOther"),
            allow_empty: flag("allowEmpty"),
            multiline: flag("multiline"),
            placeholder: text("placeholder").map(str::to_owned),
            other_text: String::new(),
            answered: false,
        },
        key,
        array,
        dismiss_label: text("dismissLabel").map(str::to_owned),
    })
}

/// Reads `input.questions`; one unreadable question makes the whole request a plain permission.
pub(crate) fn parse_questions(input: &Value) -> Option<Vec<Question>> {
    let raw = input.get("questions")?.as_array()?;
    let mut questions = Vec::with_capacity(raw.len());
    for (index, value) in raw.iter().enumerate() {
        let question = parse_question(index, value, &questions)?;
        questions.push(question);
    }
    (!questions.is_empty()).then_some(questions)
}

/// The `answers` of an `updatedInput`, keyed as the provider reads them.
pub(crate) fn answers_map(
    questions: &[Question],
    answers: &[QuestionAnswer],
) -> Result<Value, CoreError> {
    let mut map = Map::new();
    for question in questions {
        let view = &question.view;
        let invalid =
            |what: &str| CoreError::invalid_input(format!("Question `{}` {what}.", view.header));
        let answer = answers.iter().find(|answer| answer.name == view.name);
        let mut labels = Vec::new();
        for &index in answer.map_or(&[][..], |answer| &answer.options) {
            let option = view
                .options
                .get(index as usize)
                .ok_or_else(|| invalid("has no such option"))?;
            labels.push(option.label.clone());
        }
        if !view.multi_select && labels.len() > 1 {
            return Err(invalid("allows only a single selection"));
        }
        let other = answer
            .and_then(|answer| answer.other.as_deref())
            .map(str::trim)
            .filter(|other| !other.is_empty());
        if other.is_some() && !question.takes_text() {
            return Err(invalid("does not allow free-form answers"));
        }
        let empty_allowed = view.allow_empty && question.takes_text();
        if labels.is_empty() && other.is_none() && !empty_allowed {
            return Err(invalid("requires an answer"));
        }
        let value = if question.array {
            if let Some(other) = other
                && !labels.iter().any(|label| label == other)
            {
                labels.push(other.to_owned());
            }
            json!(labels)
        } else if let Some(other) = other {
            json!(other)
        } else if !labels.is_empty() {
            json!(labels.join(", "))
        } else if view.options.is_empty() {
            json!("")
        } else {
            continue;
        };
        map.insert(question.key.clone(), value);
    }
    Ok(Value::Object(map))
}

/// The answers a dismissal submits, when every question may stay empty and offers no option;
/// else the dismissal is a `deny`.
pub(crate) fn dismissed_with_answers(questions: &[Question]) -> Option<Value> {
    let skippable = questions
        .iter()
        .all(|question| question.view.allow_empty && question.view.options.is_empty());
    let empty: Vec<QuestionAnswer> = questions
        .iter()
        .map(|question| QuestionAnswer {
            name: question.view.name.clone(),
            options: Vec::new(),
            other: Some(question.view.other_text.clone()),
        })
        .collect();
    skippable
        .then(|| answers_map(questions, &empty).ok())
        .flatten()
}

#[cfg(test)]
mod tests;
