use std::cell::RefCell;
use std::rc::Rc;

use serde_json::{Value, json};

use super::*;
use crate::agent::tests::{rig, sent};
use crate::testkit::ScriptedAction;
use crate::testkit::harness::{local, until};

const RESOLVE: &str = "agent.permission.resolve.request";

fn input() -> Value {
    json!({ "questions": [
        { "header": "Pick", "question": "One?", "options": [{ "label": "A" }, { "label": "B" }],
          "allowOther": true },
        { "header": "Many", "question": "Some?", "multiSelect": true,
          "options": [{ "label": "X" }, { "label": "Y" }] },
        { "header": "List", "question": "Which?", "multiSelect": true, "isOther": true,
          "answerFormat": "array", "answerKey": "k", "options": [{ "label": "L" }] },
    ], "keep": 1 })
}

fn flow(input: &Value) -> (QuestionFlowRuntime, Rc<RefCell<Vec<QuestionAnswer>>>) {
    let submitted = Rc::new(RefCell::new(Vec::new()));
    let kept = submitted.clone();
    let runtime = QuestionFlowRuntime::new(
        "r".to_owned(),
        parse_questions(input).expect("questions"),
        AnswerPhase::Open,
        None,
        Rc::new(move |answers| {
            kept.borrow_mut().extend(answers);
            Box::pin(async { Ok(()) })
        }),
        Rc::new(|| Box::pin(async { Ok(()) })),
    );
    (runtime, submitted)
}

#[test]
fn one_unreadable_question_makes_it_a_plain_permission() {
    assert!(parse_questions(&json!({ "questions": [] })).is_none());
    assert!(parse_questions(&json!({ "questions": [{ "question": "?" }] })).is_none());
    let bad = json!({ "questions": [
        { "header": "h", "question": "q", "options": [{ "value": "v" }] }
    ]});
    assert!(parse_questions(&bad).is_none());
}

#[tokio::test(start_paused = true)]
async fn answers_are_keyed_and_joined_as_the_provider_reads_them() {
    let (flow, submitted) = flow(&input());
    flow.set_other("Pick", "typed".to_owned());
    flow.toggle("Pick", 1);
    assert_eq!(flow.view().index, 1, "one choice goes on");
    assert_eq!(flow.view().questions[0].other_text, "");
    flow.toggle("Many", 0);
    flow.toggle("Many", 1);
    flow.next().await.expect("next");
    flow.toggle("k", 0);
    flow.set_other("k", "M".to_owned());
    flow.next().await.expect("submitted");
    let questions = parse_questions(&input()).expect("questions");
    assert_eq!(
        answers_map(&questions, &submitted.borrow()).expect("valid"),
        json!({ "Pick": "B", "Many": "X, Y", "k": ["L", "M"] })
    );
}

#[tokio::test(start_paused = true)]
async fn an_answer_and_a_dismissal_reach_the_host() {
    local(async {
        let rig = rig(&[]).await;
        let ask = |id: &str, questions: Value| {
            rig.daemon.push_event(
                "agent.permission.request",
                json!({ "agentId": "a1", "request": {
                    "id": id, "provider": "claude", "name": "Ask", "kind": "question",
                    "input": questions
                }}),
            );
        };
        ask(
            "r1",
            json!({ "keep": 1, "questions": [
                { "header": "H", "question": "?", "options": [{ "label": "A" }] }
            ]}),
        );
        ask(
            "r2",
            json!({ "questions": [
                { "header": "Note", "question": "?", "options": [], "allowEmpty": true }
            ]}),
        );
        ask(
            "r3",
            json!({ "questions": [
                { "header": "H", "question": "?", "options": [{ "label": "A" }] }
            ]}),
        );
        until("the cards show", || {
            rig.agent.screen().permissions.len() == 3
        })
        .await;
        let answer = QuestionAnswer {
            name: "H".to_owned(),
            options: vec![0],
            other: None,
        };
        rig.agent
            .answer_question("r1".to_owned(), vec![answer])
            .await
            .expect("answered");
        rig.agent
            .dismiss_question("r2".to_owned())
            .await
            .expect("skipped");
        rig.agent
            .dismiss_question("r3".to_owned())
            .await
            .expect("declined");
        let responses: Vec<Value> = sent(&rig.daemon, RESOLVE)
            .into_iter()
            .map(|params| params["response"].clone())
            .collect();
        assert_eq!(responses[0]["behavior"], "allow");
        assert_eq!(responses[0]["updatedInput"]["keep"], 1);
        assert_eq!(responses[0]["updatedInput"]["answers"], json!({ "H": "A" }));
        assert_eq!(
            responses[1]["updatedInput"]["answers"],
            json!({ "Note": "" })
        );
        assert_eq!(
            responses[2],
            json!({ "behavior": "deny", "message": "Dismissed by user" })
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_unanswered_question_turns_uncertain_after_five_seconds() {
    local(async {
        let rig = rig(&[]).await;
        rig.daemon.push_event(
            "agent.permission.request",
            json!({ "agentId": "a1", "request": {
                "id": "r", "provider": "claude", "name": "Ask", "kind": "question",
                "input": { "questions": [{ "header": "H", "question": "?", "options": [] }] }
            }}),
        );
        until("the card shows", || {
            rig.agent.screen().permissions.len() == 1
        })
        .await;
        let flow = rig.agent.question("r").expect("a flow");
        rig.daemon.push_action(RESOLVE, ScriptedAction::Hang);
        let answer = QuestionAnswer {
            name: "H".to_owned(),
            options: Vec::new(),
            other: Some("x".to_owned()),
        };
        let started = tokio::time::Instant::now();
        rig.agent
            .answer_question("r".to_owned(), vec![answer])
            .await
            .expect_err("silent");
        assert_eq!(started.elapsed().as_secs(), 5);
        assert_eq!(flow.with(|flow| flow.view().phase), AnswerPhase::Uncertain);
        assert_eq!(rig.daemon.request_count(RESOLVE), 1);
    })
    .await;
}
