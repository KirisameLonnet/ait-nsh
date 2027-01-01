//! Cross-platform wall-clock milliseconds, async sleep, and lightweight crypto/encoding helpers.
//!
//! Keeps `ait-client-core` free of extra Cargo dependencies while running identically on native
//! and `wasm32-unknown-unknown` targets.

use std::collections::BTreeMap;
use std::time::Duration;

/// Returns current Unix epoch time in milliseconds as `f64` (matching JS `Date.now()`).
#[must_use]
pub(crate) fn now_ms() -> f64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0.0, |dur| dur.as_secs_f64() * 1000.0)
    }
    #[cfg(target_arch = "wasm32")]
    {
        js_sys::Date::now()
    }
}

/// Returns current Unix epoch time in whole seconds.
#[must_use]
#[expect(dead_code, reason = "for the web client or tests; not wired yet")]
pub(crate) fn now_secs() -> u64 {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "Unix epoch seconds are non-negative and fit in u64"
    )]
    {
        (now_ms() / 1000.0).max(0.0) as u64
    }
}

/// Formats an epoch millisecond timestamp as an RFC 3339 UTC string (`YYYY-MM-DDTHH:MM:SS.sssZ`).
#[must_use]
pub(crate) fn format_rfc3339(ms: f64) -> String {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "epoch milliseconds are clamped to non-negative before truncation"
    )]
    let total_ms = ms.max(0.0) as u64;
    let secs = total_ms / 1000;
    let millis = total_ms % 1000;
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Parses an RFC 3339 timestamp string (`YYYY-MM-DDTHH:MM:SS[.fff](Z|+HH:MM|-HH:MM)`) into epoch
/// milliseconds, or `None` if malformed.
#[must_use]
pub(crate) fn parse_rfc3339_ms(text: &str) -> Option<f64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    let year: i64 = text.get(0..4)?.parse().ok()?;
    if bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
        return None;
    }
    let month: u32 = text.get(5..7)?.parse().ok()?;
    let day: u32 = text.get(8..10)?.parse().ok()?;
    if !matches!(bytes.get(10), Some(b'T' | b't' | b' ')) {
        return None;
    }
    let hour: u32 = text.get(11..13)?.parse().ok()?;
    if bytes.get(13) != Some(&b':') || bytes.get(16) != Some(&b':') {
        return None;
    }
    let minute: u32 = text.get(14..16)?.parse().ok()?;
    let second: u32 = text.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }

    let mut rest = text.get(19..)?;
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        if digits_len == 0 {
            return None;
        }
        let frac = &after_dot[..digits_len];
        let mut padded = [b'0'; 3];
        for (idx, b) in frac.bytes().take(3).enumerate() {
            padded[idx] = b;
        }
        millis = std::str::from_utf8(&padded).ok()?.parse().ok()?;
        rest = &after_dot[digits_len..];
    }

    let tz_offset_secs: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6
        && matches!(rest.as_bytes()[0], b'+' | b'-')
        && rest.as_bytes()[3] == b':'
    {
        let sign: i64 = if rest.as_bytes()[0] == b'+' { 1 } else { -1 };
        let tz_h: i64 = rest[1..3].parse().ok()?;
        let tz_m: i64 = rest[4..6].parse().ok()?;
        sign * (tz_h * 3600 + tz_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + i64::from(hour) * 3600 + i64::from(minute) * 60 + i64::from(second)
        - tz_offset_secs;
    #[expect(
        clippy::cast_precision_loss,
        reason = "epoch milliseconds fit cleanly in IEEE-754 f64 safe integer range"
    )]
    Some((secs * 1000 + millis) as f64)
}

/// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
fn civil_from_days(days_since_epoch: u64) -> (i64, u32, u32) {
    let z = i64::try_from(days_since_epoch).unwrap_or(0) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "month is in 1..=12 and day is in 1..=31"
    )]
    (year, m as u32, d as u32)
}

/// Inverse of [`civil_from_days`].
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(month);
    let d = i64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Cross-platform async timer sleep.
pub(crate) async fn sleep(duration: Duration) {
    if nsh_core::prelude::try_os().is_some() {
        nsh_core::prelude::timer(duration).await;
        return;
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        tokio::time::sleep(duration).await;
    }
    #[cfg(target_arch = "wasm32")]
    {
        use wasm_bindgen::JsCast as _;
        use wasm_bindgen::closure::Closure;
        let ms = i32::try_from(duration.as_millis()).unwrap_or(i32::MAX);
        let promise = js_sys::Promise::new(&mut |resolve, _reject| {
            if let Some(window) = web_sys::window() {
                let cb = Closure::once(move || {
                    let _ = resolve.call0(&wasm_bindgen::JsValue::NULL);
                });
                let _ = window.set_timeout_with_callback_and_timeout_and_arguments_0(
                    cb.as_ref().unchecked_ref(),
                    ms,
                );
                cb.forget();
            } else {
                let _ = resolve.call0(&wasm_bindgen::JsValue::NULL);
            }
        });
        let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
    }
}

/// Runs a `!Send` task until it ends: on the core's pool, which `Core.start` drives, or on the
/// test's local executor.
pub(crate) fn spawn_local(future: impl std::future::Future<Output = ()> + 'static) {
    if let Err(future) = crate::tasks::spawn(Box::pin(future)) {
        #[cfg(not(target_arch = "wasm32"))]
        tokio::task::spawn_local(future);
        #[cfg(target_arch = "wasm32")]
        wasm_bindgen_futures::spawn_local(future);
    }
}

/// Computes SHA-256 digest of `data` (pure Rust FIPS 180-4 on wasm32, `sha2` crate on native).
#[must_use]
pub(crate) fn sha256(data: &[u8]) -> [u8; 32] {
    #[cfg(not(target_arch = "wasm32"))]
    {
        use sha2::{Digest as _, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(data);
        hasher.finalize().into()
    }
    #[cfg(target_arch = "wasm32")]
    {
        sha256_portable(data)
    }
}

#[cfg(any(target_arch = "wasm32", test))]
#[cfg_attr(
    test,
    expect(
        clippy::too_many_lines,
        reason = "one state machine step; split with its protocol fixes"
    )
)]
#[expect(clippy::many_single_char_names, reason = "the names of the standard")]
pub(crate) fn sha256_portable(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a_2f98,
        0x7137_4491,
        0xb5c0_fbcf,
        0xe9b5_dba5,
        0x3956_c25b,
        0x59f1_11f1,
        0x923f_82a4,
        0xab1c_5ed5,
        0xd807_aa98,
        0x1283_5b01,
        0x2431_85be,
        0x550c_7dc3,
        0x72be_5d74,
        0x80de_b1fe,
        0x9bdc_06a7,
        0xc19b_f174,
        0xe49b_69c1,
        0xefbe_4786,
        0x0fc1_9dc6,
        0x240c_a1cc,
        0x2de9_2c6f,
        0x4a74_84aa,
        0x5cb0_a9dc,
        0x76f9_88da,
        0x983e_5152,
        0xa831_c66d,
        0xb003_27c8,
        0xbf59_7fc7,
        0xc6e0_0bf3,
        0xd5a7_9147,
        0x06ca_6351,
        0x1429_2967,
        0x27b7_0a85,
        0x2e1b_2138,
        0x4d2c_6dfc,
        0x5338_0d13,
        0x650a_7354,
        0x766a_0abb,
        0x81c2_c92e,
        0x9272_2c85,
        0xa2bf_e8a1,
        0xa81a_664b,
        0xc24b_8b70,
        0xc76c_51a3,
        0xd192_e819,
        0xd699_0624,
        0xf40e_3585,
        0x106a_a070,
        0x19a4_c116,
        0x1e37_6c08,
        0x2748_774c,
        0x34b0_bcb5,
        0x391c_0cb3,
        0x4ed8_aa4a,
        0x5b9c_ca4f,
        0x682e_6ff3,
        0x748f_82ee,
        0x78a5_636f,
        0x84c8_7814,
        0x8cc7_0208,
        0x90be_fffa,
        0xa450_6ceb,
        0xbef9_a3f7,
        0xc671_78f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09_e667,
        0xbb67_ae85,
        0x3c6e_f372,
        0xa54f_f53a,
        0x510e_527f,
        0x9b05_688c,
        0x1f83_d9ab,
        0x5be0_cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.as_chunks::<64>().0 {
        let mut w = [0_u32; 64];
        for (idx, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
            w[idx] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        let deltas = [a, b, c, d, e, f, g, hh];
        for (slot, delta) in h.iter_mut().zip(deltas) {
            *slot = slot.wrapping_add(delta);
        }
    }

    let mut out = [0_u8; 32];
    for (idx, word) in h.iter().enumerate() {
        out[idx * 4..idx * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Encodes bytes as standard base64 (RFC 4648).
#[must_use]
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    encode_b64_alphabet(
        bytes,
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
        true,
    )
}

/// Encodes bytes as URL-safe base64 without padding (RFC 4648 §5, used for PKCE).
#[must_use]
pub(crate) fn base64url_encode(bytes: &[u8]) -> String {
    encode_b64_alphabet(
        bytes,
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
        false,
    )
}

fn encode_b64_alphabet(bytes: &[u8], alphabet: &[u8; 64], pad: bool) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = chunk.get(1).copied().map_or(0, u32::from);
        let b2 = chunk.get(2).copied().map_or(0, u32::from);
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(char::from(alphabet[((n >> 18) & 0x3f) as usize]));
        out.push(char::from(alphabet[((n >> 12) & 0x3f) as usize]));
        if chunk.len() > 1 {
            out.push(char::from(alphabet[((n >> 6) & 0x3f) as usize]));
        } else if pad {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(char::from(alphabet[(n & 0x3f) as usize]));
        } else if pad {
            out.push('=');
        }
    }
    out
}

/// Decodes standard or URL-safe base64 (with or without padding).
#[must_use]
pub(crate) fn base64_decode(input: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() {
        return Some(Vec::new());
    }
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    let mut saw_pad = false;
    for byte in clean {
        if byte == b'=' {
            saw_pad = true;
            continue;
        }
        if saw_pad {
            return None;
        }
        let val = match byte {
            b'A'..=b'Z' => u32::from(byte - b'A'),
            b'a'..=b'z' => u32::from(byte - b'a' + 26),
            b'0'..=b'9' => u32::from(byte - b'0' + 52),
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

/// Percent-encodes a query component per RFC 3986 unreserved characters.
#[must_use]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
pub(crate) fn percent_encode(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(char::from(byte));
        } else {
            out.push('%');
            out.push(char::from(HEX[usize::from(byte >> 4)]));
            out.push(char::from(HEX[usize::from(byte & 0x0f)]));
        }
    }
    out
}

/// Percent-decodes a query component (`+` treated as space or `%XX`).
#[must_use]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
pub(crate) fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                let hi = hex_val(*bytes.get(i + 1)?)?;
                let lo = hex_val(*bytes.get(i + 2)?)?;
                out.push((hi << 4) | lo);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

#[cfg_attr(
    not(test),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
const fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Parsed URL parts without requiring the `url` crate directly in `ait-client-core`.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
pub(crate) struct ParsedUrl {
    /// Lowercase scheme (e.g. `https`, `http`, `ait`).
    pub scheme: String,
    /// Authority host:port (excluding userinfo).
    pub host_port: String,
    /// Lowercase host without port or brackets.
    pub host: String,
    /// Whether userinfo (`user@`) was present.
    pub has_credentials: bool,
    /// Path component (always starting with `/` for hierarchical URLs, or empty).
    pub path: String,
    /// Query pairs in appearance order.
    pub query: Vec<(String, String)>,
    /// Fragment after `#`, if present.
    pub fragment: Option<String>,
}

impl ParsedUrl {
    /// Parses an absolute URL into scheme, authority, path, query, and fragment.
    #[must_use]
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let colon = raw.find(':')?;
        let scheme = raw[..colon].to_ascii_lowercase();
        if scheme.is_empty()
            || !scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
        {
            return None;
        }
        let after_scheme = &raw[colon + 1..];
        let (before_frag, fragment) = match after_scheme.find('#') {
            Some(idx) => (
                &after_scheme[..idx],
                Some(after_scheme[idx + 1..].to_owned()),
            ),
            None => (after_scheme, None),
        };
        let (before_query, query_str) = match before_frag.find('?') {
            Some(idx) => (&before_frag[..idx], Some(&before_frag[idx + 1..])),
            None => (before_frag, None),
        };

        let (authority, path) = if let Some(rest) = before_query.strip_prefix("//") {
            match rest.find('/') {
                Some(idx) => (&rest[..idx], &rest[idx..]),
                None => (rest, "/"),
            }
        } else {
            ("", before_query)
        };

        let (has_credentials, host_port_raw) = match authority.rsplit_once('@') {
            Some((_userinfo, hp)) => (true, hp),
            None => (false, authority),
        };
        let host_port = host_port_raw.to_ascii_lowercase();
        let host = if let Some(rest) = host_port.strip_prefix('[') {
            rest.split(']').next().unwrap_or_default().to_owned()
        } else {
            host_port.split(':').next().unwrap_or_default().to_owned()
        };

        let mut query = Vec::new();
        if let Some(qs) = query_str
            && !qs.is_empty()
        {
            for pair in qs.split('&') {
                let (k, v) = match pair.split_once('=') {
                    Some((k, v)) => (percent_decode(k)?, percent_decode(v)?),
                    None => (percent_decode(pair)?, String::new()),
                };
                query.push((k, v));
            }
        }

        Some(Self {
            scheme,
            host_port,
            host,
            has_credentials,
            path: path.to_owned(),
            query,
            fragment,
        })
    }

    /// Returns all query parameter values matching `key`.
    #[must_use]
    #[cfg_attr(
        test,
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn query_all(&self, key: &str) -> Vec<&str> {
        self.query
            .iter()
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
            .collect()
    }

    /// Whether the host points to the local loopback interface.
    #[must_use]
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn is_loopback(&self) -> bool {
        self.host == "localhost"
            || self.host == "::1"
            || self.host == "127.0.0.1"
            || self.host.starts_with("127.")
    }
}

/// Converts a query parameter map into an encoded query string.
#[must_use]
#[expect(dead_code, reason = "for the web client or tests; not wired yet")]
pub(crate) fn encode_query(params: &BTreeMap<&str, &str>) -> String {
    params
        .iter()
        .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
        .collect::<Vec<_>>()
        .join("&")
}

/// A random secret for a sign-in's `state` and verifier: 32 bytes as 64 lowercase hex digits,
/// the form the original client sends.
#[must_use]
pub(crate) fn random_secret() -> String {
    let mut bytes = [0_u8; 32];
    let a = uuid::Uuid::new_v4();
    let b = uuid::Uuid::new_v4();
    bytes[..16].copy_from_slice(a.as_bytes());
    bytes[16..].copy_from_slice(b.as_bytes());
    let mut secret = String::with_capacity(64);
    for byte in bytes {
        for digit in [byte >> 4, byte & 0xf] {
            secret.push(char::from(b"0123456789abcdef"[usize::from(digit)]));
        }
    }
    secret
}

/// Races `future` against a `duration` timeout on both native and `wasm32`.
///
/// Returns `Ok(output)` if `future` completes first, or `Err(())` if the timeout elapses first.
pub(crate) async fn timeout<F: std::future::Future>(
    duration: Duration,
    future: F,
) -> Result<F::Output, ()> {
    let mut future = std::pin::pin!(future);
    let mut timer = std::pin::pin!(sleep(duration));
    std::future::poll_fn(|cx| {
        if let std::task::Poll::Ready(out) = future.as_mut().poll(cx) {
            return std::task::Poll::Ready(Ok(out));
        }
        if timer.as_mut().poll(cx).is_ready() {
            return std::task::Poll::Ready(Err(()));
        }
        std::task::Poll::Pending
    })
    .await
}

#[cfg(test)]
mod tests;
