//! The desktop's way back from the browser: a listener bound only to loopback, open while one
//! sign-in waits. Behaviour of `account-browser-login.ts`.

use std::rc::Rc;
use std::task::Poll;
use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use url::Url;

use super::AccountRuntime;
use super::login;
use crate::{CoreError, LoginRequest, time};

const CALLBACK_PATH: &str = "/auth/callback";
/// The longest request head read from the browser.
const MAX_HEAD: usize = 8 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(5);

fn unavailable() -> CoreError {
    CoreError::new(
        "core_login_callback",
        "Could not start the local sign-in callback.",
        true,
    )
}

impl AccountRuntime {
    /// Starts a sign-in whose callback is an address of this machine, and waits for it.
    pub(crate) async fn begin_loopback_login(self: &Rc<Self>) -> Result<LoginRequest, CoreError> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| unavailable())?;
        let port = listener.local_addr().map_err(|_| unavailable())?.port();
        let redirect = Url::parse(&format!("http://127.0.0.1:{port}{CALLBACK_PATH}"))
            .map_err(|_| unavailable())?;
        let request = self.begin_login(redirect.as_str()).await?;
        let state = Url::parse(&request.url)
            .ok()
            .and_then(|url| {
                url.query_pairs()
                    .find(|(key, _)| key == "state")
                    .map(|(_, value)| value.into_owned())
            })
            .ok_or_else(unavailable)?;
        let account = Rc::downgrade(self);
        let changed = self.changed.clone();
        let (attempt, _) = self.waiting_login();
        time::spawn_local(async move {
            loop {
                let version = changed.version();
                // Cancelled, timed out or replaced: the listener closes.
                match account.upgrade() {
                    Some(account) if account.waiting_login() == (attempt, true) => {}
                    _ => return,
                }
                let mut over = std::pin::pin!(changed.after(version));
                let accepted = std::future::poll_fn(|cx| {
                    if let Poll::Ready(accepted) = listener.poll_accept(cx) {
                        return Poll::Ready(accepted.ok().map(|(stream, _)| stream));
                    }
                    over.as_mut().poll(cx).map(|()| None)
                })
                .await;
                let Some(stream) = accepted else { continue };
                let Some(address) = answer(stream, &redirect, &state).await else {
                    continue;
                };
                if let Some(account) = account.upgrade() {
                    // The outcome is the account's view: signed in, or `error`.
                    let _ = account.complete_login(&address).await;
                }
                return;
            }
        });
        Ok(request)
    }
}

/// Answers one request; the address, when it is this attempt's callback.
async fn answer(mut stream: TcpStream, redirect: &Url, state: &str) -> Option<String> {
    let head = time::timeout(READ_TIMEOUT, async {
        let mut head = Vec::new();
        let mut chunk = [0_u8; 1024];
        while !head.windows(4).any(|window| window == b"\r\n\r\n") {
            let read = stream
                .read(&mut chunk)
                .await
                .ok()
                .filter(|read| *read > 0)?;
            head.extend_from_slice(&chunk[..read]);
            if head.len() > MAX_HEAD {
                return None;
            }
        }
        String::from_utf8(head).ok()
    })
    .await
    .ok()??;
    let mut line = head.lines().next()?.split(' ');
    let address = (line.next() == Some("GET"))
        .then(|| line.next())
        .flatten()
        .filter(|target| target.starts_with('/'))
        .map(|target| format!("http://{}{target}", redirect.authority()))
        .filter(|address| login::parse_callback(address, redirect, state).is_some());
    let (status, body) = if address.is_some() {
        (
            "200 OK",
            "Return to AIT to continue. You can close this browser tab.",
        )
    } else {
        ("400 Bad Request", "Invalid sign-in callback.")
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'none'\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    // The browser may already be gone; the callback counts all the same.
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    address
}
