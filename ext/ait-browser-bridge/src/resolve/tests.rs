use std::future::{Ready, ready};

use ait_client_core::CoreError;

use super::{display_url_with, resolve_with};
use crate::BridgedUrl;
use crate::error::{INVALID_INPUT, UNSUPPORTED, permanent};

fn ok_port(port: u16) -> Ready<Result<u16, CoreError>> {
    ready(Ok(port))
}

#[tokio::test]
async fn remote_loopback_urls_are_forwarded_and_restored_for_display() {
    let bridged = resolve_with(
        "srv-remote",
        "http://localhost:5173/app?tab=1#top",
        |_| false,
        |server_id, host, port| async move {
            assert_eq!(server_id, "srv-remote");
            assert_eq!(host, "localhost");
            assert_eq!(port, 5173);
            Ok(42100)
        },
    )
    .await
    .expect("forwarded");

    assert_eq!(
        bridged,
        BridgedUrl {
            src: "http://127.0.0.1:42100/app?tab=1#top".to_owned(),
            allow_origin: Some("http://127.0.0.1:42100".to_owned()),
            display: "http://localhost:5173/app?tab=1#top".to_owned(),
            forwarded: true,
        }
    );

    let restored = display_url_with(&bridged.src, |port| {
        (port == 42100).then(|| ("localhost".to_owned(), 5173))
    });
    assert_eq!(restored, bridged.display);
}

#[tokio::test]
async fn ipv6_and_https_loopback_urls_preserve_scheme_and_restore_brackets() {
    let bridged = resolve_with(
        "srv-remote",
        "https://[::1]:8443/api",
        |_| false,
        |_, host, port| async move {
            assert_eq!(host, "::1");
            assert_eq!(port, 8443);
            Ok(43001)
        },
    )
    .await
    .expect("forwarded");

    assert_eq!(bridged.src, "https://127.0.0.1:43001/api");
    assert_eq!(
        bridged.allow_origin.as_deref(),
        Some("https://127.0.0.1:43001")
    );
    assert_eq!(bridged.display, "https://[::1]:8443/api");
    assert!(bridged.forwarded);

    let restored = display_url_with(&bridged.src, |port| {
        (port == 43001).then(|| ("::1".to_owned(), 8443))
    });
    assert_eq!(restored, "https://[::1]:8443/api");
}

#[tokio::test]
async fn local_host_loopback_and_external_urls_pass_through_without_tunnel() {
    let local = resolve_with(
        "srv-local",
        "http://localhost:3000/home",
        |id| id == "srv-local",
        |_, _, _| async move { panic!("must not open tunnel for local host") },
    )
    .await
    .expect("local pass-through");
    assert!(!local.forwarded);
    assert_eq!(local.src, "http://localhost:3000/home");
    assert_eq!(local.allow_origin, None);

    let external = resolve_with(
        "srv-remote",
        "https://example.com/docs",
        |_| false,
        |_, _, _| async move { panic!("must not open tunnel for external host") },
    )
    .await
    .expect("external pass-through");
    assert!(!external.forwarded);
    assert_eq!(external.src, "https://example.com/docs");
    assert_eq!(external.display, "https://example.com/docs");
    assert_eq!(external.allow_origin, None);

    let blank = resolve_with("srv-remote", "about:blank", |_| false, |_, _, _| ok_port(1))
        .await
        .expect("about:blank");
    assert!(!blank.forwarded);
    assert_eq!(blank.src, "about:blank");
}

#[tokio::test]
async fn failed_tunnel_never_falls_back_to_local_machine() {
    let error = resolve_with(
        "srv-remote",
        "http://127.0.0.1:5173/",
        |_| false,
        |_, _, _| async { Err(permanent(UNSUPPORTED, "tunnel unavailable")) },
    )
    .await
    .expect_err("must fail closed when tunnel fails");

    assert_eq!(error.code, UNSUPPORTED);
    assert!(!error.retryable);
}

#[tokio::test]
async fn ambiguous_or_broken_loopback_spellings_are_refused() {
    for url in [
        "http://\u{ff4c}ocalhost:3000/",
        "http://localhost:0/",
        "http://127.0.0.256/",
    ] {
        let error = resolve_with("srv-remote", url, |_| false, |_, _, _| ok_port(40000))
            .await
            .expect_err(url);
        assert_eq!(error.code, INVALID_INPUT, "{url}");
    }
}

#[test]
fn display_url_leaves_unknown_ports_and_other_hosts_untouched() {
    assert_eq!(
        display_url_with("http://127.0.0.1:9999/path", |_| None),
        "http://127.0.0.1:9999/path"
    );
    assert_eq!(
        display_url_with("https://example.com/a", |_| Some((
            "localhost".into(),
            3000
        ))),
        "https://example.com/a"
    );
    assert_eq!(
        display_url_with("http://localhost:5173/", |_| Some((
            "localhost".into(),
            3000
        ))),
        "http://localhost:5173/"
    );
    assert_eq!(
        display_url_with("http://127.0.0.1:41000/x", |port| {
            (port == 41000).then(|| ("localhost".to_owned(), 80))
        }),
        "http://localhost/x"
    );
}
