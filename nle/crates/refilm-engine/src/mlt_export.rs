use crate::toolchain::toolchain;
use refilm_core::{us_to_secs, Clip, Project, TimeUs, TrackKind, RAMP};
use std::path::Path;
use std::process::Stdio;

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn format_mlt_clock(us: TimeUs) -> String {
    let total_secs = us_to_secs(us.max(0));
    let hours = (total_secs / 3600.0).floor() as u64;
    let mins = ((total_secs % 3600.0) / 60.0).floor() as u64;
    let secs = total_secs % 60.0;
    format!("{hours:02}:{mins:02}:{secs:06.3}")
}

/// Compile a `.refilm` multi-track timeline into valid Shotcut MLT 7 XML (`.mlt`).
/// Any exported `.mlt` file can be opened directly in Shotcut or rendered via `melt-7`.
pub fn generate_mlt_xml(project: &Project) -> String {
    let w = project.settings.width;
    let h = project.settings.height;
    let fps = project.settings.fps.clamp(1.0, 120.0);
    let fps_num = (fps * 1000.0).round() as u64;
    let fps_den = 1000u64;

    let mut xml = String::with_capacity(4096);
    xml.push_str("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n");
    xml.push_str(&format!(
        "<mlt LC_NUMERIC=\"C\" version=\"7.43.0\" title=\"{}\" producer=\"main_bin\">\n",
        escape_xml(&project.name)
    ));
    xml.push_str(&format!(
        "  <profile description=\"ReFilm {w}x{h} {fps:.2}fps\" width=\"{w}\" height=\"{h}\" progressive=\"1\" sample_aspect_num=\"1\" sample_aspect_den=\"1\" display_aspect_num=\"{w}\" display_aspect_den=\"{h}\" frame_rate_num=\"{fps_num}\" frame_rate_den=\"{fps_den}\" colorspace=\"709\"/>\n"
    ));

    // Producers for each clip instance (allows per-clip speed/filters cleanly in MLT)
    let mut playlist_xml = String::new();
    let mut tractor_tracks = String::new();
    let mut producer_idx = 0usize;

    // Background black producer
    let total_clock = format_mlt_clock(project.duration_us().max(1_000_000));
    xml.push_str(&format!(
        "  <producer id=\"black\" in=\"00:00:00.000\" out=\"{total_clock}\">\n    <property name=\"mlt_service\">color</property>\n    <property name=\"resource\">0</property>\n  </producer>\n"
    ));
    playlist_xml.push_str(&format!(
        "  <playlist id=\"background\">\n    <entry producer=\"black\" in=\"00:00:00.000\" out=\"{total_clock}\"/>\n  </playlist>\n"
    ));
    tractor_tracks.push_str("    <track producer=\"background\"/>\n");

    for (ti, track) in project.tracks.iter().enumerate() {
        if track.clips.is_empty() {
            continue;
        }
        let pl_id = format!("playlist_{ti}");
        playlist_xml.push_str(&format!("  <playlist id=\"{pl_id}\">\n"));
        playlist_xml.push_str(&format!(
            "    <property name=\"shotcut:name\">{}</property>\n",
            escape_xml(&track.name)
        ));
        if track.kind == TrackKind::Video {
            playlist_xml.push_str("    <property name=\"shotcut:video\">1</property>\n");
        } else if track.kind == TrackKind::Audio {
            playlist_xml.push_str("    <property name=\"shotcut:audio\">1</property>\n");
        }

        let mut cursor_us: TimeUs = 0;
        let mut sorted = track.clips.clone();
        sorted.sort_by_key(|c| c.timeline_start_us);

        for clip in sorted.iter().flat_map(steady_pieces) {
            let clip = &clip;
            if !clip.enabled {
                continue;
            }
            let Some(asset) = project.find_asset(&clip.asset_id) else {
                continue;
            };
            if clip.timeline_start_us > cursor_us {
                let gap = clip.timeline_start_us - cursor_us;
                playlist_xml.push_str(&format!(
                    "    <blank length=\"{}\"/>\n",
                    format_mlt_clock(gap)
                ));
            }

            let prod_id = format!("producer_{producer_idx}");
            producer_idx += 1;

            // Retimed media is its own stretched source, so its clock runs at the
            // new speed and the entry lasts as long as the clip does here.
            let retimed = clip.reverse || (clip.speed - 1.0).abs() > 1e-6;
            // A reversed source counts from the end of the file.
            let at = if clip.reverse {
                asset.duration_us - clip.source_in_us
            } else {
                clip.source_in_us
            };
            let speed = clip.velocity(0);
            let from = (at.max(0) as f64 / clip.speed).round() as TimeUs;
            let src_in = format_mlt_clock(from);
            let src_out = format_mlt_clock(from + clip.duration_us);
            let (service, resource) = if retimed {
                ("timewarp", format!("{speed}:{}", asset.path))
            } else {
                ("avformat-novalidate", asset.path.clone())
            };

            xml.push_str(&format!(
                "  <chain id=\"{prod_id}\" in=\"{src_in}\" out=\"{src_out}\">\n"
            ));
            xml.push_str(&format!(
                "    <property name=\"resource\">{}</property>\n",
                escape_xml(&resource)
            ));
            xml.push_str(&format!(
                "    <property name=\"mlt_service\">{service}</property>\n"
            ));
            if (clip.color.exposure).abs() > 0.01 {
                let level = (1.0 + clip.color.exposure * 0.25).clamp(0.0, 2.0);
                xml.push_str(&format!(
                    "    <filter id=\"bright_{prod_id}\">\n      <property name=\"mlt_service\">brightness</property>\n      <property name=\"level\">{level:.3}</property>\n    </filter>\n"
                ));
            }
            if (clip.audio.gain - 1.0).abs() > 0.01 {
                let db = (20.0 * clip.audio.gain.max(1e-4).log10()).clamp(-60.0, 24.0);
                xml.push_str(&format!(
                    "    <filter id=\"vol_{prod_id}\">\n      <property name=\"mlt_service\">volume</property>\n      <property name=\"level\">{db:.2}</property>\n    </filter>\n"
                ));
            }
            xml.push_str("  </chain>\n");

            playlist_xml.push_str(&format!(
                "    <entry producer=\"{prod_id}\" in=\"{src_in}\" out=\"{src_out}\"/>\n"
            ));
            cursor_us = clip.timeline_end_us();
        }
        playlist_xml.push_str("  </playlist>\n");

        let hide = if track.kind == TrackKind::Audio {
            " hide=\"video\""
        } else if !track.visible {
            " hide=\"both\""
        } else if track.muted {
            " hide=\"audio\""
        } else {
            ""
        };
        tractor_tracks.push_str(&format!("    <track producer=\"{pl_id}\"{hide}/>\n"));
    }

    xml.push_str(&playlist_xml);
    xml.push_str(&format!(
        "  <tractor id=\"tractor0\" title=\"{}\" in=\"00:00:00.000\" out=\"{total_clock}\">\n",
        escape_xml(&project.name)
    ));
    xml.push_str("    <property name=\"shotcut\">1</property>\n");
    xml.push_str(&tractor_tracks);
    xml.push_str("  </tractor>\n");
    xml.push_str("</mlt>\n");
    xml
}

/// Shotcut has no speed curves, so a ramp becomes short pieces that each play
/// at one speed. Other clips pass through unchanged.
fn steady_pieces(clip: &Clip) -> Vec<Clip> {
    if clip.ramp().is_none() {
        return vec![clip.clone()];
    }
    const PIECE: TimeUs = 200_000;
    let mut out = Vec::new();
    let mut at = 0;
    while at < clip.duration_us {
        let mut end = at + PIECE;
        if clip.duration_us - end < PIECE / 2 {
            end = clip.duration_us;
        }
        let mut piece = clip.clone();
        piece.keyframes.remove(RAMP);
        piece.timeline_start_us += at;
        piece.duration_us = end - at;
        piece.source_in_us = clip.source_us_at(at);
        let travelled = clip.source_offset(end as f64) - clip.source_offset(at as f64);
        piece.speed = travelled.abs() / (end - at) as f64;
        out.push(piece);
        at = end;
    }
    out
}

pub fn export_mlt_file(project: &Project, output_path: impl AsRef<Path>) -> anyhow::Result<()> {
    let xml = generate_mlt_xml(project);
    if let Some(parent) = output_path.as_ref().parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }
    std::fs::write(output_path, xml)?;
    Ok(())
}

/// Render an exported `.mlt` XML file using Shotcut's bundled `melt-7` engine.
pub fn render_mlt_via_melt(
    mlt_path: impl AsRef<Path>,
    output_video: impl AsRef<Path>,
    vcodec: &str,
) -> anyhow::Result<()> {
    let Some(mut cmd) = toolchain().melt_command() else {
        anyhow::bail!("Shotcut melt-7 binary not found");
    };
    let consumer = format!("avformat:{}", output_video.as_ref().display());
    let status = cmd
        .arg(mlt_path.as_ref())
        .args([
            "-consumer",
            &consumer,
            &format!("vcodec={vcodec}"),
            "acodec=aac",
            "ab=256k",
            "movflags=+faststart",
        ])
        .stdin(Stdio::null())
        .status()?;

    if !status.success() {
        anyhow::bail!("melt-7 render failed with status {status}");
    }
    Ok(())
}
