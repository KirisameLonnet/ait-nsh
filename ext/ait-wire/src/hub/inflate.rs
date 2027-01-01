//! Raw DEFLATE (RFC 1951) for payloads marked `z`: one complete stream, with hard limits.

use flate2::{Decompress, FlushDecompress, Status};

use super::HubError;

/// How much a buffer grows at first; it then doubles.
const FIRST_GROWTH: usize = 4 * 1024;

/// Inflates `input`, which must be exactly one complete stream.
///
/// Decompression stops at the first byte beyond `limit`, so a small payload cannot fill memory.
///
/// # Errors
///
/// * [`HubError::CorruptDeflate`] when the stream is invalid or ends early.
/// * [`HubError::TrailingBytes`] when bytes follow its end.
/// * [`HubError::InflatedTooLarge`] when it holds more than `limit` bytes.
pub fn inflate(input: &[u8], limit: usize) -> Result<Vec<u8>, HubError> {
    let mut stream = Decompress::new(false);
    let mut output = Vec::new();
    let mut rest = input;
    loop {
        if output.len() == output.capacity() {
            // One byte of room beyond the limit tells a full buffer from an exact fit.
            let room = (limit - output.len()).saturating_add(1);
            output.reserve_exact(room.min(output.len().max(FIRST_GROWTH)));
        }
        let before = (stream.total_in(), output.len());
        let status = stream
            .decompress_vec(rest, &mut output, FlushDecompress::None)
            .map_err(|_| HubError::CorruptDeflate)?;
        if output.len() > limit {
            return Err(HubError::InflatedTooLarge(limit));
        }
        let consumed =
            usize::try_from(stream.total_in() - before.0).map_err(|_| HubError::CorruptDeflate)?;
        rest = rest.get(consumed..).unwrap_or_default();
        match status {
            Status::StreamEnd if rest.is_empty() => return Ok(output),
            Status::StreamEnd => return Err(HubError::TrailingBytes),
            // Room was left and still nothing moved: the input ends inside the stream.
            Status::Ok | Status::BufError if consumed == 0 && output.len() == before.1 => {
                return Err(HubError::CorruptDeflate);
            }
            Status::Ok | Status::BufError => {}
        }
    }
}

#[cfg(test)]
mod tests;
