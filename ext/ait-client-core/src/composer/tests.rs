use serde_json::{Value, json};

use super::complete::detect_trigger;
use super::*;
use crate::agent::tests::{Rig, rig, sent, snapshot};
use crate::testkit::ScriptedAction;
use crate::testkit::harness::{local, until};

const COMMANDS: &str = "agent.commands.list.v2.request";
const FILES: &str = "directory.suggestions.request";
const SEND: &str = "agent.message.send.request";

fn typed(composer: &ComposerRuntime, text: &str) {
    let caret = utf16_len(text);
    composer.input(ComposerInput {
        text: text.to_owned(),
        selection_start: caret,
        selection_end: caret,
        composing: false,
    });
}

fn names(composer: &ComposerRuntime) -> Vec<String> {
    composer.view().suggestions.map_or_else(Vec::new, |list| {
        list.items
            .into_iter()
            .map(|item| match item {
                Suggestion::Command { name, .. } => name,
                Suggestion::File { path, .. } | Suggestion::Directory { path, .. } => path,
            })
            .collect()
    })
}

const fn key(key: ComposerKeyName, primary: bool) -> ComposerKey {
    ComposerKey {
        key,
        shift: false,
        primary,
    }
}

fn commands() -> ScriptedAction {
    let command = |name: &str, kind: &str, aliases: &[&str]| {
        json!({
            "name": name, "description": "d", "argumentHint": "", "kind": kind,
            "aliases": aliases
        })
    };
    ScriptedAction::Respond(json!({
        "agentId": "a1", "error": null, "ownershipApplicable": true, "ownershipComplete": true,
        "commands": [
            command("review", "command", &[]),
            command("deploy", "skill", &[]),
            command("clear", "command", &[]),
        ]
    }))
}

fn composing(rig: &Rig) -> ComposerRuntime {
    rig.agent.update_agent_view(snapshot(&json!({})));
    ComposerRuntime::for_agent(rig.host.clone(), &rig.agent)
}

#[test]
fn triggers_follow_the_mobile_rules() {
    let at = |text: &str| detect_trigger(text, utf16_len(text)).map(|t| (t.kind, t.start, t.query));
    assert_eq!(
        at("see @src/a"),
        Some((SuggestionTrigger::At, 4, "src/a".to_owned()))
    );
    assert_eq!(at("a@b"), Some((SuggestionTrigger::At, 1, "b".to_owned())));
    assert_eq!(at("@a b"), None);
    assert_eq!(
        at("/re"),
        Some((SuggestionTrigger::Slash, 0, "re".to_owned()))
    );
    assert_eq!(
        at("é /re"),
        Some((SuggestionTrigger::Slash, 2, "re".to_owned()))
    );
    assert_eq!(at("src/lib"), None);
    assert_eq!(at("/a/b"), None);
    assert_eq!(at("/review now"), None);
}

#[tokio::test(start_paused = true)]
async fn files_are_asked_with_both_kinds_and_inserted_quoted() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        rig.daemon.push_action(
            FILES,
            ScriptedAction::Respond(json!({
                "directories": [], "error": null,
                "entries": [
                    { "path": "src/a \"b\".rs", "kind": "file" },
                    { "path": "src/dir", "kind": "directory" }
                ]
            })),
        );
        typed(&composer, "see @s");
        typed(&composer, "see @src");
        until("the files show", || names(&composer).len() == 2).await;
        assert_eq!(
            sent(&rig.daemon, FILES),
            [json!({
                "cwd": "/w", "query": "src", "limit": 50,
                "includeFiles": true, "includeDirectories": true
            })]
        );
        // The host's first is last and selected.
        assert_eq!(names(&composer), ["src/dir", "src/a \"b\".rs"]);
        assert_eq!(composer.view().suggestions.map(|list| list.index), Some(1));
        assert_eq!(
            composer.key(key(ComposerKeyName::Escape, false)),
            ComposerAction::None
        );
        let action = composer.key(key(ComposerKeyName::Enter, false));
        let ComposerAction::Edit { edit } = action else {
            panic!("an edit: {action:?}");
        };
        assert_eq!((edit.start, edit.end), (4, 8));
        assert_eq!(composer.view().text, "see \"src/a \\\"b\\\".rs\"");
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_host_without_the_owned_catalog_is_asked_the_old_way() {
    const LEGACY: &str = "agent.commands.list.request";
    local(async {
        let rig = rig(&[COMMANDS]).await;
        let composer = composing(&rig);
        rig.daemon.push_action(
            LEGACY,
            ScriptedAction::Respond(json!({ "agentId": "a1", "commands": [], "error": null })),
        );
        typed(&composer, "/");
        until("asked", || rig.daemon.request_count(LEGACY) == 1).await;
        assert_eq!(sent(&rig.daemon, LEGACY), [json!({ "agentId": "a1" })]);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn commands_are_listed_ranked_and_shortcuts_yield_to_the_provider() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        rig.daemon.push_action(COMMANDS, commands());
        typed(&composer, "/");
        until("the commands show", || names(&composer).len() == 5).await;
        assert_eq!(sent(&rig.daemon, COMMANDS), [json!({ "agentId": "a1" })]);
        // The provider has its own `clear`.
        assert_eq!(
            names(&composer),
            ["clear", "deploy", "review", "btw", "exit"]
        );
        typed(&composer, "/re");
        assert_eq!(names(&composer), ["review"]);
        typed(&composer, "do /");
        assert_eq!(names(&composer), ["deploy"]);
        typed(&composer, "/q");
        assert_eq!(names(&composer), ["exit"]);
        assert_eq!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::ClientCommand {
                name: "exit".to_owned(),
                arguments: String::new()
            }
        );
        typed(&composer, "/btw why");
        assert_eq!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::ClientCommand {
                name: "btw".to_owned(),
                arguments: "why".to_owned()
            }
        );
        for (text, arguments) in [("/btw", ""), ("/btw: why", "why")] {
            typed(&composer, text);
            composer.key(key(ComposerKeyName::Escape, false));
            assert_eq!(
                composer.key(key(ComposerKeyName::Enter, false)),
                ComposerAction::ClientCommand {
                    name: "btw".to_owned(),
                    arguments: arguments.to_owned()
                }
            );
        }
        typed(&composer, "/btw/file");
        assert!(matches!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::Submit { .. }
        ));
        typed(&composer, "/clear");
        assert_eq!(
            composer.key(key(ComposerKeyName::Escape, false)),
            ComposerAction::Handled
        );
        assert_eq!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::Submit {
                behavior: SendBehavior::Steer
            }
        );
        assert_eq!(rig.daemon.request_count(COMMANDS), 1);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn btw_fetches_command_ownership_first_keeps_input_and_never_queues_missing_source() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        // Provider with ownershipApplicable: false (legacy, e.g. Claude Code) lists /btw with no
        // source: pressing Enter before the catalog is fetched keeps the text and resolves to Side.
        rig.daemon.push_action(
            COMMANDS,
            ScriptedAction::Respond(json!({
                "agentId": "a1",
                "error": null,
                "ownershipApplicable": false,
                "ownershipComplete": false,
                "commands": [{ "name": "btw", "description": "Ask" }]
            })),
        );
        typed(&composer, "/btw why");
        assert_eq!(
            composer.key(key(ComposerKeyName::Escape, false)),
            ComposerAction::None
        );
        let action = composer.key(key(ComposerKeyName::Enter, false));
        assert!(matches!(action, ComposerAction::ResolveCommand { .. }));
        assert_eq!(composer.view().text, "/btw why");
        assert_eq!(
            composer.resolve_command(Some(SendBehavior::Steer)).await,
            ComposerAction::ClientCommand {
                name: "btw".to_owned(),
                arguments: "why".to_owned()
            }
        );
        assert_eq!(composer.view().text, "");

        // Provider with ownershipApplicable: true & missing source: never becomes Submit.
        composer.forget_commands();
        rig.daemon.push_action(
            COMMANDS,
            ScriptedAction::Respond(json!({
                "agentId": "a1",
                "error": null,
                "ownershipApplicable": true,
                "ownershipComplete": true,
                "commands": [{ "name": "btw", "description": "Ask" }]
            })),
        );
        typed(&composer, "/btw why");
        assert!(matches!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::ResolveCommand { .. }
        ));
        assert_eq!(
            composer.resolve_command(Some(SendBehavior::Steer)).await,
            ComposerAction::Handled
        );
        assert_eq!(composer.view().text, "/btw why");
        assert!(composer.view().error.is_some());

        // Provider with ownershipApplicable: true & source: builtin routes to native Submit.
        composer.forget_commands();
        rig.daemon.push_action(
            COMMANDS,
            ScriptedAction::Respond(json!({
                "agentId": "a1",
                "error": null,
                "ownershipApplicable": true,
                "ownershipComplete": true,
                "commands": [{ "name": "btw", "source": "builtin" }]
            })),
        );
        typed(&composer, "/btw native");
        assert!(matches!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::ResolveCommand { .. }
        ));
        assert_eq!(
            composer.resolve_command(Some(SendBehavior::Steer)).await,
            ComposerAction::Submit {
                behavior: SendBehavior::Steer
            }
        );

        // Editing input while resolve_command waits preserves the user's new text.
        composer.forget_commands();
        rig.daemon.push_action(
            COMMANDS,
            ScriptedAction::Respond(json!({
                "agentId": "a1",
                "error": null,
                "ownershipApplicable": false,
                "ownershipComplete": false,
                "commands": []
            })),
        );
        typed(&composer, "/btw hold");
        assert!(matches!(
            composer.key(key(ComposerKeyName::Enter, false)),
            ComposerAction::ResolveCommand { .. }
        ));
        let mut fut = Box::pin(composer.resolve_command(Some(SendBehavior::Steer)));
        std::future::poll_fn(|cx| {
            assert_eq!(fut.as_mut().poll(cx), std::task::Poll::Pending);
            std::task::Poll::Ready(())
        })
        .await;
        typed(&composer, "changed my mind");
        assert_eq!(fut.await, ComposerAction::None);
        assert_eq!(composer.view().text, "changed my mind");
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_draft_lists_commands_with_its_config() {
    local(async {
        let rig = rig(&[]).await;
        rig.daemon.push_action(COMMANDS, commands());
        let composer = ComposerRuntime::for_draft(
            rig.host.clone(),
            "d1".to_owned(),
            DraftConfig {
                cwd: "/p".to_owned(),
                provider: "codex".to_owned(),
                model: Some("m".to_owned()),
                mode_id: None,
            },
        );
        typed(&composer, "/");
        until("the commands show", || !names(&composer).is_empty()).await;
        assert_eq!(
            sent(&rig.daemon, COMMANDS),
            [json!({
                "agentId": "d1",
                "draftConfig": { "provider": "codex", "cwd": "/p", "model": "m" }
            })]
        );
        assert_eq!(names(&composer), ["clear", "deploy", "review"]);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn enter_follows_the_preference_and_the_running_turn() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        let submit = |primary| match composer.key(key(ComposerKeyName::Enter, primary)) {
            ComposerAction::Submit { behavior } => behavior,
            other => panic!("not a submit: {other:?}"),
        };
        typed(&composer, "go");
        assert_eq!(submit(false), SendBehavior::Steer);
        rig.agent
            .update_agent_view(snapshot(&json!({ "status": "running" })));
        assert_eq!(submit(false), SendBehavior::Steer);
        assert_eq!(submit(true), SendBehavior::Queue);
        rig.agent.update_agent_view(snapshot(&json!({
            "status": "running",
            "capabilities": { "supportsSteer": false }
        })));
        assert_eq!(submit(false), SendBehavior::Queue);

        typed(&composer, "");
        rig.agent.update_agent_view(snapshot(&json!({
            "status": "running",
            "inputQueue": { "nextStep": [], "nextTurn": [{
                "messageId": "q", "text": "t", "imageCount": 0, "attachmentCount": 0,
                "createdAt": null
            }]}
        })));
        assert_eq!(
            composer.key(key(ComposerKeyName::Enter, true)),
            ComposerAction::SteerQueued
        );
    })
    .await;
}

fn image() -> AttachmentInput {
    AttachmentInput::Image {
        name: "a.png".to_owned(),
        mime: "image/png".to_owned(),
        bytes: b"hi".to_vec(),
    }
}

#[tokio::test(start_paused = true)]
async fn images_go_inline_and_files_go_as_uploaded() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        let file = json!({
            "type": "uploaded_file", "id": "f1", "fileName": "a.txt",
            "mimeType": "text/plain", "size": 1, "path": "/u/a.txt"
        });
        rig.daemon.push_action(
            "file.upload.request",
            ScriptedAction::Respond(json!({ "file": file, "error": null })),
        );
        composer.attach(image());
        composer.attach(AttachmentInput::File {
            name: "a.txt".to_owned(),
            mime: "text/plain".to_owned(),
            bytes: b"x".to_vec(),
        });
        until("the upload ends", || composer.view().can_submit).await;
        rig.daemon.push_action(
            SEND,
            ScriptedAction::Respond(json!({ "agentId": "a1", "accepted": true, "error": null })),
        );
        composer.submit(None).await.expect("sent");
        let params = &sent(&rig.daemon, SEND)[0];
        assert_eq!(
            params["images"],
            json!([{ "data": "aGk=", "mimeType": "image/png" }])
        );
        assert_eq!(params["attachments"], json!([file]));
        assert_eq!(params["activeTurnBehavior"], Value::from("steer"));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_unconfirmed_message_stays_in_the_box_and_is_not_sent_again() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        typed(&composer, "keep");
        composer.attach(image());
        rig.daemon.push_action(
            SEND,
            ScriptedAction::Error {
                code: "agent_busy".to_owned(),
                message: "busy".to_owned(),
                retryable: true,
            },
        );
        composer.submit(None).await.expect_err("refused");
        assert_eq!(composer.view().text, "keep");
        assert_eq!(composer.view().attachments.len(), 1);

        rig.daemon.push_action(SEND, ScriptedAction::DropConnection);
        let lost = composer.submit(None).await.expect_err("lost");
        assert_eq!(lost.code, "core_connection_lost");
        assert_eq!(composer.view().text, "keep");
        assert_eq!(composer.view().attachments.len(), 1);
        assert_eq!(
            composer.view().error.map(|error| error.code),
            Some(lost.code)
        );
        assert_eq!(rig.daemon.request_count(SEND), 2);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn arrows_walk_what_was_sent_from_the_start_of_the_field() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        for text in ["one", "two"] {
            rig.daemon.push_action(
                SEND,
                ScriptedAction::Respond(
                    json!({ "agentId": "a1", "accepted": true, "error": null }),
                ),
            );
            typed(&composer, text);
            composer.submit(None).await.expect("sent");
        }
        let text = |composer: &ComposerRuntime| composer.view().text;
        typed(&composer, "half");
        // The caret is at the end of what was typed: Up is the field's.
        assert_eq!(
            composer.key(key(ComposerKeyName::ArrowUp, false)),
            ComposerAction::None
        );
        composer.input(ComposerInput {
            text: "half".to_owned(),
            selection_start: 0,
            selection_end: 0,
            composing: false,
        });
        composer.key(key(ComposerKeyName::ArrowUp, false));
        assert_eq!(text(&composer), "two");
        assert!(composer.view().recalling);
        composer.key(key(ComposerKeyName::ArrowUp, false));
        composer.key(key(ComposerKeyName::ArrowUp, false));
        assert_eq!(text(&composer), "one");
        composer.key(key(ComposerKeyName::ArrowDown, false));
        composer.key(key(ComposerKeyName::ArrowDown, false));
        assert_eq!(text(&composer), "half");
        assert!(!composer.view().recalling);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_upload_blocks_sending_until_it_is_retried_or_removed() {
    local(async {
        let rig = rig(&[]).await;
        let composer = composing(&rig);
        rig.daemon.push_action(
            "file.upload.request",
            ScriptedAction::Respond(json!({ "file": null, "error": "disk full" })),
        );
        let id = composer.attach(AttachmentInput::File {
            name: "a.txt".to_owned(),
            mime: "text/plain".to_owned(),
            bytes: b"x".to_vec(),
        });
        assert!(!composer.view().can_submit);
        until("the upload fails", || {
            composer.view().attachments[0].state == AttachmentState::Failed
        })
        .await;
        assert!(!composer.view().can_submit);
        rig.daemon.push_action(
            "file.upload.request",
            ScriptedAction::Respond(json!({ "file": {
                "type": "uploaded_file", "id": "f1", "fileName": "a.txt",
                "mimeType": "text/plain", "size": 1, "path": "/u/a.txt"
            }, "error": null })),
        );
        composer.retry_attachment(&id);
        until("the upload ends", || composer.view().can_submit).await;
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_draft_creates_its_agent_with_the_first_message() {
    local(async {
        let rig = rig(&[]).await;
        let composer = ComposerRuntime::for_draft(
            rig.host.clone(),
            "d1".to_owned(),
            DraftConfig {
                cwd: "/w".to_owned(),
                provider: "claude".to_owned(),
                model: None,
                mode_id: None,
            },
        );
        typed(&composer, "start");
        composer.attach(image());
        rig.daemon.push_action(
            "agent.create.request",
            ScriptedAction::Respond(json!({ "agent": null, "error": "no" })),
        );
        let params =
            json!({ "workspaceId": "w1", "config": { "provider": "claude", "cwd": "/w" } });
        composer.create(params.clone()).await.expect_err("refused");
        assert_eq!(composer.view().text, "start");
        assert_eq!(composer.view().attachments.len(), 1);
        let request = &sent(&rig.daemon, "agent.create.request")[0];
        assert_eq!(request["initialPrompt"], "start");
        assert_eq!(request["idempotencyKey"], request["clientMessageId"]);
        assert_eq!(request["images"][0]["data"], "aGk=");
        assert_eq!(request["workspaceId"], "w1");
    })
    .await;
}
