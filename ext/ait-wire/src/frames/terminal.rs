//! Terminal frames: `[opcode][slot][payload]`.

use super::FrameError;

/// What a terminal frame carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum TerminalOpcode {
    /// Bytes the process wrote.
    Output = 0x01,
    /// Bytes the user typed.
    Input = 0x02,
    /// A new size, as [`crate::types::terminal::TerminalResize`] in JSON.
    Resize = 0x03,
    /// The screen, as [`crate::types::terminal::TerminalState`] in JSON.
    Snapshot = 0x04,
    /// ANSI bytes that redraw the screen.
    Restore = 0x05,
}

impl TryFrom<u8> for TerminalOpcode {
    type Error = FrameError;

    fn try_from(value: u8) -> Result<Self, FrameError> {
        match value {
            0x01 => Ok(Self::Output),
            0x02 => Ok(Self::Input),
            0x03 => Ok(Self::Resize),
            0x04 => Ok(Self::Snapshot),
            0x05 => Ok(Self::Restore),
            opcode => Err(FrameError::UnknownOpcode(opcode)),
        }
    }
}

/// One frame of a terminal stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalFrame<'a> {
    /// What the payload is.
    pub opcode: TerminalOpcode,
    /// The stream, as `terminal.subscribe.request` answered.
    pub slot: u8,
    /// Everything after the slot.
    pub payload: &'a [u8],
}

impl<'a> TerminalFrame<'a> {
    /// The binary message.
    #[must_use]
    pub fn encode(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(2 + self.payload.len());
        bytes.extend_from_slice(&[self.opcode as u8, self.slot]);
        bytes.extend_from_slice(self.payload);
        bytes
    }

    /// Reads a binary message.
    ///
    /// # Errors
    ///
    /// Fails for other opcodes and for a frame without a slot.
    pub fn decode(bytes: &'a [u8]) -> Result<Self, FrameError> {
        let (&opcode, rest) = bytes.split_first().ok_or(FrameError::Empty)?;
        let opcode = TerminalOpcode::try_from(opcode)?;
        let (&slot, payload) = rest.split_first().ok_or(FrameError::Truncated)?;
        Ok(Self {
            opcode,
            slot,
            payload,
        })
    }
}

#[cfg(test)]
mod tests;
