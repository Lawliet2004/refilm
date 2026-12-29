use crate::media_cache::MediaCache;
use crate::probe::generate_proxy;
use crate::toolchain::{toolchain, Toolchain};
use refilm_core::{
    new_id, MediaAsset, MediaKind, TimeUs, TranscriptSegment, TranscriptWord, US_PER_SEC,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestProgressEvent {
    pub asset_id: String,
    pub asset_name: String,
    /// "proxy" | "waveform" | "thumbnails" | "transcribe" | "scenes"
    pub stage: String,
    /// "queued" | "running" | "done" | "skipped" | "error"
    pub status: String,
    pub progress: f32,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneCut {
    pub time_us: TimeUs,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IngestResult {
    pub asset_id: String,
    pub proxy_path: Option<String>,
    pub scenes: Vec<SceneCut>,
    pub transcript: Vec<TranscriptSegment>,
    pub waveform_ready: bool,
    pub thumbnails_ready: bool,
}

const FILLER_WORDS: &[&str] = &["um", "uh", "erm", "hmm", "like", "you know", "basically"];

fn is_filler_word(word: &str) -> bool {
    let cleaned = word
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_ascii_lowercase();
    FILLER_WORDS.contains(&cleaned.as_str())
}

/// Detect scene cuts using FFmpeg `select='gt(scene,0.35)'` + `showinfo`.
pub fn detect_scenes(path: &str, threshold: f32) -> Vec<SceneCut> {
    let thresh = threshold.clamp(0.15, 0.85);
    let output = toolchain()
        .ffmpeg_command()
        .args([
            "-v",
            "info",
            "-nostdin",
            "-i",
            path,
            "-vf",
            &format!("select='gt(scene,{thresh:.2})',showinfo"),
            "-f",
            "null",
            "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output();

    let Ok(out) = output else {
        return Vec::new();
    };
    let stderr = String::from_utf8_lossy(&out.stderr);
    let mut cuts = Vec::new();
    for line in stderr.lines() {
        if let Some(pos) = line.find("pts_time:") {
            let rest = &line[pos + 9..];
            let token = rest.split_whitespace().next().unwrap_or("");
            if let Ok(secs) = token.parse::<f64>() {
                if secs > 0.25 {
                    cuts.push(SceneCut {
                        time_us: (secs * US_PER_SEC as f64).round() as TimeUs,
                        score: thresh,
                    });
                }
            }
        }
    }
    cuts
}

/// Transcribe an audio/video file locally using Shotcut's bundled `whisper-cli`
/// when a GGML model is installed, returning structured word/segment timestamps
/// with automatic filler-word tagging.
pub fn transcribe_asset_local(
    asset: &MediaAsset,
    model_override: Option<&str>,
) -> anyhow::Result<Vec<TranscriptSegment>> {
    if !asset.has_audio {
        return Ok(Vec::new());
    }
    let tc = toolchain();
    let Some(mut whisper_cmd) = tc.whisper_command() else {
        anyhow::bail!("whisper-cli not found (install Shotcut or whisper.cpp)");
    };
    let model_path: PathBuf = if let Some(m) = model_override {
        PathBuf::from(m)
    } else if let Some(m) = tc.first_whisper_model() {
        m
    } else {
        anyhow::bail!(
            "No Whisper GGML model found in ~/.local/share/Meltytech/Shotcut/whisper_models or ~/.cache/refilm/whisper"
        );
    };

    // Convert audio to 16 kHz mono WAV for whisper-cli
    let tmp_wav = Toolchain::cache_root().join(format!("{}_16k.wav", asset.id));
    let tmp_json_prefix = Toolchain::cache_root().join(format!("{}_whisper", asset.id));
    let wav_status = tc
        .ffmpeg_command()
        .args([
            "-y",
            "-v",
            "error",
            "-nostdin",
            "-i",
            &asset.path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&tmp_wav)
        .stdin(Stdio::null())
        .status()?;
    if !wav_status.success() {
        anyhow::bail!("failed to extract 16kHz WAV for transcription");
    }

    let status = whisper_cmd
        .args([
            "-m",
            &model_path.display().to_string(),
            "-f",
            &tmp_wav.display().to_string(),
            "-ojf",
            "-of",
            &tmp_json_prefix.display().to_string(),
            "-l",
            "auto",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;

    let _ = std::fs::remove_file(&tmp_wav);
    let json_path = PathBuf::from(format!("{}.json", tmp_json_prefix.display()));
    if !status.success() || !json_path.exists() {
        anyhow::bail!("whisper-cli failed to transcribe {}", asset.name);
    }

    let raw = std::fs::read_to_string(&json_path)?;
    let _ = std::fs::remove_file(&json_path);
    parse_whisper_json(&raw, &asset.id)
}

#[derive(Deserialize)]
struct WhisperJson {
    #[serde(default)]
    transcription: Vec<WhisperEntry>,
}

#[derive(Deserialize)]
struct WhisperEntry {
    offsets: Option<WhisperOffsets>,
    text: String,
    #[serde(default)]
    tokens: Vec<WhisperToken>,
}

#[derive(Deserialize)]
struct WhisperOffsets {
    from: i64,
    to: i64,
}

#[derive(Deserialize)]
struct WhisperToken {
    text: String,
    offsets: Option<WhisperOffsets>,
}

fn parse_whisper_json(raw: &str, asset_id: &str) -> anyhow::Result<Vec<TranscriptSegment>> {
    let parsed: WhisperJson = serde_json::from_str(raw)?;
    let mut segments = Vec::new();
    for entry in parsed.transcription {
        let text = entry.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        let (start_us, end_us) = match entry.offsets {
            Some(off) => (off.from * 1000, off.to * 1000),
            None => (0, 0),
        };
        let mut words = Vec::new();
        let mut has_filler = false;
        for tok in entry.tokens {
            let wt = tok.text.trim();
            if wt.is_empty() || wt.starts_with('[') {
                continue;
            }
            let filler = is_filler_word(wt);
            if filler {
                has_filler = true;
            }
            let (ws, we) = match tok.offsets {
                Some(o) => (o.from * 1000, o.to * 1000),
                None => (start_us, end_us),
            };
            words.push(TranscriptWord {
                text: wt.to_string(),
                start_us: ws,
                end_us: we,
                filler,
            });
        }
        if !has_filler {
            has_filler = text.split_whitespace().any(is_filler_word);
        }
        segments.push(TranscriptSegment {
            id: new_id("tr"),
            speaker: "Speaker 1".into(),
            start_us,
            end_us,
            text,
            asset_id: Some(asset_id.to_string()),
            clip_id: None,
            has_filler,
            words,
        });
    }
    Ok(segments)
}

/// Run the full background ingest pipeline for a single asset:
/// 1) Waveform peaks, 2) Thumbnail strip, 3) Hardware proxy (for 4K/HD video),
/// 4) Scene cut detection, 5) Local Whisper transcription (if model present).
pub fn run_asset_ingest<F>(
    asset: &MediaAsset,
    cache: Arc<MediaCache>,
    generate_proxies: bool,
    run_scenes: bool,
    run_transcribe: bool,
    mut on_progress: F,
) -> IngestResult
where
    F: FnMut(IngestProgressEvent),
{
    let mut result = IngestResult {
        asset_id: asset.id.clone(),
        proxy_path: asset.proxy_path.clone(),
        scenes: Vec::new(),
        transcript: Vec::new(),
        waveform_ready: false,
        thumbnails_ready: false,
    };

    // 1. Waveform peaks
    if asset.has_audio {
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "waveform".into(),
            status: "running".into(),
            progress: 0.2,
            detail: None,
        });
        result.waveform_ready = cache.get_waveform_peaks(&asset.path, 256).is_ok();
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "waveform".into(),
            status: if result.waveform_ready {
                "done"
            } else {
                "error"
            }
            .into(),
            progress: 1.0,
            detail: None,
        });
    }

    // 2. Thumbnails
    if asset.kind == MediaKind::Video {
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "thumbnails".into(),
            status: "running".into(),
            progress: 0.3,
            detail: None,
        });
        result.thumbnails_ready = cache
            .get_thumbnail_strip(&asset.path, asset.duration_us, 8)
            .is_ok();
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "thumbnails".into(),
            status: if result.thumbnails_ready {
                "done"
            } else {
                "error"
            }
            .into(),
            progress: 1.0,
            detail: None,
        });
    }

    // 3. Hardware Proxy
    if generate_proxies && asset.kind == MediaKind::Video && asset.height > 720 {
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "proxy".into(),
            status: "running".into(),
            progress: 0.5,
            detail: Some("NVENC/VAAPI 720p proxy".into()),
        });
        match generate_proxy(asset, Toolchain::proxy_dir()) {
            Ok(p) => {
                result.proxy_path = Some(p);
                on_progress(IngestProgressEvent {
                    asset_id: asset.id.clone(),
                    asset_name: asset.name.clone(),
                    stage: "proxy".into(),
                    status: "done".into(),
                    progress: 1.0,
                    detail: None,
                });
            }
            Err(e) => {
                on_progress(IngestProgressEvent {
                    asset_id: asset.id.clone(),
                    asset_name: asset.name.clone(),
                    stage: "proxy".into(),
                    status: "error".into(),
                    progress: 1.0,
                    detail: Some(e.to_string()),
                });
            }
        }
    }

    // 4. Scene detection
    if run_scenes && asset.kind == MediaKind::Video {
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "scenes".into(),
            status: "running".into(),
            progress: 0.7,
            detail: None,
        });
        result.scenes = detect_scenes(&asset.path, 0.35);
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "scenes".into(),
            status: "done".into(),
            progress: 1.0,
            detail: Some(format!("{} scene cuts", result.scenes.len())),
        });
    }

    // 5. Offline Whisper transcription
    if run_transcribe && asset.has_audio {
        on_progress(IngestProgressEvent {
            asset_id: asset.id.clone(),
            asset_name: asset.name.clone(),
            stage: "transcribe".into(),
            status: "running".into(),
            progress: 0.85,
            detail: None,
        });
        match transcribe_asset_local(asset, None) {
            Ok(segs) => {
                let count = segs.len();
                result.transcript = segs;
                on_progress(IngestProgressEvent {
                    asset_id: asset.id.clone(),
                    asset_name: asset.name.clone(),
                    stage: "transcribe".into(),
                    status: "done".into(),
                    progress: 1.0,
                    detail: Some(format!("{count} segments")),
                });
            }
            Err(e) => {
                on_progress(IngestProgressEvent {
                    asset_id: asset.id.clone(),
                    asset_name: asset.name.clone(),
                    stage: "transcribe".into(),
                    status: "skipped".into(),
                    progress: 1.0,
                    detail: Some(e.to_string()),
                });
            }
        }
    }

    result
}
