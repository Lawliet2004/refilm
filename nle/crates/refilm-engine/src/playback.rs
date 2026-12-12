use crate::audio::{AudioEngine, AudioLevels};
use crate::compositor::Compositor;
use crate::decoder::{DecoderMetricsSnapshot, RgbaFrame};
use refilm_core::{Project, TimeUs, US_PER_SEC};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackTick {
    #[serde(default)]
    pub project_id: String,
    pub time_us: TimeUs,
    pub playing: bool,
    pub rate: f64,
    pub quality_divisor: u32,
    pub loop_enabled: bool,
    pub fps: f32,
    pub dropped_frames: u64,
    pub render_ms: f32,
    pub frame_seq: u64,
    pub levels: AudioLevels,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackStats {
    pub tick: PlaybackTick,
    pub decoder: DecoderMetricsSnapshot,
    pub gpu_adapter: Option<String>,
    pub audio_device_active: bool,
}

pub struct LatestFrame {
    pub seq: u64,
    pub time_us: TimeUs,
    pub frame: RgbaFrame,
}

struct ControlState {
    playing: bool,
    rate: f64,
    time_us: TimeUs,
    quality_divisor: u32,
    loop_enabled: bool,
    viewport_w: u32,
    viewport_h: u32,
    dirty_render: bool,
    project: Arc<Project>,
    duration_us: TimeUs,
    last_anchor_instant: Instant,
    last_anchor_time_us: TimeUs,
    dropped_frames: u64,
    measured_fps: f32,
    last_render_ms: f32,
}

pub type TickCallback = Arc<dyn Fn(&PlaybackTick) + Send + Sync>;

/// Dedicated real-time playback thread with audio-clock sync, JKL shuttle,
/// loop In/Out, adaptive frame drop, and zero-stall latest-frame publishing.
pub struct PlaybackController {
    state: Arc<(Mutex<ControlState>, Condvar)>,
    latest_frame: Arc<RwLock<LatestFrame>>,
    frame_seq: Arc<AtomicU64>,
    audio: Arc<AudioEngine>,
    compositor: Arc<Compositor>,
    stop: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl PlaybackController {
    pub fn new(
        initial_project: Project,
        compositor: Arc<Compositor>,
        on_tick: Option<TickCallback>,
    ) -> Self {
        let audio = Arc::new(AudioEngine::new(initial_project.clone()));
        let state = Arc::new((
            Mutex::new(ControlState {
                playing: false,
                rate: 1.0,
                time_us: initial_project.playhead_us,
                quality_divisor: 2, // Premiere default: 1/2 playback resolution
                loop_enabled: false,
                viewport_w: 1280,
                viewport_h: 720,
                dirty_render: true,
                duration_us: initial_project.duration_us(),
                project: Arc::new(initial_project),
                last_anchor_instant: Instant::now(),
                last_anchor_time_us: 0,
                dropped_frames: 0,
                measured_fps: 0.0,
                last_render_ms: 0.0,
            }),
            Condvar::new(),
        ));

        let latest_frame = Arc::new(RwLock::new(LatestFrame {
            seq: 0,
            time_us: 0,
            frame: RgbaFrame::black(640, 360),
        }));
        let frame_seq = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));

        let st_clone = Arc::clone(&state);
        let lf_clone = Arc::clone(&latest_frame);
        let seq_clone = Arc::clone(&frame_seq);
        let aud_clone = Arc::clone(&audio);
        let comp_clone = Arc::clone(&compositor);
        let stop_clone = Arc::clone(&stop);

        let handle = thread::Builder::new()
            .name("refilm-playback".into())
            .spawn(move || {
                playback_loop(
                    st_clone, lf_clone, seq_clone, aud_clone, comp_clone, stop_clone, on_tick,
                );
            })
            .expect("failed to spawn playback thread");

        Self {
            state,
            latest_frame,
            frame_seq,
            audio,
            compositor,
            stop,
            handle: Mutex::new(Some(handle)),
        }
    }

    pub fn sync_project(&self, project: &Project) {
        self.audio.sync_project(project);
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        let playhead_changed = !g.playing && g.time_us != project.playhead_us;
        g.duration_us = project.duration_us();
        g.project = Arc::new(project.clone());
        if playhead_changed {
            g.time_us = project.playhead_us;
            g.last_anchor_time_us = project.playhead_us;
            g.last_anchor_instant = Instant::now();
            self.audio.seek_us(project.playhead_us);
        }
        g.dirty_render = true;
        cvar.notify_all();
    }

    pub fn set_viewport_size(&self, width: u32, height: u32) {
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        g.viewport_w = width.clamp(160, 3840);
        g.viewport_h = height.clamp(90, 2160);
        g.dirty_render = true;
        cvar.notify_all();
    }

    pub fn set_quality_divisor(&self, divisor: u32) {
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        g.quality_divisor = match divisor {
            1 => 1,
            2 => 2,
            4 => 4,
            8 => 8,
            _ => 2,
        };
        g.dirty_render = true;
        cvar.notify_all();
    }

    pub fn set_loop(&self, enabled: bool) {
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        g.loop_enabled = enabled;
        cvar.notify_all();
    }

    pub fn set_master_gain(&self, gain: f32) {
        self.audio.set_master_gain(gain);
    }

    pub fn audio(&self) -> &Arc<AudioEngine> {
        &self.audio
    }

    pub fn compositor(&self) -> &Arc<Compositor> {
        &self.compositor
    }

    pub fn switch_audio_device(
        &self,
        device_name: Option<&str>,
        sample_rate: Option<u32>,
        buffer_frames: u32,
    ) -> (Option<String>, u32, u32, bool) {
        self.audio
            .switch_device(device_name, sample_rate, buffer_frames)
    }

    pub fn play(&self) {
        self.set_shuttle(1.0);
    }

    pub fn pause(&self) {
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        if g.playing {
            let now_us = self.current_clock_locked(&g);
            g.time_us = now_us;
            g.last_anchor_time_us = now_us;
            g.last_anchor_instant = Instant::now();
            g.playing = false;
            g.rate = 0.0;
            g.dirty_render = true;
            self.audio.set_playing(false);
            self.audio.seek_us(now_us);
            cvar.notify_all();
        }
    }

    pub fn toggle_play(&self) -> bool {
        let playing = { self.state.0.lock().unwrap().playing };
        if playing {
            self.pause();
            false
        } else {
            self.play();
            true
        }
    }

    /// Premiere Pro JKL shuttle control: negative rates reverse, 0 pauses, positive plays forward.
    pub fn set_shuttle(&self, rate: f64) {
        if rate.abs() < 0.01 {
            self.pause();
            return;
        }
        let clamped = rate.clamp(-8.0, 8.0);
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        let cur_us = if g.playing {
            self.current_clock_locked(&g)
        } else {
            g.time_us
        };
        g.time_us = cur_us;
        g.last_anchor_time_us = cur_us;
        g.last_anchor_instant = Instant::now();
        g.rate = clamped;
        g.playing = true;
        g.dropped_frames = 0;
        self.audio.seek_us(cur_us);
        self.audio.set_rate(clamped);
        self.audio.set_playing(true);
        cvar.notify_all();
    }

    pub fn seek(&self, time_us: TimeUs) {
        let clamped = time_us.max(0);
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        g.time_us = clamped;
        g.last_anchor_time_us = clamped;
        g.last_anchor_instant = Instant::now();
        g.dirty_render = true;
        self.audio.seek_us(clamped);
        cvar.notify_all();
    }

    pub fn step_frames(&self, delta_frames: i64) -> TimeUs {
        self.pause();
        let (lock, cvar) = &*self.state;
        let mut g = lock.lock().unwrap();
        let fps = g.project.settings.fps.max(1.0);
        let next = refilm_core::step_frames(g.time_us, delta_frames, fps);
        g.time_us = next;
        g.last_anchor_time_us = next;
        g.last_anchor_instant = Instant::now();
        g.dirty_render = true;
        self.audio.seek_us(next);
        cvar.notify_all();
        next
    }

    fn current_clock_locked(&self, g: &ControlState) -> TimeUs {
        if !g.playing {
            return g.time_us;
        }
        if self.audio.is_device_available() && g.rate > 0.2 && g.rate <= 2.5 {
            self.audio.clock_us()
        } else {
            let elapsed_us = g.last_anchor_instant.elapsed().as_micros() as f64;
            (g.last_anchor_time_us as f64 + elapsed_us * g.rate)
                .round()
                .max(0.0) as TimeUs
        }
    }

    pub fn latest_frame_bytes(&self) -> Vec<u8> {
        let guard = self.latest_frame.read().unwrap();
        pack_raw_frame(guard.seq, guard.time_us, &guard.frame)
    }

    pub fn latest_frame_clone(&self) -> RgbaFrame {
        self.latest_frame.read().unwrap().frame.clone()
    }

    pub fn stats(&self) -> PlaybackStats {
        let g = self.state.0.lock().unwrap();
        let tick = PlaybackTick {
            project_id: g.project.id.clone(),
            time_us: self.current_clock_locked(&g),
            playing: g.playing,
            rate: g.rate,
            quality_divisor: g.quality_divisor,
            loop_enabled: g.loop_enabled,
            fps: g.measured_fps,
            dropped_frames: g.dropped_frames,
            render_ms: g.last_render_ms,
            frame_seq: self.frame_seq.load(Ordering::Relaxed),
            levels: self.audio.levels(),
        };
        PlaybackStats {
            tick,
            decoder: self.compositor.decoder().metrics(),
            gpu_adapter: self.compositor.adapter_name(),
            audio_device_active: self.audio.is_device_available(),
        }
    }
}

impl Drop for PlaybackController {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.audio.set_playing(false);
        self.state.1.notify_all();
        if let Ok(mut h) = self.handle.lock() {
            if let Some(j) = h.take() {
                let _ = j.join();
            }
        }
    }
}

/// Binary wire header (24 bytes) + raw RGBA pixels:
/// [0..4] width (u32 LE)
/// [4..8] height (u32 LE)
/// [8..16] time_us (i64 LE)
/// [16..24] frame_seq (u64 LE)
/// [24..] RGBA8 pixel bytes
pub fn pack_raw_frame(seq: u64, time_us: TimeUs, frame: &RgbaFrame) -> Vec<u8> {
    let mut buf = Vec::with_capacity(24 + frame.data.len());
    buf.extend_from_slice(&frame.width.to_le_bytes());
    buf.extend_from_slice(&frame.height.to_le_bytes());
    buf.extend_from_slice(&time_us.to_le_bytes());
    buf.extend_from_slice(&seq.to_le_bytes());
    buf.extend_from_slice(&frame.data);
    buf
}

fn playback_loop(
    state: Arc<(Mutex<ControlState>, Condvar)>,
    latest_frame: Arc<RwLock<LatestFrame>>,
    frame_seq: Arc<AtomicU64>,
    audio: Arc<AudioEngine>,
    compositor: Arc<Compositor>,
    stop: Arc<AtomicBool>,
    on_tick: Option<TickCallback>,
) {
    let mut fps_window_start = Instant::now();
    let mut fps_window_frames = 0u32;
    let mut last_rendered_frame_idx: Option<i64> = None;

    while !stop.load(Ordering::Relaxed) {
        let (
            playing,
            rate,
            target_time_us,
            proj,
            render_w,
            render_h,
            quality_div,
            loop_en,
            fps_target,
        ) = {
            let (lock, cvar) = &*state;
            let mut g = lock.lock().unwrap();

            while !g.playing && !g.dirty_render && !stop.load(Ordering::Relaxed) {
                g = cvar.wait(g).unwrap();
            }
            if stop.load(Ordering::Relaxed) {
                break;
            }

            let fps = g.project.settings.fps.clamp(12.0, 120.0);
            let mut cur_us = if g.playing {
                if audio.is_device_available() && g.rate > 0.2 && g.rate <= 2.5 {
                    audio.clock_us()
                } else {
                    let elapsed_us = g.last_anchor_instant.elapsed().as_micros() as f64;
                    (g.last_anchor_time_us as f64 + elapsed_us * g.rate)
                        .round()
                        .max(0.0) as TimeUs
                }
            } else {
                g.time_us
            };

            // Handle loop In/Out and end-of-timeline bounds
            let tl_dur = g.duration_us;
            let loop_in = g.project.in_point_us.unwrap_or(0);
            let loop_out = g.project.out_point_us.unwrap_or(tl_dur);

            if g.playing {
                if g.loop_enabled && loop_out > loop_in {
                    if g.rate > 0.0 && cur_us >= loop_out {
                        cur_us = loop_in;
                        g.last_anchor_time_us = cur_us;
                        g.last_anchor_instant = Instant::now();
                        audio.seek_us(cur_us);
                    } else if g.rate < 0.0 && cur_us <= loop_in {
                        cur_us = loop_out;
                        g.last_anchor_time_us = cur_us;
                        g.last_anchor_instant = Instant::now();
                        audio.seek_us(cur_us);
                    }
                } else if g.rate < 0.0 && cur_us <= 0 {
                    cur_us = 0;
                    g.playing = false;
                    g.rate = 0.0;
                    audio.set_playing(false);
                } else if g.rate > 0.0 && tl_dur > 0 && cur_us >= tl_dur {
                    cur_us = tl_dur;
                    g.playing = false;
                    g.rate = 0.0;
                    audio.set_playing(false);
                }
            }

            g.time_us = cur_us;
            g.dirty_render = false;

            // Quality resolution divider: Premiere uses Full / 1/2 / 1/4 / 1/8 of sequence resolution,
            // capped sensibly for preview viewport.
            let seq_w = f64::from(g.project.settings.width.max(2));
            let seq_h = f64::from(g.project.settings.height.max(2));
            let div = g.quality_divisor.max(1);
            let scale = (1.0 / f64::from(div))
                .min(1920.0 / seq_w)
                .min(1080.0 / seq_h);
            let rw = (((seq_w * scale * 0.5).round() as u32) * 2).max(2);
            let rh = (((seq_h * scale * 0.5).round() as u32) * 2).max(2);

            (
                g.playing,
                g.rate,
                cur_us,
                g.project.clone(),
                rw,
                rh,
                div,
                g.loop_enabled,
                fps,
            )
        };

        let frame_dur = Duration::from_secs_f64(1.0 / fps_target);
        let frame_start = Instant::now();
        let cur_frame_idx =
            ((target_time_us as f64 / US_PER_SEC as f64) * fps_target).floor() as i64;

        // Detect skipped frames during forward 1x playback
        if playing && (rate - 1.0).abs() < 0.05 {
            if let Some(prev) = last_rendered_frame_idx {
                if cur_frame_idx > prev + 1 {
                    let skipped = (cur_frame_idx - prev - 1) as u64;
                    if let Ok(mut g) = state.0.lock() {
                        g.dropped_frames += skipped;
                    }
                }
            }
            last_rendered_frame_idx = Some(cur_frame_idx);
        } else {
            last_rendered_frame_idx = None;
        }

        let end = state.0.lock().unwrap().duration_us;
        let sample_us = if target_time_us == end {
            (end - 1).max(0)
        } else {
            target_time_us
        };
        let render_res = compositor.render_frame(&proj, sample_us, render_w, render_h);
        // Never publish a late decode after a seek, project swap, or draft switch.
        {
            let g = state.0.lock().unwrap();
            if !Arc::ptr_eq(&proj, &g.project) || g.dirty_render && g.time_us != target_time_us {
                continue;
            }
        }
        let render_ms = frame_start.elapsed().as_secs_f32() * 1000.0;

        if let Ok(rgba) = render_res {
            let seq = frame_seq.fetch_add(1, Ordering::SeqCst) + 1;
            {
                let mut lf = latest_frame.write().unwrap();
                lf.seq = seq;
                lf.time_us = target_time_us;
                lf.frame = rgba;
            }

            fps_window_frames += 1;
            let win_s = fps_window_start.elapsed().as_secs_f32();
            let mut measured_fps = { state.0.lock().unwrap().measured_fps };
            if win_s >= 0.4 {
                measured_fps = if playing {
                    fps_window_frames as f32 / win_s
                } else {
                    0.0
                };
                fps_window_frames = 0;
                fps_window_start = Instant::now();
            }

            let dropped = {
                let mut g = state.0.lock().unwrap();
                g.measured_fps = measured_fps;
                g.last_render_ms = render_ms;
                g.dropped_frames
            };

            if let Some(cb) = &on_tick {
                let tick = PlaybackTick {
                    project_id: proj.id.clone(),
                    time_us: target_time_us,
                    playing,
                    rate,
                    quality_divisor: quality_div,
                    loop_enabled: loop_en,
                    fps: measured_fps,
                    dropped_frames: dropped,
                    render_ms,
                    frame_seq: seq,
                    levels: audio.levels(),
                };
                cb(&tick);
            }
        }

        if playing {
            let elapsed = frame_start.elapsed();
            if elapsed < frame_dur {
                let sleep_for = frame_dur - elapsed;
                let (lock, cvar) = &*state;
                let g = lock.lock().unwrap();
                let _ = cvar.wait_timeout(g, sleep_for);
            }
        }
    }
}
