//! The browser sign-in (PKCE) and what a login token says. Behaviour of
//! `account-browser-login.ts` and `account-session.ts`.

use serde_json::Value;
use url::Url;

use super::center::is_loopback;
use crate::CoreError;
use crate::time::{base64_decode, base64url_encode, sha256};

/// The code challenge of a verifier (`S256`).
pub(crate) fn challenge(verifier: &str) -> String {
    base64url_encode(&sha256(verifier.as_bytes()))
}

/// Whether the app may be sent back to `redirect_uri`.
pub(crate) fn checked_redirect(redirect_uri: &str) -> Result<Url, CoreError> {
    let invalid = || CoreError::invalid_input("`redirectUri` cannot receive a sign-in.");
    let url = Url::parse(redirect_uri).map_err(|_| invalid())?;
    let scheme = url.scheme();
    if matches!(
        scheme,
        "javascript" | "data" | "file" | "blob" | "about" | "vbscript"
    ) || (scheme == "http" && !is_loopback(&url))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

/// What the browser came back with.
pub(crate) enum Callback {
    Code(String),
    Refused(String),
}

/// Accepts only the address and `state` of this attempt.
pub(crate) fn parse_callback(address: &str, redirect: &Url, state: &str) -> Option<Callback> {
    let url = Url::parse(address).ok()?;
    if url.scheme() != redirect.scheme()
        || url.host_str() != redirect.host_str()
        || url.port_or_known_default() != redirect.port_or_known_default()
        || url.path() != redirect.path()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let all = |name: &str| {
        url.query_pairs()
            .filter(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
            .collect::<Vec<_>>()
    };
    if all("state") != [state] {
        return None;
    }
    let (codes, errors) = (all("code"), all("error"));
    match (codes.as_slice(), errors.as_slice()) {
        ([code], [])
            if code.len() == 64 && code.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) =>
        {
            Some(Callback::Code(code.clone()))
        }
        ([], [error])
            if (1..=80).contains(&error.len())
                && error.bytes().all(|b| b.is_ascii_lowercase() || b == b'_') =>
        {
            Some(Callback::Refused(error.clone()))
        }
        _ => None,
    }
}

/// What a refused sign-in tells the user.
pub(crate) fn refusal(code: &str) -> CoreError {
    let message = match code {
        "account_expired" => {
            "Your account has expired. Contact your administrator to renew access."
        }
        "contact_verification_required" => {
            "Bind and verify your phone number or email in the account center, then sign in again."
        }
        "email_verification_required" => {
            "Bind and verify your email in the account center, then sign in again."
        }
        "account_link_required" => {
            "This email has an existing AIT account. Sign in to the web console with its original password and link unified login in Settings."
        }
        "authing_cancelled" => "Sign-in cancelled.",
        "authing_unavailable" => "The sign-in service is temporarily unavailable. Try again later.",
        _ => "Sign-in did not complete. Start a new sign-in from AIT.",
    };
    CoreError::new(code, message, false)
}

/// Unverified hints of an OIDC login, for scheduling renewal; the center checks every bearer.
#[derive(PartialEq, Eq)]
pub(crate) struct Oidc {
    pub(crate) subject: String,
    pub(crate) session: String,
    pub(crate) expires_ms: u64,
}

pub(crate) fn oidc(token: &str) -> Option<Oidc> {
    let payload = token.split('.').nth(1)?.replace('-', "+").replace('_', "/");
    let claims: Value = serde_json::from_slice(&base64_decode(&payload)?).ok()?;
    let text = |key: &str| {
        claims
            .get(key)?
            .as_str()
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let expires = claims.get("exp")?.as_u64().filter(|exp| *exp > 0)?;
    Some(Oidc {
        subject: text("sub")?,
        session: text("oidc_session")?,
        expires_ms: expires.checked_mul(1000)?,
    })
}
