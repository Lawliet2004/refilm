use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use refilm_core::{Project, TimeUs, TrackKind, US_PER_SEC};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};

pub const MIX_SAMPLE_RATE: u32 = 48_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioLevels {
    pub master_left_db: f32,
    pub master_right_db: f32,
    pub track_peaks_db: HashMap<String, f32>,
}

impl Default for AudioLevels {
    fn default() -> Self {
        Self {
            master_left_db: -60.0,
            master_right_db: -60.0,
            track_peaks_db: HashMap::new(),
        }
    }
}

struct CachedPcm {
    /// Interleaved stereo f32 samples at MIX_SAMPLE_RATE.
    samples: Vec<f32>,
}

struct MixerSnapshot {
    project: Project,
    /// Map from asset path -> decoded stereo PCM buffer.
    buffers: HashMap<String, Arc<CachedPcm>>,
}

struct AudioShared {
    playing: AtomicBool,
    /// Current playback sample cursor in timeline time (at device sample rate).
    cursor_samples: AtomicI64,
    /// Playback rate encoded as fixed-point 1000x (1000 = 1.0x).
    rate_milli: AtomicI64,
    /// Master volume fixed-point 1000x (1000 = 1.0).
    master_gain_milli: AtomicU32,
    master_peak_l_bits: AtomicU32,
    master_peak_r_bits: AtomicU32,
    sample_rate: u32,
    snapshot: RwLock<MixerSnapshot>,
    track_peaks: Mutex<HashMap<String, f32>>,
}

fn amp_to_db(amp: f32) -> f32 {
    if amp <= 1e-4 {
        -60.0
    } else {
        (20.0 * amp.log10()).clamp(-60.0, 6.0)
    }
}

/// Real-time multi-track audio engine backed by `cpal`, serving as the master playback clock.
pub struct AudioEngine {
    shared: Arc<AudioShared>,
    pcm_cache: Mutex<HashMap<String, Arc<CachedPcm>>>,
    _stream: Option<cpal::Stream>,
    device_available: bool,
}

// `cpal::Stream` is !Send on some platforms; wrap safely when held inside Arc<Mutex<...>> or main state.
unsafe impl Send for AudioEngine {}
unsafe impl Sync for AudioEngine {}

impl AudioEngine {
    pub fn new(initial_project: Project) -> Self {
        let host = cpal::default_host();
        let device = host.default_output_device();

        let (stream, sample_rate, device_available) = if let Some(dev) = device {
            match dev.default_output_config() {
                Ok(default_cfg) => {
                    let sr = default_cfg.sample_rate().0;
                    let channels = default_cfg.channels() as usize;
                    let config = cpal::StreamConfig {
                        channels: default_cfg.channels(),
                        sample_rate: default_cfg.sample_rate(),
                        buffer_size: cpal::BufferSize::Default,
                    };

                    let shared = Arc::new(AudioShared {
                        playing: AtomicBool::new(false),
                        cursor_samples: AtomicI64::new(0),
                        rate_milli: AtomicI64::new(1000),
                        master_gain_milli: AtomicU32::new(1000),
                        master_peak_l_bits: AtomicU32::new(0),
                        master_peak_r_bits: AtomicU32::new(0),
                        sample_rate: sr,
                        snapshot: RwLock::new(MixerSnapshot {
                            project: initial_project,
                            buffers: HashMap::new(),
                        }),
                        track_peaks: Mutex::new(HashMap::new()),
                    });

                    let shared_cb = Arc::clone(&shared);
                    let err_fn = |err| tracing::warn!("cpal audio stream error: {err}");

                    let built = dev.build_output_stream(
                        &config,
                        move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                            mix_callback(data, channels, &shared_cb);
                        },
                        err_fn,
                        None,
                    );

                    match built {
                        Ok(s) => {
                            if let Err(e) = s.play() {
                                tracing::warn!("failed to start audio stream: {e}");
                                return Self {
                                    shared,
                                    pcm_cache: Mutex::new(HashMap::new()),
                                    _stream: None,
                                    device_available: false,
                                };
                            }
                            tracing::info!(
                                "ReFilm audio engine initialized (cpal {} Hz, {} ch)",
                                sr,
                                channels
                            );
                            return Self {
                                shared,
                                pcm_cache: Mutex::new(HashMap::new()),
                                _stream: Some(s),
                                device_available: true,
                            };
                        }
                        Err(e) => {
                            tracing::warn!("cpal output stream build failed: {e}");
                            return Self {
                                shared,
                                pcm_cache: Mutex::new(HashMap::new()),
                                _stream: None,
                                device_available: false,
                            };
                        }
                    }
                }
                Err(e) => {
                    tracing::warn!("no default audio output config: {e}");
                    (None, MIX_SAMPLE_RATE, false)
                }
            }
        } else {
            tracing::warn!("no audio output device found; running headless audio clock");
            (None, MIX_SAMPLE_RATE, false)
        };

        let shared = Arc::new(AudioShared {
            playing: AtomicBool::new(false),
            cursor_samples: AtomicI64::new(0),
            rate_milli: AtomicI64::new(1000),
            master_gain_milli: AtomicU32::new(1000),
            master_peak_l_bits: AtomicU32::new(0),
            master_peak_r_bits: AtomicU32::new(0),
            sample_rate,
            snapshot: RwLock::new(MixerSnapshot {
                project: initial_project,
                buffers: HashMap::new(),
            }),
            track_peaks: Mutex::new(HashMap::new()),
        });

        Self {
            shared,
            pcm_cache: Mutex::new(HashMap::new()),
            _stream: stream,
            device_available,
        }
    }

    pub fn is_device_available(&self) -> bool {
        self.device_available
    }

    pub fn sample_rate(&self) -> u32 {
        self.shared.sample_rate
    }

    /// Decode and cache stereo PCM for every audio-bearing asset in the project.
    pub fn sync_project(&self, project: &Project) {
        let mut buffers = HashMap::new();
        for asset in &project.assets {
            if !asset.has_audio {
                continue;
            }
            let path = asset.path.clone();
            let cached = {
                let cache = self.pcm_cache.lock().unwrap();
                cache.get(&path).cloned()
            };
            let pcm = match cached {
                Some(hit) => Some(hit),
                None => decode_pcm_stereo(&path, self.shared.sample_rate).ok().map(|v| {
                    let arc = Arc::new(CachedPcm { samples: v });
                    if let Ok(mut cache) = self.pcm_cache.lock() {
                        cache.insert(path.clone(), Arc::clone(&arc));
                    }
                    arc
                }),
            };
            if let Some(buf) = pcm {
                buffers.insert(path, buf);
            }
        }

        if let Ok(mut snap) = self.shared.snapshot.write() {
            snap.project = project.clone();
            snap.buffers = buffers;
        }
    }

    pub fn set_playing(&self, playing: bool) {
        self.shared.playing.store(playing, Ordering::SeqCst);
        if !playing {
            self.shared.master_peak_l_bits.store(0, Ordering::Relaxed);
            self.shared.master_peak_r_bits.store(0, Ordering::Relaxed);
        }
    }

    pub fn set_rate(&self, rate: f64) {
        self.shared
            .rate_milli
            .store((rate * 1000.0).round() as i64, Ordering::SeqCst);
    }

    pub fn set_master_gain(&self, gain: f32) {
        self.shared
            .master_gain_milli
            .store((gain.clamp(0.0, 2.0) * 1000.0).round() as u32, Ordering::Relaxed);
    }

    pub fn seek_us(&self, time_us: TimeUs) {
        let sr = self.shared.sample_rate as i64;
        let samples = (time_us.max(0) as i128 * sr as i128 / US_PER_SEC as i128) as i64;
        self.shared.cursor_samples.store(samples, Ordering::SeqCst);
    }

    /// Read the authoritative audio-clock timestamp in microseconds.
    pub fn clock_us(&self) -> TimeUs {
        let samples = self.shared.cursor_samples.load(Ordering::SeqCst).max(0);
        let sr = self.shared.sample_rate.max(1) as i128;
        (samples as i128 * US_PER_SEC as i128 / sr) as TimeUs
    }

    pub fn levels(&self) -> AudioLevels {
        let pl = f32::from_bits(self.shared.master_peak_l_bits.load(Ordering::Relaxed));
        let pr = f32::from_bits(self.shared.master_peak_r_bits.load(Ordering::Relaxed));
        let track_peaks_db = self
            .shared
            .track_peaks
            .lock()
            .map(|m| m.iter().map(|(k, &v)| (k.clone(), amp_to_db(v))).collect())
            .unwrap_or_default();
        AudioLevels {
            master_left_db: amp_to_db(pl),
            master_right_db: amp_to_db(pr),
            track_peaks_db,
        }
    }
}

fn decode_pcm_stereo(path: &str, target_sr: u32) -> anyhow::Result<Vec<f32>> {
    let output = Command::new("ffmpeg")
        .args([
            "-v",
            "error",
            "-nostdin",
            "-i",
            path,
            "-vn",
            "-ac",
            "2",
            "-ar",
            &target_sr.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()?;

    if !output.status.success() {
        anyhow::bail!("ffmpeg audio decode failed for {path}");
    }
    let count = output.stdout.len() / 4;
    let mut out = Vec::with_capacity(count);
    for chunk in output.stdout.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(out)
}

fn mix_callback(data: &mut [f32], channels: usize, shared: &AudioShared) {
    data.fill(0.0);
    if !shared.playing.load(Ordering::Relaxed) || channels == 0 {
        shared.master_peak_l_bits.store(0, Ordering::Relaxed);
        shared.master_peak_r_bits.store(0, Ordering::Relaxed);
        return;
    }

    let rate_milli = shared.rate_milli.load(Ordering::Relaxed);
    let rate = rate_milli as f64 / 1000.0;
    let frame_count = data.len() / channels;
    let start_sample = shared.cursor_samples.load(Ordering::Relaxed);
    let sr = shared.sample_rate as f64;
    let master_gain = shared.master_gain_milli.load(Ordering::Relaxed) as f32 / 1000.0;

    // Advance the audio clock even if snapshot is temporarily contended.
    let delta_samples = (frame_count as f64 * rate).round() as i64;
    let next_sample = (start_sample + delta_samples).max(0);
    shared.cursor_samples.store(next_sample, Ordering::Relaxed);

    // Only output audible sound for reasonable forward shuttle speeds (0.25x..2.0x).
    if rate <= 0.1 || rate > 2.5 {
        shared.master_peak_l_bits.store(0, Ordering::Relaxed);
        shared.master_peak_r_bits.store(0, Ordering::Relaxed);
        return;
    }

    let Ok(snap) = shared.snapshot.try_read() else {
        return;
    };

    let any_solo = snap
        .project
        .tracks
        .iter()
        .any(|t| (t.kind == TrackKind::Audio || t.kind == TrackKind::Video) && t.solo);

    let mut peak_l = 0.0f32;
    let mut peak_r = 0.0f32;
    let mut local_track_peaks: HashMap<String, f32> = HashMap::new();

    for track in &snap.project.tracks {
        if track.muted {
            continue;
        }
        if any_solo && !track.solo {
            continue;
        }
        let mut t_peak = 0.0f32;
        for clip in &track.clips {
            if !clip.enabled || clip.audio.muted {
                continue;
            }
            let Some(asset) = snap.project.find_asset(&clip.asset_id) else {
                continue;
            };
            if !asset.has_audio {
                continue;
            }
            let Some(pcm) = snap.buffers.get(&asset.path) else {
                continue;
            };
            let pcm_frames = pcm.samples.len() / 2;
            if pcm_frames == 0 {
                continue;
            }

            let clip_start_s = (clip.timeline_start_us as f64 / US_PER_SEC as f64) * sr;
            let clip_end_s = (clip.timeline_end_us() as f64 / US_PER_SEC as f64) * sr;
            let win_start = start_sample as f64;
            let win_end = win_start + frame_count as f64 * rate;

            if clip_end_s <= win_start || clip_start_s >= win_end {
                continue;
            }

            let gain = clip.audio.gain * track.gain * master_gain;
            let pan = (clip.audio.pan + track.pan).clamp(-1.0, 1.0);
            let gain_l = gain * ((1.0 - pan) * 0.5).sqrt() * std::f32::consts::SQRT_2;
            let gain_r = gain * ((1.0 + pan) * 0.5).sqrt() * std::f32::consts::SQRT_2;
            let src_in_frames = (clip.source_in_us as f64 / US_PER_SEC as f64) * sr;
            let fade_in_frames = (clip.audio.fade_in_us as f64 / US_PER_SEC as f64) * sr;
            let fade_out_frames = (clip.audio.fade_out_us as f64 / US_PER_SEC as f64) * sr;
            let dur_frames = (clip.duration_us as f64 / US_PER_SEC as f64) * sr;

            for i in 0..frame_count {
                let tl_s = win_start + (i as f64) * rate;
                if tl_s < clip_start_s || tl_s >= clip_end_s {
                    continue;
                }
                let local_s = tl_s - clip_start_s;
                let mut env = 1.0f32;
                if fade_in_frames > 1.0 && local_s < fade_in_frames {
                    env *= (local_s / fade_in_frames) as f32;
                }
                if fade_out_frames > 1.0 && (dur_frames - local_s) < fade_out_frames {
                    env *= ((dur_frames - local_s) / fade_out_frames).max(0.0) as f32;
                }

                let src_idx = (src_in_frames + local_s * clip.speed) as usize;
                if src_idx >= pcm_frames {
                    continue;
                }
                let sl = pcm.samples[src_idx * 2] * gain_l * env;
                let sr_val = pcm.samples[src_idx * 2 + 1] * gain_r * env;

                t_peak = t_peak.max(sl.abs()).max(sr_val.abs());

                let out_off = i * channels;
                data[out_off] += sl;
                if channels >= 2 {
                    data[out_off + 1] += sr_val;
                }
            }
        }
        if t_peak > 0.0 {
            local_track_peaks.insert(track.id.clone(), t_peak);
        }
    }

    for frame in data.chunks_exact_mut(channels) {
        // Soft limiter to prevent harsh digital clipping
        frame[0] = frame[0].tanh();
        peak_l = peak_l.max(frame[0].abs());
        if channels >= 2 {
            frame[1] = frame[1].tanh();
            peak_r = peak_r.max(frame[1].abs());
        }
    }

    shared
        .master_peak_l_bits
        .store(peak_l.to_bits(), Ordering::Relaxed);
    shared
        .master_peak_r_bits
        .store(peak_r.to_bits(), Ordering::Relaxed);

    if let Ok(mut tp) = shared.track_peaks.try_lock() {
        *tp = local_track_peaks;
    }
}
