use serde_json::json;

use super::*;
use crate::test_support::vector_bytes;

#[test]
fn sizes_have_limits() {
    assert!(TerminalSize::new(100, 500).is_ok());
    for (rows, cols) in [(0, 80), (24, 0), (201, 80), (24, 501), (101, 500)] {
        assert_eq!(
            TerminalSize::new(rows, cols),
            Err(InvalidSize { rows, cols })
        );
        let clamped = TerminalSize::clamped(rows, cols);
        assert!(TerminalSize::new(clamped.rows(), clamped.cols()).is_ok());
    }
    let largest = TerminalSize::clamped(u16::MAX, u16::MAX);
    assert_eq!((largest.rows(), largest.cols()), (100, 500));
    let usual = TerminalSize::clamped(24, 80);
    assert_eq!((usual.rows(), usual.cols()), (24, 80));
    assert!(serde_json::from_value::<TerminalSize>(json!({"rows": 0, "cols": 1})).is_err());
}

#[test]
fn a_resize_equals_the_upstream_clients() {
    let resize = TerminalResize {
        size: TerminalSize::new(24, 80).expect("valid"),
        intent: Some(ResizeIntent::Claim),
    };
    let bytes = serde_json::to_vec(&resize).expect("serializes");
    assert_eq!(bytes, vector_bytes("/resize"));
    let back: TerminalResize = serde_json::from_slice(&bytes).expect("reads");
    assert_eq!(back, resize);
}

#[test]
fn a_subscription_asks_for_what_is_visible() {
    let size = TerminalSize::new(24, 80).expect("valid");
    assert_eq!(
        serde_json::to_value(SubscribeTerminal::restored("t", size)).expect("serializes"),
        json!({
            "terminalId": "t",
            "restore": {
                "mode": "visible-snapshot", "scrollbackLines": 200,
                "size": {"rows": 24, "cols": 80},
            },
        })
    );
    let read = |value| serde_json::from_value::<TerminalSubscription>(value);
    assert_eq!(
        read(json!({"terminalId": "t", "slot": 255, "subscriptionId": "s"})).expect("reads"),
        TerminalSubscription::Open {
            terminal_id: "t".to_owned(),
            slot: 255,
            subscription_id: Some("s".to_owned()),
        }
    );
    assert!(matches!(
        read(json!({"terminalId": "t", "error": "gone"})),
        Ok(TerminalSubscription::Failed { .. })
    ));
    assert!(read(json!({"terminalId": "t", "slot": 256})).is_err());
}

#[test]
fn input_has_three_kinds() {
    let resize = TerminalResize {
        size: TerminalSize::new(24, 80).expect("valid"),
        intent: None,
    };
    let mouse = TerminalInputMessage::Mouse {
        row: 1,
        col: 2,
        button: 0,
        action: MouseAction::Down,
    };
    for (message, expected) in [
        (
            TerminalInputMessage::Input {
                data: "ls\r".to_owned(),
            },
            json!({"type": "input", "data": "ls\r"}),
        ),
        (
            TerminalInputMessage::Resize(resize),
            json!({"type": "resize", "rows": 24, "cols": 80}),
        ),
        (
            mouse,
            json!({"type": "mouse", "row": 1, "col": 2, "button": 0, "action": "down"}),
        ),
    ] {
        let input = TerminalInput {
            terminal_id: "t".to_owned(),
            message,
        };
        let value = serde_json::to_value(&input).expect("serializes");
        assert_eq!(value, json!({"terminalId": "t", "message": expected}));
        assert_eq!(
            serde_json::from_value::<TerminalInput>(value).expect("reads"),
            input
        );
    }
}

#[test]
fn states_of_newer_daemons_do_not_hide_a_terminal() {
    let activity = |value| serde_json::from_value::<TerminalActivity>(value).expect("reads");
    let known = activity(json!({
        "state": "attention", "attentionReason": "needs_input", "changedAt": 1.0,
    }));
    assert_eq!(known.state, ActivityState::Attention);
    assert_eq!(known.attention_reason, Some(AttentionReason::NeedsInput));
    let unknown = activity(json!({"state": "dreaming", "attentionReason": "x", "changedAt": 1}));
    assert_eq!(unknown.state, ActivityState::Idle);
    assert_eq!(unknown.attention_reason, None);
}

#[test]
fn events_are_read() {
    let changed = TerminalEvent::decode(
        "terminal.list.changed",
        json!({"cwd": "/w", "terminals": [{"id": "t", "name": "zsh"}]}),
    )
    .expect("valid");
    let Some(TerminalEvent::Changed(changed)) = changed else {
        panic!("not a list");
    };
    assert_eq!(changed.terminals[0].name, "zsh");
    let exited = TerminalEvent::decode("terminal.stream.exit", json!({"terminalId": "t"}));
    assert!(matches!(exited, Ok(Some(TerminalEvent::Exited(_)))));
    let attention = json!({
        "terminalId": "t", "cwd": "/w", "reason": "finished", "title": "a", "body": "b",
        "shouldNotify": true,
    });
    let attention = TerminalEvent::decode("terminal.attention.required", attention);
    assert!(matches!(attention, Ok(Some(TerminalEvent::Attention(_)))));
    assert_eq!(
        TerminalEvent::decode("voice.error", json!({})).expect("skipped"),
        None
    );
    assert!(TerminalEvent::decode("terminal.stream.exit", json!({})).is_err());
}

#[test]
fn a_captured_screen_is_read() {
    let state: TerminalState = serde_json::from_value(json!({
        "rows": 1, "cols": 2, "scrollback": [],
        "grid": [[{"char": "a", "fg": 1, "fgMode": 2, "bold": true}, {"char": " "}]],
        "cursor": {"row": 0, "col": 1, "style": "bar"},
    }))
    .expect("reads");
    assert!(state.grid[0][0].bold);
    assert_eq!(state.grid[0][0].fg_mode, Some(2));
    assert_eq!(state.cursor.style, Some(CursorStyle::Bar));
    assert!(!state.cursor.hidden);
}
