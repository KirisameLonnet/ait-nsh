use serde_json::json;

use super::{BtwRoute, Commands, command_ownership, parse_btw, parse_commands, route_btw};

fn route_from(supports_ownership: bool, payload: serde_json::Value) -> BtwRoute {
    let parsed = parse_commands(&payload);
    let commands = Commands {
        entries: parsed.entries,
        fetched_at_ms: Some(1.0),
        ownership_applicable: parsed.ownership_applicable,
        ownership_complete: parsed.ownership_complete,
    };
    route_btw(command_ownership(supports_ownership, &commands))
}

/// Exact parity with upstream `commandOwnershipForCatalog` + `routeBtwCommand`.
#[test]
fn btw_routing_follows_protocol_ownership_and_never_sends_missing_source_as_native() {
    // Legacy host or provider with ownershipApplicable: false always treats /btw as side, even
    // when the provider lists a /btw entry with no source.
    assert_eq!(
        route_from(
            false,
            json!({ "commands": [{ "name": "btw", "description": "Ask" }] })
        ),
        BtwRoute::Side
    );
    assert_eq!(
        route_from(
            true,
            json!({
                "ownershipApplicable": false,
                "ownershipComplete": false,
                "commands": [{ "name": "btw", "description": "Ask" }]
            })
        ),
        BtwRoute::Side
    );

    // Ownership-capable provider: builtin and user sources route to native; missing source is
    // Uncertain (never queued as a normal prompt).
    let complete = |entry: serde_json::Value| {
        route_from(
            true,
            json!({
                "ownershipApplicable": true,
                "ownershipComplete": true,
                "commands": [entry]
            }),
        )
    };
    assert_eq!(
        complete(json!({ "name": "btw", "description": "Ask" })),
        BtwRoute::Uncertain
    );
    assert_eq!(
        complete(json!({ "name": "btw", "source": "builtin" })),
        BtwRoute::Native
    );
    assert_eq!(
        complete(json!({ "name": "btw", "source": "project" })),
        BtwRoute::Native
    );
    assert_eq!(
        complete(json!({ "name": "ask", "aliases": ["BTW"], "kind": "skill" })),
        BtwRoute::Native
    );
    assert_eq!(
        complete(json!({ "name": "review", "source": "project" })),
        BtwRoute::Side
    );
}

#[test]
fn parse_btw_is_case_insensitive_and_ignores_paths() {
    assert_eq!(
        parse_btw("/BTW why").map(|c| c.arguments),
        Some("why".to_owned())
    );
    assert_eq!(
        parse_btw("/Btw: why").map(|c| c.arguments),
        Some("why".to_owned())
    );
    assert_eq!(parse_btw("/btw").map(|c| c.arguments), Some(String::new()));
    assert!(parse_btw("/btw/file").is_none());
    assert!(parse_btw("/btwx").is_none());
}
