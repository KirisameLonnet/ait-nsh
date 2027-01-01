use super::*;
use crate::methods::{METHODS, lookup};

fn refusal(code: &str, retryable: bool) -> ErrorReply {
    ErrorReply {
        request_id: Some("r".to_owned()),
        code: ErrorCode::new(code),
        message: code.to_owned(),
        retryable,
    }
}

fn spec(name: &str) -> &'static MethodSpec {
    lookup(name).expect("known method")
}

#[test]
fn a_busy_daemon_is_asked_again_with_growing_waits() {
    let busy = refusal("resource_exhausted", true);
    let waits: Vec<_> = (0..=MAX_ADMISSION_RETRIES)
        .map(|retries| decide(spec("agent.list.request"), Failure::Refused(&busy), retries))
        .collect();
    let after = |milliseconds| Decision::RetryAfter(Duration::from_millis(milliseconds));
    assert_eq!(
        waits,
        [
            after(100),
            after(200),
            after(400),
            after(800),
            after(1600),
            Decision::Fail
        ]
    );
}

#[test]
fn other_refusals_are_final() {
    for error in [
        refusal("resource_exhausted", false),
        refusal("server_draining", true),
        refusal("invalid_message", false),
    ] {
        let decision = decide(spec("agent.list.request"), Failure::Refused(&error), 0);
        assert_eq!(decision, Decision::Fail);
    }
}

#[test]
fn some_requests_are_never_sent_twice() {
    let busy = refusal("resource_exhausted", true);
    for name in [
        "agent.message.send.request",
        "agent.permission.resolve.request",
        "agent.queue.update.request",
        "agent.timeline.export.request",
        "agent.timeline.export.cancel.request",
        "agent.subagents.guide.request",
        "agent.subagents.stop.request",
        "agent.model_preset.select.request",
        "workspace.storage.compact.request",
        "subscription.release.request",
        "browser.tunnel.write.request",
    ] {
        let spec = spec(name);
        assert_eq!(
            decide(spec, Failure::Refused(&busy), 0),
            Decision::Fail,
            "{name}"
        );
        for failure in [Failure::ConnectionLost, Failure::TimedOut] {
            assert_eq!(decide(spec, failure, 0), Decision::OutcomeUnknown, "{name}");
        }
    }
}

#[test]
fn a_lost_connection_replays_queries_only() {
    let lost = |name| decide(spec(name), Failure::ConnectionLost, 0);
    for name in [
        "agent.list.request",
        "agent.timeline.get.request",
        "terminal.subscribe.request",
        "session.events.set_subscription.request",
    ] {
        assert_eq!(lost(name), Decision::AskAgain, "{name}");
    }
    for name in [
        "agent.create.request",
        "agent.cancel.request",
        "checkout.reset_workspace.request",
        "fs.file.write.request",
        "terminal.create.request",
        "workspace.create.request",
        "workspace.archive.request",
    ] {
        assert_eq!(lost(name), Decision::OutcomeUnknown, "{name}");
    }
}

/// The connection lives on after a timeout: a second subscription would stand beside the first.
#[test]
fn nothing_is_repeated_after_a_timeout() {
    for spec in METHODS {
        let decision = decide(spec, Failure::TimedOut, 0);
        assert_eq!(decision, Decision::OutcomeUnknown, "{}", spec.name());
    }
}
