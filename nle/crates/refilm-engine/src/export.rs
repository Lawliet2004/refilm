use crate::audio::{stream_mix, MIX_SAMPLE_RATE};
use crate::compositor::Compositor;
use crate::decoder::FrameDecoder;
use crate::gpu_drivers::recommended_h264_encoder;
use crate::toolchain::{toolchain, Toolchain};
use refilm_core::{us_to_secs, Project, TimeUs, US_PER_SEC};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportOptions {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    #[serde(default = "default_crf")]
    pub crf: u8,
    #[serde(default = "default_preset")]
    pub preset: String,
    /// Encoder id: "auto" | "h264_nvenc" | "hevc_nvenc" | "av1_nvenc" | "h264_vaapi" | "prores_ks" | "libx264" | "libx265"
    #[serde(default = "default_encoder")]
    pub encoder: String,
    /// Target video bitrate in kbps (0 = use CRF/CQ mode)
    #[serde(default)]
    pub video_bitrate_kbps: u32,
    /// Audio bitrate in kbps (default 320)
    #[serde(default = "default_audio_bitrate")]
    pub audio_bitrate_kbps: u32,
    /// Optional export range ("sequence" or "in_out")
    #[serde(default)]
    pub use_in_out_range: bool,
    /// Optional container format override ("mp4" | "mov" | "mkv")
    #[serde(default)]
    pub format: Option<String>,
}

fn default_crf() -> u8 {
    18
}
fn default_preset() -> String {
    "fast".into()
}
fn default_encoder() -> String {
    "auto".into()
}
fn default_audio_bitrate() -> u32 {
    320
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            width: None,
            height: None,
            fps: None,
            crf: 18,
            preset: "fast".into(),
            encoder: "auto".into(),
            video_bitrate_kbps: 0,
            audio_bitrate_kbps: 320,
            use_in_out_range: false,
            format: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportProgress {
    pub job_id: String,
    pub frame: u64,
    pub total_frames: u64,
    pub percent: f32,
    pub fps: f32,
    pub eta_secs: f32,
    pub encoder: String,
    pub status: String,
    pub output_path: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportEstimate {
    pub estimated_bytes: u64,
    pub estimated_secs: f32,
    pub resolved_encoder: String,
    pub hardware_accelerated: bool,
    pub duration_secs: f64,
    pub total_frames: u64,
}

pub fn resolve_encoder(requested: &str) -> String {
    match requested {
        "" | "auto" | "hardware" => recommended_h264_encoder(),
        "software" => "libx264".into(),
        other => other.to_string(),
    }
}

pub fn estimate_export(project: &Project, opts: &ExportOptions) -> ExportEstimate {
    let (start_us, end_us) = export_range_us(project, opts);
    let dur_secs = us_to_secs((end_us - start_us).max(0)).max(0.0);
    let fps = opts.fps.unwrap_or(project.settings.fps).clamp(1.0, 120.0);
    let width = opts.width.unwrap_or(project.settings.width);
    let height = opts.height.unwrap_or(project.settings.height);
    let total_frames = (dur_secs * fps).ceil() as u64;
    let enc = resolve_encoder(&opts.encoder);
    let hw = enc.contains("nvenc")
        || enc.contains("vaapi")
        || enc.contains("videotoolbox")
        || enc.contains("qsv")
        || enc.contains("vulkan");

    let video_kbps = if opts.video_bitrate_kbps > 0 {
        opts.video_bitrate_kbps as f64
    } else if enc == "prores_ks" {
        let pixels_ratio = (width as f64 * height as f64) / (1920.0 * 1080.0);
        147_000.0 * pixels_ratio.max(0.25)
    } else {
        let pixels_ratio = (width as f64 * height as f64) / (1920.0 * 1080.0);
        let crf_factor = 2.0f64.powf((18.0 - opts.crf as f64) / 6.0);
        12_000.0 * pixels_ratio.max(0.25) * crf_factor
    };
    let total_kbps = video_kbps + opts.audio_bitrate_kbps.max(64) as f64;
    let estimated_bytes = ((total_kbps * 1000.0 / 8.0) * dur_secs).round() as u64;

    let speed_factor = if hw { 2.8 } else { 0.85 };
    let estimated_secs = (dur_secs / speed_factor).max(1.0) as f32;

    ExportEstimate {
        estimated_bytes,
        estimated_secs,
        resolved_encoder: enc,
        hardware_accelerated: hw,
        duration_secs: dur_secs,
        total_frames,
    }
}

fn export_range_us(project: &Project, opts: &ExportOptions) -> (TimeUs, TimeUs) {
    let tl_dur = project.duration_us();
    if opts.use_in_out_range {
        let start = project.in_point_us.unwrap_or(0).clamp(0, tl_dur);
        let end = project.out_point_us.unwrap_or(tl_dur).clamp(start, tl_dur);
        if end > start {
            return (start, end);
        }
    }
    (0, tl_dur)
}

/// Stage output in the destination directory, so a cancellation, render
/// error or failed encoder never truncates a previous export.
struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn staged_path(project: &Project, destination: &Path) -> anyhow::Result<Temporary> {
    if let Ok(dest) = destination.canonicalize() {
        anyhow::ensure!(
            !project.assets.iter().any(|a| std::iter::once(&a.path)
                .chain(a.proxy_path.iter())
                .any(|s| Path::new(s).canonicalize().is_ok_and(|p| p == dest))),
            "Choose a different export path. This file is used by the project."
        );
    }
    let ext = destination
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    anyhow::ensure!(
        matches!(ext.as_str(), "mov" | "mp4" | "mkv" | "m4v"),
        "Choose an MP4, MOV or MKV file."
    );
    Ok(Temporary(destination.with_file_name(format!(
        ".{}.{}",
        refilm_core::new_id("refilm-render"),
        ext
    ))))
}
fn write_audio(
    project: &Project,
    from: TimeUs,
    to: TimeUs,
    cancel: &AtomicBool,
) -> anyhow::Result<Option<Temporary>> {
    if !project.tracks.iter().any(|t| {
        t.visible
            && !t.muted
            && t.clips.iter().any(|c| {
                c.enabled
                    && !c.audio.muted
                    && c.timeline_start_us < to
                    && c.timeline_end_us() > from
                    && project.find_asset(&c.asset_id).is_some_and(|a| a.has_audio)
            })
    }) {
        return Ok(None);
    }
    let temp = Temporary(
        Toolchain::cache_root().join(format!("{}.f32le", refilm_core::new_id("refilm-audio"))),
    );
    let mut f = std::io::BufWriter::new(std::fs::File::create_new(&temp.0)?);
    stream_mix(project, MIX_SAMPLE_RATE, from, to, |chunk| {
        anyhow::ensure!(!cancel.load(Ordering::Relaxed), "export cancelled by user");
        #[cfg(target_endian = "little")]
        f.write_all(bytemuck::cast_slice(chunk))?;
        #[cfg(target_endian = "big")]
        for sample in chunk {
            f.write_all(&sample.to_le_bytes())?;
        }
        Ok(())
    })?;
    f.flush()?;
    drop(f);
    Ok(Some(temp))
}

/// Backward-compatible synchronous export entrypoint (uses a dedicated GPU Compositor).
pub fn export_project(
    project: &Project,
    output_path: impl AsRef<Path>,
    opts: &ExportOptions,
) -> anyhow::Result<()> {
    let decoder = Arc::new(FrameDecoder::with_budget_mb(128, 256));
    let compositor = Compositor::new(decoder);
    let cancel = AtomicBool::new(false);
    export_project_with_compositor(
        project,
        &compositor,
        output_path,
        opts,
        "sync_export",
        &cancel,
        |_| {},
    )
}

/// Frame-accurate, 100% WYSIWYG GPU-composited hardware export.
/// Renders every frame through the exact same `wgpu` `Compositor` as the Program Monitor
/// (including transforms, keyframes, transitions, 3D LUTs, Lumetri, blur, chroma key, crop,
/// adjustment layers, and GPU titles/captions), mixes exact offline 48 kHz audio, and encodes
/// via Shotcut's hardware-accelerated FFmpeg (`h264_nvenc`, `hevc_nvenc`, `av1_nvenc`,
/// `h264_vaapi`, `prores_ks`, `libx264`, etc.).
pub fn export_project_with_compositor<F>(
    project: &Project,
    compositor: &Compositor,
    output_path: impl AsRef<Path>,
    opts: &ExportOptions,
    job_id: &str,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> anyhow::Result<()>
where
    F: FnMut(ExportProgress),
{
    let (start_us, end_us) = export_range_us(project, opts);
    let duration_us = end_us - start_us;
    if duration_us <= 0 {
        anyhow::bail!("project timeline is empty (duration is 0)");
    }

    let width = (opts.width.unwrap_or(project.settings.width) & !1).clamp(160, 7680);
    let height = (opts.height.unwrap_or(project.settings.height) & !1).clamp(90, 4320);
    let fps = opts.fps.unwrap_or(project.settings.fps).clamp(1.0, 120.0);
    let total_frames = ((duration_us as f64 / US_PER_SEC as f64) * fps)
        .ceil()
        .max(1.0) as u64;

    let out_path_str = output_path.as_ref().display().to_string();
    let encoder = resolve_encoder(&opts.encoder);

    let staged = staged_path(project, output_path.as_ref())?;
    if let Some(off) = project
        .tracks
        .iter()
        .filter(|t| t.visible)
        .flat_map(|t| &t.clips)
        .filter(|c| c.enabled && c.timeline_start_us < end_us && c.timeline_end_us() > start_us)
        .filter_map(|c| project.find_asset(&c.asset_id))
        .find(|a| a.offline || !Path::new(&a.path).is_file())
    {
        anyhow::bail!("Relink {} before exporting.", off.name);
    }
    let audio = write_audio(project, start_us, end_us, cancel_flag)?;
    let has_audio = audio.is_some();
    anyhow::ensure!(
        !cancel_flag.load(Ordering::Relaxed),
        "export cancelled by user"
    );

    // 2. Spawn hardware-accelerated FFmpeg reading raw RGBA frames from stdin
    let mut cmd = toolchain().ffmpeg_command();
    cmd.args(["-y", "-v", "error", "-nostdin"]);
    if encoder.ends_with("_vaapi") {
        cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
    }
    cmd.args([
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s:v",
        &format!("{width}x{height}"),
        "-r",
        &format!("{fps:.6}"),
        "-i",
        "pipe:0",
    ]);

    if let Some(file) = &audio {
        cmd.args([
            "-f",
            "f32le",
            "-ac",
            "2",
            "-ar",
            &MIX_SAMPLE_RATE.to_string(),
            "-i",
        ])
        .arg(&file.0);
    }

    cmd.args(["-map", "0:v:0"]);
    if has_audio {
        cmd.args(["-map", "1:a:0"]);
    }

    // Configure selected hardware or software video encoder
    if encoder == "h264_nvenc" || encoder == "hevc_nvenc" || encoder == "av1_nvenc" {
        cmd.args(["-c:v", &encoder, "-preset", "p4", "-pix_fmt", "yuv420p"]);
        if opts.video_bitrate_kbps > 0 {
            let br = format!("{}k", opts.video_bitrate_kbps);
            cmd.args(["-rc", "vbr", "-b:v", &br, "-maxrate", &br]);
        } else {
            cmd.args(["-rc", "vbr", "-cq", &opts.crf.to_string(), "-b:v", "0"]);
        }
    } else if encoder.ends_with("_vaapi") {
        cmd.args([
            "-vf",
            "format=nv12,hwupload",
            "-c:v",
            &encoder,
            "-qp",
            &opts.crf.to_string(),
        ]);
    } else if encoder == "prores_ks" {
        cmd.args([
            "-c:v",
            "prores_ks",
            "-profile:v",
            "2", // ProRes 422 Standard
            "-pix_fmt",
            "yuv422p10le",
        ]);
    } else {
        let sw = if encoder == "libx265" || encoder == "libsvtav1" {
            encoder.as_str()
        } else {
            "libx264"
        };
        cmd.args(["-c:v", sw, "-preset", &opts.preset, "-pix_fmt", "yuv420p"]);
        if opts.video_bitrate_kbps > 0 {
            let br = format!("{}k", opts.video_bitrate_kbps);
            cmd.args(["-b:v", &br]);
        } else {
            cmd.args(["-crf", &opts.crf.to_string()]);
        }
    }

    if has_audio {
        if encoder == "prores_ks" {
            cmd.args(["-c:a", "pcm_s16le", "-ar", "48000"]);
        } else {
            cmd.args([
                "-c:a",
                "aac",
                "-b:a",
                &format!("{}k", opts.audio_bitrate_kbps.clamp(96, 512)),
                "-ar",
                "48000",
            ]);
        }
    }

    if !out_path_str.to_ascii_lowercase().ends_with(".mkv") {
        cmd.args(["-movflags", "+faststart"]);
    }
    cmd.arg(&staged.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn()?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| anyhow::anyhow!("failed to open ffmpeg export stdin"))?;

    // Force full-res original media during export (disable proxies)
    let mut export_proj = project.clone();
    export_proj.use_proxies = false;

    let started = Instant::now();
    let frame_step_us = (US_PER_SEC as f64) / fps;
    let mut last_emit = Instant::now();

    for frame_idx in 0..total_frames {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(stdin);
            let _ = child.kill();
            let _ = child.wait();
            on_progress(ExportProgress {
                job_id: job_id.to_string(),
                frame: frame_idx,
                total_frames,
                percent: (frame_idx as f32 / total_frames as f32) * 100.0,
                fps: 0.0,
                eta_secs: 0.0,
                encoder: encoder.clone(),
                status: "cancelled".into(),
                output_path: out_path_str,
                error: None,
            });
            anyhow::bail!("export cancelled by user");
        }

        let t_us = start_us + (frame_idx as f64 * frame_step_us).round() as TimeUs;
        let frame = match compositor.render_final_frame(&export_proj, t_us, width, height) {
            Ok(frame) => frame,
            Err(e) => {
                drop(stdin);
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        };
        if let Err(e) = stdin.write_all(&frame.data) {
            drop(stdin);
            let out = child.wait_with_output()?;
            let err_msg = String::from_utf8_lossy(&out.stderr);
            anyhow::bail!("ffmpeg encoder pipe write failed ({e}): {err_msg}");
        }

        if frame_idx == 0 || frame_idx + 1 == total_frames || last_emit.elapsed().as_millis() >= 180
        {
            last_emit = Instant::now();
            let elapsed = started.elapsed().as_secs_f32().max(0.01);
            let cur_fps = (frame_idx + 1) as f32 / elapsed;
            let rem = total_frames.saturating_sub(frame_idx + 1) as f32;
            let eta = if cur_fps > 0.1 { rem / cur_fps } else { 0.0 };
            on_progress(ExportProgress {
                job_id: job_id.to_string(),
                frame: frame_idx + 1,
                total_frames,
                percent: (((frame_idx + 1) as f32 / total_frames as f32) * 100.0).min(99.5),
                fps: cur_fps,
                eta_secs: eta,
                encoder: encoder.clone(),
                status: "rendering".into(),
                output_path: out_path_str.clone(),
                error: None,
            });
        }
    }

    drop(stdin);
    let output = child.wait_with_output()?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        on_progress(ExportProgress {
            job_id: job_id.to_string(),
            frame: total_frames,
            total_frames,
            percent: 0.0,
            fps: 0.0,
            eta_secs: 0.0,
            encoder: encoder.clone(),
            status: "error".into(),
            output_path: out_path_str,
            error: Some(stderr.clone()),
        });
        anyhow::bail!("ffmpeg export failed: {stderr}");
    }

    anyhow::ensure!(
        !cancel_flag.load(Ordering::Relaxed),
        "export cancelled by user"
    );
    std::fs::rename(&staged.0, output_path.as_ref())?;
    let elapsed = started.elapsed().as_secs_f32().max(0.01);
    on_progress(ExportProgress {
        job_id: job_id.to_string(),
        frame: total_frames,
        total_frames,
        percent: 100.0,
        fps: total_frames as f32 / elapsed,
        eta_secs: 0.0,
        encoder,
        status: "done".into(),
        output_path: out_path_str,
        error: None,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn abandoned_render_does_not_touch_the_previous_export() {
        let final_path =
            std::env::temp_dir().join(format!("{}.mp4", refilm_core::new_id("refilm-test")));
        std::fs::write(&final_path, b"old").unwrap();
        let new_path;
        {
            let temp = staged_path(&Project::new("Render"), &final_path).unwrap();
            new_path = temp.0.clone();
            std::fs::write(&temp.0, b"part").unwrap();
        }
        assert!(!new_path.exists());
        assert_eq!(std::fs::read(&final_path).unwrap(), b"old");
        std::fs::remove_file(final_path).unwrap();
    }
}
