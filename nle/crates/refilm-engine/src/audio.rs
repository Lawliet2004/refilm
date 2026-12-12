mod window;
use crate::gpu_drivers::AudioDeviceInfo;
use crate::toolchain::toolchain;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use refilm_core::{Project, TimeUs, TrackKind, US_PER_SEC};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
pub(crate) use window::stream_mix;

pub const MIX_SAMPLE_RATE: u32 = 48_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioLevels {
    pub master_left_db: f32,
    pub master_right_db: f32,
    #[serde(default = "default_lufs")]
    pub master_lufs: f32,
    pub track_peaks_db: HashMap<String, f32>,
}

fn default_lufs() -> f32 {
    -60.0
}

impl Default for AudioLevels {
    fn default() -> Self {
        Self {
            master_left_db: -60.0,
            master_right_db: -60.0,
            master_lufs: -60.0,
            track_peaks_db: HashMap::new(),
        }
    }
}

pub fn enumerate_audio_devices() -> Vec<AudioDeviceInfo> {
    let mut devices = Vec::new();
    for host_id in cpal::available_hosts() {
        let Ok(host) = cpal::host_from_id(host_id) else {
            continue;
        };
        let host_name = format!("{host_id:?}");
        let default_name = host
            .default_output_device()
            .and_then(|d| d.name().ok())
            .unwrap_or_default();

        if let Ok(output_devs) = host.output_devices() {
            for dev in output_devs {
                let Ok(name) = dev.name() else {
                    continue;
                };
                let default_cfg = dev.default_output_config().ok();
                let default_sample_rate = default_cfg
                    .as_ref()
                    .map(|c| c.sample_rate().0)
                    .unwrap_or(MIX_SAMPLE_RATE);
                let max_channels = default_cfg.as_ref().map(|c| c.channels()).unwrap_or(2);

                let mut rates = vec![44_100u32, 48_000, 96_000];
                if let Ok(ranges) = dev.supported_output_configs() {
                    let mut supported = Vec::new();
                    for r in ranges {
                        let min_sr = r.min_sample_rate().0;
                        let max_sr = r.max_sample_rate().0;
                        for cand in [44_100u32, 48_000, 88_200, 96_000] {
                            if cand >= min_sr && cand <= max_sr && !supported.contains(&cand) {
                                supported.push(cand);
                            }
                        }
                    }
                    if !supported.is_empty() {
                        supported.sort_unstable();
                        rates = supported;
                    }
                }

                devices.push(AudioDeviceInfo {
                    host: host_name.clone(),
                    is_default: !default_name.is_empty() && name == default_name,
                    name,
                    default_sample_rate,
                    max_channels,
                    supported_sample_rates: rates,
                });
            }
        }
    }
    devices
}

struct MixerSnapshot {
    project: Arc<Project>,
    buffers: window::Buffers,
}

struct AudioShared {
    playing: AtomicBool,
    /// Current playback sample cursor in timeline time (at active device sample rate).
    cursor_samples: AtomicI64,
    /// Playback rate encoded as fixed-point 1000x (1000 = 1.0x).
    rate_milli: AtomicI64,
    /// Master volume fixed-point 1000x (1000 = 1.0).
    master_gain_milli: AtomicU32,
    master_peak_l_bits: AtomicU32,
    master_peak_r_bits: AtomicU32,
    master_rms_bits: AtomicU32,
    sample_rate: AtomicU32,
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

struct ActiveStream {
    _stream: Option<cpal::Stream>,
    device_name: Option<String>,
    buffer_frames: u32,
    available: bool,
}

/// Real-time multi-track audio engine backed by `cpal` (PipeWire/Pulse/ALSA/JACK/WASAPI/CoreAudio),
/// serving as the master playback clock with runtime device/latency hot-switching.
pub struct AudioEngine {
    shared: Arc<AudioShared>,
    prefetch: std::thread::Thread,
    stream: Mutex<ActiveStream>,
}

unsafe impl Send for AudioEngine {}
unsafe impl Sync for AudioEngine {}

fn open_cpal_stream(
    shared: &Arc<AudioShared>,
    target_device: Option<&str>,
    requested_sr: Option<u32>,
    buffer_frames: u32,
) -> ActiveStream {
    let host = cpal::default_host();
    let device = if let Some(target_name) = target_device {
        host.output_devices()
            .ok()
            .and_then(|mut iter| {
                iter.find(|d| {
                    d.name()
                        .map(|n| n.eq_ignore_ascii_case(target_name))
                        .unwrap_or(false)
                })
            })
            .or_else(|| host.default_output_device())
    } else {
        host.default_output_device()
    };

    let Some(dev) = device else {
        tracing::warn!("no audio output device found; running headless audio clock");
        return ActiveStream {
            _stream: None,
            device_name: None,
            buffer_frames,
            available: false,
        };
    };

    let dev_name = dev.name().ok();
    let Ok(default_cfg) = dev.default_output_config() else {
        tracing::warn!("no default audio output config for {:?}", dev_name);
        return ActiveStream {
            _stream: None,
            device_name: dev_name,
            buffer_frames,
            available: false,
        };
    };

    let sr = requested_sr.unwrap_or_else(|| default_cfg.sample_rate().0);
    let channels = default_cfg.channels() as usize;
    let buf_cfg = if buffer_frames > 0 {
        cpal::BufferSize::Fixed(buffer_frames)
    } else {
        cpal::BufferSize::Default
    };

    let config = cpal::StreamConfig {
        channels: default_cfg.channels(),
        sample_rate: cpal::SampleRate(sr),
        buffer_size: buf_cfg,
    };

    shared.sample_rate.store(sr, Ordering::SeqCst);
    let shared_cb = Arc::clone(shared);
    let err_fn = |err| tracing::warn!("cpal audio stream error: {err}");

    let built = dev
        .build_output_stream(
            &config,
            move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                mix_callback(data, channels, &shared_cb);
            },
            err_fn,
            None,
        )
        .or_else(|_| {
            // Fallback to default buffer size & sample rate if fixed buffer rejected
            let fallback_sr = default_cfg.sample_rate().0;
            shared.sample_rate.store(fallback_sr, Ordering::SeqCst);
            let shared_cb2 = Arc::clone(shared);
            let fallback_cfg = cpal::StreamConfig {
                channels: default_cfg.channels(),
                sample_rate: default_cfg.sample_rate(),
                buffer_size: cpal::BufferSize::Default,
            };
            dev.build_output_stream(
                &fallback_cfg,
                move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                    mix_callback(data, channels, &shared_cb2);
                },
                err_fn,
                None,
            )
        });

    match built {
        Ok(s) => {
            if let Err(e) = s.play() {
                tracing::warn!("failed to start audio stream: {e}");
                return ActiveStream {
                    _stream: None,
                    device_name: dev_name,
                    buffer_frames,
                    available: false,
                };
            }
            let actual_sr = shared.sample_rate.load(Ordering::Relaxed);
            tracing::info!(
                "ReFilm audio engine initialized ({:?}, {} Hz, {} ch, buf={})",
                dev_name,
                actual_sr,
                channels,
                buffer_frames
            );
            ActiveStream {
                _stream: Some(s),
                device_name: dev_name,
                buffer_frames,
                available: true,
            }
        }
        Err(e) => {
            tracing::warn!("cpal output stream build failed: {e}");
            ActiveStream {
                _stream: None,
                device_name: dev_name,
                buffer_frames,
                available: false,
            }
        }
    }
}

impl AudioEngine {
    pub fn new(initial_project: Project) -> Self {
        let shared = Arc::new(AudioShared {
            playing: AtomicBool::new(false),
            cursor_samples: AtomicI64::new(0),
            rate_milli: AtomicI64::new(1000),
            master_gain_milli: AtomicU32::new(1000),
            master_peak_l_bits: AtomicU32::new(0),
            master_peak_r_bits: AtomicU32::new(0),
            master_rms_bits: AtomicU32::new(0),
            sample_rate: AtomicU32::new(MIX_SAMPLE_RATE),
            snapshot: RwLock::new(MixerSnapshot {
                project: Arc::new(initial_project),
                buffers: window::Buffers::default(),
            }),
            track_peaks: Mutex::new(HashMap::new()),
        });

        let active = open_cpal_stream(&shared, None, None, 0);
        let prefetch = window::spawn(Arc::downgrade(&shared));
        Self {
            shared,
            prefetch,
            stream: Mutex::new(active),
        }
    }

    pub fn switch_device(
        &self,
        device_name: Option<&str>,
        sample_rate: Option<u32>,
        buffer_frames: u32,
    ) -> (Option<String>, u32, u32, bool) {
        let cur_us = self.clock_us();
        let was_playing = self.shared.playing.load(Ordering::SeqCst);
        self.shared.playing.store(false, Ordering::SeqCst);

        // Drop old stream before opening new stream so ALSA/PipeWire frees handle cleanly
        if let Ok(mut guard) = self.stream.lock() {
            guard._stream = None;
            let next = open_cpal_stream(&self.shared, device_name, sample_rate, buffer_frames);
            *guard = next;
        }

        // Re-sync PCM buffers if sample rate changed
        let proj = self.shared.snapshot.read().ok().map(|s| s.project.clone());
        if let Some(p) = proj {
            self.sync_project(&p);
        }
        self.seek_us(cur_us);
        self.shared.playing.store(was_playing, Ordering::SeqCst);

        let guard = self.stream.lock().unwrap();
        (
            guard.device_name.clone(),
            self.sample_rate(),
            guard.buffer_frames,
            guard.available,
        )
    }

    pub fn is_device_available(&self) -> bool {
        self.stream.lock().map(|g| g.available).unwrap_or(false)
    }

    pub fn active_device_name(&self) -> Option<String> {
        self.stream.lock().ok().and_then(|g| g.device_name.clone())
    }

    pub fn buffer_frames(&self) -> u32 {
        self.stream.lock().map(|g| g.buffer_frames).unwrap_or(0)
    }

    pub fn sample_rate(&self) -> u32 {
        self.shared.sample_rate.load(Ordering::Relaxed).max(8000)
    }

    /// A timeline edit only publishes a snapshot. Decode and EQ run on the worker.
    pub fn sync_project(&self, project: &Project) {
        let project = Arc::new(project.clone());
        if let Ok(mut levels) = self.shared.track_peaks.lock() {
            *levels = project.tracks.iter().map(|t| (t.id.clone(), 0.)).collect();
        }
        if let Ok(mut snap) = self.shared.snapshot.write() {
            if snap.project.id != project.id {
                snap.buffers = window::Buffers::default();
            }
            snap.project = project;
        }
        self.prefetch.unpark();
    }

    pub fn set_playing(&self, playing: bool) {
        self.shared.playing.store(playing, Ordering::SeqCst);
        self.prefetch.unpark();
        if !playing {
            self.shared.master_peak_l_bits.store(0, Ordering::Relaxed);
            self.shared.master_peak_r_bits.store(0, Ordering::Relaxed);
            self.shared.master_rms_bits.store(0, Ordering::Relaxed);
        }
    }

    pub fn set_rate(&self, rate: f64) {
        self.shared
            .rate_milli
            .store((rate * 1000.0).round() as i64, Ordering::SeqCst);
    }

    pub fn set_master_gain(&self, gain: f32) {
        self.shared.master_gain_milli.store(
            (gain.clamp(0.0, 2.0) * 1000.0).round() as u32,
            Ordering::Relaxed,
        );
    }

    pub fn seek_us(&self, time_us: TimeUs) {
        let sr = self.sample_rate() as i64;
        let samples = (time_us.max(0) as i128 * sr as i128 / US_PER_SEC as i128) as i64;
        self.shared.cursor_samples.store(samples, Ordering::SeqCst);
        self.prefetch.unpark();
    }

    pub fn clock_us(&self) -> TimeUs {
        let samples = self.shared.cursor_samples.load(Ordering::SeqCst).max(0);
        let sr = self.sample_rate() as i128;
        (samples as i128 * US_PER_SEC as i128 / sr) as TimeUs
    }

    pub fn levels(&self) -> AudioLevels {
        let pl = f32::from_bits(self.shared.master_peak_l_bits.load(Ordering::Relaxed));
        let pr = f32::from_bits(self.shared.master_peak_r_bits.load(Ordering::Relaxed));
        let rms = f32::from_bits(self.shared.master_rms_bits.load(Ordering::Relaxed));
        // Approximate momentary LUFS (-0.691 dB K-weighting offset on RMS)
        let lufs = if rms <= 1e-4 {
            -60.0
        } else {
            (amp_to_db(rms) - 0.691).clamp(-60.0, 0.0)
        };
        let track_peaks_db = if self.shared.playing.load(Ordering::Relaxed) {
            self.shared
                .track_peaks
                .lock()
                .map(|m| m.iter().map(|(k, &v)| (k.clone(), amp_to_db(v))).collect())
                .unwrap_or_default()
        } else {
            HashMap::new()
        };
        AudioLevels {
            master_left_db: amp_to_db(pl),
            master_right_db: amp_to_db(pr),
            master_lufs: lufs,
            track_peaks_db,
        }
    }
}

pub fn decode_pcm_stereo(path: &str, target_sr: u32) -> anyhow::Result<Vec<f32>> {
    let output = toolchain()
        .ffmpeg_command()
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

/// Deterministic offline stereo PCM mix of the entire project timeline for 100% WYSIWYG export
/// (matches fades, pan, track gain, keyframed clip volume, solo/mute, speed, EQ, and limiter).
pub fn mix_offline_pcm(
    project: &Project,
    sample_rate: u32,
    start_us: TimeUs,
    end_us: TimeUs,
) -> anyhow::Result<Vec<f32>> {
    let mut mix = vec![];
    stream_mix(project, sample_rate, start_us, end_us, |samples| {
        mix.extend_from_slice(samples);
        Ok(())
    })?;
    Ok(mix)
}

fn mix_callback(data: &mut [f32], channels: usize, shared: &AudioShared) {
    data.fill(0.0);
    if !shared.playing.load(Ordering::Relaxed) || channels == 0 {
        shared.master_peak_l_bits.store(0, Ordering::Relaxed);
        shared.master_peak_r_bits.store(0, Ordering::Relaxed);
        shared.master_rms_bits.store(0, Ordering::Relaxed);
        return;
    }

    let rate_milli = shared.rate_milli.load(Ordering::Relaxed);
    let rate = rate_milli as f64 / 1000.0;
    let frame_count = data.len() / channels;
    let start_sample = shared.cursor_samples.load(Ordering::Relaxed);
    let sr = shared.sample_rate.load(Ordering::Relaxed).max(8000) as f64;
    let master_gain = shared.master_gain_milli.load(Ordering::Relaxed) as f32 / 1000.0;

    let delta_samples = (frame_count as f64 * rate).round() as i64;
    let next_sample = (start_sample + delta_samples).max(0);
    shared.cursor_samples.store(next_sample, Ordering::Relaxed);

    if rate <= 0.1 || rate > 2.5 {
        shared.master_peak_l_bits.store(0, Ordering::Relaxed);
        shared.master_peak_r_bits.store(0, Ordering::Relaxed);
        shared.master_rms_bits.store(0, Ordering::Relaxed);
        return;
    }

    let Ok(snap) = shared.snapshot.try_read() else {
        return;
    };

    let mut peak_l = 0_f32;
    let mut peak_r = 0_f32;
    let mut sum_sq = 0_f32;
    {
        let mut levels = shared.track_peaks.try_lock().ok();
        window::mix(
            &snap.project,
            &snap.buffers,
            data,
            window::Settings {
                rate: sr as u32,
                start: start_sample as f64,
                speed: rate,
                gain: master_gain,
                channels,
            },
            levels.as_deref_mut(),
        );
    }
    drop(snap);
    for frame in data.chunks_exact_mut(channels) {
        peak_l = peak_l.max(frame[0].abs());
        sum_sq += frame[0] * frame[0];
        if channels >= 2 {
            peak_r = peak_r.max(frame[1].abs());
            sum_sq += frame[1] * frame[1];
        }
    }

    let rms = (sum_sq / (frame_count.max(1) * channels.min(2)) as f32).sqrt();
    shared
        .master_peak_l_bits
        .store(peak_l.to_bits(), Ordering::Relaxed);
    shared
        .master_peak_r_bits
        .store(peak_r.to_bits(), Ordering::Relaxed);
    shared
        .master_rms_bits
        .store(rms.to_bits(), Ordering::Relaxed);
}
