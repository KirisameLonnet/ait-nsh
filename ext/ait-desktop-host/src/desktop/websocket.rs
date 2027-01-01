//! The little of RFC 6455 a short exchange with this machine's daemon takes: text messages over
//! plain TCP, no extensions. The core's connections use a full client; this one only finds out
//! who answers and asks a question or two.

use std::io;
use std::net::SocketAddr;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use uuid::Uuid;

use ait_wire::base64_data::Base64Data;
use ait_wire::handshake::DAEMON_PATH;

use super::record::Token;

const MAX_HEAD_BYTES: u64 = 16 * 1024;
const MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;

const CONTINUATION: u8 = 0x0;
const TEXT: u8 = 0x1;
const CLOSE: u8 = 0x8;
const PING: u8 = 0x9;
const PONG: u8 = 0xA;

/// One connection.
#[derive(Debug)]
pub struct WebSocket(BufReader<TcpStream>);

impl WebSocket {
    /// Connects and shakes hands.
    ///
    /// # Errors
    ///
    /// The error of the connection, or [`io::ErrorKind::PermissionDenied`] with the status line
    /// when the server does not switch to WebSocket: it refused the token, or is no daemon.
    pub async fn connect(address: SocketAddr, token: &Token) -> io::Result<Self> {
        let mut stream = BufReader::new(TcpStream::connect(address).await?);
        stream.get_ref().set_nodelay(true)?;
        // The answer's `Sec-WebSocket-Accept` only keeps caches from replaying an answer. There
        // are none on the loopback; the daemon proves itself with its first message.
        let request = format!(
            "GET {DAEMON_PATH} HTTP/1.1\r\nHost: {address}\r\nConnection: Upgrade\r\n\
             Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {}\r\n\
             Authorization: Bearer {}\r\n\r\n",
            nonce()?,
            token.expose(),
        );
        stream.write_all(request.as_bytes()).await?;
        let status = read_head(&mut stream).await?;
        if status.split(' ').nth(1) != Some("101") {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, status));
        }
        Ok(Self(stream))
    }

    /// Sends a text message.
    pub async fn send(&mut self, text: &str) -> io::Result<()> {
        self.send_frame(TEXT, text.as_bytes()).await
    }

    async fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> io::Result<()> {
        const FINAL: u8 = 0x80;
        const MASKED: u8 = 0x80;
        let mut frame = Vec::with_capacity(payload.len() + 14);
        frame.push(FINAL | opcode);
        match (u8::try_from(payload.len()), u16::try_from(payload.len())) {
            (Ok(length @ ..126), _) => frame.push(MASKED | length),
            (_, Ok(length)) => {
                frame.push(MASKED | 0x7e);
                frame.extend(length.to_be_bytes());
            }
            _ => {
                frame.push(MASKED | 0x7f);
                frame.extend((payload.len() as u64).to_be_bytes());
            }
        }
        let mask = Uuid::new_v4().into_bytes();
        let mask = &mask[..4];
        frame.extend(mask);
        frame.extend(
            payload
                .iter()
                .zip(mask.iter().cycle())
                .map(|(byte, mask)| byte ^ mask),
        );
        self.0.write_all(&frame).await
    }

    /// The next text message.
    ///
    /// # Errors
    ///
    /// [`io::ErrorKind::UnexpectedEof`] when the server closes the connection.
    pub async fn receive(&mut self) -> io::Result<String> {
        let mut message = Vec::new();
        let mut text = false;
        loop {
            let (last, opcode) = self.read_frame(&mut message).await?;
            match opcode {
                CLOSE => return Err(io::ErrorKind::UnexpectedEof.into()),
                control if is_control(control) => continue,
                CONTINUATION => {}
                first => text = first == TEXT,
            }
            if !last {
                continue;
            }
            if text {
                return String::from_utf8(message).map_err(io::Error::other);
            }
            // Nothing binary matters here.
            message.clear();
        }
    }

    /// Reads one frame and adds its payload to `message`, unless it is a control frame.
    async fn read_frame(&mut self, message: &mut Vec<u8>) -> io::Result<(bool, u8)> {
        let [head, length] = self.read_array().await?;
        let (last, opcode) = (head & 0x80 != 0, head & 0x0F);
        let length = match length {
            126 => u64::from(u16::from_be_bytes(self.read_array().await?)),
            127 => u64::from_be_bytes(self.read_array().await?),
            // The highest bit is a mask, which a server never sends.
            length @ 0..=125 => u64::from(length),
            _ => return Err(io::ErrorKind::InvalidData.into()),
        };
        let length = usize::try_from(length)
            .ok()
            .filter(|length| message.len().saturating_add(*length) <= MAX_MESSAGE_BYTES)
            .ok_or(io::ErrorKind::InvalidData)?;
        if is_control(opcode) {
            let mut payload = vec![0; length];
            self.0.read_exact(&mut payload).await?;
            if opcode == PING {
                self.send_frame(PONG, &payload).await?;
            }
            return Ok((last, opcode));
        }
        let start = message.len();
        message.resize(start + length, 0);
        self.0.read_exact(&mut message[start..]).await?;
        Ok((last, opcode))
    }

    async fn read_array<const N: usize>(&mut self) -> io::Result<[u8; N]> {
        let mut bytes = [0; N];
        self.0.read_exact(&mut bytes).await?;
        Ok(bytes)
    }
}

/// Sixteen random bytes in base64.
fn nonce() -> io::Result<String> {
    let bytes = Base64Data::<16>::new(Uuid::new_v4().as_bytes().to_vec());
    match serde_json::to_value(bytes.map_err(io::Error::other)?)? {
        serde_json::Value::String(text) => Ok(text),
        other => Err(io::Error::other(other.to_string())),
    }
}

const fn is_control(opcode: u8) -> bool {
    opcode & 0x8 != 0
}

/// Reads the head of the answer and gives its status line.
async fn read_head(stream: &mut BufReader<TcpStream>) -> io::Result<String> {
    let mut head = stream.take(MAX_HEAD_BYTES);
    let mut status = String::new();
    head.read_line(&mut status).await?;
    let mut line = String::new();
    loop {
        line.clear();
        if head.read_line(&mut line).await? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if line.trim_end().is_empty() {
            return Ok(status.trim_end().to_owned());
        }
    }
}

#[cfg(test)]
mod tests;
