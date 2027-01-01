use serde_json::json;

use super::command::TabArgs;
use super::result::{BrowserErrorCode, BrowserResult};
use super::*;

const TAB: &str = "0b5a0c3e-6f0e-4b43-9a55-2f7f3f6a1c11";

fn tab(id: &str) -> BrowserId {
    BrowserId::try_from(id.to_owned()).expect("a valid id")
}

#[test]
fn tabs_have_a_uuid_or_an_old_id() {
    assert!(BrowserId::try_from(BrowserId::generate().as_str().to_owned()).is_ok());
    assert_eq!(tab("1767225600000-a1b2c3").as_str(), "1767225600000-a1b2c3");
    for id in [
        "",
        "1",
        "0b5a0c3e-6f0e-1b43-9a55-2f7f3f6a1c11",
        "0b5a0c3e6f0e4b439a552f7f3f6a1c11",
        "17672256-a1",
        "1767225600000-",
        "1767225600000-xyz",
    ] {
        assert_eq!(
            BrowserId::try_from(id.to_owned()),
            Err(InvalidField::BrowserId)
        );
    }
}

#[test]
fn references_and_addresses_are_checked() {
    assert_eq!(ElementRef::new(12).as_str(), "@e12");
    for reference in ["", "@e", "e12", "@e1x", "@e-1"] {
        assert!(
            ElementRef::try_from(reference.to_owned()).is_err(),
            "{reference}"
        );
    }
    let url = HttpUrl::try_from("https://example.com/a".to_owned()).expect("valid");
    assert_eq!(url.as_str(), "https://example.com/a");
    for url in [
        "",
        "example.com",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "http://",
    ] {
        assert!(HttpUrl::try_from(url.to_owned()).is_err(), "{url}");
    }
}

#[test]
fn a_host_registers_what_it_can_do() {
    let host = RegisterBrowserHost::new("desktop", true, vec![CommandName::ListTabs]);
    assert_eq!(
        serde_json::to_value(host.expect("valid")).expect("serializes"),
        json!({
            "hostKind": "desktop", "workspaceScoped": true, "supportedCommands": ["list_tabs"],
        })
    );
    let nothing = RegisterBrowserHost::new("desktop", false, Vec::new());
    assert_eq!(nothing, Err(InvalidField::Empty));
}

#[test]
fn an_answer_must_fit_its_call() {
    let request: ExecuteRequest = serde_json::from_value(json!({
        "requestId": "r", "workspaceId": "w",
        "command": {"command": "reload", "args": {"browserId": TAB}},
    }))
    .expect("reads");
    assert_eq!(
        request.command,
        BrowserCommand::Reload(TabArgs {
            browser_id: tab(TAB)
        })
    );
    let success = |result| ExecuteResponse::Success {
        result,
        dialogs: Vec::new(),
    };
    let browser_id = tab(TAB);
    assert!(request.accepts(&success(BrowserResult::Reload {
        browser_id: browser_id.clone()
    })));
    assert!(!request.accepts(&success(BrowserResult::Back { browser_id })));
    let browser_id = BrowserId::generate();
    assert!(!request.accepts(&success(BrowserResult::Reload { browser_id })));
    let failure = ExecuteResponse::failure(BrowserErrorCode::Timeout, "Too slow", true);
    assert!(request.accepts(&failure));
}

#[test]
fn unknown_fields_of_a_call_are_refused() {
    let call = json!({"requestId": "r", "command": {"command": "list_tabs"}, "sudo": true});
    assert!(serde_json::from_value::<ExecuteRequest>(call).is_err());
}
