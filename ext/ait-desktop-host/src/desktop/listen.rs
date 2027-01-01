//! The addresses a daemon listens on and is reached at.

use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener};

/// Loopback, on a port the system picks.
pub const DEFAULT: &str = "127.0.0.1:0";
/// Where a daemon started by hand or as a service listens.
pub const STANDALONE: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 7316);

/// Reads `<ip>:<port>`; `localhost` stands for `127.0.0.1`.
pub fn parse(text: &str) -> Option<SocketAddr> {
    let text = text.trim();
    match text.strip_prefix("localhost:") {
        Some(port) => Some(SocketAddr::new(
            Ipv4Addr::LOCALHOST.into(),
            port.parse().ok()?,
        )),
        None => text.parse().ok(),
    }
}

/// Where a client on this machine reaches a daemon that listens on `listen`.
pub fn connect_address(listen: SocketAddr) -> SocketAddr {
    let ip = match listen.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => Ipv4Addr::LOCALHOST.into(),
        IpAddr::V6(ip) if ip.is_unspecified() => Ipv6Addr::LOCALHOST.into(),
        ip => ip,
    };
    SocketAddr::new(ip, listen.port())
}

/// Replaces port zero by a free port, so that a daemon that restarts itself keeps its address.
/// Another process may still take the port first; the daemon then fails to bind and says so.
pub fn concrete(listen: SocketAddr) -> io::Result<SocketAddr> {
    if listen.port() != 0 {
        return Ok(listen);
    }
    TcpListener::bind(listen)?.local_addr()
}

#[cfg(test)]
mod tests;
