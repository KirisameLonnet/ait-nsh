use super::Route;
use crate::HostInput;
use crate::testkit::harness::input;

#[test]
fn the_same_address_has_the_same_id_and_no_token_in_it() {
    let (route, token) =
        Route::from_input(input(" [::1] ", 7316, Some(" s3cret "))).expect("a valid address");
    let (again, none) = Route::from_input(input("::1", 7316, Some("  "))).expect("valid");
    assert_eq!(route.connection_id(), "ws://[::1]:7316");
    assert_eq!(route.connection_id(), again.connection_id());
    assert!(none.is_none());
    assert_eq!(
        token.as_ref().map(crate::bridge::Secret::expose),
        Some("s3cret")
    );
    let saved = serde_json::to_string(&route).expect("serializable");
    assert!(!saved.contains("s3cret"));
    assert!(!format!("{token:?} {:?}", route.dial(token.clone())).contains("s3cret"));
}

#[test]
fn addresses_that_cannot_be_dialed_are_refused() {
    for bad in [
        input("", 1, None),
        input("a/b", 1, None),
        input("a", 0, None),
    ] {
        let error = Route::from_input(bad).expect_err("refused");
        assert_eq!(error.code, "core_invalid_input");
    }
    let option = HostInput::RemoteSsh {
        target: "-oProxyCommand=x".to_owned(),
        ssh_port: None,
        daemon_port: None,
        token: "t".to_owned(),
    };
    assert!(Route::from_input(option).is_err());
}
