//! Playback queue, chunk-completion tracking for `voice.audio.played`, and instant barge-in.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use ait_wire::types::voice::AudioOutput;

use crate::dsp::{
    DEFAULT_PLAYBACK_RATE, INITIAL_PREBUFFER_MS, StreamingResampler, decode_wire_audio,
    ms_to_samples,
};
use crate::error::VoicePcmError;
use crate::ring::PlaybackRing;

/// Maximum unplayed chunks buffered locally (Blueprint 7.4).
pub(crate) const MAX_QUEUED_CHUNKS: usize = 32;

/// Maximum unplayed encoded audio bytes buffered locally (1 MiB, Blueprint 7.4).
pub(crate) const MAX_QUEUED_BYTES: usize = 1024 * 1024;

/// A chunk confirmed as completely rendered by the hardware playback callback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PlayedChunkAck {
    /// Wire chunk ID to echo in `voice.audio.played`.
    pub(crate) id: String,
    /// Number of decoded mono source samples in this chunk.
    pub(crate) source_samples: u64,
    /// Source sample rate in Hz.
    pub(crate) source_rate: u32,
}

/// Summary returned when barge-in interrupts playback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InterruptReport {
    /// Chunks that had already finished rendering before the interrupt took effect.
    pub(crate) completed_before_interrupt: Vec<PlayedChunkAck>,
    /// Unplayed or partially played chunk IDs dropped without acknowledgment.
    pub(crate) dropped_chunk_ids: Vec<String>,
    /// Exact device sample count actually played up to the interrupt boundary.
    pub(crate) locked_device_samples: u64,
    /// Exact source sample count across fully acknowledged chunks before the interrupt.
    pub(crate) locked_source_samples: u64,
}

struct TrackedChunk {
    id: String,
    generation: u64,
    end_device_cursor: u64,
    source_samples: u64,
    source_rate: u32,
    encoded_bytes: usize,
}

struct StagedGroup {
    next_index: u32,
    final_index: Option<u32>,
    chunks: BTreeMap<u32, AudioOutput>,
}

/// Coordinates decoding, resampling, prebuffering, ACK reconciliation, and barge-in flushing
/// against a lock-free [`PlaybackRing`].
pub(crate) struct PlaybackPipeline {
    device_rate: u32,
    ring: Arc<PlaybackRing>,
    resampler: StreamingResampler,
    generation: u64,
    tracked: VecDeque<TrackedChunk>,
    queued_bytes: usize,
    staged_groups: BTreeMap<String, StagedGroup>,
    group_order: VecDeque<String>,
    acked_source_samples: u64,
    locked_device_samples: u64,
    locked_source_samples: u64,
    resampled_scratch: Vec<f32>,
    staging_overflow: VecDeque<PendingRingChunk>,
}

struct PendingRingChunk {
    id: String,
    generation: u64,
    samples: Vec<f32>,
    offset: usize,
    source_samples: u64,
    source_rate: u32,
    encoded_bytes: usize,
    is_last_chunk: bool,
}

impl PlaybackPipeline {
    /// Creates a new playback pipeline targeting `device_rate` Hz on `ring`.
    pub(crate) fn new(device_rate: u32, ring: Arc<PlaybackRing>) -> Result<Self, VoicePcmError> {
        let resampler = StreamingResampler::new(DEFAULT_PLAYBACK_RATE, device_rate)?;
        Ok(Self {
            device_rate,
            ring,
            resampler,
            generation: 0,
            tracked: VecDeque::new(),
            queued_bytes: 0,
            staged_groups: BTreeMap::new(),
            group_order: VecDeque::new(),
            acked_source_samples: 0,
            locked_device_samples: 0,
            locked_source_samples: 0,
            resampled_scratch: Vec::with_capacity(4096),
            staging_overflow: VecDeque::new(),
        })
    }

    /// Enqueues an incoming `voice.audio.output` chunk for playback.
    ///
    /// Out-of-order chunks that carry both `group_id` and `chunk_index` are reordered within
    /// their utterance group before feeding the continuous resampler.
    pub(crate) fn enqueue(&mut self, output: AudioOutput) -> Result<(), VoicePcmError> {
        let encoded_bytes = output.audio.as_bytes().len();
        let total_chunks = self.total_pending_chunks();
        if total_chunks >= MAX_QUEUED_CHUNKS
            || self.queued_bytes.saturating_add(encoded_bytes) > MAX_QUEUED_BYTES
        {
            return Err(VoicePcmError::CapacityExceeded(format!(
                "playback queue full ({total_chunks} chunks, {} bytes)",
                self.queued_bytes
            )));
        }

        if let (Some(group_id), Some(chunk_index)) = (output.group_id.clone(), output.chunk_index) {
            self.queued_bytes = self.queued_bytes.saturating_add(encoded_bytes);
            let is_last = output.is_last_chunk.unwrap_or(false);
            let entry = self
                .staged_groups
                .entry(group_id.clone())
                .or_insert_with(|| {
                    self.group_order.push_back(group_id);
                    StagedGroup {
                        next_index: 0,
                        final_index: None,
                        chunks: BTreeMap::new(),
                    }
                });
            if is_last {
                entry.final_index = Some(chunk_index);
            }
            entry.chunks.insert(chunk_index, output);
            self.drain_staged_groups()?;
            return Ok(());
        }

        self.queued_bytes = self.queued_bytes.saturating_add(encoded_bytes);
        self.push_ready_chunk(&output, encoded_bytes)
    }

    /// Pumps any overflow samples into the lock-free ring as space frees up.
    pub(crate) fn pump_ring(&mut self) {
        while let Some(front) = self.staging_overflow.front_mut() {
            let remaining = &front.samples[front.offset..];
            let (pushed, _start, end_cursor) = self.ring.push_samples(remaining);
            front.offset += pushed;
            if front.offset < front.samples.len() {
                break;
            }
            let Some(done) = self.staging_overflow.pop_front() else {
                break;
            };
            if done.is_last_chunk {
                self.ring.allow_immediate_drain();
            }
            self.tracked.push_back(TrackedChunk {
                id: done.id,
                generation: done.generation,
                end_device_cursor: end_cursor,
                source_samples: done.source_samples,
                source_rate: done.source_rate,
                encoded_bytes: done.encoded_bytes,
            });
        }
    }

    /// Polls the hardware ring buffer and returns every chunk whose final sample has been
    /// completely rendered by the speaker callback.
    pub(crate) fn poll_completed_acks(&mut self) -> Vec<PlayedChunkAck> {
        self.pump_ring();
        let stats = self.ring.stats();
        let mut acked = Vec::new();
        while let Some(front) = self.tracked.front() {
            if front.generation != self.generation {
                self.tracked.pop_front();
                continue;
            }
            if stats.consumer_discard_gen < front.generation {
                break;
            }
            if stats.head_cursor >= front.end_device_cursor {
                let Some(chunk) = self.tracked.pop_front() else {
                    break;
                };
                self.queued_bytes = self.queued_bytes.saturating_sub(chunk.encoded_bytes);
                self.acked_source_samples = self
                    .acked_source_samples
                    .saturating_add(chunk.source_samples);
                acked.push(PlayedChunkAck {
                    id: chunk.id,
                    source_samples: chunk.source_samples,
                    source_rate: chunk.source_rate,
                });
            } else {
                break;
            }
        }
        acked
    }

    /// Immediately interrupts playback (barge-in): flushes all unplayed chunks, signals the
    /// lock-free playback ring to silence on its next callback, and locks the played count.
    pub(crate) fn interrupt(&mut self) -> InterruptReport {
        let completed_before_interrupt = self.poll_completed_acks();
        let reset_prebuffer = ms_to_samples(INITIAL_PREBUFFER_MS, self.device_rate);
        let snapshot = self.ring.request_interrupt(reset_prebuffer);
        self.generation = snapshot.generation;

        let mut dropped_chunk_ids = Vec::new();
        for chunk in self.tracked.drain(..) {
            dropped_chunk_ids.push(chunk.id);
        }
        for chunk in self.staging_overflow.drain(..) {
            dropped_chunk_ids.push(chunk.id);
        }
        for group in self.staged_groups.values_mut() {
            for chunk in group.chunks.values() {
                dropped_chunk_ids.push(chunk.id.clone());
            }
        }
        self.staged_groups.clear();
        self.group_order.clear();
        self.queued_bytes = 0;
        self.resampler.reset();

        self.locked_device_samples = snapshot.played_samples;
        self.locked_source_samples = self.acked_source_samples;

        InterruptReport {
            completed_before_interrupt,
            dropped_chunk_ids,
            locked_device_samples: snapshot.played_samples,
            locked_source_samples: self.acked_source_samples,
        }
    }

    /// Whether any audio chunks are queued, staged, or currently playing on the hardware ring.
    pub(crate) fn is_playing(&self) -> bool {
        !self.tracked.is_empty()
            || !self.staging_overflow.is_empty()
            || !self.staged_groups.is_empty()
    }

    /// Number of currently unacknowledged chunks tracked or staged.
    pub(crate) fn total_pending_chunks(&self) -> usize {
        let staged: usize = self.staged_groups.values().map(|g| g.chunks.len()).sum();
        self.tracked.len() + self.staging_overflow.len() + staged
    }

    /// Latest hardware output RMS level in `[0.0, 1.0]`.
    pub(crate) fn output_rms(&self) -> f32 {
        self.ring.stats().output_rms
    }

    /// Exact total device samples rendered by the playback hardware so far.
    #[cfg(test)]
    pub(crate) fn played_device_samples(&self) -> u64 {
        self.ring.stats().played_samples
    }

    /// Total source samples across all fully acknowledged chunks.
    #[cfg(test)]
    pub(crate) fn acked_source_samples(&self) -> u64 {
        self.acked_source_samples
    }

    /// Device sample count locked at the most recent barge-in interrupt.
    #[cfg(test)]
    pub(crate) fn locked_device_samples(&self) -> u64 {
        self.locked_device_samples
    }

    /// Source sample count locked at the most recent barge-in interrupt.
    #[cfg(test)]
    pub(crate) fn locked_source_samples(&self) -> u64 {
        self.locked_source_samples
    }

    fn drain_staged_groups(&mut self) -> Result<(), VoicePcmError> {
        while let Some(active_id) = self.group_order.front().cloned() {
            let next_chunk = self.staged_groups.get_mut(&active_id).and_then(|group| {
                let item = group.chunks.remove(&group.next_index)?;
                group.next_index = group.next_index.saturating_add(1);
                Some(item)
            });

            if let Some(chunk) = next_chunk {
                let encoded_bytes = chunk.audio.as_bytes().len();
                self.push_ready_chunk(&chunk, encoded_bytes)?;
                let finished = self.staged_groups.get(&active_id).is_some_and(|group| {
                    group
                        .final_index
                        .is_some_and(|last| group.next_index > last)
                });
                if finished {
                    self.staged_groups.remove(&active_id);
                    self.group_order.pop_front();
                }
            } else {
                let finished = self.staged_groups.get(&active_id).is_some_and(|group| {
                    group
                        .final_index
                        .is_some_and(|last| group.next_index > last)
                });
                if finished {
                    self.staged_groups.remove(&active_id);
                    self.group_order.pop_front();
                } else {
                    break;
                }
            }
        }
        Ok(())
    }

    fn push_ready_chunk(
        &mut self,
        output: &AudioOutput,
        encoded_bytes: usize,
    ) -> Result<(), VoicePcmError> {
        let decoded = decode_wire_audio(output.audio.as_bytes(), output.format)?;
        let source_samples = decoded.samples.len() as u64;
        let is_last = output.is_last_chunk.unwrap_or(false);

        if self.resampler.in_rate() != decoded.sample_rate
            || self.resampler.out_rate() != self.device_rate
        {
            self.resampler = StreamingResampler::new(decoded.sample_rate, self.device_rate)?;
        }

        self.resampled_scratch.clear();
        self.resampler
            .process(&decoded.samples, &mut self.resampled_scratch)?;
        if is_last {
            self.resampler.flush(&mut self.resampled_scratch)?;
        }

        if self.resampled_scratch.is_empty() {
            // An empty or pure-delay chunk completes at the current tail cursor.
            let tail = self.ring.stats().tail_cursor;
            if is_last {
                self.ring.allow_immediate_drain();
            }
            self.tracked.push_back(TrackedChunk {
                id: output.id.clone(),
                generation: self.generation,
                end_device_cursor: tail,
                source_samples,
                source_rate: decoded.sample_rate,
                encoded_bytes,
            });
            return Ok(());
        }

        if self.staging_overflow.is_empty() {
            let (pushed, _start, end_cursor) = self.ring.push_samples(&self.resampled_scratch);
            if pushed == self.resampled_scratch.len() {
                if is_last {
                    self.ring.allow_immediate_drain();
                }
                self.tracked.push_back(TrackedChunk {
                    id: output.id.clone(),
                    generation: self.generation,
                    end_device_cursor: end_cursor,
                    source_samples,
                    source_rate: decoded.sample_rate,
                    encoded_bytes,
                });
                return Ok(());
            }
            let leftover = self.resampled_scratch[pushed..].to_vec();
            self.staging_overflow.push_back(PendingRingChunk {
                id: output.id.clone(),
                generation: self.generation,
                samples: leftover,
                offset: 0,
                source_samples,
                source_rate: decoded.sample_rate,
                encoded_bytes,
                is_last_chunk: is_last,
            });
        } else {
            self.staging_overflow.push_back(PendingRingChunk {
                id: output.id.clone(),
                generation: self.generation,
                samples: self.resampled_scratch.clone(),
                offset: 0,
                source_samples,
                source_rate: decoded.sample_rate,
                encoded_bytes,
                is_last_chunk: is_last,
            });
        }
        Ok(())
    }
}
