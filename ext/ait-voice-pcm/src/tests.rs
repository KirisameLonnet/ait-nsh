//! Deterministic, sound-card-free tests for the PCM pipeline: no device, no clock, no network.

use std::cell::RefCell;
use std::sync::Arc;
use std::task::{Context, Poll, Waker};

use ait_client_core::CoreError;
use ait_client_core::bridge::LocalFuture;
use ait_wire::types::voice::{AudioData, AudioFormat, AudioOutput, VoiceModeResult};
use nsh_core::JsonValue;
use serde_json::json;

use crate::backend::{CaptureHandle, PlaybackHandle, StreamFormat};
use crate::dictation::DictationEngine;
use crate::dsp::{
    LevelSmoother, StreamingResampler, UNDERRUN_PREBUFFER_MS, compute_rms, decode_wav_pcm,
    downmix_interleaved_to_mono, f32_to_pcm16_le, ms_to_samples, pcm16_le_to_f32,
};
use crate::error::VoicePcmError;
use crate::playback::{MAX_QUEUED_CHUNKS, PlaybackPipeline};
use crate::ring::{CaptureRing, PlaybackRing, SpscRing};
use crate::transport::VoiceTransport;
use crate::voice_session::VoiceSessionEngine;
use crate::{DictationPhase, VoicePhase, VoiceView};

type TestResult = Result<(), String>;

fn sine(rate: u32, freq: f32, amplitude: f32, frames: usize) -> Vec<f32> {
    #[expect(
        clippy::cast_precision_loss,
        reason = "synthetic test waveform indices and sample rates fit within f32 precision"
    )]
    let rate_f = rate as f32;
    (0..frames)
        .map(|index| {
            #[expect(
                clippy::cast_precision_loss,
                reason = "synthetic test frame index is small (< 48000)"
            )]
            let idx_f = index as f32;
            let phase = 2.0 * std::f32::consts::PI * freq * idx_f / rate_f;
            amplitude * phase.sin()
        })
        .collect()
}

fn resample_all(in_rate: u32, out_rate: u32, input: &[f32]) -> Result<Vec<f32>, String> {
    let mut resampler =
        StreamingResampler::new(in_rate, out_rate).map_err(|err| err.to_string())?;
    assert_eq!(resampler.in_rate(), in_rate);
    assert_eq!(resampler.out_rate(), out_rate);
    let mut out = Vec::new();
    for block in input.chunks(1000) {
        resampler
            .process(block, &mut out)
            .map_err(|err| err.to_string())?;
    }
    resampler.flush(&mut out).map_err(|err| err.to_string())?;
    Ok(out)
}

fn assert_resampled(in_rate: u32, out_rate: u32) -> TestResult {
    let frames = (in_rate as usize) / 2;
    let input = sine(in_rate, 440.0, 0.5, frames);
    let out = resample_all(in_rate, out_rate, &input)?;
    let expected = (out_rate as usize) / 2;
    let diff = out.len().abs_diff(expected);
    assert!(diff <= 300, "length {} vs expected {expected}", out.len());
    let rms = compute_rms(&out);
    assert!((rms - 0.353).abs() < 0.05, "rms {rms}");
    Ok(())
}

#[test]
fn resamples_common_hardware_rates_to_capture_rate() -> TestResult {
    assert_resampled(48_000, 16_000)?;
    assert_resampled(44_100, 16_000)
}

#[test]
fn resamples_agent_voice_up_to_hardware_rates() -> TestResult {
    assert_resampled(24_000, 48_000)?;
    assert_resampled(24_000, 44_100)?;
    assert_resampled(16_000, 24_000)
}

#[test]
fn same_rate_resampling_is_identity() -> TestResult {
    let input = sine(16_000, 300.0, 0.4, 777);
    let out = resample_all(16_000, 16_000, &input)?;
    assert_eq!(out, input);
    Ok(())
}

#[test]
fn zero_rate_is_rejected() {
    assert!(StreamingResampler::new(0, 16_000).is_err());
    assert!(StreamingResampler::new(16_000, 0).is_err());
}

#[test]
fn stereo_and_multichannel_downmix_averages_channels() {
    let mut out = Vec::new();
    downmix_interleaved_to_mono(&[1.0, 0.0, 0.5, 0.5, -1.0, 1.0], 2, &mut out);
    assert_eq!(out, vec![0.5, 0.5, 0.0]);

    let mut six = Vec::new();
    downmix_interleaved_to_mono(&[0.6; 12], 6, &mut six);
    assert_eq!(six.len(), 2);
    assert!(six.iter().all(|value| (value - 0.6).abs() < 1e-6));
}

#[test]
fn pcm16_little_endian_and_wav_round_trip() -> TestResult {
    let samples = [0.0, 0.5, -0.5, 1.0, -1.0, 2.0];
    let bytes = f32_to_pcm16_le(&samples);
    assert_eq!(bytes.len(), samples.len() * 2);
    assert_eq!(&bytes[2..4], &16_384_i16.to_le_bytes());
    let back = pcm16_le_to_f32(&bytes).map_err(|err| err.to_string())?;
    assert_eq!(back.len(), samples.len());
    assert!((back[1] - 0.5).abs() < 1e-3);
    assert!((back[5] - 1.0).abs() < 1e-3);
    assert!(pcm16_le_to_f32(&[1, 2, 3]).is_err());

    // Build a minimal valid stereo 24 kHz 16-bit WAV container.
    let pcm_payload = f32_to_pcm16_le(&[0.5, 0.5, -0.5, -0.5]);
    let data_len = u32::try_from(pcm_payload.len()).map_err(|err| err.to_string())?;
    let riff_len = 36_u32 + data_len;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_len.to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16_u32.to_le_bytes());
    wav.extend_from_slice(&1_u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&2_u16.to_le_bytes()); // stereo
    wav.extend_from_slice(&24_000_u32.to_le_bytes());
    wav.extend_from_slice(&(24_000_u32 * 4).to_le_bytes());
    wav.extend_from_slice(&4_u16.to_le_bytes());
    wav.extend_from_slice(&16_u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(&pcm_payload);

    let decoded = decode_wav_pcm(&wav).map_err(|err| err.to_string())?;
    assert_eq!(decoded.sample_rate, 24_000);
    assert_eq!(decoded.samples.len(), 2);
    assert!((decoded.samples[0] - 0.5).abs() < 1e-3);
    assert!((decoded.samples[1] + 0.5).abs() < 1e-3);
    Ok(())
}

#[test]
fn ring_rounds_capacity_and_limits_pushes() {
    let ring = SpscRing::with_capacity(10);
    assert_eq!(ring.capacity(), 256);
    let input = vec![0.25_f32; 300];
    assert_eq!(ring.push_slice(&input), 256);
    assert_eq!(ring.free_space(), 0);
    assert_eq!(ring.push_slice(&input), 0);
    let mut out = [0.0_f32; 100];
    assert_eq!(ring.pop_slice(&mut out), 100);
    assert_eq!(ring.free_space(), 100);
    assert_eq!(ring.len(), 156);
}

#[test]
fn ring_keeps_order_across_wraparound() {
    let ring = SpscRing::with_capacity(256);
    let mut counter = 0.0_f32;
    let mut expected = 0.0_f32;
    for _ in 0..20 {
        let block: Vec<f32> = (0..200)
            .map(|_| {
                counter += 1.0;
                counter
            })
            .collect();
        assert_eq!(ring.push_slice(&block), 200);
        let mut out = vec![0.0_f32; 200];
        assert_eq!(ring.pop_slice(&mut out), 200);
        for value in out {
            expected += 1.0;
            assert!((value - expected).abs() < f32::EPSILON);
        }
    }
    let mut empty = [0.0_f32; 4];
    assert_eq!(ring.pop_slice(&mut empty), 0);
}

#[test]
fn capture_ring_reports_overrun_and_downmixes() {
    let ring = CaptureRing::with_capacity(256);
    ring.write_interleaved_f32(&[0.5_f32; 800], 2);
    assert_eq!(ring.overrun_samples(), 400 - 256);
    let mut drained = Vec::new();
    assert_eq!(ring.drain_into(&mut drained), 256);
    assert!(drained.iter().all(|value| (value - 0.5).abs() < 1e-6));
}

#[test]
fn playback_ring_underrun_recovers_and_tracks_external_sink_progress() {
    let underrun_prebuffer = ms_to_samples(UNDERRUN_PREBUFFER_MS, 24_000);
    let ring = PlaybackRing::with_capacity(1024, 0);
    assert_eq!(ring.capacity(), 1024);
    assert_eq!(ring.free_space(), 1024);

    let (pushed, start, end) = ring.push_samples(&[0.5_f32; 100]);
    assert_eq!((pushed, start, end), (100, 0, 100));
    assert_eq!(ring.free_space(), 924);

    // Render 150 stereo frames -> 100 frames rendered, remaining 50 padded with silence, re-primed.
    let mut stereo_out = vec![1.0_f32; 300];
    let rendered = ring.render_into(&mut stereo_out, 2, underrun_prebuffer);
    assert_eq!(rendered, 100);
    assert!(
        stereo_out[200..]
            .iter()
            .all(|sample| sample.abs() < f32::EPSILON)
    );

    // WebAudio external sink path: pop + record_external_progress + discard generation.
    let ext_ring = PlaybackRing::with_capacity(1024, 0);
    ext_ring.push_samples(&[0.4_f32; 320]);
    let mut worklet_buf = [0.0_f32; 128];
    let (discard_gen, popped) = ext_ring.pop_for_external_sink(&mut worklet_buf);
    assert_eq!(discard_gen, None);
    assert_eq!(popped, 128);
    ext_ring.record_external_progress(128, 0, 0.4, 0);
    assert_eq!(ext_ring.stats().played_samples, 128);

    let snap = ext_ring.request_interrupt(0);
    let (discard_gen, popped_after) = ext_ring.pop_for_external_sink(&mut worklet_buf);
    assert_eq!(discard_gen, Some(snap.generation));
    assert_eq!(popped_after, 0);
    ext_ring.record_external_progress(0, 0, 0.0, snap.generation);
    assert_eq!(ext_ring.stats().consumer_discard_gen, snap.generation);
}

#[test]
fn rms_reports_level_of_known_signals() {
    assert!(compute_rms(&[]).abs() < f32::EPSILON);
    assert!((compute_rms(&[0.5; 64]) - 0.5).abs() < 1e-6);
    assert!(compute_rms(&[f32::NAN, f32::INFINITY]).abs() < f32::EPSILON);
    let ring = CaptureRing::with_capacity(1024);
    ring.write_mono_f32(&[0.5; 128]);
    assert!((ring.input_rms() - 0.5).abs() < 1e-6);
}

#[test]
fn mute_gate_drops_samples_and_zeroes_level() {
    let ring = CaptureRing::with_capacity(1024);
    ring.write_mono_f32(&[0.5; 128]);
    ring.set_muted(true);
    assert!(ring.is_muted());
    assert!(ring.input_rms().abs() < f32::EPSILON);
    let mut drained = Vec::new();
    ring.drain_into(&mut drained);
    ring.write_mono_f32(&[0.9; 128]);
    ring.write_interleaved_f32(&[0.9; 256], 2);
    assert_eq!(ring.drain_into(&mut drained), 0);
    assert!(ring.input_rms().abs() < f32::EPSILON);
    ring.set_muted(false);
    ring.write_mono_f32(&[0.4; 64]);
    assert_eq!(ring.drain_into(&mut drained), 64);
}

#[test]
fn level_smoother_attacks_releases_and_resets() {
    let mut smoother = LevelSmoother::default();
    let up = smoother.update(1.0);
    assert!(up > 0.0 && up < 1.0);
    let higher = smoother.update(1.0);
    assert!(higher > up);
    let down = smoother.update(0.0);
    assert!(down < higher);
    smoother.reset();
    assert!(smoother.current().abs() < f32::EPSILON);
}

fn output_chunk(id: &str, samples: usize) -> Result<AudioOutput, String> {
    let bytes = f32_to_pcm16_le(&vec![0.5_f32; samples]);
    let audio = AudioData::new(bytes).map_err(|err| err.to_string())?;
    Ok(AudioOutput {
        audio,
        format: AudioFormat::Pcm16 { rate: 24_000 },
        id: id.to_owned(),
        is_voice_mode: true,
        group_id: None,
        chunk_index: None,
        is_last_chunk: None,
    })
}

fn grouped_chunk(
    id: &str,
    group_id: &str,
    chunk_index: u32,
    is_last: bool,
    samples: usize,
) -> Result<AudioOutput, String> {
    let mut chunk = output_chunk(id, samples)?;
    chunk.group_id = Some(group_id.to_owned());
    chunk.chunk_index = Some(chunk_index);
    chunk.is_last_chunk = Some(is_last);
    Ok(chunk)
}

fn pipeline() -> Result<(PlaybackPipeline, Arc<PlaybackRing>), String> {
    let ring = Arc::new(PlaybackRing::with_capacity(32_768, 2_880));
    let pipeline =
        PlaybackPipeline::new(24_000, Arc::clone(&ring)).map_err(|err| err.to_string())?;
    Ok((pipeline, ring))
}

fn render(ring: &PlaybackRing, frames: usize) -> (Vec<f32>, usize) {
    let mut buffer = vec![1.0_f32; frames];
    let rendered = ring.render_into(&mut buffer, 1, 0);
    (buffer, rendered)
}

#[test]
fn played_acks_follow_exact_rendered_samples_and_reorder_groups() -> TestResult {
    let (mut pipeline, ring) = pipeline()?;
    // Enqueue out-of-order chunks within an utterance group.
    pipeline
        .enqueue(grouped_chunk("c", "utt-1", 2, true, 2_400)?)
        .map_err(|err| err.to_string())?;
    pipeline
        .enqueue(grouped_chunk("a", "utt-1", 0, false, 2_400)?)
        .map_err(|err| err.to_string())?;
    pipeline
        .enqueue(grouped_chunk("b", "utt-1", 1, false, 2_400)?)
        .map_err(|err| err.to_string())?;
    assert!(pipeline.poll_completed_acks().is_empty());

    let (_, rendered) = render(&ring, 2_399);
    assert_eq!(rendered, 2_399);
    assert_eq!(pipeline.played_device_samples(), 2_399);
    assert!(pipeline.poll_completed_acks().is_empty());

    let (_, rendered) = render(&ring, 1);
    assert_eq!(rendered, 1);
    let acks = pipeline.poll_completed_acks();
    assert_eq!(acks.len(), 1);
    assert_eq!(acks[0].id, "a");
    assert_eq!(acks[0].source_samples, 2_400);
    assert_eq!(acks[0].source_rate, 24_000);
    assert_eq!(pipeline.acked_source_samples(), 2_400);

    render(&ring, 4_800);
    let rest: Vec<String> = pipeline
        .poll_completed_acks()
        .into_iter()
        .map(|ack| ack.id)
        .collect();
    assert_eq!(rest, vec!["b".to_owned(), "c".to_owned()]);
    assert!(!pipeline.is_playing());
    assert_eq!(pipeline.played_device_samples(), 7_200);
    assert_eq!(pipeline.acked_source_samples(), 7_200);
    Ok(())
}

#[test]
fn prebuffer_holds_back_short_audio_until_enough_is_queued() -> TestResult {
    let (mut pipeline, ring) = pipeline()?;
    pipeline
        .enqueue(output_chunk("a", 1_000)?)
        .map_err(|err| err.to_string())?;
    let (buffer, rendered) = render(&ring, 512);
    assert_eq!(rendered, 0);
    assert!(buffer.iter().all(|value| value.abs() < f32::EPSILON));
    Ok(())
}

#[test]
fn barge_in_silences_next_callback_and_drops_unplayed_audio() -> TestResult {
    let (mut pipeline, ring) = pipeline()?;
    for name in ["a", "b", "c"] {
        pipeline
            .enqueue(output_chunk(name, 2_400)?)
            .map_err(|err| err.to_string())?;
    }
    let (_, rendered) = render(&ring, 1_000);
    assert_eq!(rendered, 1_000);

    let report = pipeline.interrupt();
    assert!(report.completed_before_interrupt.is_empty());
    assert_eq!(report.dropped_chunk_ids, vec!["a", "b", "c"]);
    assert_eq!(report.locked_device_samples, 1_000);
    assert_eq!(report.locked_source_samples, 0);
    assert_eq!(pipeline.locked_device_samples(), 1_000);
    assert_eq!(pipeline.locked_source_samples(), 0);
    assert!(!pipeline.is_playing());

    let (buffer, rendered) = render(&ring, 4_800);
    assert_eq!(rendered, 0);
    assert!(buffer.iter().all(|value| value.abs() < f32::EPSILON));
    let stats = ring.stats();
    assert_eq!(stats.played_samples, 1_000);
    assert_eq!(stats.discarded_samples, 6_200);
    assert!(pipeline.poll_completed_acks().is_empty());
    assert!(ring.stats().output_rms.abs() < f32::EPSILON);

    // New speech after the interrupt plays again once its prebuffer fills.
    pipeline
        .enqueue(output_chunk("d", 2_400)?)
        .map_err(|err| err.to_string())?;
    pipeline
        .enqueue(output_chunk("e", 2_400)?)
        .map_err(|err| err.to_string())?;
    let (_, rendered) = render(&ring, 4_800);
    assert_eq!(rendered, 4_800);
    let ids: Vec<String> = pipeline
        .poll_completed_acks()
        .into_iter()
        .map(|ack| ack.id)
        .collect();
    assert_eq!(ids, vec!["d".to_owned(), "e".to_owned()]);
    Ok(())
}

#[test]
fn barge_in_keeps_acks_of_chunks_that_already_finished() -> TestResult {
    let (mut pipeline, ring) = pipeline()?;
    for name in ["a", "b"] {
        pipeline
            .enqueue(output_chunk(name, 2_400)?)
            .map_err(|err| err.to_string())?;
    }
    render(&ring, 2_400);
    let report = pipeline.interrupt();
    let done: Vec<String> = report
        .completed_before_interrupt
        .iter()
        .map(|ack| ack.id.clone())
        .collect();
    assert_eq!(done, vec!["a".to_owned()]);
    assert_eq!(report.dropped_chunk_ids, vec!["b"]);
    assert_eq!(report.locked_source_samples, 2_400);
    assert_eq!(pipeline.locked_source_samples(), 2_400);
    Ok(())
}

#[test]
fn playback_queue_is_bounded() -> TestResult {
    let (mut pipeline, _ring) = pipeline()?;
    for index in 0..MAX_QUEUED_CHUNKS {
        pipeline
            .enqueue(output_chunk(&format!("c{index}"), 240)?)
            .map_err(|err| err.to_string())?;
    }
    let overflow = pipeline.enqueue(output_chunk("late", 240)?);
    assert!(matches!(overflow, Err(VoicePcmError::CapacityExceeded(_))));
    Ok(())
}

struct MockCapture {
    sample_rate: u32,
    ring: Arc<CaptureRing>,
}

impl CaptureHandle for MockCapture {
    fn format(&self) -> StreamFormat {
        StreamFormat {
            sample_rate: self.sample_rate,
            channels: 1,
        }
    }

    fn ring(&self) -> Arc<CaptureRing> {
        Arc::clone(&self.ring)
    }

    fn take_error(&self) -> Option<VoicePcmError> {
        None
    }

    fn stop(&mut self) {}
}

struct MockPlayback {
    sample_rate: u32,
    ring: Arc<PlaybackRing>,
}

impl PlaybackHandle for MockPlayback {
    fn format(&self) -> StreamFormat {
        StreamFormat {
            sample_rate: self.sample_rate,
            channels: 1,
        }
    }

    fn ring(&self) -> Arc<PlaybackRing> {
        Arc::clone(&self.ring)
    }

    fn take_error(&self) -> Option<VoicePcmError> {
        None
    }

    fn stop(&mut self) {}
}

#[derive(Default)]
struct RecordingTransport {
    events: RefCell<Vec<(String, JsonValue)>>,
}

impl RecordingTransport {
    fn count(&self, method: &str) -> usize {
        self.events
            .borrow()
            .iter()
            .filter(|(name, _)| name == method)
            .count()
    }

    fn played_ids(&self) -> Vec<String> {
        self.events
            .borrow()
            .iter()
            .filter(|(name, _)| name == "voice.audio.played")
            .filter_map(|(_, val)| val.get("id").and_then(JsonValue::as_str).map(str::to_owned))
            .collect()
    }
}

impl VoiceTransport for RecordingTransport {
    fn request(
        &self,
        _method: &str,
        _params: JsonValue,
        _timeout: std::time::Duration,
    ) -> LocalFuture<'static, Result<JsonValue, VoicePcmError>> {
        Box::pin(std::future::ready(Ok(JsonValue::Null)))
    }

    fn event(&self, method: &str, params: JsonValue) -> Result<(), VoicePcmError> {
        self.events.borrow_mut().push((method.to_owned(), params));
        Ok(())
    }

    fn next(&self) -> LocalFuture<'_, crate::transport::TransportEvent> {
        Box::pin(std::future::pending())
    }
}

#[test]
fn voice_session_reconciles_played_acks_mute_and_local_barge_in() -> TestResult {
    let transport = RecordingTransport::default();
    let capture_ring = Arc::new(CaptureRing::with_capacity(65_536));
    let playback_ring = Arc::new(PlaybackRing::with_capacity(65_536, 0));

    let mut session = VoiceSessionEngine::new("srv-1".to_owned(), "agent-1".to_owned(), 1_000.0);
    assert_eq!(session.server_id(), "srv-1");
    assert_eq!(session.agent_id(), "agent-1");
    assert!(!session.is_mode_enabled());

    session
        .attach_audio(
            Box::new(MockCapture {
                sample_rate: 48_000,
                ring: Arc::clone(&capture_ring),
            }),
            Box::new(MockPlayback {
                sample_rate: 48_000,
                ring: Arc::clone(&playback_ring),
            }),
        )
        .map_err(|err| err.to_string())?;
    session
        .handle_mode_result(VoiceModeResult {
            accepted: true,
            enabled: true,
            agent_id: Some("agent-1".to_owned()),
            missing_model_ids: Vec::new(),
            error: None,
            reason_code: None,
            retryable: None,
        })
        .map_err(|err| err.to_string())?;
    assert!(session.is_mode_enabled());
    assert_eq!(session.view().phase, VoicePhase::Listening);

    // 48 kHz capture -> resampled to 16 kHz -> emits 100 ms `voice.audio.chunk`.
    capture_ring.write_mono_f32(&sine(48_000, 440.0, 0.4, 14_400));
    session
        .pump_audio(&transport)
        .map_err(|err| err.to_string())?;
    assert!(session.sent_audio_chunks() >= 2);
    assert!(session.input_level() > 0.0);

    // Mute immediately zeroes input level and blocks further outgoing chunks.
    let sent_before_mute = session.sent_audio_chunks();
    session.set_muted(true);
    capture_ring.write_mono_f32(&sine(48_000, 440.0, 0.6, 14_400));
    session
        .pump_audio(&transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(session.sent_audio_chunks(), sent_before_mute);
    assert!(session.input_level().abs() < f32::EPSILON);
    session.set_muted(false);

    // Inbound 24 kHz agent voice -> resampled to 48 kHz -> rendered -> `voice.audio.played`.
    let chunk1 = serde_json::to_value(grouped_chunk("out-1", "g1", 0, false, 2_400)?)
        .map_err(|err| err.to_string())?;
    let chunk2 = serde_json::to_value(grouped_chunk("out-2", "g1", 1, true, 2_400)?)
        .map_err(|err| err.to_string())?;
    session
        .handle_wire_event("voice.audio.output", chunk1, &transport)
        .map_err(|err| err.to_string())?;
    session
        .handle_wire_event("voice.audio.output", chunk2, &transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(session.view().phase, VoicePhase::Speaking);
    assert!(session.playback().is_some_and(PlaybackPipeline::is_playing));

    // Render all queued 48 kHz samples and reconcile ACKs.
    render(&playback_ring, 12_000);
    session
        .pump_audio(&transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(session.sent_played_acks(), 2);
    assert_eq!(
        transport.played_ids(),
        vec!["out-1".to_owned(), "out-2".to_owned()]
    );
    assert_eq!(session.view().phase, VoicePhase::Listening);

    // Local RMS barge-in clears unplayed chunks within a single pump (< 15 ms) and silences output.
    session.set_local_barge_in_threshold(Some(VoiceSessionEngine::default_local_barge_in_rms()));
    let chunk3 =
        serde_json::to_value(output_chunk("out-3", 4_800)?).map_err(|err| err.to_string())?;
    session
        .handle_wire_event("voice.audio.output", chunk3, &transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(session.view().phase, VoicePhase::Speaking);

    capture_ring.write_mono_f32(&vec![0.5_f32; 4_800]);
    session
        .pump_audio(&transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(session.view().phase, VoicePhase::Hearing);
    assert!(session.output_level().abs() < f32::EPSILON);
    assert_eq!(
        session
            .last_interrupt()
            .map(|rep| rep.dropped_chunk_ids.clone()),
        Some(vec!["out-3".to_owned()])
    );

    // Generic mode enters Reconnecting on transport drop instead of terminal Failed.
    session.set_native_realtime(false);
    session.handle_transport_closed(VoicePcmError::ConnectionLost("dropped".to_owned()));
    assert_eq!(session.view().phase, VoicePhase::Reconnecting);
    Ok(())
}

#[test]
fn dictation_never_exceeds_the_128_chunk_window_and_supports_finish_and_retry() -> TestResult {
    let transport = RecordingTransport::default();
    let ring = Arc::new(CaptureRing::with_capacity(400_000));
    let mut engine = DictationEngine::with_id("srv".to_owned(), "dict-1".to_owned(), 0.0);
    assert_eq!(engine.dictation_id(), "dict-1");
    assert_eq!(engine.server_id(), "srv");
    engine
        .attach_capture(Box::new(MockCapture {
            sample_rate: 16_000,
            ring: Arc::clone(&ring),
        }))
        .map_err(|err| err.to_string())?;
    assert_eq!(engine.view().phase, DictationPhase::Recording);

    // 200 chunks of 100 ms at 16 kHz.
    ring.write_mono_f32(&vec![0.3_f32; 1_600 * 200]);
    let sent = engine
        .pump_capture(&transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(engine.segment_count(), 200);
    assert_eq!(sent, 128);
    assert_eq!(engine.in_flight_chunks(), 128);
    assert_eq!(engine.acked_seq(), -1);
    assert_eq!(transport.count("dictation.stream.chunk"), 128);
    assert_eq!(transport.count("dictation.stream.start"), 1);

    // Without an acknowledgment nothing more leaves.
    let again = engine
        .pump_capture(&transport)
        .map_err(|err| err.to_string())?;
    assert_eq!(again, 0);

    // An ack of the first ten chunks frees exactly ten slots.
    engine
        .handle_wire_event(
            "dictation.stream.ack",
            json!({ "dictationId": "dict-1", "ackSeq": 9 }),
            &transport,
        )
        .map_err(|err| err.to_string())?;
    assert_eq!(engine.acked_seq(), 9);
    assert_eq!(transport.count("dictation.stream.chunk"), 138);
    assert_eq!(engine.in_flight_chunks(), 128);
    assert_eq!(engine.next_send_seq(), 138);

    // Acks of another dictation are ignored.
    engine
        .handle_wire_event(
            "dictation.stream.ack",
            json!({ "dictationId": "other", "ackSeq": 199 }),
            &transport,
        )
        .map_err(|err| err.to_string())?;
    assert_eq!(transport.count("dictation.stream.chunk"), 138);

    // Request finish; finish message waits until all 200 chunks are acknowledged.
    let finish_future = engine.begin_finish(Some(&transport));
    assert_eq!(transport.count("dictation.stream.finish"), 0);
    engine
        .handle_wire_event(
            "dictation.stream.ack",
            json!({ "dictationId": "dict-1", "ackSeq": 199 }),
            &transport,
        )
        .map_err(|err| err.to_string())?;
    assert_eq!(transport.count("dictation.stream.chunk"), 200);
    assert_eq!(transport.count("dictation.stream.finish"), 1);

    // Simulate failure, then retry under a fresh dictation_id and resolve final transcript.
    engine.fail(VoicePcmError::from(CoreError {
        code: "timeout".to_owned(),
        message: "transcription timed out".to_owned(),
        retryable: true,
    }));
    drop(finish_future);
    assert_eq!(engine.view().phase, DictationPhase::Failed);
    assert_eq!(
        engine.view().failure.as_ref().map(|f| f.code.as_str()),
        Some("timeout")
    );

    let mut retry_future =
        std::pin::pin!(engine.begin_retry(Some("dict-retry".to_owned()), Some(&transport)));
    assert_eq!(engine.dictation_id(), "dict-retry");
    engine
        .handle_wire_event(
            "dictation.stream.ack",
            json!({ "dictationId": "dict-retry", "ackSeq": 199 }),
            &transport,
        )
        .map_err(|err| err.to_string())?;
    engine
        .handle_wire_event(
            "dictation.stream.final",
            json!({ "dictationId": "dict-retry", "text": "hello world" }),
            &transport,
        )
        .map_err(|err| err.to_string())?;
    let mut cx = Context::from_waker(Waker::noop());
    match retry_future.as_mut().poll(&mut cx) {
        Poll::Ready(Ok(text)) => assert_eq!(text, "hello world"),
        other => return Err(format!("expected Ready(Ok), got {other:?}")),
    }
    Ok(())
}

#[test]
fn dictation_mute_free_capture_reports_level() -> TestResult {
    let transport = RecordingTransport::default();
    let ring = Arc::new(CaptureRing::with_capacity(8_192));
    let mut engine = DictationEngine::with_id("srv".to_owned(), "dict-2".to_owned(), 0.0);
    engine
        .attach_capture(Box::new(MockCapture {
            sample_rate: 16_000,
            ring: Arc::clone(&ring),
        }))
        .map_err(|err| err.to_string())?;
    ring.write_mono_f32(&[0.5; 1_600]);
    engine
        .pump_capture(&transport)
        .map_err(|err| err.to_string())?;
    assert!(engine.input_level() > 0.0);
    Ok(())
}

#[test]
fn voice_view_equality_is_value_based() {
    let view = VoiceView {
        phase: VoicePhase::Listening,
        muted: false,
        started_at_ms: 1.0,
        failure: None,
    };
    assert_eq!(view.clone(), view);
}

#[test]
fn microphone_test_follows_the_captured_level_and_releases() {
    let ring = Arc::new(CaptureRing::with_capacity(8_192));
    let mut engine = crate::mic_test::MicTestEngine::default();
    engine.opened(Ok(Box::new(MockCapture {
        sample_rate: 16_000,
        ring: Arc::clone(&ring),
    })));
    ring.write_mono_f32(&[0.5; 1_600]);
    assert!(engine.pump());
    assert!(engine.view().level > 0.0);
    engine.stop();
    assert!(!engine.pump());
    assert!(engine.view().level.abs() < f64::EPSILON);
}

#[test]
fn microphone_test_says_why_there_is_no_microphone() {
    let mut engine = crate::mic_test::MicTestEngine::default();
    engine.opened(Err(VoicePcmError::MicrophoneDenied("denied".to_owned())));
    assert!(!engine.pump());
    let failure = engine.view().failure.map(|failure| failure.code);
    assert_eq!(failure.as_deref(), Some("microphone_denied"));
}
