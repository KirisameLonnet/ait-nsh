use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use super::{Endpoint, Identity, ProbeError};
use crate::desktop::record::Token;

async fn accept_ws(listener: &TcpListener) -> BufReader<tokio::net::TcpStream> {
    let (tcp, _) = listener.accept().await.expect("accept");
    let mut stream = BufReader::new(tcp);
    let mut line = String::new();
    loop {
        line.clear();
        let n = stream.read_line(&mut line).await.expect("http line");
        assert!(n > 0);
        if line == "\r\n" || line == "\n" {
            break;
        }
    }
    stream
        .write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n")
        .await
        .expect("101");
    stream
}

async fn read_json(stream: &mut BufReader<tokio::net::TcpStream>) -> Value {
    let mut head = [0u8; 2];
    stream.read_exact(&mut head).await.expect("head");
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
    serde_json::from_slice(&payload).expect("valid client json")
}

async fn send_json(stream: &mut BufReader<tokio::net::TcpStream>, value: &Value) {
    let bytes = serde_json::to_vec(value).expect("serialize");
    let mut frame = Vec::new();
    frame.push(0x81);
    if bytes.len() < 126 {
        frame.push(u8::try_from(bytes.len()).expect("len"));
    } else {
        frame.push(126);
        frame.extend_from_slice(&u16::try_from(bytes.len()).expect("len16").to_be_bytes());
    }
    frame.extend_from_slice(&bytes);
    stream.write_all(&frame).await.expect("write json frame");
}

fn server_info(features: &[&str], capabilities: &[&str]) -> Value {
    json!({
        "type": "server_info",
        "info": {
            "server_id": "srv_probe_1",
            "version": "0.4.3",
            "protocol": { "major": 1, "minor": 0 },
            "features": features,
            "implemented_capabilities": capabilities
        },
        "negotiated_capabilities": capabilities
    })
}

#[tokio::test]
async fn hello_identify_and_shutdown_work() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let token = Token::parse(&"p".repeat(40)).expect("token");
    let endpoint = Endpoint {
        address: addr,
        token,
    };

    let server = tokio::spawn(async move {
        // 1. hello
        let mut s = accept_ws(&listener).await;
        let hello = read_json(&mut s).await;
        assert_eq!(hello["type"], "hello");
        send_json(&mut s, &server_info(&[], &[])).await;

        // 2. identify (with an event interleaved before the response)
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(&mut s, &server_info(&[], &["daemon.get_status.request"])).await;
        let req = read_json(&mut s).await;
        assert_eq!(req["method"], "daemon.get_status.request");
        send_json(
            &mut s,
            &json!({"type": "event", "method": "heartbeat", "params": {}}),
        )
        .await;
        send_json(
            &mut s,
            &json!({"type": "response", "request_id": req["request_id"], "result": {"pid": 7777}}),
        )
        .await;

        // 3. shut_down
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(&mut s, &server_info(&[], &["server.shutdown.request"])).await;
        let req = read_json(&mut s).await;
        assert_eq!(req["method"], "server.shutdown.request");
        send_json(
            &mut s,
            &json!({"type": "response", "request_id": req["request_id"], "result": {}}),
        )
        .await;
    });

    let id = endpoint.hello(Duration::from_secs(5)).await.expect("hello");
    assert_eq!(
        id,
        Identity {
            server_id: "srv_probe_1".to_owned(),
            version: Some("0.4.3".to_owned()),
        }
    );

    let (id2, pid) = endpoint
        .identify(Duration::from_secs(5))
        .await
        .expect("identify");
    assert_eq!(id2, id);
    assert_eq!(pid, 7777);

    endpoint
        .shut_down(Duration::from_secs(5))
        .await
        .expect("shut_down");
    server.await.expect("server task");
}

#[tokio::test]
async fn idle_check_respects_agents_terminal_host_feature_and_terminal_activity() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let token = Token::parse(&"p".repeat(40)).expect("token");
    let endpoint = Endpoint {
        address: addr,
        token,
    };

    let server = tokio::spawn(async move {
        // 1. is_idle -> false when active agent exists
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(&mut s, &server_info(&[], &["agent.list.request"])).await;
        let req = read_json(&mut s).await;
        send_json(
            &mut s,
            &json!({"type": "response", "request_id": req["request_id"], "result": {"entries": [{"id": "a1"}]}}),
        )
        .await;

        // 2. is_idle -> true when no agents and terminal-host-v1 feature is present
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(
            &mut s,
            &server_info(&["terminal-host-v1"], &["agent.list.request"]),
        )
        .await;
        let req = read_json(&mut s).await;
        send_json(
            &mut s,
            &json!({"type": "response", "request_id": req["request_id"], "result": {"entries": []}}),
        )
        .await;

        // 3. is_idle -> checks terminal.list.request when terminal-host-v1 is absent (working -> false)
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(&mut s, &server_info(&[], &["agent.list.request"])).await;
        let req = read_json(&mut s).await;
        send_json(
            &mut s,
            &json!({"type": "response", "request_id": req["request_id"], "result": {"entries": []}}),
        )
        .await;
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(&mut s, &server_info(&[], &["terminal.list.request"])).await;
        let req = read_json(&mut s).await;
        send_json(
            &mut s,
            &json!({
                "type": "response",
                "request_id": req["request_id"],
                "result": {"terminals": [{"activity": {"state": "working"}}]}
            }),
        )
        .await;
    });

    assert!(
        !endpoint
            .is_idle(Duration::from_secs(5))
            .await
            .expect("busy agent")
    );
    assert!(
        endpoint
            .is_idle(Duration::from_secs(5))
            .await
            .expect("idle with terminal-host-v1")
    );
    assert!(
        !endpoint
            .is_idle(Duration::from_secs(5))
            .await
            .expect("working terminal")
    );
    server.await.expect("server task");
}

#[tokio::test]
async fn reports_refused_error_from_server() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let endpoint = Endpoint {
        address: addr,
        token: Token::parse(&"r".repeat(40)).expect("token"),
    };

    let server = tokio::spawn(async move {
        let mut s = accept_ws(&listener).await;
        let _ = read_json(&mut s).await;
        send_json(
            &mut s,
            &json!({"type": "error", "code": "forbidden", "message": "denied"}),
        )
        .await;
    });

    let err = endpoint
        .hello(Duration::from_secs(5))
        .await
        .expect_err("refused");
    assert!(matches!(err, ProbeError::Refused(msg) if msg == "denied"));
    server.await.expect("server task");
}
