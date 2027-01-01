use super::LoopbackUrl;

fn target(url: &str) -> Option<(String, u16)> {
    LoopbackUrl::read(url)
        .expect("a readable address")
        .map(|url| (url.host, url.port))
}

fn is_unreadable(url: &str) -> bool {
    LoopbackUrl::read(url).is_err()
}

#[test]
fn every_spelling_of_the_own_machine_is_found() {
    for (url, host, port) in [
        ("http://localhost:5173/a?b#c", "localhost", 5173),
        ("http://LOCALHOST.:5173", "localhost", 5173),
        ("https://localhost", "localhost", 443),
        ("http://app.localhost:3000/", "app.localhost", 3000),
        (
            "http://\u{4f8b}\u{3002}localhost:3000/",
            "\u{4f8b}.localhost",
            3000,
        ),
        ("http://127.0.0.1:80/", "127.0.0.1", 80),
        ("http://127.1:3000/", "127.0.0.1", 3000),
        ("http://127.8.9.10:3000/", "127.8.9.10", 3000),
        ("http://2130706433:3000/", "127.0.0.1", 3000),
        ("http://0x7f.1:3000/", "127.0.0.1", 3000),
        ("http://0177.0.0.1:3000/", "127.0.0.1", 3000),
        ("http://0.0.0.0:3000/", "0.0.0.0", 3000),
        ("http://0:3000/", "0.0.0.0", 3000),
        ("http://[::1]:3000/", "::1", 3000),
        ("http://[0:0:0:0:0:0:0:1]:3000/", "::1", 3000),
        ("http://[::]:3000/", "::", 3000),
        ("http://[::ffff:127.0.0.1]:3000/", "::ffff:127.0.0.1", 3000),
        ("http://good.com@localhost:3000/", "localhost", 3000),
        ("http://loc%61lhost:3000/", "localhost", 3000),
        ("  ht\ttp:\\\\localhost:3000\\a ", "localhost", 3000),
        ("http:localhost:3000", "localhost", 3000),
        ("http://localhost:/", "localhost", 80),
    ] {
        assert_eq!(target(url), Some((host.to_owned(), port)), "{url}");
    }
}

#[test]
fn other_machines_and_other_schemes_are_left_alone() {
    for url in [
        "https://example.com/",
        "http://localhost.example.com/",
        "http://notlocalhost/",
        "http://10.0.0.1:3000/",
        "http://128.0.0.1/",
        "http://[2001:db8::1]:3000/",
        "http://localhost@example.com/",
        "http://\u{4f8b}\u{3048}.\u{30c6}\u{30b9}\u{30c8}/",
        "http://b\u{fc}cher.de/",
        "about:blank",
        "file:///etc/hosts",
        "localhost:3000",
        "",
    ] {
        assert_eq!(target(url), None, "{url}");
    }
}

#[test]
fn doubtful_and_broken_addresses_are_refused() {
    for url in [
        "http://",
        "http://:3000/",
        "http://localhost:0/",
        "http://localhost:70000/",
        "http://localhost:+80/",
        "http://localhost:80a/",
        "http://[::1/",
        "http://[::1]3000/",
        "http://[fe80::1%25eth0]/",
        "http://127.0.0.1.5.6/",
        "http://127.0.0.256/",
        "http://300.1/",
        "http://1.2.+3.4/",
        "http://127.0.0.09/",
        "http://local%host/",
        "http://localhost%00/",
        "http://localhost%ff/",
        "http://loc al.host here/",
        "http://\u{ff4c}\u{ff4f}\u{ff43}\u{ff41}\u{ff4c}\u{ff48}\u{ff4f}\u{ff53}\u{ff54}:3000/",
        "http://local\u{ad}host:3000/",
        "http://\u{ff11}\u{ff12}\u{ff17}.0.0.1/",
        "http://\u{24db}\u{24de}\u{24d2}\u{24d0}\u{24db}\u{24d7}\u{24de}\u{24e2}\u{24e3}/",
    ] {
        assert!(is_unreadable(url), "{url}");
    }
}

#[test]
fn an_address_moves_to_another_port_with_everything_else_kept() {
    let url = LoopbackUrl::read("http://me:secret@localhost:5173/a%20b?c=/d#e")
        .expect("readable")
        .expect("the own machine");

    assert_eq!(
        url.at("127.0.0.1", 41000),
        "http://me:secret@127.0.0.1:41000/a%20b?c=/d#e"
    );
    assert_eq!(url.origin_at("127.0.0.1", 41000), "http://127.0.0.1:41000");
}

#[test]
fn an_address_without_a_path_gets_one() {
    for (url, moved) in [
        ("http://localhost:1", "http://[::1]:2/"),
        ("http://localhost:1?q", "http://[::1]:2/?q"),
        ("http://localhost:1#f", "http://[::1]:2/#f"),
        ("http://localhost:1\\p", "http://[::1]:2/p"),
    ] {
        let url = LoopbackUrl::read(url).expect("readable").expect("own");
        assert_eq!(url.at("::1", 2), moved);
    }
}

#[test]
fn the_port_of_the_scheme_is_not_written() {
    let url = LoopbackUrl::read("https://localhost:8443/x")
        .expect("readable")
        .expect("own");

    assert_eq!(url.at("localhost", 443), "https://localhost/x");
    assert_eq!(url.origin_at("localhost", 80), "https://localhost:80");
}
