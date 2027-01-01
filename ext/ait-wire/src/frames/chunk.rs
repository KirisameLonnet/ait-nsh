//! Large JSON messages in chunks: `[0x30][id:u32][total:u32][offset:u32][bytes]`, big-endian.
//!
//! One chunk is on its way at a time: the next goes out after `connection.chunk.ack`. Nothing is
//! sent again on a new connection.

use super::FrameError;
use crate::envelope::MAX_MESSAGE_BYTES;

/// The first byte of a chunk.
pub const OPCODE: u8 = 0x30;
/// The most bytes of a message one chunk carries.
pub const MAX_CHUNK_BYTES: usize = 256 * 1024;
/// The most bytes of a whole message.
pub const MAX_ASSEMBLED_BYTES: usize = 64 * 1024 * 1024;
const HEADER_BYTES: usize = 13;

/// One chunk of a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChunkFrame<'a> {
    /// The message, unique among those of a connection.
    pub id: u32,
    /// The length of the whole message.
    pub total: u32,
    /// Where these bytes start.
    pub offset: u32,
    /// The bytes; never empty.
    pub bytes: &'a [u8],
}

impl<'a> ChunkFrame<'a> {
    /// Reads a binary message and checks that its range lies inside the whole.
    ///
    /// # Errors
    ///
    /// Fails for other opcodes, chunks without bytes, and sizes above the limits.
    pub fn decode(frame: &'a [u8]) -> Result<Self, FrameError> {
        let opcode = *frame.first().ok_or(FrameError::Empty)?;
        if opcode != OPCODE {
            return Err(FrameError::UnknownOpcode(opcode));
        }
        let (header, bytes) = frame
            .split_first_chunk::<HEADER_BYTES>()
            .filter(|(_, bytes)| !bytes.is_empty())
            .ok_or(FrameError::Truncated)?;
        let [_, id @ .., t0, t1, t2, t3, o0, o1, o2, o3] = *header;
        let chunk = Self {
            id: u32::from_be_bytes(id),
            total: u32::from_be_bytes([t0, t1, t2, t3]),
            offset: u32::from_be_bytes([o0, o1, o2, o3]),
            bytes,
        };
        let total = to_usize(chunk.total);
        check_size(bytes.len(), MAX_CHUNK_BYTES)?;
        check_size(total, MAX_ASSEMBLED_BYTES)?;
        let room = total
            .checked_sub(to_usize(chunk.offset))
            .ok_or(FrameError::OutOfOrder)?;
        if bytes.len() > room {
            return Err(FrameError::TrailingBytes);
        }
        Ok(chunk)
    }

    fn encode(&self) -> Vec<u8> {
        let mut frame = Vec::with_capacity(HEADER_BYTES + self.bytes.len());
        frame.push(OPCODE);
        for word in [self.id, self.total, self.offset] {
            frame.extend_from_slice(&word.to_be_bytes());
        }
        frame.extend_from_slice(self.bytes);
        frame
    }
}

/// Every `u32` fits: this crate only targets platforms of at least 32 bits.
fn to_usize(value: u32) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

fn check_size(length: usize, limit: usize) -> Result<(), FrameError> {
    if length > limit {
        return Err(FrameError::TooLarge { length, limit });
    }
    Ok(())
}

/// Whether a text message is too long to go as one WebSocket message.
#[must_use]
pub const fn needs_chunks(text: &str) -> bool {
    text.len() > MAX_MESSAGE_BYTES
}

/// Sends one large message, a chunk at a time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChunkSender {
    id: u32,
    total: u32,
    bytes: Vec<u8>,
    sent: u32,
    acknowledged: u32,
}

impl ChunkSender {
    /// Starts a transfer. `id` must differ from other transfers of the connection.
    ///
    /// # Errors
    ///
    /// Refuses an empty message and one above [`MAX_ASSEMBLED_BYTES`].
    pub fn new(id: u32, text: String) -> Result<Self, FrameError> {
        let bytes = text.into_bytes();
        if bytes.is_empty() {
            return Err(FrameError::Empty);
        }
        let too_large = FrameError::TooLarge {
            length: bytes.len(),
            limit: MAX_ASSEMBLED_BYTES,
        };
        let total = u32::try_from(bytes.len())
            .ok()
            .filter(|_| bytes.len() <= MAX_ASSEMBLED_BYTES)
            .ok_or(too_large)?;
        Ok(Self {
            id,
            total,
            bytes,
            sent: 0,
            acknowledged: 0,
        })
    }

    /// The next binary message, or `None` while the last one is not acknowledged and at the end.
    pub fn next_frame(&mut self) -> Option<Vec<u8>> {
        if self.sent != self.acknowledged {
            return None;
        }
        let rest = self.bytes.get(to_usize(self.sent)..)?;
        let bytes = rest.chunks(MAX_CHUNK_BYTES).next()?;
        let frame = ChunkFrame {
            id: self.id,
            total: self.total,
            offset: self.sent,
            bytes,
        }
        .encode();
        self.sent += u32::try_from(bytes.len()).ok()?;
        Some(frame)
    }

    /// Takes a `connection.chunk.ack`.
    ///
    /// # Errors
    ///
    /// [`FrameError::OutOfOrder`] when it does not acknowledge the chunk that was sent last. The
    /// connection cannot be trusted after that.
    pub fn acknowledge(&mut self, id: u32, offset: u32) -> Result<(), FrameError> {
        if id != self.id || offset != self.sent || self.sent == self.acknowledged {
            return Err(FrameError::OutOfOrder);
        }
        self.acknowledged = offset;
        Ok(())
    }

    /// Whether every byte was acknowledged.
    #[must_use]
    pub const fn is_complete(&self) -> bool {
        self.acknowledged == self.total
    }
}

/// What a chunk did to an assembly.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assembled {
    /// The id to acknowledge.
    pub id: u32,
    /// The offset to acknowledge: the bytes received so far.
    pub offset: u32,
    /// The whole message, once its last chunk is in.
    pub message: Option<Vec<u8>>,
}

/// Puts the chunks of one message at a time together.
#[derive(Debug, Default)]
pub struct ChunkAssembler {
    current: Option<Assembly>,
}

#[derive(Debug)]
struct Assembly {
    id: u32,
    total: u32,
    bytes: Vec<u8>,
}

impl ChunkAssembler {
    /// Adds a chunk. Memory grows with the bytes received, not with the announced length.
    ///
    /// # Errors
    ///
    /// [`FrameError::OutOfOrder`] when the chunk does not continue the message; what was collected
    /// is dropped.
    pub fn push(&mut self, chunk: ChunkFrame<'_>) -> Result<Assembled, FrameError> {
        let mut assembly = self.current.take().unwrap_or_else(|| Assembly {
            id: chunk.id,
            total: chunk.total,
            bytes: Vec::new(),
        });
        let continues = assembly.id == chunk.id
            && assembly.total == chunk.total
            && assembly.bytes.len() == to_usize(chunk.offset);
        if !continues {
            return Err(FrameError::OutOfOrder);
        }
        assembly.bytes.extend_from_slice(chunk.bytes);
        let length = assembly.bytes.len();
        let offset = u32::try_from(length).map_err(|_| FrameError::OutOfOrder)?;
        let id = assembly.id;
        let message = if offset == assembly.total {
            Some(assembly.bytes)
        } else {
            self.current = Some(assembly);
            None
        };
        Ok(Assembled {
            id,
            offset,
            message,
        })
    }
}

#[cfg(test)]
mod tests;
