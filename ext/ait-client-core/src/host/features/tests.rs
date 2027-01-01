use ait_wire::handshake::ServerInfo;
use serde_json::{Map, json};

use super::derive;

fn info(features: &[&str], methods: &[&str]) -> ServerInfo {
    let value = json!({
        "server_id": "srv",
        "implemented_capabilities": methods,
        "features": features,
    });
    let Ok(info) = serde_json::from_value(value) else {
        return ServerInfo {
            server_id: String::new(),
            instance_id: None,
            version: None,
            protocol: None,
            implemented_capabilities: Vec::new(),
            features: Vec::new(),
            limits: None,
            extra: Map::new(),
        };
    };
    info
}

#[test]
fn a_feature_needs_its_flag_and_every_method() {
    let lists = [
        "project.list.request",
        "workspace.list.request",
        "agent.list.request",
    ];
    let has = |info: &ServerInfo, guest| derive(info, guest).iter().any(|n| n == "directorySync");
    assert!(has(&info(&["directory-sync-v1"], &lists), false));
    assert!(
        !has(&info(&["directory-sync-v1"], &lists), true),
        "whole host only"
    );
    assert!(!has(&info(&[], &lists), false));
    assert!(!has(&info(&["directory-sync-v1"], &lists[..2]), false));
}

#[test]
fn bot_features_need_the_computed_method_list() {
    let none = derive(&info(&["workspace-bots-v2"], &["bot.get.request"]), false);
    assert!(!none.iter().any(|name| name == "workspaceBots"));
}
