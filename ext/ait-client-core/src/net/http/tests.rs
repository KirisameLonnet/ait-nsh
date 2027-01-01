use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::time::Duration;

use super::{HttpFailure, HttpRequest, MAX_RESPONSE_BYTES, platform};

/// Answers one request on this machine and returns what it received.
fn serve(answer: Vec<u8>) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bound");
    let url = format!("http://{}", listener.local_addr().expect("an address"));
    let thread = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accepted");
        let mut request = Vec::new();
        let mut chunk = [0; 1024];
        while !request.windows(4).any(|w| w == b"\r\n\r\n") {
            let read = stream.read(&mut chunk).expect("read");
            if read == 0 {
                break;
            }
            request.extend_from_slice(&chunk[..read]);
        }
        // A client that stops reading an oversized answer resets the connection.
        let _ = stream.write_all(&answer);
        String::from_utf8_lossy(&request).into_owned()
    });
    (url, thread)
}

fn request(url: String) -> HttpRequest {
    HttpRequest {
        method: "GET".to_owned(),
        url,
        headers: vec![("Authorization", "Bearer secret".to_owned())],
        body: None,
        timeout: Duration::from_secs(5),
    }
}

#[tokio::test]
async fn a_redirect_is_answered_not_followed() {
    let (url, server) = serve(
        b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/x\r\nContent-Length: 0\r\n\r\n"
            .to_vec(),
    );
    let response = platform().send(request(url)).await.expect("answered");
    assert_eq!(response.status, 302);
    assert!(server.join().expect("served").contains("Bearer secret"));
}

#[tokio::test]
async fn an_oversized_answer_is_refused() {
    let length = MAX_RESPONSE_BYTES + 1;
    let mut answer = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n").into_bytes();
    answer.resize(answer.len() + length, b'a');
    let (url, server) = serve(answer);
    let failed = platform().send(request(url)).await.err();
    assert_eq!(failed, Some(HttpFailure::TooLarge));
    server.join().expect("served");
}
