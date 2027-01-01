//! The binary frames of a daemon connection. The first byte tells the family.
//!
//! A frame has no length of its own: it is exactly one binary WebSocket message.

pub mod chunk;
pub mod file;
pub mod terminal;

use thiserror::Error;

use self::chunk::ChunkFrame;
use self::file::FileFrame;
use self::terminal::TerminalFrame;

/// Why a binary frame could not be made or read.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum FrameError {
    /// The message has no bytes.
    #[error("empty binary frame")]
    Empty,
    /// The first byte is not a known opcode.
    #[error("unknown frame opcode {0:#04x}")]
    UnknownOpcode(u8),
    /// The frame ends inside its header.
    #[error("truncated frame")]
    Truncated,
    /// Bytes follow a frame that has none left.
    #[error("trailing bytes after the frame")]
    TrailingBytes,
    /// The transfer id is empty, too long, not UTF-8 or has control characters.
    #[error("invalid transfer id")]
    InvalidId,
    /// The JSON inside the frame is malformed or has invalid values.
    #[error("invalid frame metadata")]
    InvalidMetadata,
    /// A part of the frame is larger than allowed.
    #[error("{length} bytes exceed the frame limit of {limit}")]
    TooLarge {
        /// The bytes given.
        length: usize,
        /// The limit.
        limit: usize,
    },
    /// A chunk or an acknowledgement does not continue the transfer.
    #[error("the chunk does not continue the transfer")]
    OutOfOrder,
}

/// Any binary frame.
#[derive(Debug, Clone, PartialEq)]
pub enum BinaryFrame<'a> {
    /// `0x01` to `0x05`: a terminal stream.
    Terminal(TerminalFrame<'a>),
    /// `0x10` to `0x12`, or `0x40` to `0x42` with acknowledgements: a file.
    File(FileFrame<'a>),
    /// `0x30`: part of a large JSON message.
    Chunk(ChunkFrame<'a>),
}

impl<'a> BinaryFrame<'a> {
    /// Reads one binary message.
    ///
    /// # Errors
    ///
    /// Fails for unknown opcodes and for frames that are cut short, too long or malformed.
    pub fn decode(bytes: &'a [u8]) -> Result<Self, FrameError> {
        match *bytes.first().ok_or(FrameError::Empty)? {
            0x01..=0x05 => TerminalFrame::decode(bytes).map(Self::Terminal),
            0x10..=0x12 | 0x40..=0x42 => FileFrame::decode(bytes).map(Self::File),
            chunk::OPCODE => ChunkFrame::decode(bytes).map(Self::Chunk),
            opcode => Err(FrameError::UnknownOpcode(opcode)),
        }
    }
}

#[cfg(test)]
mod tests;
