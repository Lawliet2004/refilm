use crate::gpu_drivers::recommended_h264_encoder;
use crate::toolchain::toolchain;
use refilm_core::{new_id, secs_to_us, MediaAsset, MediaKind, US_PER_SEC};
use serde::Deserialize;
use std::path::Path;
use std::process::Stdio;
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
    #[serde(default)]
    streams: Vec<FfprobeStream>,
    format: Option<FfprobeFormat>,
}

#[derive(Debug, Deserialize)]
struct FfprobeStream {
    codec_type: Option<String>,
    codec_name: Option<String>,
    pix_fmt: Option<String>,
    bits_per_raw_sample: Option<String>,
    color_space: Option<String>,
    color_primaries: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    r_frame_rate: Option<String>,
    avg_frame_rate: Option<String>,
    sample_rate: Option<String>,
    channels: Option<u8>,
    duration: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FfprobeFormat {
    duration: Option<String>,
    size: Option<String>,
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

fn infer_bit_depth(pix_fmt: Option<&str>, raw_bits: Option<&str>) -> Option<u8> {
    if let Some(b) = raw_bits.and_then(|s| s.parse::<u8>().ok()) {
        return Some(b);
    }
    let pf = pix_fmt?;
    if pf.contains("12le") || pf.contains("12be") || pf.contains("p12") {
        Some(12)
    } else if pf.contains("10le") || pf.contains("10be") || pf.contains("p10") {
        Some(10)
    } else {
        Some(8)
    }
}

fn has_alpha_pix_fmt(pix_fmt: Option<&str>, is_image: bool, ext: &str) -> bool {
    if is_image && matches!(ext, "png" | "webp" | "tga" | "exr") {
        return true;
    }
    let Some(pf) = pix_fmt else {
        return false;
    };
    pf.contains("rgba") || pf.contains("bgra") || pf.contains("yuva") || pf.contains("argb")
}

pub fn probe_media(path: impl AsRef<Path>) -> Result<MediaAsset, ProbeError> {
    let path_ref = path.as_ref();
    if !path_ref.exists() {
        return Err(ProbeError::MissingFile(path_ref.display().to_string()));
    }
    let abs = path_ref
        .canonicalize()
        .unwrap_or_else(|_| path_ref.to_path_buf());

    let output = toolchain()
        .ffprobe_command()
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(&abs)
        .stdin(Stdio::null())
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
    let is_image = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "tiff" | "tif" | "exr" | "tga"
    );

    let kind = if is_image {
        MediaKind::Image
    } else if video_stream.is_some() {
        MediaKind::Video
    } else {
        MediaKind::Audio
    };

    let width = video_stream.and_then(|s| s.width).unwrap_or(0);
    let height = video_stream.and_then(|s| s.height).unwrap_or(0);

    let avg_fps = video_stream
        .and_then(|s| s.avg_frame_rate.as_deref())
        .and_then(parse_fraction);
    let r_fps = video_stream
        .and_then(|s| s.r_frame_rate.as_deref())
        .and_then(parse_fraction);
    let fps = avg_fps.or(r_fps).unwrap_or(30.0);
    let is_vfr = match (avg_fps, r_fps) {
        (Some(a), Some(r)) if a > 1.0 && r > 1.0 => (a - r).abs() > 0.35,
        _ => false,
    };

    let sample_rate = audio_stream
        .and_then(|s| s.sample_rate.as_deref())
        .and_then(|sr| sr.parse::<u32>().ok())
        .unwrap_or(48_000);
    let audio_channels = audio_stream.and_then(|s| s.channels).unwrap_or(0);

    let codec = video_stream
        .and_then(|s| s.codec_name.clone())
        .or_else(|| audio_stream.and_then(|s| s.codec_name.clone()));
    let pix_fmt = video_stream.and_then(|s| s.pix_fmt.clone());
    let bit_depth = infer_bit_depth(
        pix_fmt.as_deref(),
        video_stream.and_then(|s| s.bits_per_raw_sample.as_deref()),
    );
    let color_space = video_stream
        .and_then(|s| s.color_space.clone().or_else(|| s.color_primaries.clone()))
        .or_else(|| (kind == MediaKind::Video).then(|| "bt709".into()));
    let has_alpha = has_alpha_pix_fmt(pix_fmt.as_deref(), is_image, &ext);

    let file_size_bytes = parsed
        .format
        .as_ref()
        .and_then(|f| f.size.as_deref())
        .and_then(|s| s.parse::<u64>().ok())
        .or_else(|| std::fs::metadata(&abs).ok().map(|m| m.len()))
        .unwrap_or(0);

    let name = abs
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("media")
        .to_string();

    let mut tags = Vec::new();
    if width >= 3840 {
        tags.push("4K".into());
    } else if width >= 1920 {
        tags.push("1080p".into());
    }
    if is_vfr {
        tags.push("VFR".into());
    }
    if has_alpha {
        tags.push("Alpha".into());
    }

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
        codec,
        pix_fmt,
        bit_depth,
        color_space,
        is_vfr,
        audio_channels,
        file_size_bytes,
        has_alpha,
        offline: false,
        tags,
    })
}

/// Generate a lightweight 720p short-GOP proxy using hardware NVENC/VAAPI when available,
/// falling back gracefully to ultrafast libx264.
pub fn generate_proxy(asset: &MediaAsset, proxy_dir: impl AsRef<Path>) -> anyhow::Result<String> {
    std::fs::create_dir_all(proxy_dir.as_ref())?;
    let out_path = proxy_dir.as_ref().join(format!("{}_proxy.mp4", asset.id));
    let encoder = recommended_h264_encoder();

    let run_encode = |enc: &str| -> anyhow::Result<bool> {
        let mut cmd = toolchain().ffmpeg_command();
        cmd.args(["-y", "-v", "error", "-nostdin"]);
        if enc == "h264_vaapi" {
            cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
        }
        cmd.args(["-i", &asset.path]);

        if enc == "h264_nvenc" {
            cmd.args([
                "-vf",
                "scale=-2:min(720\\,ih)",
                "-c:v",
                "h264_nvenc",
                "-preset",
                "p2",
                "-cq",
                "26",
                "-g",
                "12",
                "-bf",
                "0",
                "-pix_fmt",
                "yuv420p",
            ]);
        } else if enc == "h264_vaapi" {
            cmd.args([
                "-vf",
                "scale=-2:min(720\\,ih),format=nv12,hwupload",
                "-c:v",
                "h264_vaapi",
                "-qp",
                "26",
                "-g",
                "12",
            ]);
        } else {
            cmd.args([
                "-vf",
                "scale=-2:min(720\\,ih)",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-g",
                "12",
                "-bf",
                "0",
                "-crf",
                "25",
                "-pix_fmt",
                "yuv420p",
            ]);
        }

        if asset.has_audio {
            cmd.args(["-c:a", "aac", "-b:a", "128k", "-ar", "48000"]);
        } else {
            cmd.arg("-an");
        }
        cmd.args(["-movflags", "+faststart"])
            .arg(&out_path)
            .stdin(Stdio::null());

        Ok(cmd.status()?.success())
    };

    let ok = if encoder != "libx264" {
        run_encode(&encoder).unwrap_or(false) || run_encode("libx264")?
    } else {
        run_encode("libx264")?
    };

    if !ok {
        anyhow::bail!("ffmpeg proxy generation failed for {}", asset.path);
    }
    Ok(out_path.display().to_string())
}
