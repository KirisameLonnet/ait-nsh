use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use super::WebSocket;
use crate::desktop::record::Token;

async fn read_http_request(stream: &mut BufReader<tokio::net::TcpStream>) -> String {
    let mut request = String::new();
    let mut line = String::new();
    loop {
        line.clear();
        let n = stream
            .read_line(&mut line)
            .await
            .expect("read request line");
        assert!(n > 0);
        request.push_str(&line);
        if line == "\r\n" || line == "\n" {
            return request;
        }
    }
}

async fn read_client_frame(stream: &mut BufReader<tokio::net::TcpStream>) -> (u8, Vec<u8>) {
    let mut head = [0u8; 2];
    stream.read_exact(&mut head).await.expect("frame head");
    let opcode = head[0] & 0x0f;
    assert_ne!(head[1] & 0x80, 0, "client frames must be masked");
    let len = match head[1] & 0x7f {
        126 => {
            let mut buf = [0u8; 2];
            stream.read_exact(&mut buf).await.expect("len16");
            usize::from(u16::from_be_bytes(buf))
        }
        127 => {
            let mut buf = [0u8; 8];
            stream.read_exact(&mut buf).await.expect("len64");
            usize::try_from(u64::from_be_bytes(buf)).expect("usize")
        }
        small => usize::from(small),
    };
    let mut mask = [0u8; 4];
    stream.read_exact(&mut mask).await.expect("mask");
    let mut payload = vec![0u8; len];
    stream.read_exact(&mut payload).await.expect("payload");
    for (idx, byte) in payload.iter_mut().enumerate() {
        *byte ^= mask[idx % 4];
    }
    (opcode, payload)
}

async fn write_server_frame(
    stream: &mut BufReader<tokio::net::TcpStream>,
    fin: bool,
    opcode: u8,
    payload: &[u8],
) {
    let mut frame = Vec::new();
    frame.push((if fin { 0x80 } else { 0 }) | opcode);
    if payload.len() < 126 {
        frame.push(u8::try_from(payload.len()).expect("len"));
    } else {
        frame.push(126);
        frame.extend_from_slice(&u16::try_from(payload.len()).expect("len16").to_be_bytes());
    }
    frame.extend_from_slice(payload);
    stream.write_all(&frame).await.expect("write server frame");
}

#[tokio::test]
async fn connects_sends_receives_fragmented_handles_ping_and_close() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let token = Token::parse(&"k".repeat(40)).expect("token");
    let expected_header = format!("Authorization: Bearer {}", token.expose());

    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.expect("accept");
        let mut stream = BufReader::new(tcp);
        let req = read_http_request(&mut stream).await;
        assert!(req.contains("GET /v1/ws HTTP/1.1"));
        assert!(req.contains(&expected_header));
        stream
            .write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n")
            .await
            .expect("101");

        let (op, payload) = read_client_frame(&mut stream).await;
        assert_eq!(op, 0x1);
        assert_eq!(payload, b"hello-server");

        // Send a PING, a binary frame (skipped), then a fragmented text message, then CLOSE.
        write_server_frame(&mut stream, true, 0x9, b"ping!").await;
        let (pong_op, pong_payload) = read_client_frame(&mut stream).await;
        assert_eq!(pong_op, 0xA);
        assert_eq!(pong_payload, b"ping!");

        write_server_frame(&mut stream, true, 0x2, b"\x00\x01").await;
        write_server_frame(&mut stream, false, 0x1, b"part1-").await;
        write_server_frame(&mut stream, true, 0x0, b"part2").await;
        write_server_frame(&mut stream, true, 0x8, &[]).await;
    });

    let mut ws = WebSocket::connect(addr, &token).await.expect("connect");
    ws.send("hello-server").await.expect("send");
    assert_eq!(ws.receive().await.expect("receive"), "part1-part2");
    let closed = ws.receive().await.expect_err("close frame");
    assert_eq!(closed.kind(), std::io::ErrorKind::UnexpectedEof);
    server.await.expect("server task");
}

#[tokio::test]
async fn rejects_non_101_handshake_with_permission_denied() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let token = Token::parse(&"z".repeat(40)).expect("token");

    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.expect("accept");
        let mut stream = BufReader::new(tcp);
        let _ = read_http_request(&mut stream).await;
        stream
            .write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n")
            .await
            .expect("401");
    });

    let err = WebSocket::connect(addr, &token)
        .await
        .expect_err("401 rejected");
    assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
    server.await.expect("server task");
}
