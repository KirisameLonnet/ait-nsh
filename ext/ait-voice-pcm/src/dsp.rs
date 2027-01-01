//! Pure DSP utilities: PCM16 LE codecs, WAV decoding, RMS level metering, and `rubato`
//! streaming sample-rate conversion.

use ait_wire::types::voice::AudioFormat;
use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{Async, FixedAsync, Indexing, Resampler, SincInterpolationParameters, WindowFunction};

use crate::error::VoicePcmError;

/// Protocol capture sample rate (16 kHz mono PCM16 LE).
pub(crate) const CAPTURE_SAMPLE_RATE: u32 = 16_000;

/// Duration of one capture chunk emitted to the daemon (100 ms).
pub(crate) const CAPTURE_CHUNK_MS: u32 = 100;

/// Samples per 100 ms capture chunk at 16 kHz (1600 samples = 3200 bytes).
pub(crate) const CAPTURE_CHUNK_SAMPLES: usize =
    (CAPTURE_SAMPLE_RATE as usize * CAPTURE_CHUNK_MS as usize) / 1000;

/// Default daemon playback sample rate (24 kHz mono PCM16 LE).
pub(crate) const DEFAULT_PLAYBACK_RATE: u32 = 24_000;

/// Initial playback prebuffer duration (120 ms).
pub(crate) const INITIAL_PREBUFFER_MS: u32 = 120;

/// Underrun recovery playback prebuffer duration (20 ms).
#[cfg(any(not(target_arch = "wasm32"), test))]
pub(crate) const UNDERRUN_PREBUFFER_MS: u32 = 20;

/// Internal chunk size for the `rubato` sinc resampler.
const RESAMPLER_CHUNK_FRAMES: usize = 256;

/// Sinc filter length balancing audio quality and low realtime latency.
const RESAMPLER_SINC_LEN: usize = 128;

/// Display level smoothing constants (matching upstream voice meter dynamics).
const LEVEL_ATTACK: f32 = 0.35;
const LEVEL_RELEASE: f32 = 0.18;

/// Decoded mono floating-point audio alongside its native sample rate.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DecodedAudio {
    /// Sample rate in Hz.
    pub(crate) sample_rate: u32,
    /// Mono normalized samples in `[-1.0, 1.0]`.
    pub(crate) samples: Vec<f32>,
}

/// Converts a millisecond duration to a sample count at `sample_rate`.
pub(crate) fn ms_to_samples(ms: u32, sample_rate: u32) -> usize {
    let total = u64::from(sample_rate).saturating_mul(u64::from(ms)) / 1000;
    usize::try_from(total).unwrap_or(usize::MAX)
}

/// Downmixes interleaved multi-channel `f32` samples to mono, appending to `out`.
pub(crate) fn downmix_interleaved_to_mono(
    interleaved: &[f32],
    channels: usize,
    out: &mut Vec<f32>,
) {
    if interleaved.is_empty() || channels == 0 {
        return;
    }
    if channels == 1 {
        out.extend_from_slice(interleaved);
        return;
    }
    let frames = interleaved.len() / channels;
    out.reserve(frames);
    if channels == 2 {
        for &[left, right] in interleaved.as_chunks::<2>().0 {
            out.push(f32::midpoint(left, right));
        }
        return;
    }
    #[expect(
        clippy::cast_precision_loss,
        reason = "channel count is small and exact in f32"
    )]
    let inv = 1.0_f32 / (channels as f32);
    for frame in interleaved.chunks_exact(channels) {
        let sum: f32 = frame.iter().copied().sum();
        out.push(sum * inv);
    }
}

/// Encodes mono `f32` samples in `[-1.0, 1.0]` as signed 16-bit little-endian PCM bytes.
pub(crate) fn f32_to_pcm16_le(samples: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(samples.len().saturating_mul(2));
    f32_to_pcm16_le_into(samples, &mut out);
    out
}

/// Appends signed 16-bit little-endian PCM bytes for `samples` to `out`.
pub(crate) fn f32_to_pcm16_le_into(samples: &[f32], out: &mut Vec<u8>) {
    out.reserve(samples.len().saturating_mul(2));
    for &sample in samples {
        let clamped = if sample.is_finite() {
            sample.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        #[expect(
            clippy::cast_possible_truncation,
            reason = "scaled value is strictly within [i16::MIN, i16::MAX]"
        )]
        let pcm = if clamped < 0.0 {
            (clamped * 32_768.0).round().max(f32::from(i16::MIN)) as i16
        } else {
            (clamped * 32_767.0).round().min(f32::from(i16::MAX)) as i16
        };
        out.extend_from_slice(&pcm.to_le_bytes());
    }
}

/// Decodes signed 16-bit little-endian PCM bytes into normalized `f32` samples.
pub(crate) fn pcm16_le_to_f32(bytes: &[u8]) -> Result<Vec<f32>, VoicePcmError> {
    if !bytes.len().is_multiple_of(2) {
        return Err(VoicePcmError::InvalidAudio(format!(
            "PCM16 byte length {} is not even",
            bytes.len()
        )));
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for &pair in bytes.as_chunks::<2>().0 {
        let sample = i16::from_le_bytes(pair);
        out.push(f32::from(sample) / 32_768.0);
    }
    Ok(out)
}

/// Decodes wire audio bytes (`PCM16` or `WAV`) into mono `f32` samples and sample rate.
pub(crate) fn decode_wire_audio(
    bytes: &[u8],
    format: AudioFormat,
) -> Result<DecodedAudio, VoicePcmError> {
    match format {
        AudioFormat::Pcm16 { rate } => {
            if rate == 0 {
                return Err(VoicePcmError::UnsupportedFormat(
                    "PCM sample rate must be positive".to_owned(),
                ));
            }
            let samples = pcm16_le_to_f32(bytes)?;
            Ok(DecodedAudio {
                sample_rate: rate,
                samples,
            })
        }
        AudioFormat::Wav => decode_wav_pcm(bytes),
    }
}

/// Decodes a RIFF/WAVE container carrying uncompressed PCM (8/16/24/32-bit) or 32-bit IEEE float.
pub(crate) fn decode_wav_pcm(bytes: &[u8]) -> Result<DecodedAudio, VoicePcmError> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(VoicePcmError::InvalidAudio(
            "missing RIFF/WAVE header".to_owned(),
        ));
    }

    let mut fmt_info: Option<WavFormat> = None;
    let mut data_slice: Option<&[u8]> = None;
    let mut cursor = 12usize;

    while cursor + 8 <= bytes.len() {
        let chunk_id = &bytes[cursor..cursor + 4];
        let chunk_len = u32::from_le_bytes([
            bytes[cursor + 4],
            bytes[cursor + 5],
            bytes[cursor + 6],
            bytes[cursor + 7],
        ]) as usize;
        cursor += 8;
        let Some(chunk_end) = cursor.checked_add(chunk_len) else {
            return Err(VoicePcmError::InvalidAudio(
                "WAV chunk length overflow".to_owned(),
            ));
        };
        if chunk_end > bytes.len() {
            return Err(VoicePcmError::InvalidAudio(
                "truncated WAV chunk payload".to_owned(),
            ));
        }
        let payload = &bytes[cursor..chunk_end];
        if chunk_id == b"fmt " {
            fmt_info = Some(parse_wav_fmt(payload)?);
        } else if chunk_id == b"data" {
            data_slice = Some(payload);
        }
        // WAV chunks are padded to even byte boundaries.
        cursor = chunk_end + (chunk_len & 1);
    }

    let fmt = fmt_info
        .ok_or_else(|| VoicePcmError::InvalidAudio("WAV file missing fmt chunk".to_owned()))?;
    let data = data_slice
        .ok_or_else(|| VoicePcmError::InvalidAudio("WAV file missing data chunk".to_owned()))?;

    let interleaved = decode_wav_samples(data, fmt)?;
    let mut mono = Vec::with_capacity(interleaved.len() / usize::from(fmt.channels));
    downmix_interleaved_to_mono(&interleaved, usize::from(fmt.channels), &mut mono);
    Ok(DecodedAudio {
        sample_rate: fmt.sample_rate,
        samples: mono,
    })
}

#[derive(Debug, Clone, Copy)]
struct WavFormat {
    audio_format: u16,
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
}

fn parse_wav_fmt(payload: &[u8]) -> Result<WavFormat, VoicePcmError> {
    if payload.len() < 16 {
        return Err(VoicePcmError::InvalidAudio(
            "WAV fmt chunk shorter than 16 bytes".to_owned(),
        ));
    }
    let audio_format = u16::from_le_bytes([payload[0], payload[1]]);
    let channels = u16::from_le_bytes([payload[2], payload[3]]);
    let sample_rate = u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
    let bits_per_sample = u16::from_le_bytes([payload[14], payload[15]]);
    if channels == 0 || sample_rate == 0 {
        return Err(VoicePcmError::InvalidAudio(
            "WAV fmt chunk has zero channels or sample rate".to_owned(),
        ));
    }
    Ok(WavFormat {
        audio_format,
        channels,
        sample_rate,
        bits_per_sample,
    })
}

fn decode_wav_samples(data: &[u8], fmt: WavFormat) -> Result<Vec<f32>, VoicePcmError> {
    match (fmt.audio_format, fmt.bits_per_sample) {
        (1, 8) => Ok(data
            .iter()
            .map(|&byte| (f32::from(byte) - 128.0) / 128.0)
            .collect()),
        (1, 16) => pcm16_le_to_f32(data),
        (1, 24) => {
            if !data.len().is_multiple_of(3) {
                return Err(VoicePcmError::InvalidAudio(
                    "24-bit WAV payload length is not a multiple of 3".to_owned(),
                ));
            }
            let mut out = Vec::with_capacity(data.len() / 3);
            for &[b0, b1, b2] in data.as_chunks::<3>().0 {
                let raw = i32::from_le_bytes([0, b0, b1, b2]) >> 8;
                #[expect(
                    clippy::cast_precision_loss,
                    reason = "24-bit PCM fits exactly in f32 mantissa"
                )]
                out.push((raw as f32) / 8_388_608.0);
            }
            Ok(out)
        }
        (1, 32) => {
            if !data.len().is_multiple_of(4) {
                return Err(VoicePcmError::InvalidAudio(
                    "32-bit PCM WAV payload length is not a multiple of 4".to_owned(),
                ));
            }
            let mut out = Vec::with_capacity(data.len() / 4);
            for &bytes in data.as_chunks::<4>().0 {
                let raw = i32::from_le_bytes(bytes);
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "normalized 32-bit sample in [-1.0, 1.0] fits in f32"
                )]
                let normalized = (f64::from(raw) / 2_147_483_648.0) as f32;
                out.push(normalized);
            }
            Ok(out)
        }
        (3, 32) => {
            if !data.len().is_multiple_of(4) {
                return Err(VoicePcmError::InvalidAudio(
                    "32-bit float WAV payload length is not a multiple of 4".to_owned(),
                ));
            }
            let mut out = Vec::with_capacity(data.len() / 4);
            for &bytes in data.as_chunks::<4>().0 {
                let sample = f32::from_le_bytes(bytes);
                out.push(if sample.is_finite() {
                    sample.clamp(-1.0, 1.0)
                } else {
                    0.0
                });
            }
            Ok(out)
        }
        (tag, bits) => Err(VoicePcmError::UnsupportedFormat(format!(
            "unsupported WAV format tag {tag} with {bits} bits/sample"
        ))),
    }
}

/// Computes normalized root-mean-square amplitude in `[0.0, 1.0]`.
pub(crate) fn compute_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples
        .iter()
        .map(|&s| {
            let v = if s.is_finite() { f64::from(s) } else { 0.0 };
            v * v
        })
        .sum();
    #[expect(
        clippy::cast_precision_loss,
        reason = "sample slice length for audio block is well within f64 precision"
    )]
    let rms = (sum_sq / (samples.len() as f64)).sqrt();
    #[expect(
        clippy::cast_possible_truncation,
        reason = "clamped RMS in [0.0, 1.0] fits cleanly in f32"
    )]
    if rms.is_finite() {
        (rms as f32).clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Asymmetric attack/release envelope smoother for UI audio meters.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LevelSmoother {
    current: f32,
}

impl Default for LevelSmoother {
    fn default() -> Self {
        Self { current: 0.0 }
    }
}

impl LevelSmoother {
    /// Updates the smoothed level toward `target` (clamped to `[0.0, 1.0]`) and returns it.
    pub(crate) fn update(&mut self, target: f32) -> f32 {
        let clamped = if target.is_finite() {
            target.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let coeff = if clamped >= self.current {
            LEVEL_ATTACK
        } else {
            LEVEL_RELEASE
        };
        self.current = (self.current + (clamped - self.current) * coeff).clamp(0.0, 1.0);
        self.current
    }

    /// Immediately resets the level to zero.
    pub(crate) fn reset(&mut self) {
        self.current = 0.0;
    }

    /// Current smoothed value.
    pub(crate) fn current(self) -> f32 {
        self.current
    }
}

/// Streaming mono audio resampler powered by `rubato` with pre-allocated scratch buffers.
///
/// When `in_rate == out_rate`, operates as a zero-overhead identity passthrough.
pub(crate) struct StreamingResampler {
    in_rate: u32,
    out_rate: u32,
    inner: Option<RubatoCore>,
}

struct RubatoCore {
    resampler: Async<f32>,
    pending_in: Vec<f32>,
    out_scratch: Vec<f32>,
    remaining_delay: usize,
}

impl StreamingResampler {
    /// Constructs a streaming mono resampler from `in_rate` Hz to `out_rate` Hz.
    pub(crate) fn new(in_rate: u32, out_rate: u32) -> Result<Self, VoicePcmError> {
        if in_rate == 0 || out_rate == 0 {
            return Err(VoicePcmError::Resampler(format!(
                "invalid sample rates: {in_rate} -> {out_rate}"
            )));
        }
        if in_rate == out_rate {
            return Ok(Self {
                in_rate,
                out_rate,
                inner: None,
            });
        }
        let ratio = f64::from(out_rate) / f64::from(in_rate);
        let params =
            SincInterpolationParameters::new(RESAMPLER_SINC_LEN, WindowFunction::BlackmanHarris2);
        let resampler = Async::<f32>::new_sinc(
            ratio,
            1.1,
            &params,
            RESAMPLER_CHUNK_FRAMES,
            1,
            FixedAsync::Input,
        )
        .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;

        let out_max = resampler.output_frames_max();
        let delay = resampler.output_delay();
        Ok(Self {
            in_rate,
            out_rate,
            inner: Some(RubatoCore {
                resampler,
                pending_in: Vec::with_capacity(RESAMPLER_CHUNK_FRAMES * 2),
                out_scratch: vec![0.0_f32; out_max],
                remaining_delay: delay,
            }),
        })
    }

    /// Input sample rate in Hz.
    pub(crate) fn in_rate(&self) -> u32 {
        self.in_rate
    }

    /// Output sample rate in Hz.
    pub(crate) fn out_rate(&self) -> u32 {
        self.out_rate
    }

    /// Feeds mono input samples and appends resampled mono output frames to `out`.
    pub(crate) fn process(
        &mut self,
        input: &[f32],
        out: &mut Vec<f32>,
    ) -> Result<(), VoicePcmError> {
        if input.is_empty() {
            return Ok(());
        }
        let Some(core) = self.inner.as_mut() else {
            out.extend_from_slice(input);
            return Ok(());
        };

        core.pending_in.extend_from_slice(input);
        let mut consumed = 0usize;
        while core.pending_in.len().saturating_sub(consumed) >= core.resampler.input_frames_next() {
            let needed = core.resampler.input_frames_next();
            let in_slice =
                InterleavedSlice::new(&core.pending_in[consumed..consumed + needed], 1, needed)
                    .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let out_len = core.out_scratch.len();
            let mut out_slice =
                InterleavedSlice::new_mut(&mut core.out_scratch[..out_len], 1, out_len)
                    .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let (in_used, out_written) = core
                .resampler
                .process_into_buffer(&in_slice, &mut out_slice, None)
                .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            consumed += in_used;
            emit_trimmed(
                &core.out_scratch[..out_written],
                &mut core.remaining_delay,
                out,
            );
        }

        if consumed > 0 {
            core.pending_in.drain(..consumed);
        }
        Ok(())
    }

    /// Flushes any buffered partial input frames and the resampler's internal filter delay.
    pub(crate) fn flush(&mut self, out: &mut Vec<f32>) -> Result<(), VoicePcmError> {
        let Some(core) = self.inner.as_mut() else {
            return Ok(());
        };
        let ratio = core.resampler.resample_ratio();
        let pending = core.pending_in.len();
        if pending == 0 && core.remaining_delay == core.resampler.output_delay() {
            return Ok(());
        }

        #[expect(
            clippy::cast_precision_loss,
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "pending frame count is small and ratio is positive"
        )]
        let expected_tail = ((pending as f64) * ratio).ceil() as usize;
        let delay_frames = core.resampler.output_delay();
        let mut produced_after_input = 0usize;

        if pending > 0 {
            let needed = core.resampler.input_frames_next();
            core.pending_in.resize(needed, 0.0);
            let in_slice = InterleavedSlice::new(&core.pending_in[..needed], 1, needed)
                .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let out_len = core.out_scratch.len();
            let mut out_slice =
                InterleavedSlice::new_mut(&mut core.out_scratch[..out_len], 1, out_len)
                    .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let indexing = Indexing::new().partial_len(pending);
            let (_, out_written) = core
                .resampler
                .process_into_buffer(&in_slice, &mut out_slice, Some(&indexing))
                .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let before = out.len();
            emit_trimmed(
                &core.out_scratch[..out_written],
                &mut core.remaining_delay,
                out,
            );
            produced_after_input += out.len() - before;
            core.pending_in.clear();
        }

        let target_flush = expected_tail.saturating_add(delay_frames);
        let silence_needed = core.resampler.input_frames_max();
        let silence = vec![0.0_f32; silence_needed];
        while produced_after_input < target_flush {
            let needed = core.resampler.input_frames_next();
            let in_slice = InterleavedSlice::new(&silence[..needed], 1, needed)
                .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let out_len = core.out_scratch.len();
            let mut out_slice =
                InterleavedSlice::new_mut(&mut core.out_scratch[..out_len], 1, out_len)
                    .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let indexing = Indexing::new().partial_len(0);
            let (_, out_written) = core
                .resampler
                .process_into_buffer(&in_slice, &mut out_slice, Some(&indexing))
                .map_err(|err| VoicePcmError::Resampler(err.to_string()))?;
            let remaining = target_flush.saturating_sub(produced_after_input);
            let before = out.len();
            let usable = out_written.min(remaining.saturating_add(core.remaining_delay));
            emit_trimmed(&core.out_scratch[..usable], &mut core.remaining_delay, out);
            let added = out.len() - before;
            if added == 0 && out_written == 0 {
                break;
            }
            produced_after_input += added;
        }

        self.reset();
        Ok(())
    }

    /// Resets internal filter state and discards buffered input frames.
    pub(crate) fn reset(&mut self) {
        if let Some(core) = self.inner.as_mut() {
            core.resampler.reset();
            core.pending_in.clear();
            core.remaining_delay = core.resampler.output_delay();
        }
    }
}

fn emit_trimmed(samples: &[f32], remaining_delay: &mut usize, out: &mut Vec<f32>) {
    if *remaining_delay >= samples.len() {
        *remaining_delay -= samples.len();
        return;
    }
    let skip = *remaining_delay;
    *remaining_delay = 0;
    out.extend_from_slice(&samples[skip..]);
}
