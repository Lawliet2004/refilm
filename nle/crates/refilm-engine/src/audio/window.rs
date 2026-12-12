//! Bounded read-ahead. All filesystem, child process and cache work happens
//! outside the device callback. Export uses the same source clock and mixer.
use super::{Arc, AudioShared, HashMap, Ordering, Project, TimeUs, TrackKind, US_PER_SEC};
use crate::toolchain::toolchain;
use refilm_core::{Clip, TrackEq};
use std::{num::NonZeroUsize, process::Stdio, sync::Weak, thread, time::Duration};

const SECONDS: i64 = 8;
const CHUNK_US: i64 = SECONDS * US_PER_SEC;
const BUDGET_BYTES: usize = 96 * 1024 * 1024;

#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    path: String,
    rate: u32,
    block: i64,
    eq: [i16; 3],
}
impl Key {
    fn new(path: &str, rate: u32, block: i64, eq: TrackEq) -> Self {
        let eq =
            [eq.low_db, eq.mid_db, eq.high_db].map(|n| (n.clamp(-12., 12.) * 100.).round() as i16);
        Self {
            path: path.into(),
            rate,
            block,
            eq,
        }
    }
}
struct Pcm {
    first: i64,
    samples: Vec<f32>,
}
impl Pcm {
    fn sample(&self, source: f64) -> Option<(f32, f32)> {
        let frame = source.floor() as i64;
        if frame < self.first {
            return None;
        }
        let i = (frame - self.first) as usize * 2;
        let pair = self.samples.get(i..i + 4)?;
        let f = (source - frame as f64) as f32;
        Some((
            pair[0] + (pair[2] - pair[0]) * f,
            pair[1] + (pair[3] - pair[1]) * f,
        ))
    }
}

fn decode(key: &Key) -> anyhow::Result<Pcm> {
    // Include filter warm-up before each boundary and two interpolation samples after.
    let first = key.block * SECONDS * key.rate as i64;
    let warmup = first.min(key.rate as i64 / 10);
    let from = (first - warmup) as f64 / key.rate as f64;
    let length = SECONDS as f64 + (warmup + 2) as f64 / key.rate as f64;
    let mut ff = toolchain().ffmpeg_command();
    ff.args([
        "-v",
        "error",
        "-nostdin",
        "-ss",
        &format!("{from:.9}"),
        "-i",
        &key.path,
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "2",
        "-ar",
        &key.rate.to_string(),
        "-t",
        &format!("{length:.9}"),
    ]);
    if key.eq != [0; 3] {
        let [bass, mid, treble] = key.eq.map(|v| v as f32 / 100.);
        ff.args([
            "-af",
            &format!(
                "bass=f=120:g={bass},equalizer=f=1200:t=q:w=1:g={mid},treble=f=8000:g={treble}"
            ),
        ]);
    }
    let out = ff
        .args(["-f", "f32le", "pipe:1"])
        .stdin(Stdio::null())
        .output()?;
    anyhow::ensure!(
        out.status.success(),
        "Could not decode audio for {}. {}",
        key.path,
        String::from_utf8_lossy(&out.stderr).trim()
    );
    let samples = out
        .stdout
        .chunks_exact(4)
        .skip(warmup as usize * 2)
        .map(|s| f32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .collect();
    Ok(Pcm { first, samples })
}

struct Work {
    key: Key,
    clip_id: String,
    order: i64,
}
fn source_us(c: &Clip, t: TimeUs) -> i64 {
    c.source_in_us
        .saturating_add(((t - c.timeline_start_us).max(0) as f64 * c.speed).floor() as i64)
}
fn plan(p: &Project, from: TimeUs, to: TimeUs, rate: u32) -> Vec<Work> {
    let solo = p
        .tracks
        .iter()
        .any(|t| t.solo && t.kind != TrackKind::Subtitle);
    let mut work = Vec::new();
    for track in &p.tracks {
        if !track.visible
            || track.muted
            || track.kind == TrackKind::Subtitle
            || (solo && !track.solo)
            || track.gain == 0.
        {
            continue;
        }
        for c in &track.clips {
            if c.timeline_start_us >= to {
                break;
            }
            if !c.enabled || c.audio.muted || c.timeline_end_us() <= from {
                continue;
            }
            let Some(a) = p
                .find_asset(&c.asset_id)
                .filter(|a| a.has_audio && !a.offline)
            else {
                continue;
            };
            let start = from.max(c.timeline_start_us);
            let end = to.min(c.timeline_end_us());
            let first = source_us(c, start).max(0);
            let last = source_us(c, end - 1).min(a.duration_us.max(1) - 1);
            if first > last {
                continue;
            }
            for block in first / CHUNK_US..=last / CHUNK_US {
                work.push(Work {
                    key: Key::new(&a.path, rate, block, track.eq),
                    clip_id: c.id.clone(),
                    order: start.saturating_add(
                        ((block * CHUNK_US - first).max(0) as f64 / c.speed) as i64,
                    ),
                });
            }
        }
    }
    work.sort_by_key(|w| w.order);
    work
}

#[derive(Default)]
pub(super) struct Buffers(HashMap<String, Vec<Arc<Pcm>>>);
impl Buffers {
    fn add(&mut self, id: String, pcm: Arc<Pcm>) {
        self.0.entry(id).or_default().push(pcm);
    }
}
struct Cache(lru::LruCache<Key, Arc<Pcm>>);
impl Cache {
    fn new(rate: u32) -> Self {
        let limit = BUDGET_BYTES / (SECONDS as usize * rate as usize * 8);
        Self(lru::LruCache::new(NonZeroUsize::new(limit.max(3)).unwrap()))
    }
    fn get(&mut self, key: Key) -> anyhow::Result<Arc<Pcm>> {
        if let Some(hit) = self.0.get(&key) {
            return Ok(Arc::clone(hit));
        }
        let pcm = Arc::new(decode(&key)?);
        self.0.put(key, Arc::clone(&pcm));
        Ok(pcm)
    }
}

pub(super) fn spawn(weak: Weak<AudioShared>) -> thread::Thread {
    let worker = thread::Builder::new()
        .name("refilm-audio-prefetch".into())
        .spawn(move || {
            let mut cache = None;
            let mut previous_rate = 0;
            let mut last_work: Vec<(String, Key)> = Vec::new();
            let mut last_project = Weak::<Project>::new();
            loop {
                let Some(shared) = weak.upgrade() else {
                    return;
                };
                let rate = shared.sample_rate.load(Ordering::Acquire).max(8000);
                let now = (shared.cursor_samples.load(Ordering::Acquire).max(0) as i128
                    * US_PER_SEC as i128
                    / rate as i128) as i64;
                let playing = shared.playing.load(Ordering::Acquire);
                let project = match shared.snapshot.read() {
                    Ok(s) => s.project.clone(),
                    Err(_) => return,
                };
                let work = plan(
                    &project,
                    now.saturating_sub(100_000),
                    now.saturating_add(3 * US_PER_SEC),
                    rate,
                );
                let needed: Vec<_> = work
                    .iter()
                    .map(|w| (w.clip_id.clone(), w.key.clone()))
                    .collect();
                if needed != last_work || !last_project.ptr_eq(&Arc::downgrade(&project)) {
                    if previous_rate != rate {
                        cache = Some(Cache::new(rate));
                        previous_rate = rate;
                    }
                    let cache = cache.as_mut().unwrap();
                    let mut buffers = Buffers::default();
                    let mut stale = false;
                    for w in work {
                        // Reprioritize a seek immediately after any in-flight source read.
                        let cursor = shared.cursor_samples.load(Ordering::Relaxed);
                        if (cursor as f64 / rate as f64 - now as f64 / US_PER_SEC as f64).abs()
                            > 2.5
                        {
                            stale = true;
                            break;
                        }
                        match cache.get(w.key.clone()) {
                            Ok(pcm) => buffers.add(w.clip_id, pcm),
                            Err(error) => tracing::warn!("Preview audio unavailable: {error}"),
                        }
                    }
                    if stale {
                        continue;
                    }
                    if let Ok(mut snap) = shared.snapshot.write() {
                        if Arc::ptr_eq(&project, &snap.project) {
                            snap.buffers = buffers;
                            last_work = needed;
                            last_project = Arc::downgrade(&project);
                        }
                    }
                }
                drop(shared);
                thread::park_timeout(if playing {
                    Duration::from_millis(120)
                } else {
                    Duration::from_secs(10)
                });
            }
        })
        .expect("audio prefetch worker");
    worker.thread().clone()
}

pub(super) struct Settings {
    pub rate: u32,
    pub start: f64,
    pub speed: f64,
    pub gain: f32,
    pub channels: usize,
}

// One mixing law for realtime preview and export. No opening files, decoding,
// allocating track tables or waiting for a lock in the realtime callback.
pub(super) fn mix(
    project: &Project,
    buffers: &Buffers,
    output: &mut [f32],
    s: Settings,
    mut meter: Option<&mut HashMap<String, f32>>,
) {
    let count = output.len() / s.channels;
    let sr = s.rate as f64;
    let end = s.start + count as f64 * s.speed;
    if let Some(levels) = meter.as_mut() {
        for value in levels.values_mut() {
            *value = 0.;
        }
    }
    for t in &project.tracks {
        let mut peak = 0.0f32;
        for c in &t.clips {
            let start = c.timeline_start_us as f64 * sr / US_PER_SEC as f64;
            if start >= end {
                break;
            }
            if c.timeline_end_us() as f64 * sr / US_PER_SEC as f64 <= s.start {
                continue;
            }
            let Some(chunks) = buffers.0.get(&c.id) else {
                continue;
            };
            let duration = c.duration_us as f64 * sr / US_PER_SEC as f64;
            let in_samples = c.source_in_us as f64 * sr / US_PER_SEC as f64;
            let fi = c.audio.fade_in_us as f64 * sr / US_PER_SEC as f64;
            let fo = c.audio.fade_out_us as f64 * sr / US_PER_SEC as f64;
            let pan = (c.audio.pan + t.pan).clamp(-1., 1.);
            let left = (1. - pan).sqrt() * s.gain * t.gain;
            let right = (1. + pan).sqrt() * s.gain * t.gain;
            let keyed = c.keyframes.contains_key("audio.gain");
            let first = ((start - s.start) / s.speed).ceil().max(0.) as usize;
            let last =
                (((start + duration - s.start) / s.speed).ceil().max(0.) as usize).min(count);
            let mut current = 0;
            for i in first..last {
                let local = s.start + (i as f64) * s.speed - start;
                if local < 0. || local >= duration {
                    continue;
                }
                let position = in_samples + local * c.speed;
                while current + 1 < chunks.len()
                    && chunks[current + 1].first <= position.floor() as i64
                {
                    current += 1;
                }
                let Some((l, r)) = chunks[current].sample(position) else {
                    continue;
                };
                let mut f = if keyed {
                    c.eval_property(
                        "audio.gain",
                        (local / sr * US_PER_SEC as f64).round() as i64,
                        c.audio.gain,
                    )
                } else {
                    c.audio.gain
                };
                if fi > 0. && local < fi {
                    f *= smooth(local / fi);
                }
                if fo > 0. && duration - local < fo {
                    f *= smooth((duration - local) / fo);
                }
                let l = l * left * f;
                let r = r * right * f;
                peak = peak.max(l.abs()).max(r.abs());
                let offset = i * s.channels;
                if s.channels == 1 {
                    output[offset] += (l + r) * 0.5;
                } else {
                    output[offset] += l;
                    output[offset + 1] += r;
                }
            }
        }
        if let Some(level) = meter.as_mut().and_then(|levels| levels.get_mut(&t.id)) {
            *level = peak;
        }
    }
    for value in output {
        *value = value.tanh();
    }
}

fn smooth(x: f64) -> f32 {
    let t = x.clamp(0., 1.) as f32;
    t * t * (3. - 2. * t)
}

/// Incrementally deliver at most five seconds of interleaved stereo samples.
pub(crate) fn stream_mix(
    p: &Project,
    sr: u32,
    from: TimeUs,
    to: TimeUs,
    mut write: impl FnMut(&[f32]) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    anyhow::ensure!(sr > 0 && sr <= 384000, "Unsupported sample rate");
    let mut cache = Cache::new(sr);
    let mut start = from;
    let mut buf = Vec::new();
    while start < to {
        let end = to.min(start.saturating_add(5 * US_PER_SEC));
        let count = (((end - start) as f64 * sr as f64) / US_PER_SEC as f64).ceil() as usize;
        buf.clear();
        buf.resize(count * 2, 0.);
        let mut buffers = Buffers::default();
        for w in plan(p, start, end, sr) {
            buffers.add(w.clip_id, cache.get(w.key)?);
        }
        mix(
            p,
            &buffers,
            &mut buf,
            Settings {
                rate: sr,
                start: start as f64 * sr as f64 / US_PER_SEC as f64,
                speed: 1.,
                gain: 1.,
                channels: 2,
            },
            None,
        );
        write(&buf)?;
        start = end;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use refilm_core::{Clip, MediaAsset, Track};
    fn sample() -> Project {
        let mut p = Project::new("test");
        p.assets=serde_json::from_value::<Vec<MediaAsset>>(serde_json::json!([
         {"id":"voice","name":"voice.wav","kind":"audio","duration_us":1800000000_i64,"width":0,"height":0,"fps":0.,"path":"voice.wav","has_audio":true,"sample_rate":48000},
         {"id":"unused","name":"long.wav","kind":"audio","duration_us":7200000000_i64,"width":0,"height":0,"fps":0.,"path":"unused.wav","has_audio":true,"sample_rate":48000}
        ])).unwrap();
        let mut t = Track::new("A1", TrackKind::Audio);
        let mut c = Clip::new("voice", "Audio", 0, 0, 20 * US_PER_SEC);
        c.source_in_us = 8 * US_PER_SEC;
        t.clips.push(c);
        p.tracks = vec![t];
        p
    }
    #[test]
    fn only_visible_audible_current_blocks_are_requested() {
        let mut p = sample();
        let first = plan(&p, 0, 3 * US_PER_SEC, 48000);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].key.block, 1);
        assert_eq!(first[0].key.path, "voice.wav");
        assert_eq!(plan(&p, 7 * US_PER_SEC, 9 * US_PER_SEC, 48000).len(), 2);
        p.tracks[0].muted = true;
        assert!(plan(&p, 0, 20 * US_PER_SEC, 48000).is_empty());
    }
    #[test]
    fn stereo_pan_and_interpolation_cross_blocks() {
        let mut p = sample();
        let c = &mut p.tracks[0].clips[0];
        c.source_in_us = 0;
        c.audio.pan = -1.;
        let mut b = Buffers::default();
        let pcm = |first| {
            Arc::new(Pcm {
                first,
                samples: vec![0.5; 10],
            })
        };
        b.add(c.id.clone(), pcm(0));
        b.add(c.id.clone(), pcm(4));
        let mut out = [0_f32; 16];
        mix(
            &p,
            &b,
            &mut out,
            Settings {
                rate: 48000,
                start: 0.,
                speed: 1.,
                gain: 1.,
                channels: 2,
            },
            None,
        );
        for pair in out.chunks_exact(2) {
            assert!(pair[0] > 0.5);
            assert_eq!(pair[1], 0.);
        }
    }
}
