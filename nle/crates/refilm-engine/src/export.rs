use refilm_core::{us_to_secs, Project, TrackKind};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportOptions {
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub crf: u8,
    pub preset: String,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            width: None,
            height: None,
            fps: None,
            crf: 18,
            preset: "fast".into(),
        }
    }
}

/// Compile the `.refilm` multi-track timeline into an FFmpeg filtergraph and export MP4.
pub fn export_project(
    project: &Project,
    output_path: impl AsRef<Path>,
    opts: &ExportOptions,
) -> anyhow::Result<()> {
    let duration_us = project.duration_us();
    if duration_us <= 0 {
        anyhow::bail!("project timeline is empty (duration is 0)");
    }

    let width = opts.width.unwrap_or(project.settings.width);
    let height = opts.height.unwrap_or(project.settings.height);
    let fps = opts.fps.unwrap_or(project.settings.fps);
    let total_secs = us_to_secs(duration_us);

    let mut args: Vec<String> = vec!["-y".into(), "-v".into(), "error".into()];

    // Collect unique input assets referenced by clips
    let mut input_paths: Vec<String> = Vec::new();
    let mut path_to_idx = std::collections::HashMap::<String, usize>::new();

    for track in &project.tracks {
        if (track.kind == TrackKind::Video && !track.visible)
            || (track.kind == TrackKind::Audio && track.muted)
        {
            continue;
        }
        for clip in &track.clips {
            if let Some(asset) = project.find_asset(&clip.asset_id) {
                if !path_to_idx.contains_key(&asset.path) {
                    let idx = input_paths.len();
                    input_paths.push(asset.path.clone());
                    path_to_idx.insert(asset.path.clone(), idx);
                }
            }
        }
    }

    for path in &input_paths {
        args.push("-i".into());
        args.push(path.clone());
    }

    // Build filter_complex: black base canvas + overlaid video clips + mixed audio clips
    let mut filters: Vec<String> = Vec::new();
    filters.push(format!(
        "color=c=black:s={width}x{height}:r={fps}:d={total_secs:.4}[base]"
    ));

    let mut current_v = "base".to_string();
    let mut v_idx = 0usize;
    let mut audio_labels: Vec<String> = Vec::new();

    for track in &project.tracks {
        if track.kind == TrackKind::Video && track.visible {
            for clip in &track.clips {
                let Some(asset) = project.find_asset(&clip.asset_id) else {
                    continue;
                };
                let Some(&in_idx) = path_to_idx.get(&asset.path) else {
                    continue;
                };
                let src_in = us_to_secs(clip.source_in_us);
                let src_dur = us_to_secs(clip.duration_us) * clip.speed;
                let src_end = src_in + src_dur;
                let tl_start = us_to_secs(clip.timeline_start_us);
                let tl_end = us_to_secs(clip.timeline_end_us());

                let lbl = format!("vclip{v_idx}");
                let out_lbl = format!("vcomp{v_idx}");
                v_idx += 1;

                let speed_expr = if (clip.speed - 1.0).abs() > 0.001 {
                    format!(",setpts=(PTS-STARTPTS)/{:.4}", clip.speed)
                } else {
                    ",setpts=PTS-STARTPTS".to_string()
                };

                let eq_filter = format!(
                    ",eq=brightness={:.3}:contrast={:.3}:saturation={:.3}",
                    (clip.color.exposure * 0.25).clamp(-1.0, 1.0),
                    clip.color.contrast.clamp(0.0, 2.0),
                    clip.color.saturation.clamp(0.0, 3.0)
                );

                filters.push(format!(
                    "[{in_idx}:v]trim=start={src_in:.4}:end={src_end:.4}{speed_expr},scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black@0{eq_filter},setpts=PTS+{tl_start:.4}/TB[{lbl}]"
                ));
                filters.push(format!(
                    "[{current_v}][{lbl}]overlay=eof_action=pass:enable='between(t,{tl_start:.4},{tl_end:.4})'[{out_lbl}]"
                ));
                current_v = out_lbl;

                // Include embedded audio from video clip if not muted
                if asset.has_audio && !clip.audio.muted && !track.muted {
                    let albl = format!("aclip{}", audio_labels.len());
                    let delay_ms = (clip.timeline_start_us / 1_000).max(0);
                    filters.push(format!(
                        "[{in_idx}:a]atrim=start={src_in:.4}:end={src_end:.4},asetpts=PTS-STARTPTS,volume={:.3},adelay={delay_ms}|{delay_ms}[{albl}]",
                        clip.audio.gain
                    ));
                    audio_labels.push(albl);
                }
            }
        } else if track.kind == TrackKind::Audio && !track.muted {
            for clip in &track.clips {
                let Some(asset) = project.find_asset(&clip.asset_id) else {
                    continue;
                };
                if !asset.has_audio || clip.audio.muted {
                    continue;
                }
                let Some(&in_idx) = path_to_idx.get(&asset.path) else {
                    continue;
                };
                let src_in = us_to_secs(clip.source_in_us);
                let src_end = src_in + us_to_secs(clip.duration_us) * clip.speed;
                let delay_ms = (clip.timeline_start_us / 1_000).max(0);
                let albl = format!("aclip{}", audio_labels.len());
                filters.push(format!(
                    "[{in_idx}:a]atrim=start={src_in:.4}:end={src_end:.4},asetpts=PTS-STARTPTS,volume={:.3},adelay={delay_ms}|{delay_ms}[{albl}]",
                    clip.audio.gain
                ));
                audio_labels.push(albl);
            }
        }
    }

    let has_audio = !audio_labels.is_empty();
    if has_audio {
        if audio_labels.len() == 1 {
            filters.push(format!("[{}]anull[aout]", audio_labels[0]));
        } else {
            let inputs: String = audio_labels.iter().map(|l| format!("[{l}]")).collect();
            filters.push(format!(
                "{inputs}amix=inputs={}:duration=longest:normalize=0[aout]",
                audio_labels.len()
            ));
        }
    }

    args.push("-filter_complex".into());
    args.push(filters.join(";"));
    args.push("-map".into());
    args.push(format!("[{current_v}]"));
    if has_audio {
        args.push("-map".into());
        args.push("[aout]".into());
    }
    args.extend([
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        opts.preset.clone(),
        "-crf".into(),
        opts.crf.to_string(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-t".into(),
        format!("{total_secs:.4}"),
    ]);
    if has_audio {
        args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
    }
    args.push(output_path.as_ref().display().to_string());

    let output = Command::new("ffmpeg").args(&args).output()?;
    if !output.status.success() {
        anyhow::bail!(
            "ffmpeg export failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    Ok(())
}
