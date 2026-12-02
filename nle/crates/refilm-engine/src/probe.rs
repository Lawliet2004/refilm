use refilm_core::{new_id, secs_to_us, MediaAsset, MediaKind, US_PER_SEC};
use serde::Deserialize;
use std::path::Path;
use std::process::Command;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ProbeError {
    #[error("file does not exist: {0}")]
    MissingFile(String),
    #[error("ffprobe failed: {0}")]
    FfprobeFailed(String),
    #[error("failed to parse ffprobe json: {0}")]
    ParseFailed(#[from] serde_json::Error),
}

#[derive(Debug, Deserialize)]
struct FfprobeOutput {
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    sample_rate: Option<String>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
}

fn parse_fraction(s: &str) -> Option<f64> {
    if let Some((a, b)) = s.split_once('/') {
        let num: f64 = a.parse().ok()?;
        let den: f64 = b.parse().ok()?;
        if den > 0.0 && num > 0.0 {
            return Some(num / den);
        }
        None
    } else {
        s.parse::<f64>().ok().filter(|v| *v > 0.0)
    }
}

pub fn probe_media(path: impl AsRef<Path>) -> Result<MediaAsset, ProbeError> {
    let path_ref = path.as_ref();
    if !path_ref.exists() {
        return Err(ProbeError::MissingFile(path_ref.display().to_string()));
    }
    let abs = path_ref
        .canonicalize()
        .unwrap_or_else(|_| path_ref.to_path_buf());

    let output = Command::new("ffprobe")
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(&abs)
        .output()
        .map_err(|e| ProbeError::FfprobeFailed(e.to_string()))?;

    if !output.status.success() {
        return Err(ProbeError::FfprobeFailed(
            String::from_utf8_lossy(&output.stderr).to_string(),
        ));
    }

    let parsed: FfprobeOutput = serde_json::from_slice(&output.stdout)?;
    let video_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("video"));
    let audio_stream = parsed
        .streams
        .iter()
        .find(|s| s.codec_type.as_deref() == Some("audio"));

    let duration_secs = parsed
        .format
        .as_ref()
        .and_then(|f| f.duration.as_deref())
        .and_then(|d| d.parse::<f64>().ok())
        .or_else(|| {
            video_stream
                .and_then(|s| s.duration.as_deref())
                .and_then(|d| d.parse::<f64>().ok())
        })
        .or_else(|| {
            audio_stream
                .and_then(|s| s.duration.as_deref())
                .and_then(|d| d.parse::<f64>().ok())
        })
        .unwrap_or(5.0);

    let ext = abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_image = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp");

    let kind = if is_image {
        MediaKind::Image
    } else if video_stream.is_some() {
        MediaKind::Video
    } else {
        MediaKind::Audio
    };

    let width = video_stream.and_then(|s| s.width).unwrap_or(0);
    let height = video_stream.and_then(|s| s.height).unwrap_or(0);
    let fps = video_stream
        .and_then(|s| {
            s.avg_frame_rate
                .as_deref()
                .and_then(parse_fraction)
                .or_else(|| s.r_frame_rate.as_deref().and_then(parse_fraction))
        })
        .unwrap_or(30.0);
    let sample_rate = audio_stream
        .and_then(|s| s.sample_rate.as_deref())
        .and_then(|sr| sr.parse::<u32>().ok())
        .unwrap_or(48_000);

    let name = abs
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("media")
        .to_string();

    Ok(MediaAsset {
        id: new_id("ast"),
        name,
        path: abs.display().to_string(),
        proxy_path: None,
        kind,
        duration_us: if is_image {
            5 * US_PER_SEC
        } else {
            secs_to_us(duration_secs)
        },
        width,
        height,
        fps,
        has_audio: audio_stream.is_some(),
        sample_rate,
    })
}

/// Generate a lightweight 720p intra-frame proxy for instant scrubbing on 4K/HEVC footage.
pub fn generate_proxy(asset: &MediaAsset, proxy_dir: impl AsRef<Path>) -> anyhow::Result<String> {
    std::fs::create_dir_all(proxy_dir.as_ref())?;
    let out_path = proxy_dir
        .as_ref()
        .join(format!("{}_proxy.mp4", asset.id));

    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-i",
            &asset.path,
            "-vf",
            "scale=-2:min(720\\,ih)",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-g",
            "15",
            "-crf",
            "26",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
        ])
        .arg(&out_path)
        .status()?;

    if !status.success() {
        anyhow::bail!("ffmpeg proxy generation failed with status {status}");
    }
    Ok(out_path.display().to_string())
}
