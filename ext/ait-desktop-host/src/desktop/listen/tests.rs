use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use super::{DEFAULT, STANDALONE, concrete, connect_address, parse};

#[test]
fn parses_ipv4_ipv6_and_localhost() {
    assert_eq!(
        parse(DEFAULT),
        Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0))
    );
    assert_eq!(parse("  localhost:7316  "), Some(STANDALONE));
    assert_eq!(
        parse("[::1]:8080"),
        Some(SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 8080))
    );
    assert_eq!(parse("localhost:notaport"), None);
    assert_eq!(parse("127.0.0.1"), None);
    assert_eq!(parse(""), None);
}

#[test]
fn maps_unspecified_listen_addresses_to_loopback() {
    let any_v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 7316);
    assert_eq!(connect_address(any_v4), STANDALONE);

    let any_v6 = SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), 7316);
    assert_eq!(
        connect_address(any_v6),
        SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 7316)
    );

    let explicit = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)), 9000);
    assert_eq!(connect_address(explicit), explicit);
}

#[test]
fn resolves_ephemeral_port_and_keeps_explicit_port() {
    let zero = parse(DEFAULT).expect("default listen parses");
    let resolved = concrete(zero).expect("ephemeral port binds");
    assert_eq!(resolved.ip(), IpAddr::V4(Ipv4Addr::LOCALHOST));
    assert_ne!(resolved.port(), 0);

    assert_eq!(
        concrete(STANDALONE).expect("explicit port kept"),
        STANDALONE
    );
}
