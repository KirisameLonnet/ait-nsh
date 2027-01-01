//! Which addresses mean "the host's own machine", and how to write them for this device.
//!
//! A web view reads addresses by the WHATWG URL rules, which know many spellings of the loopback
//! address (`127.1`, `0x7f000001`, `LOCALHOST.`, full-width letters). Every spelling this module
//! would miss opens a server of the user's own machine in place of the host's, so it reads
//! addresses by the same rules and refuses the ones it cannot tell apart.

use std::net::{Ipv4Addr, Ipv6Addr};

use thiserror::Error;

/// Labels of a host name end at a full stop or at one of the characters browsers read as one.
const LABEL_ENDS: [char; 4] = ['.', '\u{3002}', '\u{ff0e}', '\u{ff61}'];

/// The address cannot be read, or not without doubt.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("`{0}` is not an address the browser can open")]
pub(crate) struct UnreadableAddress(String);

/// An `http` or `https` address of the machine that resolves it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LoopbackUrl {
    scheme: Scheme,
    /// `user:password@`, or nothing.
    user_info: String,
    /// The name or address as browsers write it, IPv6 without brackets.
    pub(crate) host: String,
    /// The port, the scheme's own when none was written.
    pub(crate) port: u16,
    /// Path, query and fragment.
    rest: String,
}

/// The schemes of web pages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Scheme {
    Http,
    Https,
}

impl Scheme {
    const fn name(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::Https => "https",
        }
    }

    const fn default_port(self) -> u16 {
        match self {
            Self::Http => 80,
            Self::Https => 443,
        }
    }
}

impl LoopbackUrl {
    /// Reads an address.
    ///
    /// # Arguments
    ///
    /// * `url` - An absolute address, as typed or as a page gave it.
    ///
    /// # Returns
    ///
    /// `None` when it names another machine, or is not of the web.
    ///
    /// # Errors
    ///
    /// [`UnreadableAddress`] when browsers would refuse it, or might read another host than this
    /// function does.
    pub(crate) fn read(url: &str) -> Result<Option<Self>, UnreadableAddress> {
        let unreadable = || UnreadableAddress(url.to_owned());
        // Browsers drop these before they read anything.
        let cleaned: String = url
            .trim_matches(|c: char| c <= ' ')
            .chars()
            .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
            .collect();
        let Some((scheme, after)) = split_scheme(&cleaned) else {
            return Ok(None);
        };
        let after = after.trim_start_matches(['/', '\\']);
        let end = after.find(['/', '\\', '?', '#']).unwrap_or(after.len());
        let (authority, rest) = after.split_at(end);
        // User info ends at the last `@`: `http://good.com@localhost/` is `localhost`.
        let (user_info, host_port) =
            authority.split_at(authority.rfind('@').map_or(0, |index| index + 1));
        let (host, port) = split_port(host_port, scheme).ok_or_else(unreadable)?;
        let Some(host) = loopback_host(host).map_err(|()| unreadable())? else {
            return Ok(None);
        };
        Ok(Some(Self {
            scheme,
            user_info: user_info.to_owned(),
            host,
            port,
            rest: if rest.starts_with('/') {
                rest.to_owned()
            } else {
                format!("/{}", rest.strip_prefix('\\').unwrap_or(rest))
            },
        }))
    }

    /// `scheme://host:port` of another host and port, without the scheme's own port.
    pub(crate) fn origin_at(&self, host: &str, port: u16) -> String {
        format!("{}://{}", self.scheme.name(), self.authority(host, port))
    }

    /// This address at another host and port.
    pub(crate) fn at(&self, host: &str, port: u16) -> String {
        format!(
            "{}://{}{}{}",
            self.scheme.name(),
            self.user_info,
            self.authority(host, port),
            self.rest
        )
    }

    fn authority(&self, host: &str, port: u16) -> String {
        let host = bracketed(host);
        if port == self.scheme.default_port() {
            host
        } else {
            format!("{host}:{port}")
        }
    }
}

/// The host as it stands in an address: IPv6 goes in brackets.
fn bracketed(host: &str) -> String {
    if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_owned()
    }
}

fn split_scheme(url: &str) -> Option<(Scheme, &str)> {
    let (name, after) = url.split_once(':')?;
    if name.eq_ignore_ascii_case("http") {
        Some((Scheme::Http, after))
    } else if name.eq_ignore_ascii_case("https") {
        Some((Scheme::Https, after))
    } else {
        None
    }
}

fn split_port(host_port: &str, scheme: Scheme) -> Option<(&str, u16)> {
    let host_end = if host_port.starts_with('[') {
        host_port.find(']')? + 1
    } else {
        host_port.find(':').unwrap_or(host_port.len())
    };
    let (host, port) = host_port.split_at(host_end);
    let digits = match port.strip_prefix(':') {
        Some(digits) => digits,
        None if port.is_empty() => "",
        None => return None,
    };
    if digits.is_empty() {
        return Some((host, scheme.default_port()));
    }
    if !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    digits
        .parse()
        .ok()
        .filter(|port| *port != 0)
        .map(|port| (host, port))
}

/// The host in its usual spelling when it is the machine itself, `None` when it is another.
///
/// `0.0.0.0` and `::` count: servers print them when they listen everywhere, and a browser that
/// opens them reaches its own machine.
///
/// # Arguments
///
/// * `host` - The host of an address, IPv6 in brackets.
///
/// # Errors
///
/// When no browser takes it, or it may be another spelling of a loopback name.
pub(crate) fn loopback_host(host: &str) -> Result<Option<String>, ()> {
    if let Some(inner) = host.strip_prefix('[') {
        let address: Ipv6Addr = inner
            .strip_suffix(']')
            .and_then(|inner| inner.parse().ok())
            .ok_or(())?;
        let mapped = address.to_ipv4_mapped();
        let own =
            address.is_loopback() || address.is_unspecified() || mapped.is_some_and(is_own_ipv4);
        return Ok(own.then(|| address.to_string()));
    }
    let decoded = percent_decoded(host).ok_or(())?;
    let name = decoded.to_lowercase();
    let name = name.strip_suffix(LABEL_ENDS).unwrap_or(&name);
    let last = name.rsplit(LABEL_ENDS).next().unwrap_or_default();
    if last.is_empty() {
        return Err(());
    }
    if !last.is_ascii() {
        // Compatibility letters (full-width, circled, mathematical) turn into ASCII ones, so a
        // label made of nothing else may well be `localhost` or a number.
        return if last.chars().any(stays_non_ascii) {
            Ok(None)
        } else {
            Err(())
        };
    }
    if last.contains(|c: char| c.is_ascii_control() || " #/<>?@[\\]^|%:".contains(c)) {
        return Err(());
    }
    if last == "localhost" {
        return Ok(Some(name.replace(LABEL_ENDS, ".")));
    }
    if is_number(last) {
        let address = read_ipv4(name).ok_or(())?;
        return Ok(is_own_ipv4(address).then(|| address.to_string()));
    }
    Ok(None)
}

fn is_own_ipv4(address: Ipv4Addr) -> bool {
    address.is_loopback() || address.is_unspecified()
}

fn percent_decoded(host: &str) -> Option<String> {
    if !host.contains('%') {
        return Some(host.to_owned());
    }
    let mut bytes = Vec::with_capacity(host.len());
    let mut parts = host.split('%');
    bytes.extend(parts.next()?.bytes());
    for part in parts {
        let digits = part.get(..2)?;
        if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        bytes.push(u8::from_str_radix(digits, 16).ok()?);
        bytes.extend(part[2..].bytes());
    }
    String::from_utf8(bytes).ok()
}

/// Letters of scripts whose characters never become ASCII when a name is normalized.
fn stays_non_ascii(c: char) -> bool {
    matches!(
        c,
        '\u{df}'..='\u{17e}'
            | '\u{370}'..='\u{1cff}'
            | '\u{1e00}'..='\u{1eff}'
            | '\u{3041}'..='\u{30ff}'
            | '\u{3400}'..='\u{9fff}'
            | '\u{ac00}'..='\u{d7a3}'
    )
}

/// Whether a browser reads the whole name as an IPv4 address because of this last label.
fn is_number(label: &str) -> bool {
    label.bytes().all(|byte| byte.is_ascii_digit())
        || label
            .strip_prefix("0x")
            .is_some_and(|digits| digits.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

/// Reads an address of one to four numbers, decimal, octal (`0177`) or hexadecimal (`0x7f`); the
/// last number fills all bytes that are left.
fn read_ipv4(name: &str) -> Option<Ipv4Addr> {
    let numbers = name
        .split('.')
        .map(read_number)
        .collect::<Option<Vec<u32>>>()?;
    let (last, leading) = numbers.split_last()?;
    if leading.len() > 3 || leading.iter().any(|number| *number > 0xff) {
        return None;
    }
    let last_bits = 32 - 8 * u32::try_from(leading.len()).ok()?;
    if last_bits < 32 && *last >= 1 << last_bits {
        return None;
    }
    let high = leading
        .iter()
        .zip([24, 16, 8])
        .fold(0, |address, (number, shift)| address | number << shift);
    Some(Ipv4Addr::from_bits(high | last))
}

fn read_number(text: &str) -> Option<u32> {
    let (digits, radix) = if let Some(hex) = text.strip_prefix("0x") {
        (hex, 16)
    } else if text.len() > 1 && text.starts_with('0') {
        (&text[1..], 8)
    } else {
        (text, 10)
    };
    match digits {
        "" if radix == 16 => Some(0),
        // `from_str_radix` takes a sign, an address does not.
        _ if digits.starts_with('+') => None,
        _ => u32::from_str_radix(digits, radix).ok(),
    }
}

#[cfg(test)]
mod tests;
