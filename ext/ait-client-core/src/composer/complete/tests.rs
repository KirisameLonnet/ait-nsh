use serde_json::json;

use super::{parse_commands, side_question};

/// As the original's `routeBtwCommand`: only the user's own command takes `/btw` away.
#[test]
fn a_provider_entry_without_a_source_leaves_the_side_question_alone() {
    let asks = |entry: serde_json::Value| {
        let commands = parse_commands(&json!({ "commands": [entry] }));
        side_question("/btw why", &commands).is_some()
    };
    assert!(asks(json!({ "name": "btw", "description": "Ask" })));
    assert!(asks(json!({ "name": "btw", "source": "builtin" })));
    assert!(!asks(json!({ "name": "btw", "source": "project" })));
    assert!(!asks(
        json!({ "name": "ask", "aliases": ["BTW"], "kind": "skill" })
    ));
}
