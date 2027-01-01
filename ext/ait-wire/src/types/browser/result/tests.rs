use serde_json::{Value, json};

use super::*;

const TAB: &str = "0b5a0c3e-6f0e-4b43-9a55-2f7f3f6a1c11";

#[test]
fn every_result_survives_the_wire() {
    let stats = json!({"nodeCount": 1, "refCount": 1, "textLength": 4});
    let results = [
        (
            "list_tabs",
            json!({"tabs": [{
                "browserId": TAB, "url": "about:blank", "title": "", "isActive": true,
                "isLoading": false,
            }]}),
        ),
        ("new_tab", json!({"workspaceId": "w", "url": "about:blank"})),
        (
            "snapshot",
            json!({
                "url": "u", "title": "t", "format": "aria-yaml", "snapshot": "- a",
                "truncated": false, "stats": stats,
            }),
        ),
        ("click", json!({"ref": "@e1", "x": 1.5, "y": 2.0})),
        ("fill", json!({"ref": "@e1"})),
        ("wait", json!({"matched": "text"})),
        ("type", json!({})),
        ("keypress", json!({"key": "Enter"})),
        ("navigate", json!({"url": "u"})),
        ("back", json!({})),
        ("forward", json!({})),
        ("reload", json!({})),
        (
            "screenshot",
            json!({"mimeType": "image/png", "dataBase64": "AA==", "width": 1, "height": 1}),
        ),
        ("upload", json!({"ref": "@e1", "filePaths": ["/a"]})),
        ("select", json!({"ref": "@e1", "value": "x"})),
        ("hover", json!({"ref": "@e1"})),
        (
            "drag",
            json!({"sourceRef": "@e1", "targetRef": "@e2", "sourceX": 1.0}),
        ),
        (
            "logs",
            json!({
                "console": [{"level": "log", "message": "m", "timestamp": 1.0}],
                "network": [{"url": "u", "type": "fetch", "startTime": 1.0, "duration": 2.0}],
            }),
        ),
        ("evaluate", json!({"resultJson": "1", "truncated": false})),
        ("scroll", json!({"deltaX": 0.0, "deltaY": 1.0})),
        ("resize", json!({"width": 1, "height": 1})),
        ("close_tab", json!({})),
    ];
    assert_eq!(results.len(), 22);
    for (name, mut value) in results {
        value["command"] = json!(name);
        if name != "list_tabs" {
            value["browserId"] = json!(TAB);
        }
        let result: BrowserResult = serde_json::from_value(value.clone()).expect(name);
        assert_eq!(serde_json::to_value(result.name()).expect("a name"), name);
        assert_eq!(result.browser_id().is_some(), name != "list_tabs", "{name}");
        assert_eq!(serde_json::to_value(&result).expect("serializes"), value);
    }
}

fn wire(response: &ExecuteResponse) -> Value {
    serde_json::to_value(response).expect("serializes")
}

#[test]
fn answers_say_whether_they_succeeded() {
    let failure = ExecuteResponse::failure(BrowserErrorCode::StaleRef, "Look again", true);
    assert_eq!(
        wire(&failure),
        json!({
            "ok": false,
            "error": {"code": "browser_stale_ref", "message": "Look again", "retryable": true},
        })
    );
    let success = ExecuteResponse::Success {
        result: BrowserResult::ListTabs { tabs: Vec::new() },
        dialogs: vec![DialogEvent {
            kind: DialogKind::BeforeUnload,
            message: "Leave?".to_owned(),
            default_value: None,
            action: DialogAction::Dismissed,
            prompt_text: None,
            timestamp: 1.0,
        }],
    };
    assert_eq!(
        wire(&success),
        json!({
            "ok": true,
            "result": {"command": "list_tabs", "tabs": []},
            "dialogs": [{
                "type": "beforeunload", "message": "Leave?", "action": "dismissed",
                "timestamp": 1.0,
            }],
        })
    );
}
