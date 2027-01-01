use serde_json::json;

use super::*;

const TAB: &str = "0b5a0c3e-6f0e-4b43-9a55-2f7f3f6a1c11";

fn parse(name: &str, mut args: Value) -> Result<BrowserCommand, serde_json::Error> {
    if !matches!(name, "list_tabs" | "new_tab") {
        args["browserId"] = json!(TAB);
    }
    serde_json::from_value(json!({"command": name, "args": args}))
}

#[test]
fn every_command_survives_the_wire() {
    let commands = [
        ("list_tabs", json!({})),
        ("new_tab", json!({"url": "https://example.com"})),
        ("snapshot", json!({})),
        (
            "click",
            json!({
                "ref": "@e1", "button": "right", "doubleClick": true, "modifiers": ["Control"],
            }),
        ),
        ("fill", json!({"ref": "@e1", "value": ""})),
        ("wait", json!({"text": "Done", "timeoutMs": 30_000})),
        ("type", json!({"text": "hi"})),
        ("keypress", json!({"key": "Enter", "ref": "@e2"})),
        ("navigate", json!({"url": "http://localhost:3000"})),
        ("back", json!({})),
        ("forward", json!({})),
        ("reload", json!({})),
        ("screenshot", json!({"fullPage": true})),
        ("upload", json!({"ref": "@e1", "filePaths": ["/a"]})),
        ("select", json!({"ref": "@e1", "value": "x"})),
        ("hover", json!({"ref": "@e1"})),
        ("drag", json!({"sourceRef": "@e1", "targetRef": "@e2"})),
        ("logs", json!({"maxEntries": 200})),
        ("evaluate", json!({"function": "() => 1"})),
        ("scroll", json!({"deltaX": 0.0, "deltaY": -10.5})),
        ("resize", json!({"width": 800, "height": 600})),
        ("close_tab", json!({})),
    ];
    assert_eq!(commands.len(), 22);
    for (name, mut args) in commands {
        let command = parse(name, args.clone()).expect(name);
        assert_eq!(serde_json::to_value(command.name()).expect("a name"), name);
        let has_tab = command.browser_id().is_some();
        assert_eq!(has_tab, !matches!(name, "list_tabs" | "new_tab"), "{name}");
        if has_tab {
            args["browserId"] = json!(TAB);
        }
        let value = serde_json::to_value(&command).expect("serializes");
        assert_eq!(value, json!({"command": name, "args": args}));
        args["surprise"] = json!(1);
        assert!(
            parse(name, args).is_err(),
            "{name} takes no unknown argument"
        );
    }
}

#[test]
fn left_out_arguments_have_defaults() {
    let bare: BrowserCommand =
        serde_json::from_value(json!({"command": "list_tabs"})).expect("reads");
    assert_eq!(bare, BrowserCommand::ListTabs(NoArgs {}));
    let BrowserCommand::Click(click) = parse("click", json!({"ref": "@e1"})).expect("reads") else {
        panic!("not a click");
    };
    assert_eq!(
        (click.button, click.double_click),
        (MouseButton::Left, false)
    );
    let BrowserCommand::Logs(logs) = parse("logs", json!({})).expect("reads") else {
        panic!("not logs");
    };
    assert_eq!(logs.max_entries, 50);
}

#[test]
fn invalid_arguments_are_refused() {
    for (name, args) in [
        ("click", json!({"ref": "button"})),
        ("wait", json!({})),
        ("wait", json!({"text": ""})),
        ("wait", json!({"text": "a", "url": "b"})),
        ("wait", json!({"text": "a", "timeoutMs": 0})),
        ("wait", json!({"text": "a", "timeoutMs": 30_001})),
        ("keypress", json!({"key": ""})),
        ("navigate", json!({"url": "file:///etc/passwd"})),
        ("upload", json!({"ref": "@e1", "filePaths": []})),
        ("upload", json!({"ref": "@e1", "filePaths": [""]})),
        ("logs", json!({"maxEntries": 0})),
        ("logs", json!({"maxEntries": 201})),
        ("evaluate", json!({"function": ""})),
        ("resize", json!({"width": 0, "height": 1})),
        ("reboot", json!({})),
    ] {
        assert!(parse(name, args.clone()).is_err(), "{name} {args}");
    }
    let nowhere = json!({"command": "back", "args": {}});
    assert!(serde_json::from_value::<BrowserCommand>(nowhere).is_err());
}
