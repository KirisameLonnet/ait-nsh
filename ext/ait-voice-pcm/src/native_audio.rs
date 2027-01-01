//! Native audio capture and playback backend using `cpal` with lock-free ring buffers.

use std::sync::{Arc, Mutex};

use ait_client_core::bridge::LocalFuture;
use cpal::Sample;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{
    Device, Error, ErrorKind, FromSample, I24, InputCallbackInfo, OutputCallbackInfo, SampleFormat,
    SizedSample, Stream, StreamConfig,
};

use crate::MicrophonePermission;
use crate::backend::{AudioBackend, CaptureHandle, PlaybackHandle, StreamFormat};
use crate::dsp::{INITIAL_PREBUFFER_MS, UNDERRUN_PREBUFFER_MS, ms_to_samples};
use crate::error::VoicePcmError;
use crate::ring::{CaptureRing, PlaybackRing};

/// Capture ring capacity (~1.36 seconds at 48 kHz mono).
const CAPTURE_RING_CAPACITY: usize = 65_536;

/// Playback ring capacity (262,144 `f32` samples = 1 MiB, ~5.46 seconds at 48 kHz mono).
const PLAYBACK_RING_CAPACITY: usize = 262_144;

/// Fixed stack scratch buffer size used inside hardware audio callbacks (zero heap allocation).
const CALLBACK_SCRATCH_SAMPLES: usize = 512;

/// Production native audio backend backed by `cpal`.
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct CpalBackend;

impl AudioBackend for CpalBackend {
    fn is_supported(&self) -> bool {
        true
    }

    fn permission(&self) -> LocalFuture<'static, MicrophonePermission> {
        Box::pin(async move { probe_microphone_permission(false) })
    }

    fn request_permission(&self) -> LocalFuture<'static, MicrophonePermission> {
        Box::pin(async move { probe_microphone_permission(true) })
    }

    fn open_capture(&self) -> LocalFuture<'static, Result<Box<dyn CaptureHandle>, VoicePcmError>> {
        Box::pin(async move { open_native_capture() })
    }

    fn open_playback(
        &self,
    ) -> LocalFuture<'static, Result<Box<dyn PlaybackHandle>, VoicePcmError>> {
        Box::pin(async move { open_native_playback() })
    }
}

fn probe_microphone_permission(open_probe_stream: bool) -> MicrophonePermission {
    let host = cpal::default_host();
    let Some(device) = host.default_input_device() else {
        return MicrophonePermission::Unavailable;
    };
    let config = match device.default_input_config() {
        Ok(cfg) => cfg,
        Err(err) => return map_permission_error(&err),
    };
    if !open_probe_stream {
        return MicrophonePermission::Granted;
    }
    let stream_config: StreamConfig = config.into();
    let probe_result = match config.sample_format() {
        SampleFormat::F32 => device.build_input_stream(
            stream_config,
            |_data: &[f32], _: &InputCallbackInfo| {},
            |_err: Error| {},
            None,
        ),
        SampleFormat::I16 => device.build_input_stream(
            stream_config,
            |_data: &[i16], _: &InputCallbackInfo| {},
            |_err: Error| {},
            None,
        ),
        SampleFormat::I32 => device.build_input_stream(
            stream_config,
            |_data: &[i32], _: &InputCallbackInfo| {},
            |_err: Error| {},
            None,
        ),
        _ => return MicrophonePermission::Granted,
    };
    match probe_result {
        Ok(stream) => {
            drop(stream);
            MicrophonePermission::Granted
        }
        Err(err) => map_permission_error(&err),
    }
}

fn map_permission_error(err: &Error) -> MicrophonePermission {
    match err.kind() {
        ErrorKind::PermissionDenied => MicrophonePermission::Denied,
        ErrorKind::DeviceNotAvailable | ErrorKind::HostUnavailable => {
            MicrophonePermission::Unavailable
        }
        _ => MicrophonePermission::Undetermined,
    }
}

fn map_cpal_error(err: &Error) -> VoicePcmError {
    match err.kind() {
        ErrorKind::PermissionDenied => VoicePcmError::MicrophoneDenied(err.to_string()),
        ErrorKind::DeviceNotAvailable | ErrorKind::HostUnavailable => {
            VoicePcmError::DeviceUnavailable(err.to_string())
        }
        ErrorKind::StreamInvalidated | ErrorKind::DeviceBusy => {
            VoicePcmError::DeviceLost(err.to_string())
        }
        _ => VoicePcmError::DeviceLost(err.to_string()),
    }
}

fn is_benign_stream_error(err: &Error) -> bool {
    matches!(
        err.kind(),
        ErrorKind::DeviceChanged | ErrorKind::Xrun | ErrorKind::RealtimeDenied
    )
}

struct NativeCaptureHandle {
    format: StreamFormat,
    ring: Arc<CaptureRing>,
    error_slot: Arc<Mutex<Option<VoicePcmError>>>,
    stream: Option<Stream>,
}

impl CaptureHandle for NativeCaptureHandle {
    fn format(&self) -> StreamFormat {
        self.format
    }

    fn ring(&self) -> Arc<CaptureRing> {
        Arc::clone(&self.ring)
    }

    fn take_error(&self) -> Option<VoicePcmError> {
        self.error_slot
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
    }

    fn stop(&mut self) {
        self.stream = None;
    }
}

impl Drop for NativeCaptureHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

struct NativePlaybackHandle {
    format: StreamFormat,
    ring: Arc<PlaybackRing>,
    error_slot: Arc<Mutex<Option<VoicePcmError>>>,
    stream: Option<Stream>,
}

impl PlaybackHandle for NativePlaybackHandle {
    fn format(&self) -> StreamFormat {
        self.format
    }

    fn ring(&self) -> Arc<PlaybackRing> {
        Arc::clone(&self.ring)
    }

    fn take_error(&self) -> Option<VoicePcmError> {
        self.error_slot
            .lock()
            .ok()
            .and_then(|mut guard| guard.take())
    }

    fn stop(&mut self) {
        let _ = self.ring.request_interrupt(0);
        self.stream = None;
    }
}

impl Drop for NativePlaybackHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

fn open_native_capture() -> Result<Box<dyn CaptureHandle>, VoicePcmError> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| VoicePcmError::DeviceUnavailable("no default input device".to_owned()))?;
    let supported = device
        .default_input_config()
        .map_err(|err| map_cpal_error(&err))?;

    let sample_rate = supported.sample_rate();
    let channels = supported.channels();
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();

    let ring = Arc::new(CaptureRing::with_capacity(CAPTURE_RING_CAPACITY));
    let error_slot: Arc<Mutex<Option<VoicePcmError>>> = Arc::new(Mutex::new(None));

    let stream = build_typed_input_stream(
        &device,
        sample_format,
        config,
        usize::from(channels),
        Arc::clone(&ring),
        Arc::clone(&error_slot),
    )?;
    stream.play().map_err(|err| map_cpal_error(&err))?;

    Ok(Box::new(NativeCaptureHandle {
        format: StreamFormat {
            sample_rate,
            channels,
        },
        ring,
        error_slot,
        stream: Some(stream),
    }))
}

fn build_typed_input_stream(
    device: &Device,
    sample_format: SampleFormat,
    config: StreamConfig,
    channels: usize,
    ring: Arc<CaptureRing>,
    error_slot: Arc<Mutex<Option<VoicePcmError>>>,
) -> Result<Stream, VoicePcmError> {
    match sample_format {
        SampleFormat::F32 => build_input_for::<f32>(device, config, channels, ring, error_slot),
        SampleFormat::F64 => build_input_for::<f64>(device, config, channels, ring, error_slot),
        SampleFormat::I8 => build_input_for::<i8>(device, config, channels, ring, error_slot),
        SampleFormat::I16 => build_input_for::<i16>(device, config, channels, ring, error_slot),
        SampleFormat::I24 => build_input_for::<I24>(device, config, channels, ring, error_slot),
        SampleFormat::I32 => build_input_for::<i32>(device, config, channels, ring, error_slot),
        SampleFormat::U8 => build_input_for::<u8>(device, config, channels, ring, error_slot),
        SampleFormat::U16 => build_input_for::<u16>(device, config, channels, ring, error_slot),
        SampleFormat::U32 => build_input_for::<u32>(device, config, channels, ring, error_slot),
        other => Err(VoicePcmError::UnsupportedFormat(format!(
            "unsupported input sample format {other:?}"
        ))),
    }
}

fn build_input_for<T>(
    device: &Device,
    config: StreamConfig,
    channels: usize,
    ring: Arc<CaptureRing>,
    error_slot: Arc<Mutex<Option<VoicePcmError>>>,
) -> Result<Stream, VoicePcmError>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let err_fn = move |err: Error| {
        if !is_benign_stream_error(&err)
            && let Ok(mut guard) = error_slot.lock()
        {
            *guard = Some(map_cpal_error(&err));
        }
    };

    let data_fn = move |data: &[T], _: &InputCallbackInfo| {
        if data.is_empty() || channels == 0 {
            return;
        }
        let max_frames = (CALLBACK_SCRATCH_SAMPLES / channels).max(1);
        let chunk_samples = max_frames * channels;
        let mut scratch = [0.0_f32; CALLBACK_SCRATCH_SAMPLES];
        for chunk in data.chunks(chunk_samples) {
            let count = chunk.len().min(CALLBACK_SCRATCH_SAMPLES);
            for (dst, &src) in scratch.iter_mut().take(count).zip(chunk.iter()) {
                *dst = f32::from_sample(src);
            }
            ring.write_interleaved_f32(&scratch[..count], channels);
        }
    };

    device
        .build_input_stream(config, data_fn, err_fn, None)
        .map_err(|err| map_cpal_error(&err))
}

fn open_native_playback() -> Result<Box<dyn PlaybackHandle>, VoicePcmError> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| VoicePcmError::DeviceUnavailable("no default output device".to_owned()))?;
    let supported = device
        .default_output_config()
        .map_err(|err| map_cpal_error(&err))?;

    let sample_rate = supported.sample_rate();
    let channels = supported.channels();
    let sample_format = supported.sample_format();
    let config: StreamConfig = supported.into();

    let initial_prebuffer = ms_to_samples(INITIAL_PREBUFFER_MS, sample_rate);
    let underrun_prebuffer = ms_to_samples(UNDERRUN_PREBUFFER_MS, sample_rate);
    let ring = Arc::new(PlaybackRing::with_capacity(
        PLAYBACK_RING_CAPACITY,
        initial_prebuffer,
    ));
    let error_slot: Arc<Mutex<Option<VoicePcmError>>> = Arc::new(Mutex::new(None));

    let stream = build_typed_output_stream(
        &device,
        sample_format,
        config,
        usize::from(channels),
        underrun_prebuffer,
        Arc::clone(&ring),
        Arc::clone(&error_slot),
    )?;
    stream.play().map_err(|err| map_cpal_error(&err))?;

    Ok(Box::new(NativePlaybackHandle {
        format: StreamFormat {
            sample_rate,
            channels,
        },
        ring,
        error_slot,
        stream: Some(stream),
    }))
}

fn build_typed_output_stream(
    device: &Device,
    sample_format: SampleFormat,
    config: StreamConfig,
    channels: usize,
    underrun_prebuffer: usize,
    ring: Arc<PlaybackRing>,
    error_slot: Arc<Mutex<Option<VoicePcmError>>>,
) -> Result<Stream, VoicePcmError> {
    match sample_format {
        SampleFormat::F32 => build_output_for::<f32>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::F64 => build_output_for::<f64>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::I8 => build_output_for::<i8>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::I16 => build_output_for::<i16>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::I24 => build_output_for::<I24>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::I32 => build_output_for::<i32>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::U8 => build_output_for::<u8>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::U16 => build_output_for::<u16>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        SampleFormat::U32 => build_output_for::<u32>(
            device,
            config,
            channels,
            underrun_prebuffer,
            ring,
            error_slot,
        ),
        other => Err(VoicePcmError::UnsupportedFormat(format!(
            "unsupported output sample format {other:?}"
        ))),
    }
}

fn build_output_for<T>(
    device: &Device,
    config: StreamConfig,
    channels: usize,
    underrun_prebuffer: usize,
    ring: Arc<PlaybackRing>,
    error_slot: Arc<Mutex<Option<VoicePcmError>>>,
) -> Result<Stream, VoicePcmError>
where
    T: SizedSample + FromSample<f32>,
{
    let err_fn = move |err: Error| {
        if !is_benign_stream_error(&err)
            && let Ok(mut guard) = error_slot.lock()
        {
            *guard = Some(map_cpal_error(&err));
        }
    };

    let data_fn = move |data: &mut [T], _: &OutputCallbackInfo| {
        if data.is_empty() || channels == 0 {
            return;
        }
        let max_frames = (CALLBACK_SCRATCH_SAMPLES / channels).max(1);
        let chunk_samples = max_frames * channels;
        let mut scratch = [0.0_f32; CALLBACK_SCRATCH_SAMPLES];
        for chunk in data.chunks_mut(chunk_samples) {
            let count = chunk.len().min(CALLBACK_SCRATCH_SAMPLES);
            let _ = ring.render_into(&mut scratch[..count], channels, underrun_prebuffer);
            for (dst, &src) in chunk.iter_mut().take(count).zip(scratch.iter()) {
                *dst = T::from_sample(src);
            }
        }
    };

    device
        .build_output_stream(config, data_fn, err_fn, None)
        .map_err(|err| map_cpal_error(&err))
}
