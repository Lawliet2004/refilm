use base64::Engine;
use refilm_core::{us_to_secs, TimeUs};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::{Command, Stdio};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaveformData {
    pub asset_id: String,
    pub peaks: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThumbnailStrip {
    pub asset_id: String,
    pub frames: Vec<String>,
}

/// Caches downsampled audio waveform peaks and thumbnail strips per asset path.
pub struct MediaCache {
    waveforms: Mutex<HashMap<(String, usize), Vec<f32>>>,
    thumbnails: Mutex<HashMap<(String, usize), Vec<String>>>,
}

impl Default for MediaCache {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaCache {
    pub fn new() -> Self {
        Self {
            waveforms: Mutex::new(HashMap::new()),
            thumbnails: Mutex::new(HashMap::new()),
        }
    }

    /// Extract normalized [0.0..1.0] peak amplitudes across `buckets` evenly spaced slices.
    pub fn get_waveform_peaks(&self, path: &str, buckets: usize) -> anyhow::Result<Vec<f32>> {
        let buckets = buckets.clamp(16, 2048);
        let key = (path.to_string(), buckets);
        if let Ok(g) = self.waveforms.lock() {
            if let Some(hit) = g.get(&key) {
                return Ok(hit.clone());
            }
        }

        // Decode mono 8kHz float32 PCM — tiny & super fast (~20ms for a 1-minute clip)
        let output = Command::new("ffmpeg")
            .args([
                "-v", "error", "-nostdin", "-i", path, "-vn", "-ac", "1", "-ar", "8000", "-f",
                "f32le", "pipe:1",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()?;

        let mut peaks = vec![0.0f32; buckets];
        if output.status.success() && output.stdout.len() >= 4 {
            let sample_count = output.stdout.len() / 4;
            let samples_per_bucket = (sample_count as f64 / buckets as f64).max(1.0);
            for (b, slot) in peaks.iter_mut().enumerate() {
                let start = ((b as f64) * samples_per_bucket) as usize;
                let end = (((b + 1) as f64) * samples_per_bucket).ceil() as usize;
                let end = end.min(sample_count);
                let mut max_abs = 0.0f32;
                for s in start..end {
                    let off = s * 4;
                    let val = f32::from_le_bytes([
                        output.stdout[off],
                        output.stdout[off + 1],
                        output.stdout[off + 2],
                        output.stdout[off + 3],
                    ])
                    .abs();
                    if val > max_abs {
                        max_abs = val;
                    }
                }
                *slot = max_abs.clamp(0.0, 1.0);
            }
        }

        if let Ok(mut g) = self.waveforms.lock() {
            g.insert(key, peaks.clone());
        }
        Ok(peaks)
    }

    /// Extract `count` small JPEG thumbnails spaced across the video asset.
    pub fn get_thumbnail_strip(
        &self,
        path: &str,
        duration_us: TimeUs,
        count: usize,
    ) -> anyhow::Result<Vec<String>> {
        let count = count.clamp(1, 16);
        let key = (path.to_string(), count);
        if let Ok(g) = self.thumbnails.lock() {
            if let Some(hit) = g.get(&key) {
                return Ok(hit.clone());
            }
        }

        let dur_s = us_to_secs(duration_us).max(0.1);
        let mut frames = Vec::with_capacity(count);
        for i in 0..count {
            let t = if count == 1 {
                (dur_s * 0.2).min(dur_s)
            } else {
                (i as f64 / count as f64) * dur_s
            };
            let output = Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-nostdin",
                    "-ss",
                    &format!("{t:.3}"),
                    "-i",
                    path,
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=160:90:force_original_aspect_ratio=decrease",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "mjpeg",
                    "-q:v",
                    "6",
                    "pipe:1",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output()?;

            if output.status.success() && !output.stdout.is_empty() {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&output.stdout);
                frames.push(format!("data:image/jpeg;base64,{b64}"));
            }
        }

        if let Ok(mut g) = self.thumbnails.lock() {
            g.insert(key, frames.clone());
        }
        Ok(frames)
    }
}
