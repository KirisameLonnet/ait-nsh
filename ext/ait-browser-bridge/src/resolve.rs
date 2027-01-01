//! Rewriting loopback URLs of a remote host to local forwards, and back for display.
//!
//! A remote host's loopback address (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, `0.0.0.0`)
//! is always opened through a tunnel or refused: it never falls back to opening this machine's own
//! loopback service (ADR-005).

use std::future::Future;

use ait_client_core::{Core, CoreError};

use crate::address::LoopbackUrl;
use crate::error::{INVALID_INPUT, permanent};
use crate::{BridgedUrl, tunnel};

/// Resolves a host URL into an address the embedded web view can open.
///
/// Loopback addresses of a remote host are forwarded to a local `127.0.0.1:<port>` listener.
/// Local hosts and non-loopback addresses are returned unchanged. Unreadable or ambiguous
/// addresses fail with `core_invalid_input`.
pub(crate) async fn resolve_url(server_id: &str, url: &str) -> Result<BridgedUrl, CoreError> {
    resolve_with(
        server_id,
        url,
        is_local_host,
        |sid, host, port| async move {
            tunnel::forward(&sid, &host, port)
                .await
                .map(|forward| forward.local_port())
        },
    )
    .await
}

/// Maps a local forward URL (`http://127.0.0.1:<port>/...`) back to the host's logical address.
pub(crate) fn display_url(url: &str) -> String {
    display_url_with(url, tunnel::target_of)
}

/// Testable core of [`resolve_url`].
pub(crate) async fn resolve_with<F, Fut>(
    server_id: &str,
    url: &str,
    is_local: impl FnOnce(&str) -> bool,
    open_forward: F,
) -> Result<BridgedUrl, CoreError>
where
    F: FnOnce(String, String, u16) -> Fut,
    Fut: Future<Output = Result<u16, CoreError>>,
{
    let loopback =
        LoopbackUrl::read(url).map_err(|error| permanent(INVALID_INPUT, error.to_string()))?;
    let Some(loopback) = loopback else {
        return Ok(passthrough(url));
    };
    if is_local(server_id) {
        return Ok(passthrough(url));
    }
    let local_port =
        open_forward(server_id.to_owned(), loopback.host.clone(), loopback.port).await?;
    Ok(BridgedUrl {
        src: loopback.at("127.0.0.1", local_port),
        allow_origin: Some(loopback.origin_at("127.0.0.1", local_port)),
        display: loopback.at(&loopback.host, loopback.port),
        forwarded: true,
    })
}

/// Testable core of [`display_url`].
pub(crate) fn display_url_with(
    url: &str,
    target_of: impl FnOnce(u16) -> Option<(String, u16)>,
) -> String {
    let Ok(Some(loopback)) = LoopbackUrl::read(url) else {
        return url.to_owned();
    };
    if loopback.host != "127.0.0.1" {
        return url.to_owned();
    }
    match target_of(loopback.port) {
        Some((remote_host, remote_port)) => loopback.at(&remote_host, remote_port),
        None => url.to_owned(),
    }
}

fn passthrough(url: &str) -> BridgedUrl {
    BridgedUrl {
        src: url.to_owned(),
        allow_origin: None,
        display: url.to_owned(),
        forwarded: false,
    }
}

fn is_local_host(server_id: &str) -> bool {
    Core::hosts()
        .into_iter()
        .any(|host| host.server_id == server_id && host.is_local)
}

#[cfg(test)]
mod tests;
