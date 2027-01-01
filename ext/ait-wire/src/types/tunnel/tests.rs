use serde_json::json;

use super::*;

#[test]
fn targets_are_a_host_and_a_port() {
    let open = TunnelOpen::new("localhost", 5173).expect("valid");
    assert_eq!(
        serde_json::to_value(open).expect("serializes"),
        json!({"host": "localhost", "port": 5173})
    );
    for host in ["127.0.0.1", "::1", "dev.example.com"] {
        assert!(TunnelOpen::new(host, 1).is_ok(), "{host}");
    }
    let long = "a.".repeat(200);
    for host in [
        "",
        "a b",
        "example.com/path",
        "user@host",
        "http://host",
        &long,
    ] {
        assert!(TunnelOpen::new(host, 80).is_err(), "{host}");
    }
    assert!(TunnelOpen::new("localhost", 0).is_err());
}

#[test]
fn bytes_travel_as_base64_with_a_limit() {
    let write = TunnelWrite {
        subscription_id: "s".to_owned(),
        data: Base64Data::new(b"GET".to_vec()).expect("fits"),
        eof: false,
    };
    let value = serde_json::to_value(&write).expect("serializes");
    assert_eq!(
        value,
        json!({"subscriptionId": "s", "dataBase64": "R0VU", "eof": false})
    );
    assert_eq!(
        serde_json::from_value::<TunnelWrite>(value).expect("reads"),
        write
    );
    let end: TunnelData =
        serde_json::from_value(json!({"dataBase64": "", "eof": true})).expect("reads");
    assert!(end.eof && end.data.as_bytes().is_empty());
    assert!(serde_json::from_value::<TunnelData>(json!({"dataBase64": ""})).is_err());
    assert!(Base64Data::<MAX_TUNNEL_BYTES>::new(vec![0; MAX_TUNNEL_BYTES + 1]).is_err());
}

#[test]
fn a_tunnel_declares_methods_the_table_knows() {
    for name in CAPABILITIES {
        assert!(crate::methods::lookup(name).is_some(), "{name}");
    }
}
