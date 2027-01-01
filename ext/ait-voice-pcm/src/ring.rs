//! Lock-free, allocation-free SPSC audio ring buffers for capture and playback callbacks.
//!
//! All synchronization uses standard atomics only (`unsafe_code = "forbid"`). Audio callbacks
//! never lock a mutex and never allocate on the heap.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};

use crate::dsp::compute_rms;

/// Stack chunk size used when downmixing or rendering inside audio callbacks.
#[cfg(any(not(target_arch = "wasm32"), test))]
const STACK_CHUNK_FRAMES: usize = 256;

/// Lock-free single-producer, single-consumer ring buffer of `f32` audio samples.
///
/// Sample bits are stored in `AtomicU32` slots so that reading and writing are completely
/// safe without `unsafe` blocks or locks.
pub(crate) struct SpscRing {
    slots: Box<[AtomicU32]>,
    mask: usize,
    head: AtomicUsize,
    tail: AtomicUsize,
}

impl SpscRing {
    /// Creates a ring buffer whose capacity is rounded up to a power of two (minimum 256).
    pub(crate) fn with_capacity(min_capacity: usize) -> Self {
        let capacity = min_capacity.max(256).next_power_of_two();
        let mut slots = Vec::with_capacity(capacity);
        for _ in 0..capacity {
            slots.push(AtomicU32::new(0));
        }
        Self {
            slots: slots.into_boxed_slice(),
            mask: capacity - 1,
            head: AtomicUsize::new(0),
            tail: AtomicUsize::new(0),
        }
    }

    /// Total sample capacity of the ring buffer.
    pub(crate) fn capacity(&self) -> usize {
        self.slots.len()
    }

    /// Number of samples currently buffered and ready to read.
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn len(&self) -> usize {
        let tail = self.tail.load(Ordering::Acquire);
        let head = self.head.load(Ordering::Acquire);
        tail.wrapping_sub(head)
    }

    /// Number of free sample slots available for writing.
    #[cfg(test)]
    pub(crate) fn free_space(&self) -> usize {
        self.capacity().saturating_sub(self.len())
    }

    /// Current wrapping consumer index.
    pub(crate) fn head(&self) -> usize {
        self.head.load(Ordering::Acquire)
    }

    /// Current wrapping producer index.
    pub(crate) fn tail(&self) -> usize {
        self.tail.load(Ordering::Acquire)
    }

    /// Pushes as many samples from `input` as fit without blocking.
    ///
    /// Returns the number of samples written. Must only be called by the single producer.
    pub(crate) fn push_slice(&self, input: &[f32]) -> usize {
        let tail = self.tail.load(Ordering::Relaxed);
        let head = self.head.load(Ordering::Acquire);
        let available = self.capacity().saturating_sub(tail.wrapping_sub(head));
        let count = input.len().min(available);
        for (offset, &sample) in input.iter().take(count).enumerate() {
            let slot = tail.wrapping_add(offset) & self.mask;
            self.slots[slot].store(sample.to_bits(), Ordering::Relaxed);
        }
        self.tail.store(tail.wrapping_add(count), Ordering::Release);
        count
    }

    /// Pops up to `output.len()` samples without blocking.
    ///
    /// Returns the number of samples read. Must only be called by the single consumer.
    pub(crate) fn pop_slice(&self, output: &mut [f32]) -> usize {
        let head = self.head.load(Ordering::Relaxed);
        let tail = self.tail.load(Ordering::Acquire);
        let available = tail.wrapping_sub(head);
        let count = output.len().min(available);
        for (offset, dst) in output.iter_mut().take(count).enumerate() {
            let slot = head.wrapping_add(offset) & self.mask;
            *dst = f32::from_bits(self.slots[slot].load(Ordering::Relaxed));
        }
        self.head.store(head.wrapping_add(count), Ordering::Release);
        count
    }

    /// Advances the consumer index by `count` samples without copying them.
    ///
    /// Must only be called by the single consumer, with `count <= available`.
    pub(crate) fn advance_head(&self, count: usize) {
        let head = self.head.load(Ordering::Relaxed);
        self.head.store(head.wrapping_add(count), Ordering::Release);
    }
}

/// Lock-free capture buffer connecting a hardware microphone callback to the session loop.
pub(crate) struct CaptureRing {
    ring: SpscRing,
    muted: AtomicBool,
    input_rms_bits: AtomicU32,
    overrun_samples: AtomicU64,
}

impl CaptureRing {
    /// Creates a new capture ring with at least `min_capacity` mono samples.
    pub(crate) fn with_capacity(min_capacity: usize) -> Self {
        Self {
            ring: SpscRing::with_capacity(min_capacity),
            muted: AtomicBool::new(false),
            input_rms_bits: AtomicU32::new(0.0_f32.to_bits()),
            overrun_samples: AtomicU64::new(0),
        }
    }

    /// Enables or disables the mute gate. When muted, captured samples are dropped and RMS is 0.
    pub(crate) fn set_muted(&self, muted: bool) {
        self.muted.store(muted, Ordering::Release);
        if muted {
            self.input_rms_bits
                .store(0.0_f32.to_bits(), Ordering::Relaxed);
        }
    }

    /// Whether capture is currently muted.
    pub(crate) fn is_muted(&self) -> bool {
        self.muted.load(Ordering::Acquire)
    }

    /// Most recent instantaneous input RMS level in `[0.0, 1.0]`.
    pub(crate) fn input_rms(&self) -> f32 {
        if self.is_muted() {
            0.0
        } else {
            f32::from_bits(self.input_rms_bits.load(Ordering::Relaxed))
        }
    }

    /// Total number of captured mono samples dropped due to ring overflow.
    #[cfg(test)]
    pub(crate) fn overrun_samples(&self) -> u64 {
        self.overrun_samples.load(Ordering::Relaxed)
    }

    /// Writes already-mono `f32` samples from a capture callback (lock-free, zero allocation).
    pub(crate) fn write_mono_f32(&self, mono: &[f32]) {
        if mono.is_empty() {
            return;
        }
        if self.muted.load(Ordering::Acquire) {
            self.input_rms_bits
                .store(0.0_f32.to_bits(), Ordering::Relaxed);
            return;
        }
        let rms = compute_rms(mono);
        self.input_rms_bits.store(rms.to_bits(), Ordering::Relaxed);
        let pushed = self.ring.push_slice(mono);
        if pushed < mono.len() {
            let dropped = (mono.len() - pushed) as u64;
            self.overrun_samples.fetch_add(dropped, Ordering::Relaxed);
        }
    }

    /// Downmixes interleaved multi-channel `f32` samples into mono and pushes them into the ring
    /// without allocating on the heap.
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn write_interleaved_f32(&self, interleaved: &[f32], channels: usize) {
        if interleaved.is_empty() || channels == 0 {
            return;
        }
        if channels == 1 {
            self.write_mono_f32(interleaved);
            return;
        }
        if self.muted.load(Ordering::Acquire) {
            self.input_rms_bits
                .store(0.0_f32.to_bits(), Ordering::Relaxed);
            return;
        }

        let total_frames = interleaved.len() / channels;
        if total_frames == 0 {
            return;
        }

        #[expect(
            clippy::cast_precision_loss,
            reason = "audio channel count is small (1..=32) and exact in f32"
        )]
        let inv_channels = 1.0_f32 / (channels as f32);
        let mut scratch = [0.0_f32; STACK_CHUNK_FRAMES];
        let mut sum_sq = 0.0_f64;
        let mut frame_offset = 0usize;

        while frame_offset < total_frames {
            let block_frames = (total_frames - frame_offset).min(STACK_CHUNK_FRAMES);
            for (index, slot) in scratch.iter_mut().take(block_frames).enumerate() {
                let base = (frame_offset + index) * channels;
                let mut acc = 0.0_f32;
                for ch in 0..channels {
                    acc += interleaved[base + ch];
                }
                let mono = acc * inv_channels;
                *slot = mono;
                sum_sq += f64::from(mono) * f64::from(mono);
            }
            let pushed = self.ring.push_slice(&scratch[..block_frames]);
            if pushed < block_frames {
                let dropped = (block_frames - pushed) as u64;
                self.overrun_samples.fetch_add(dropped, Ordering::Relaxed);
            }
            frame_offset += block_frames;
        }

        #[expect(
            clippy::cast_precision_loss,
            reason = "frame count per audio callback is small and RMS is a display level"
        )]
        let rms = (sum_sq / (total_frames as f64)).sqrt();
        #[expect(
            clippy::cast_possible_truncation,
            reason = "normalized RMS clamped to [0.0, 1.0] fits cleanly in f32"
        )]
        let rms_f32 = if rms.is_finite() {
            (rms as f32).clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.input_rms_bits
            .store(rms_f32.to_bits(), Ordering::Relaxed);
    }

    /// Drains all currently buffered mono samples into `out` (called from the session loop).
    pub(crate) fn drain_into(&self, out: &mut Vec<f32>) -> usize {
        let mut scratch = [0.0_f32; 1024];
        let mut total = 0usize;
        loop {
            let read = self.ring.pop_slice(&mut scratch);
            if read == 0 {
                break;
            }
            out.extend_from_slice(&scratch[..read]);
            total += read;
        }
        total
    }
}

/// Snapshot captured at the moment a playback barge-in interrupt is requested.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct InterruptSnapshot {
    /// New playback generation active after the interrupt.
    pub(crate) generation: u64,
    /// Exact number of device samples actually rendered before the interrupt.
    pub(crate) played_samples: u64,
    /// Monotonic consumer cursor observed at interrupt time.
    pub(crate) head_cursor: u64,
    /// Monotonic producer cursor at which old samples end.
    pub(crate) discard_cursor: u64,
}

/// Atomic progress snapshot read by the session loop from [`PlaybackRing`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct PlaybackStats {
    /// Total actual audio samples rendered to the hardware output (excludes silence and drops).
    pub(crate) played_samples: u64,
    /// Total queued samples discarded due to barge-in interrupts.
    pub(crate) discarded_samples: u64,
    /// Monotonic consumer cursor (`played_samples + discarded_samples`).
    pub(crate) head_cursor: u64,
    /// Monotonic producer cursor (total samples ever pushed).
    pub(crate) tail_cursor: u64,
    /// Interrupt generation most recently acknowledged by the audio callback.
    pub(crate) consumer_discard_gen: u64,
    /// Latest interrupt generation requested by the producer.
    pub(crate) producer_discard_gen: u64,
    /// Latest output RMS level in `[0.0, 1.0]`.
    pub(crate) output_rms: f32,
}

/// Lock-free playback buffer with exact played-sample accounting and instant barge-in flushing.
pub(crate) struct PlaybackRing {
    ring: SpscRing,
    discard_target: AtomicUsize,
    discard_gen: AtomicU64,
    consumer_discard_gen: AtomicU64,
    total_played_samples: AtomicU64,
    total_discarded_samples: AtomicU64,
    head_cursor: AtomicU64,
    tail_cursor: AtomicU64,
    prebuffer_samples: AtomicUsize,
    priming: AtomicBool,
    drain_immediately: AtomicBool,
    output_rms_bits: AtomicU32,
}

impl PlaybackRing {
    /// Creates a playback ring with `min_capacity` mono device samples and `initial_prebuffer`
    /// priming threshold.
    pub(crate) fn with_capacity(min_capacity: usize, initial_prebuffer: usize) -> Self {
        Self {
            ring: SpscRing::with_capacity(min_capacity),
            discard_target: AtomicUsize::new(0),
            discard_gen: AtomicU64::new(0),
            consumer_discard_gen: AtomicU64::new(0),
            total_played_samples: AtomicU64::new(0),
            total_discarded_samples: AtomicU64::new(0),
            head_cursor: AtomicU64::new(0),
            tail_cursor: AtomicU64::new(0),
            prebuffer_samples: AtomicUsize::new(initial_prebuffer),
            priming: AtomicBool::new(initial_prebuffer > 0),
            drain_immediately: AtomicBool::new(false),
            output_rms_bits: AtomicU32::new(0.0_f32.to_bits()),
        }
    }

    /// Capacity of the underlying sample ring.
    #[cfg(test)]
    pub(crate) fn capacity(&self) -> usize {
        self.ring.capacity()
    }

    /// Currently free sample slots in the ring.
    #[cfg(test)]
    pub(crate) fn free_space(&self) -> usize {
        self.ring.free_space()
    }

    /// Allows the consumer to start rendering immediately even if buffered samples are below the
    /// priming threshold (used when a short utterance reaches its final chunk).
    pub(crate) fn allow_immediate_drain(&self) {
        self.drain_immediately.store(true, Ordering::Release);
    }

    /// Pushes resampled mono device samples into the playback ring.
    ///
    /// Returns `(pushed_count, start_cursor, end_cursor)`.
    pub(crate) fn push_samples(&self, samples: &[f32]) -> (usize, u64, u64) {
        let start = self.tail_cursor.load(Ordering::Relaxed);
        let pushed = self.ring.push_slice(samples);
        let end = start.saturating_add(pushed as u64);
        self.tail_cursor.store(end, Ordering::Release);
        (pushed, start, end)
    }

    /// Requests an immediate lock-free barge-in flush.
    ///
    /// All samples pushed before this call will be skipped on the consumer's very next audio
    /// callback without incrementing `total_played_samples`, while immediately outputting silence.
    pub(crate) fn request_interrupt(&self, reset_prebuffer: usize) -> InterruptSnapshot {
        let discard_tail = self.ring.tail();
        let discard_cursor = self.tail_cursor.load(Ordering::Acquire);
        let played_samples = self.total_played_samples.load(Ordering::Acquire);
        let head_cursor = self.head_cursor.load(Ordering::Acquire);

        self.discard_target.store(discard_tail, Ordering::Release);
        self.prebuffer_samples
            .store(reset_prebuffer, Ordering::Release);
        self.priming.store(reset_prebuffer > 0, Ordering::Release);
        self.drain_immediately.store(false, Ordering::Release);
        self.output_rms_bits
            .store(0.0_f32.to_bits(), Ordering::Relaxed);
        let generation = self.discard_gen.fetch_add(1, Ordering::AcqRel) + 1;

        InterruptSnapshot {
            generation,
            played_samples,
            head_cursor,
            discard_cursor,
        }
    }

    /// Reads an atomic progress snapshot for ACK reconciliation and level metering.
    pub(crate) fn stats(&self) -> PlaybackStats {
        let consumer_discard_gen = self.consumer_discard_gen.load(Ordering::Acquire);
        let head_cursor = self.head_cursor.load(Ordering::Acquire);
        let played_samples = self.total_played_samples.load(Ordering::Acquire);
        let discarded_samples = self.total_discarded_samples.load(Ordering::Acquire);
        let tail_cursor = self.tail_cursor.load(Ordering::Acquire);
        let producer_discard_gen = self.discard_gen.load(Ordering::Acquire);
        let output_rms = f32::from_bits(self.output_rms_bits.load(Ordering::Relaxed));
        PlaybackStats {
            played_samples,
            discarded_samples,
            head_cursor,
            tail_cursor,
            consumer_discard_gen,
            producer_discard_gen,
            output_rms,
        }
    }

    /// Renders audio into an interleaved hardware output buffer inside the audio callback.
    ///
    /// Lock-free and allocation-free. Returns the number of actual audio frames rendered
    /// (excluding silence padding and discarded samples).
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn render_into(
        &self,
        output: &mut [f32],
        channels: usize,
        underrun_prebuffer_samples: usize,
    ) -> usize {
        if output.is_empty() || channels == 0 {
            return 0;
        }

        // Handle pending barge-in flush first so output silences on the very first callback.
        let desired_gen = self.discard_gen.load(Ordering::Acquire);
        let current_gen = self.consumer_discard_gen.load(Ordering::Relaxed);
        if desired_gen != current_gen {
            self.apply_pending_discard(desired_gen);
            output.fill(0.0);
            self.output_rms_bits
                .store(0.0_f32.to_bits(), Ordering::Relaxed);
            return 0;
        }

        let total_frames = output.len() / channels;
        if total_frames == 0 {
            output.fill(0.0);
            return 0;
        }

        if self.priming.load(Ordering::Acquire) {
            let needed = self.prebuffer_samples.load(Ordering::Acquire);
            let drain_now = self.drain_immediately.load(Ordering::Acquire);
            let available = self.ring.len();
            if available == 0 || (!drain_now && available < needed) {
                output.fill(0.0);
                self.output_rms_bits
                    .store(0.0_f32.to_bits(), Ordering::Relaxed);
                return 0;
            }
            self.priming.store(false, Ordering::Release);
        }

        let mut scratch = [0.0_f32; STACK_CHUNK_FRAMES];
        let mut rendered_frames = 0usize;
        let mut sum_sq = 0.0_f64;

        while rendered_frames < total_frames {
            let want = (total_frames - rendered_frames).min(STACK_CHUNK_FRAMES);
            let got = self.ring.pop_slice(&mut scratch[..want]);
            for (index, &sample) in scratch.iter().take(got).enumerate() {
                let base = (rendered_frames + index) * channels;
                for ch in 0..channels {
                    output[base + ch] = sample;
                }
                sum_sq += f64::from(sample) * f64::from(sample);
            }
            rendered_frames += got;
            if got < want {
                // Underrun: pad the remainder with silence and re-arm short recovery prebuffer.
                let silence_start = rendered_frames * channels;
                output[silence_start..].fill(0.0);
                self.drain_immediately.store(false, Ordering::Release);
                if underrun_prebuffer_samples > 0 {
                    self.prebuffer_samples
                        .store(underrun_prebuffer_samples, Ordering::Release);
                    self.priming.store(true, Ordering::Release);
                }
                break;
            }
        }

        if rendered_frames > 0 {
            let added = rendered_frames as u64;
            self.total_played_samples.fetch_add(added, Ordering::AcqRel);
            self.head_cursor.fetch_add(added, Ordering::Release);

            #[expect(
                clippy::cast_precision_loss,
                reason = "frame count per audio callback is small and RMS is a display level"
            )]
            let rms = (sum_sq / (total_frames as f64)).sqrt();
            #[expect(
                clippy::cast_possible_truncation,
                reason = "normalized RMS clamped to [0.0, 1.0] fits cleanly in f32"
            )]
            let rms_f32 = if rms.is_finite() {
                (rms as f32).clamp(0.0, 1.0)
            } else {
                0.0
            };
            self.output_rms_bits
                .store(rms_f32.to_bits(), Ordering::Relaxed);
        } else {
            self.output_rms_bits
                .store(0.0_f32.to_bits(), Ordering::Relaxed);
        }

        rendered_frames
    }

    /// Pops buffered samples for an external playback sink (such as the `WebAudio` `AudioWorklet`)
    /// without marking them played yet.
    ///
    /// Returns `(discarded_for_gen, popped_count)`.
    #[cfg(any(target_arch = "wasm32", test))]
    pub(crate) fn pop_for_external_sink(&self, out: &mut [f32]) -> (Option<u64>, usize) {
        let desired_gen = self.discard_gen.load(Ordering::Acquire);
        let current_gen = self.consumer_discard_gen.load(Ordering::Relaxed);
        if desired_gen != current_gen {
            let discard_tail = self.discard_target.load(Ordering::Acquire);
            let cur_head = self.ring.head();
            let cur_tail = self.ring.tail();
            let target_dist = discard_tail.wrapping_sub(cur_head);
            let available = cur_tail.wrapping_sub(cur_head);
            if target_dist > 0 && target_dist <= available {
                self.ring.advance_head(target_dist);
                self.total_discarded_samples
                    .fetch_add(target_dist as u64, Ordering::AcqRel);
                self.head_cursor
                    .fetch_add(target_dist as u64, Ordering::Release);
            }
            return (Some(desired_gen), 0);
        }
        (None, self.ring.pop_slice(out))
    }

    /// Records progress reported back by an external playback sink (`WebAudio` `AudioWorklet`).
    #[cfg(any(target_arch = "wasm32", test))]
    pub(crate) fn record_external_progress(
        &self,
        played_samples: u64,
        discarded_samples: u64,
        output_rms: f32,
        completed_gen: u64,
    ) {
        if played_samples > 0 {
            self.total_played_samples
                .fetch_add(played_samples, Ordering::AcqRel);
        }
        if discarded_samples > 0 {
            self.total_discarded_samples
                .fetch_add(discarded_samples, Ordering::AcqRel);
        }
        let cursor_advance = played_samples.saturating_add(discarded_samples);
        if cursor_advance > 0 {
            self.head_cursor
                .fetch_add(cursor_advance, Ordering::Release);
        }
        let clamped_rms = if output_rms.is_finite() {
            output_rms.clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.output_rms_bits
            .store(clamped_rms.to_bits(), Ordering::Relaxed);
        self.consumer_discard_gen
            .store(completed_gen, Ordering::Release);
    }

    #[cfg(any(not(target_arch = "wasm32"), test))]
    fn apply_pending_discard(&self, desired_gen: u64) {
        let target = self.discard_target.load(Ordering::Acquire);
        let cur_head = self.ring.head();
        let cur_tail = self.ring.tail();
        let target_dist = target.wrapping_sub(cur_head);
        let available = cur_tail.wrapping_sub(cur_head);
        if target_dist > 0 && target_dist <= available {
            self.ring.advance_head(target_dist);
            let discarded = target_dist as u64;
            self.total_discarded_samples
                .fetch_add(discarded, Ordering::AcqRel);
            self.head_cursor.fetch_add(discarded, Ordering::Release);
        }
        self.consumer_discard_gen
            .store(desired_gen, Ordering::Release);
    }
}
