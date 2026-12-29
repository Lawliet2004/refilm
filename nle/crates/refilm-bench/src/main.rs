use refilm_core::{ColorGrade, Command, CommandOrigin, Project, ProjectStore, US_PER_SEC};
use refilm_engine::{probe_media, Compositor, FrameDecoder};
use std::path::Path;
use std::process::Command as SysCommand;
use std::sync::Arc;
use std::time::Instant;

fn ensure_test_clip(
    path: &str,
    width: u32,
    height: u32,
    fps: u32,
    secs: u32,
) -> anyhow::Result<()> {
    if Path::new(path).exists() {
        return Ok(());
    }
    let status = SysCommand::new("ffmpeg")
        .args([
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("testsrc2=size={width}x{height}:rate={fps}:duration={secs}"),
            "-f",
            "lavfi",
            "-i",
            &format!("sine=frequency=440:duration={secs}"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            path,
        ])
        .status()?;
    if !status.success() {
        anyhow::bail!("failed to generate benchmark media {path}");
    }
    Ok(())
}

fn build_3_layer_project(
    clip_path: &str,
    width: u32,
    height: u32,
    fps: f64,
) -> anyhow::Result<Project> {
    let mut store = ProjectStore::new(Project::new("Bench"));
    let asset = probe_media(clip_path)?;
    let asset_id = asset.id.clone();

    let mut settings = store.project().settings.clone();
    settings.width = width;
    settings.height = height;
    settings.fps = fps;
    store.dispatch(
        Command::UpdateProjectSettings {
            name: None,
            settings: Some(settings),
        },
        CommandOrigin::Cli,
    )?;
    store.dispatch(Command::ImportMedia { asset }, CommandOrigin::Cli)?;

    // Ensure 3 video tracks
    store.dispatch(
        Command::AddTrack {
            name: "V3".into(),
            kind: refilm_core::TrackKind::Video,
        },
        CommandOrigin::Cli,
    )?;

    let video_tracks: Vec<String> = store
        .project()
        .tracks
        .iter()
        .filter(|t| t.kind == refilm_core::TrackKind::Video)
        .take(3)
        .map(|t| t.id.clone())
        .collect();

    for (idx, tid) in video_tracks.iter().enumerate() {
        let res = store.dispatch(
            Command::AddClip {
                track_id: tid.clone(),
                asset_id: asset_id.clone(),
                name: None,
                timeline_start_us: 0,
                source_in_us: Some(0),
                duration_us: None,
                text: None,
                text_style: None,
                audio: None,
            },
            CommandOrigin::Cli,
        )?;
        let clip_id = res.created_ids[0].clone();
        let mut color = ColorGrade::default();
        color.exposure = 0.15;
        color.contrast = 1.15;
        color.saturation = 1.2;
        color.temperature = 0.1;
        color.vignette = 0.25;
        store.dispatch(
            Command::UpdateColor {
                clip_id: clip_id.clone(),
                color,
            },
            CommandOrigin::Cli,
        )?;

        if idx > 0 {
            let mut tr = refilm_core::Transform::default();
            tr.scale_x = 0.4;
            tr.scale_y = 0.4;
            tr.x = if idx == 1 { -0.25 } else { 0.25 };
            tr.opacity = 0.85;
            store.dispatch(
                Command::UpdateTransform {
                    clip_id,
                    transform: tr,
                },
                CommandOrigin::Cli,
            )?;
        }
    }

    Ok(store.project().clone())
}

fn bench_profile(
    label: &str,
    path: &str,
    width: u32,
    height: u32,
    fps: f64,
    frames: usize,
) -> anyhow::Result<()> {
    println!("\n=== {label} ({width}x{height} @ {fps:.0}fps) ===");

    // 1. Legacy subprocess baseline (5 frames to keep benchmark fast)
    let legacy_n = 5usize;
    let t0 = Instant::now();
    for i in 0..legacy_n {
        let t_us = ((i as f64 / fps) * US_PER_SEC as f64).round() as i64;
        let _ = FrameDecoder::decode_frame_legacy_subprocess(path, t_us, width, height)?;
    }
    let legacy_ms = t0.elapsed().as_secs_f64() * 1000.0 / legacy_n as f64;
    let legacy_fps = 1000.0 / legacy_ms;
    println!(
        "  [OLD] Per-frame ffmpeg RGBA subprocess : {:7.2} ms/frame ({:6.1} fps)",
        legacy_ms, legacy_fps
    );

    // 2. New persistent NV12 streaming decode + read-ahead (1 layer)
    let decoder = Arc::new(FrameDecoder::with_budget_mb(512, 1024));
    let compositor = Compositor::new(Arc::clone(&decoder));
    let proj_3 = build_3_layer_project(path, width, height, fps)?;

    // Measure single-layer NV12 sequential decode
    let t_dec = Instant::now();
    for i in 0..frames {
        let t_us = ((i as f64 / fps) * US_PER_SEC as f64).round() as i64;
        let _ =
            decoder.decode_native_frame(path, t_us, width, height, fps, width, height, false)?;
    }
    let dec_total = t_dec.elapsed().as_secs_f64();
    let dec_ms = (dec_total * 1000.0) / frames as f64;
    println!(
        "  [NEW] Persistent NV12 decode ({frames}f)   : {:7.2} ms/frame ({:6.1} fps) [{:.1}x faster]",
        dec_ms,
        frames as f64 / dec_total,
        legacy_ms / dec_ms
    );

    // 3. Cache-hit latency (scrubbing back over decoded frames)
    let t_hit = Instant::now();
    for i in 0..frames {
        let t_us = ((i as f64 / fps) * US_PER_SEC as f64).round() as i64;
        let _ =
            decoder.decode_native_frame(path, t_us, width, height, fps, width, height, false)?;
    }
    let hit_us = t_hit.elapsed().as_micros() as f64 / frames as f64;
    println!(
        "  [NEW] LRU cache-hit scrub              : {:7.2} us/frame",
        hit_us
    );

    // 4. Full GPU NV12 + Lumetri 3-layer composite (uncached cold stream + GPU composite)
    decoder.clear();
    let t_comp = Instant::now();
    for i in 0..frames {
        let t_us = ((i as f64 / fps) * US_PER_SEC as f64).round() as i64;
        let _ = compositor.render_frame(&proj_3, t_us, width, height)?;
    }
    let comp_total = t_comp.elapsed().as_secs_f64();
    let comp_ms = (comp_total * 1000.0) / frames as f64;
    println!(
        "  [NEW] 3-layer NV12+Lumetri GPU (Full)  : {:7.2} ms/frame ({:6.1} fps)",
        comp_ms,
        frames as f64 / comp_total
    );

    // 5. Premiere default 1/2 playback resolution (3 layers)
    decoder.clear();
    let half_w = (width / 2) & !1;
    let half_h = (height / 2) & !1;
    let t_half = Instant::now();
    for i in 0..frames {
        let t_us = ((i as f64 / fps) * US_PER_SEC as f64).round() as i64;
        let _ = compositor.render_frame(&proj_3, t_us, half_w, half_h)?;
    }
    let half_total = t_half.elapsed().as_secs_f64();
    let half_ms = (half_total * 1000.0) / frames as f64;
    println!(
        "  [NEW] 3-layer NV12+Lumetri GPU (1/2)   : {:7.2} ms/frame ({:6.1} fps)",
        half_ms,
        frames as f64 / half_total
    );

    // 6. Random seek latency (5 distant jumps across timeline)
    decoder.clear();
    let jump_times = [100_000i64, 1_400_000, 350_000, 1_800_000, 750_000];
    let t_seek = Instant::now();
    for &jt in &jump_times {
        let _ = compositor.render_frame(&proj_3, jt, half_w, half_h)?;
    }
    let seek_ms = t_seek.elapsed().as_secs_f64() * 1000.0 / jump_times.len() as f64;
    println!(
        "  [NEW] Cold random seek (1/2 res)       : {:7.2} ms/seek",
        seek_ms
    );

    let m = decoder.metrics();
    println!(
        "  Metrics: cache_hits={}, seq_hits={}, seeks={}, cache={:.1} MB / {:.0} MB, GPU={:?}",
        m.cache_hits,
        m.sequential_hits,
        m.seeks,
        m.cache_bytes as f64 / (1024.0 * 1024.0),
        m.cache_budget_bytes as f64 / (1024.0 * 1024.0),
        compositor.adapter_name()
    );

    Ok(())
}

fn main() -> anyhow::Result<()> {
    let p1080 = "/tmp/refilm_bench_1080p.mp4";
    let p4k = "/tmp/refilm_bench_4k.mp4";
    ensure_test_clip(p1080, 1920, 1080, 60, 2)?;
    ensure_test_clip(p4k, 3840, 2160, 60, 2)?;

    println!("ReFilm NLE Engine Benchmark (OLD per-frame subprocess vs NEW NV12 GPU pipeline)");
    bench_profile("1080p60 H.264", p1080, 1920, 1080, 60.0, 90)?;
    bench_profile("4K60 H.264", p4k, 3840, 2160, 60.0, 60)?;
    Ok(())
}
