//! File frames: `[opcode][id length][id][body]`, for downloads and uploads.

use serde::{Deserialize, Serialize};

use super::FrameError;
use crate::id::valid_id;

/// The most bytes of one data frame.
pub const MAX_FILE_CHUNK_BYTES: usize = 256 * 1024;
/// Added to the opcode of a frame the daemon must acknowledge.
const ACKNOWLEDGED: u8 = 0x30;
const BEGIN: u8 = 0x10;
const DATA: u8 = 0x11;
const END: u8 = 0x12;

/// How the bytes of a file are meant.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FileEncoding {
    /// Text in UTF-8.
    #[serde(rename = "utf-8")]
    Utf8,
    /// Anything else.
    #[serde(rename = "binary")]
    Binary,
}

/// What is known about a file before its bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetadata {
    /// The MIME type.
    pub mime: String,
    /// The length in bytes.
    pub size: u64,
    /// How the bytes are meant.
    pub encoding: FileEncoding,
    /// When the file last changed, for display.
    pub modified_at: String,
    /// Names this content on disk; opaque.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    /// The name to save under.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
}

/// The part of a file a frame carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileBody<'a> {
    /// The file starts.
    Begin(FileMetadata),
    /// The next bytes.
    Data(&'a [u8]),
    /// The file is complete.
    End,
}

/// One frame of a file transfer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFrame<'a> {
    /// The request the file belongs to.
    pub request_id: &'a str,
    /// Whether the daemon answers with `connection.upload.ack`. Send the next frame only then.
    pub acknowledged: bool,
    /// The part of the file.
    pub body: FileBody<'a>,
}

impl<'a> FileFrame<'a> {
    /// The opcode without the acknowledgement, as `connection.upload.ack` names it.
    #[must_use]
    pub const fn opcode(&self) -> u8 {
        match self.body {
            FileBody::Begin(_) => BEGIN,
            FileBody::Data(_) => DATA,
            FileBody::End => END,
        }
    }

    /// The binary message.
    ///
    /// # Errors
    ///
    /// Refuses an invalid id, an empty MIME type, and metadata or data above the limits.
    pub fn encode(&self) -> Result<Vec<u8>, FrameError> {
        let id = self.request_id.as_bytes();
        let id_length = u8::try_from(id.len()).map_err(|_| FrameError::InvalidId)?;
        if !valid_id(self.request_id) {
            return Err(FrameError::InvalidId);
        }
        let offset = if self.acknowledged { ACKNOWLEDGED } else { 0 };
        let mut bytes = vec![self.opcode() + offset, id_length];
        bytes.extend_from_slice(id);
        match &self.body {
            FileBody::Begin(metadata) => {
                if metadata.mime.is_empty() {
                    return Err(FrameError::InvalidMetadata);
                }
                let json = serde_json::to_vec(metadata).map_err(|_| FrameError::InvalidMetadata)?;
                let length = u16::try_from(json.len()).map_err(|_| FrameError::TooLarge {
                    length: json.len(),
                    limit: usize::from(u16::MAX),
                })?;
                bytes.extend_from_slice(&length.to_be_bytes());
                bytes.extend_from_slice(&json);
            }
            FileBody::Data(data) => {
                check_chunk(data)?;
                bytes.extend_from_slice(data);
            }
            FileBody::End => {}
        }
        Ok(bytes)
    }

    /// Reads a binary message.
    ///
    /// # Errors
    ///
    /// Fails for other opcodes and for frames that are cut short, too long or malformed.
    pub fn decode(bytes: &'a [u8]) -> Result<Self, FrameError> {
        let (&first, rest) = bytes.split_first().ok_or(FrameError::Empty)?;
        let acknowledged = first >= BEGIN + ACKNOWLEDGED;
        let opcode = if acknowledged {
            first - ACKNOWLEDGED
        } else {
            first
        };
        if !(BEGIN..=END).contains(&opcode) {
            return Err(FrameError::UnknownOpcode(first));
        }
        let (&length, rest) = rest.split_first().ok_or(FrameError::Truncated)?;
        let (id, body) = rest
            .split_at_checked(usize::from(length))
            .ok_or(FrameError::Truncated)?;
        let request_id = std::str::from_utf8(id)
            .ok()
            .filter(|id| valid_id(id))
            .ok_or(FrameError::InvalidId)?;
        let body = match opcode {
            BEGIN => FileBody::Begin(decode_metadata(body)?),
            DATA => {
                check_chunk(body)?;
                FileBody::Data(body)
            }
            _ if body.is_empty() => FileBody::End,
            _ => return Err(FrameError::TrailingBytes),
        };
        Ok(Self {
            request_id,
            acknowledged,
            body,
        })
    }
}

fn check_chunk(data: &[u8]) -> Result<(), FrameError> {
    if data.len() > MAX_FILE_CHUNK_BYTES {
        return Err(FrameError::TooLarge {
            length: data.len(),
            limit: MAX_FILE_CHUNK_BYTES,
        });
    }
    Ok(())
}

fn decode_metadata(body: &[u8]) -> Result<FileMetadata, FrameError> {
    let (length, json) = body.split_first_chunk::<2>().ok_or(FrameError::Truncated)?;
    let length = usize::from(u16::from_be_bytes(*length));
    if json.len() < length {
        return Err(FrameError::Truncated);
    }
    if json.len() > length {
        return Err(FrameError::TrailingBytes);
    }
    let metadata: FileMetadata =
        serde_json::from_slice(json).map_err(|_| FrameError::InvalidMetadata)?;
    if metadata.mime.is_empty() {
        return Err(FrameError::InvalidMetadata);
    }
    Ok(metadata)
}

#[cfg(test)]
mod tests;
