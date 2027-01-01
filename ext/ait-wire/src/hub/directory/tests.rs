use serde_json::json;

use super::*;

#[test]
fn hosts_that_cannot_be_read_are_left_out() {
    let hosts = json!([
        {"host_id": "a", "state": "online", "name": "Desk", "new_field": 1},
        {"host_id": "", "state": "online"},
        {"host_id": "b", "state": "hibernating"},
        7,
        {"host_id": "c", "state": "offline"},
    ]);
    let ids = |hosts: Vec<HubHost>| -> Vec<String> {
        hosts.into_iter().map(|host| host.host_id).collect()
    };
    let full = json!({"hosts": hosts}).to_string();
    match HostsUpdate::parse(full.as_bytes(), true).expect("valid") {
        HostsUpdate::Full(hosts) => assert_eq!(ids(hosts), ["a", "c"]),
        HostsUpdate::Delta { .. } => panic!("a full list"),
    }
    let delta = json!({"upsert": hosts, "remove": ["x"]}).to_string();
    match HostsUpdate::parse(delta.as_bytes(), false).expect("valid") {
        HostsUpdate::Delta { upsert, remove } => {
            assert_eq!(
                (ids(upsert), remove),
                (vec!["a".into(), "c".into()], vec!["x".into()])
            );
        }
        HostsUpdate::Full(_) => panic!("a change"),
    }
    let odd = HostsUpdate::parse(br#"{"upsert":7,"remove":[1,"x"]}"#, false).expect("valid");
    let expected = HostsUpdate::Delta {
        upsert: Vec::new(),
        remove: vec!["x".into()],
    };
    assert_eq!(odd, expected);
    // A list that is missing must not look like an account without hosts.
    assert!(HostsUpdate::parse(b"{}", true).is_err());
    assert!(HostsUpdate::parse(b"", false).is_err());
}

#[test]
fn routes_lead_only_to_safe_places() {
    let route = |center, hub| HubRoute::new(center, hub);
    let valid = route("https://eu.example.com/", "wss://eu.example.com/v1/hub").expect("safe");
    assert_eq!(valid.center, "https://eu.example.com");
    assert_eq!(valid.hub_url, "wss://eu.example.com/v1/hub");
    assert!(route("http://127.0.0.1:8080", "ws://localhost:8080").is_some());
    assert!(route("http://[::1]:8080", "ws://[::1]:8080").is_some());
    for center in [
        "http://example.com",
        "https://user@example.com",
        "https://:secret@example.com",
        "https://example.com/?next=1",
        "https://example.com/#x",
        "http://localhost.example.com",
        "javascript:alert(1)",
        "wss://example.com",
        "",
    ] {
        assert_eq!(route(center, "wss://example.com"), None, "{center}");
    }
    assert_eq!(route("https://example.com", "ws://example.com"), None);
}

#[test]
fn a_redirect_needs_all_its_parts() {
    let value = json!({
        "center": "https://eu.example.com", "hub_url": "wss://eu.example.com/v1/hub",
        "node": "n", "epoch": 3,
    });
    let target = RedirectTarget::parse(&value).expect("valid");
    assert_eq!((target.node.as_str(), target.epoch), ("n", 3));
    for (key, wrong) in [
        ("center", json!("http://evil.example")),
        ("hub_url", json!(null)),
        ("node", json!("")),
        ("epoch", json!(-1)),
        ("epoch", json!(1_u64 << 53)),
    ] {
        let mut value = value.clone();
        value[key] = wrong;
        assert_eq!(RedirectTarget::parse(&value), None, "{value}");
    }
    assert_eq!(RedirectTarget::parse(&json!("elsewhere")), None);
}

#[test]
fn a_host_elsewhere_has_a_checked_route() {
    let host = |hub_url: &str| -> HubHost {
        serde_json::from_value(json!({
            "host_id": "h", "state": "reconnecting", "center": "https://eu.example.com",
            "hub_url": hub_url,
        }))
        .expect("valid")
    };
    assert!(host("wss://eu.example.com").route().is_some());
    assert_eq!(host("ws://eu.example.com").route(), None);
}

#[test]
fn replies_are_results_or_errors() {
    assert_eq!(parse_reply(br#"{"result":{"a":1}}"#), Ok(json!({"a": 1})));
    assert_eq!(parse_reply(br#"{"result":null}"#), Ok(Value::Null));
    let refused = parse_reply(br#"{"error":{"code":"denied","message":"No."}}"#);
    assert_eq!(refused.expect_err("refused").to_string(), "No. (denied)");
    for payload in [&b""[..], b"{}", b"[]", b"\xff"] {
        let error = parse_reply(payload).expect_err("invalid");
        assert_eq!(error.code, "invalid_reply");
    }
}
