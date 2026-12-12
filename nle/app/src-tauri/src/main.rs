#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod planner;

use base64::Engine;
use refilm_core::{
    ActivityEntry, Command, CommandOrigin, HistoryEntry, Project, ProjectStore, TimeUs, TrackKind,
    US_PER_SEC,
};
use refilm_engine::{
    available_hw_decoders, available_video_encoders, compute_scopes, enumerate_audio_devices,
    enumerate_gpu_adapters, estimate_export, export_mlt_file, export_project, generate_proxy,
    pack_raw_frame, probe_media, recommended_h264_encoder, run_asset_ingest, toolchain,
    transcribe_asset_local, Compositor, ExportEstimate, ExportOptions, ExportProgress,
    FrameDecoder, HardwareDriversReport, HwAccelMode, MediaCache, PlaybackController,
    PlaybackStats, PlaybackTick, RenderJobSnapshot, RenderQueue, VideoScopes,
};
use refilm_ipc::{default_socket_path, serve_unix, LiveSession};
use std::path::Path;
use std::sync::Arc;
use tauri::ipc::Response;
use tauri::{Emitter, Manager, State};

struct AppState {
    session: Arc<LiveSession>,
    playback: Arc<PlaybackController>,
    media_cache: Arc<MediaCache>,
    render_queue: Arc<RenderQueue>,
}

fn is_supported_media_ext(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "mp4"
            | "mov"
            | "mkv"
            | "mxf"
            | "webm"
            | "avi"
            | "mts"
            | "m4v"
            | "braw"
            | "wav"
            | "mp3"
            | "aac"
            | "flac"
            | "ogg"
            | "m4a"
            | "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "bmp"
            | "tiff"
            | "tif"
    )
}

fn collect_media_paths_recursive(inputs: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in inputs {
        let p = Path::new(raw);
        if p.is_file() {
            if is_supported_media_ext(p) {
                out.push(p.display().to_string());
            }
        } else if p.is_dir() {
            let mut stack = vec![p.to_path_buf()];
            while let Some(dir) = stack.pop() {
                if let Ok(entries) = std::fs::read_dir(&dir) {
                    for entry in entries.flatten() {
                        let ep = entry.path();
                        if ep.is_dir() {
                            stack.push(ep);
                        } else if ep.is_file() && is_supported_media_ext(&ep) {
                            out.push(ep.display().to_string());
                        }
                    }
                }
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

#[tauri::command]
fn get_project(state: State<'_, AppState>) -> Result<Project, String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    Ok(guard.project().clone())
}

#[tauri::command]
fn get_engine_info(state: State<'_, AppState>) -> serde_json::Value {
    let stats = state.playback.stats();
    let tc = toolchain();
    let gpu_info = state.session.compositor.adapter_info();
    serde_json::json!({
        "gpu": state.session.compositor.is_gpu_accelerated(),
        "gpu_adapter": stats.gpu_adapter,
        "gpu_backend": gpu_info.as_ref().map(|g| g.backend.clone()),
        "hw_decoder": state.session.compositor.decoder().hwaccel_mode().as_str(),
        "recommended_encoder": recommended_h264_encoder(),
        "audio_device_active": stats.audio_device_active,
        "audio_device_name": state.playback.audio().active_device_name(),
        "audio_sample_rate": state.playback.audio().sample_rate(),
        "audio_buffer_frames": state.playback.audio().buffer_frames(),
        "shotcut_bundle": tc.info.uses_shotcut_bundle,
        "melt_available": tc.info.melt_path.is_some(),
        "whisper_available": tc.info.whisper_cli_path.is_some(),
        "cache_disk_bytes": state.media_cache.cache_disk_bytes(),
        "ipc_socket": default_socket_path().display().to_string(),
    })
}

#[tauri::command]
async fn get_hardware_drivers(state: State<'_, AppState>) -> Result<HardwareDriversReport, String> {
    let active_gpu = state.session.compositor.adapter_name();
    let active_hw_dec = state
        .session
        .compositor
        .decoder()
        .hwaccel_mode()
        .as_str()
        .to_string();
    let active_audio = state.playback.audio().active_device_name();
    let active_sr = state.playback.audio().sample_rate();
    let active_buf = state.playback.audio().buffer_frames();

    tokio::task::spawn_blocking(move || HardwareDriversReport {
        gpus: enumerate_gpu_adapters(),
        active_gpu_name: active_gpu,
        hw_decoders: available_hw_decoders(),
        active_hw_decoder: active_hw_dec,
        encoders: available_video_encoders(),
        recommended_encoder: recommended_h264_encoder(),
        audio_devices: enumerate_audio_devices(),
        active_audio_device: active_audio,
        active_audio_sample_rate: active_sr,
        active_audio_buffer_frames: active_buf,
        toolchain: toolchain().info.clone(),
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn set_gpu_driver(
    state: State<'_, AppState>,
    adapter_name: Option<String>,
    hw_decoder: Option<String>,
) -> Result<serde_json::Value, String> {
    if let Some(mode_str) = hw_decoder {
        state
            .session
            .compositor
            .decoder()
            .set_hwaccel(HwAccelMode::from_str_lossy(&mode_str));
    }
    let comp = Arc::clone(&state.session.compositor);
    let info =
        tokio::task::spawn_blocking(move || comp.switch_gpu_adapter(adapter_name.as_deref()))
            .await
            .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "gpu": info.is_some(),
        "adapter": info,
        "hw_decoder": state.session.compositor.decoder().hwaccel_mode().as_str(),
    }))
}

#[tauri::command]
async fn set_audio_driver(
    state: State<'_, AppState>,
    device_name: Option<String>,
    sample_rate: Option<u32>,
    buffer_frames: Option<u32>,
) -> Result<serde_json::Value, String> {
    let pb = Arc::clone(&state.playback);
    let buf = buffer_frames.unwrap_or(0);
    let (dev, sr, actual_buf, available) = tokio::task::spawn_blocking(move || {
        pb.switch_audio_device(device_name.as_deref(), sample_rate, buf)
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "device_name": dev,
        "sample_rate": sr,
        "buffer_frames": actual_buf,
        "available": available,
    }))
}

#[tauri::command]
fn get_activity(state: State<'_, AppState>) -> Result<Vec<ActivityEntry>, String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    Ok(guard.activity().to_vec())
}

#[tauri::command]
fn get_history(state: State<'_, AppState>) -> Result<Vec<HistoryEntry>, String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    Ok(guard.history())
}

#[tauri::command]
fn jump_to_history(state: State<'_, AppState>, index: usize) -> Result<Project, String> {
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard
        .jump_to_history(index, CommandOrigin::Gui)
        .map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
fn dispatch_command(state: State<'_, AppState>, command: Command) -> Result<Project, String> {
    let view_only = matches!(
        command,
        Command::SetSelection { .. } | Command::SetPlayhead { .. }
    );
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard
        .dispatch(command, CommandOrigin::Gui)
        .map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if view_only {
        return Ok(snap);
    }
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
async fn import_media_file(state: State<'_, AppState>, path: String) -> Result<Project, String> {
    let asset = tokio::task::spawn_blocking(move || probe_media(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard
        .dispatch(Command::ImportMedia { asset }, CommandOrigin::Gui)
        .map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
async fn import_media_paths(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
    auto_proxies: Option<bool>,
    auto_transcribe: Option<bool>,
    auto_scenes: Option<bool>,
) -> Result<Project, String> {
    let project_id = state
        .session
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .project()
        .id
        .clone();
    let resolved_paths = tokio::task::spawn_blocking(move || collect_media_paths_recursive(&paths))
        .await
        .map_err(|e| e.to_string())?;
    if resolved_paths.is_empty() {
        return Err("No supported media files found in selection".into());
    }

    let assets = tokio::task::spawn_blocking(move || {
        let mut probed = Vec::new();
        for p in resolved_paths {
            if let Ok(a) = probe_media(&p) {
                probed.push(a);
            }
        }
        probed
    })
    .await
    .map_err(|e| e.to_string())?;

    if assets.is_empty() {
        return Err("Failed to probe selected media files".into());
    }

    let imported_assets = assets.clone();
    let snap = {
        let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
        if guard.project().id != project_id {
            return Err("Project changed during import".into());
        }
        let commands = assets
            .into_iter()
            .map(|asset| Command::ImportMedia { asset })
            .collect::<Vec<_>>();
        guard
            .dispatch(
                Command::Batch {
                    label: format!("Import {} files", commands.len()),
                    commands,
                },
                CommandOrigin::Gui,
            )
            .map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }

    // Spawn non-blocking background ingest for waveforms, filmstrips, proxies, scenes & Whisper
    let do_proxy = auto_proxies.unwrap_or(true);
    let do_transcribe = auto_transcribe.unwrap_or(false);
    let do_scenes = auto_scenes.unwrap_or(false);
    let session = Arc::clone(&state.session);
    let cache = Arc::clone(&state.media_cache);

    tauri::async_runtime::spawn(async move {
        for asset in imported_assets {
            let app_ev = app.clone();
            let cache_c = Arc::clone(&cache);
            let asset_c = asset.clone();
            let res = tokio::task::spawn_blocking(move || {
                run_asset_ingest(
                    &asset_c,
                    cache_c,
                    do_proxy,
                    do_scenes,
                    do_transcribe,
                    |ev| {
                        let _ = app_ev.emit("ingest-progress", ev);
                    },
                )
            })
            .await;

            if let Ok(ing) = res {
                let mut changed = false;
                if let Ok(mut guard) = session.store.lock() {
                    if guard.project().id != project_id
                        || guard
                            .project()
                            .find_asset(&asset.id)
                            .is_none_or(|a| a.path != asset.path)
                    {
                        continue;
                    }
                    if let Some(proxy_path) = ing.proxy_path {
                        if guard
                            .dispatch(
                                Command::SetAssetProxy {
                                    asset_id: ing.asset_id.clone(),
                                    proxy_path: Some(proxy_path),
                                },
                                CommandOrigin::Gui,
                            )
                            .is_ok()
                        {
                            changed = true;
                        }
                    }
                    if !ing.transcript.is_empty() {
                        let mut all_segs = guard.project().transcripts.clone();
                        all_segs.extend(ing.transcript);
                        if guard
                            .dispatch(
                                Command::SetTranscript { segments: all_segs },
                                CommandOrigin::Gui,
                            )
                            .is_ok()
                        {
                            changed = true;
                        }
                    }
                    if changed {
                        let updated = guard.project().clone();
                        drop(guard);
                        if let Some(cb) = &session.on_change {
                            cb(&updated);
                        }
                    }
                }
            }
        }
    });

    Ok(snap)
}

#[tauri::command]
async fn transcribe_asset(
    state: State<'_, AppState>,
    asset_id: String,
    model_path: Option<String>,
) -> Result<Project, String> {
    let asset = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard
            .project()
            .find_asset(&asset_id)
            .cloned()
            .ok_or_else(|| format!("asset not found: {asset_id}"))?
    };

    let original_path = asset.path.clone();
    let segments =
        tokio::task::spawn_blocking(move || transcribe_asset_local(&asset, model_path.as_deref()))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;

    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    if guard
        .project()
        .find_asset(&asset_id)
        .is_none_or(|a| a.path != original_path)
    {
        return Err("The original media changed during transcription.".into());
    }
    let mut all = guard.project().transcripts.clone();
    all.retain(|s| s.asset_id.as_deref() != Some(&asset_id));
    all.extend(segments);
    guard
        .dispatch(Command::SetTranscript { segments: all }, CommandOrigin::Gui)
        .map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
async fn generate_asset_proxy(
    state: State<'_, AppState>,
    asset_id: String,
) -> Result<Project, String> {
    let asset = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard
            .project()
            .find_asset(&asset_id)
            .cloned()
            .ok_or_else(|| format!("asset not found: {asset_id}"))?
    };

    let proxy_dir = refilm_engine::Toolchain::proxy_dir();
    let original_path = asset.path.clone();
    let proxy_path = tokio::task::spawn_blocking(move || generate_proxy(&asset, proxy_dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    if guard
        .project()
        .find_asset(&asset_id)
        .is_none_or(|a| a.path != original_path)
    {
        return Err("The source changed while generating a proxy.".into());
    }
    guard
        .dispatch(
            Command::SetAssetProxy {
                asset_id,
                proxy_path: Some(proxy_path),
            },
            CommandOrigin::Gui,
        )
        .map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
fn undo_edit(state: State<'_, AppState>) -> Result<Project, String> {
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard.undo(CommandOrigin::Gui).map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
fn redo_edit(state: State<'_, AppState>) -> Result<Project, String> {
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard.redo(CommandOrigin::Gui).map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
fn save_project_file(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard.save_to_file(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_project_file(state: State<'_, AppState>, path: String) -> Result<Project, String> {
    let loaded = ProjectStore::load_from_file(&path).map_err(|e| e.to_string())?;
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    *guard = loaded;
    let mut snap = guard.project().clone();
    // Flag any missing media files as offline so the Relink workflow catches them cleanly
    for asset in &mut snap.assets {
        if !Path::new(&asset.path).exists() {
            asset.offline = true;
        }
    }
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

#[tauri::command]
fn get_latest_viewport_raw(state: State<'_, AppState>) -> Response {
    Response::new(state.playback.latest_frame_bytes())
}

#[tauri::command]
async fn render_ab_compare_raw(
    state: State<'_, AppState>,
    compare_project: Project,
    time_us: TimeUs,
    split_ratio: f32,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    let base_project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let comp = Arc::clone(&state.session.compositor);
    let bytes = tokio::task::spawn_blocking(move || {
        let frame = comp
            .render_ab_compare_frame(
                &base_project,
                &compare_project,
                time_us,
                split_ratio,
                width,
                height,
            )
            .map_err(|e| e.to_string())?;
        Ok::<Vec<u8>, String>(pack_raw_frame(0, time_us, &frame))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn render_source_frame_raw(
    state: State<'_, AppState>,
    asset_id: String,
    source_us: TimeUs,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    let (asset, use_proxies) = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        let proj = guard.project();
        let asset = proj
            .find_asset(&asset_id)
            .cloned()
            .ok_or_else(|| format!("asset not found: {asset_id}"))?;
        (asset, proj.use_proxies)
    };
    let comp = Arc::clone(&state.session.compositor);
    let bytes = tokio::task::spawn_blocking(move || {
        let frame = comp
            .render_source_frame(&asset, source_us, width, height, use_proxies)
            .map_err(|e| e.to_string())?;
        Ok::<Vec<u8>, String>(pack_raw_frame(0, source_us, &frame))
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(Response::new(bytes))
}

#[tauri::command]
fn render_viewport_frame(
    state: State<'_, AppState>,
    time_us: TimeUs,
    width: u32,
    height: u32,
) -> Result<String, String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let frame = state
        .session
        .compositor
        .render_frame(&project, time_us, width, height)
        .map_err(|e| e.to_string())?;
    let png = Compositor::encode_png(&frame).map_err(|e| e.to_string())?;
    Ok(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png)
    ))
}

#[tauri::command]
fn playback_play(state: State<'_, AppState>) {
    state.playback.play();
}

#[tauri::command]
fn playback_pause(
    state: State<'_, AppState>,
    preview_only: Option<bool>,
) -> Result<TimeUs, String> {
    state.playback.pause();
    let t = state.playback.stats().tick.time_us;
    if preview_only == Some(true) {
        return Ok(t);
    }
    if let Ok(mut guard) = state.session.store.lock() {
        let _ = guard.dispatch(Command::SetPlayhead { time_us: t }, CommandOrigin::Gui);
    }
    Ok(t)
}

#[tauri::command]
fn playback_toggle(state: State<'_, AppState>) -> bool {
    let now_playing = state.playback.toggle_play();
    if !now_playing {
        let t = state.playback.stats().tick.time_us;
        if let Ok(mut guard) = state.session.store.lock() {
            let _ = guard.dispatch(Command::SetPlayhead { time_us: t }, CommandOrigin::Gui);
        }
    }
    now_playing
}

#[tauri::command]
fn playback_shuttle(state: State<'_, AppState>, rate: f64) {
    state.playback.set_shuttle(rate);
}

#[tauri::command]
fn playback_seek(state: State<'_, AppState>, time_us: TimeUs, preview_only: Option<bool>) {
    state.playback.seek(time_us);
    if preview_only == Some(true) {
        return;
    }
    if let Ok(mut guard) = state.session.store.lock() {
        let _ = guard.dispatch(Command::SetPlayhead { time_us }, CommandOrigin::Gui);
    }
}

#[tauri::command]
fn playback_step_frames(state: State<'_, AppState>, delta: i64) -> TimeUs {
    let next = state.playback.step_frames(delta);
    if let Ok(mut guard) = state.session.store.lock() {
        let _ = guard.dispatch(Command::SetPlayhead { time_us: next }, CommandOrigin::Gui);
    }
    next
}

#[tauri::command]
fn playback_set_quality(state: State<'_, AppState>, divisor: u32) {
    state.playback.set_quality_divisor(divisor);
}

#[tauri::command]
fn playback_set_loop(state: State<'_, AppState>, enabled: bool) {
    state.playback.set_loop(enabled);
}

#[tauri::command]
fn playback_set_master_gain(state: State<'_, AppState>, gain: f32) {
    state.playback.set_master_gain(gain);
}

#[tauri::command]
fn get_playback_stats(state: State<'_, AppState>) -> PlaybackStats {
    state.playback.stats()
}

#[tauri::command]
fn get_video_scopes(state: State<'_, AppState>) -> VideoScopes {
    let frame = state.playback.latest_frame_clone();
    compute_scopes(&frame)
}

#[tauri::command]
async fn get_waveform_peaks(
    state: State<'_, AppState>,
    asset_id: String,
    buckets: usize,
) -> Result<Vec<f32>, String> {
    let path = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        let asset = guard
            .project()
            .find_asset(&asset_id)
            .ok_or_else(|| format!("asset not found: {asset_id}"))?;
        if !asset.has_audio {
            return Ok(Vec::new());
        }
        asset.path.clone()
    };
    let cache = Arc::clone(&state.media_cache);
    tokio::task::spawn_blocking(move || cache.get_waveform_peaks(&path, buckets))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_asset_thumbnails(
    state: State<'_, AppState>,
    asset_id: String,
    count: usize,
) -> Result<Vec<String>, String> {
    let (path, duration_us) = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        let asset = guard
            .project()
            .find_asset(&asset_id)
            .ok_or_else(|| format!("asset not found: {asset_id}"))?;
        (asset.path.clone(), asset.duration_us)
    };
    let cache = Arc::clone(&state.media_cache);
    tokio::task::spawn_blocking(move || cache.get_thumbnail_strip(&path, duration_us, count))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_render_bar_cached_ranges(
    state: State<'_, AppState>,
) -> Result<Vec<(TimeUs, TimeUs)>, String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let decoder = state.session.compositor.decoder();
    let mut ranges: Vec<(TimeUs, TimeUs)> = Vec::new();
    for track in &project.tracks {
        if track.kind != TrackKind::Video || !track.visible {
            continue;
        }
        for clip in &track.clips {
            if !clip.enabled {
                continue;
            }
            let Some(asset) = project.find_asset(&clip.asset_id) else {
                continue;
            };
            let fps = asset.fps.max(1.0);
            let frame_us = (US_PER_SEC as f64 / fps).round() as TimeUs;
            let cached_indices =
                decoder.cached_frame_indices(asset.path_for_playback(project.use_proxies));
            if cached_indices.is_empty() {
                continue;
            }
            let mut run_start: Option<TimeUs> = None;
            let mut run_end: TimeUs = 0;
            for idx in cached_indices {
                let src_us = ((idx as f64 / fps) * US_PER_SEC as f64).round() as TimeUs;
                if src_us < clip.source_in_us {
                    continue;
                }
                let local_tl =
                    (((src_us - clip.source_in_us) as f64) / clip.speed).round() as TimeUs;
                if local_tl > clip.duration_us {
                    continue;
                }
                let tl_t = clip.timeline_start_us + local_tl;
                let tl_e = (tl_t + frame_us).min(clip.timeline_end_us());
                match run_start {
                    Some(_) if tl_t <= run_end + frame_us * 2 => {
                        run_end = run_end.max(tl_e);
                    }
                    Some(rs) => {
                        ranges.push((rs, run_end));
                        run_start = Some(tl_t);
                        run_end = tl_e;
                    }
                    None => {
                        run_start = Some(tl_t);
                        run_end = tl_e;
                    }
                }
            }
            if let Some(rs) = run_start {
                ranges.push((rs, run_end));
            }
        }
    }
    Ok(ranges)
}

#[tauri::command]
fn estimate_export_job(
    state: State<'_, AppState>,
    options: Option<ExportOptions>,
) -> Result<ExportEstimate, String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let opts = options.unwrap_or_default();
    Ok(estimate_export(&project, &opts))
}

#[tauri::command]
fn enqueue_export_job(
    state: State<'_, AppState>,
    label: String,
    preset: String,
    output_path: String,
    options: Option<ExportOptions>,
) -> Result<RenderJobSnapshot, String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let opts = options.unwrap_or_default();
    Ok(state
        .render_queue
        .enqueue(project, label, preset, output_path, opts))
}

#[tauri::command]
fn cancel_export_job(state: State<'_, AppState>, job_id: String) -> bool {
    state.render_queue.cancel(&job_id)
}

#[tauri::command]
fn list_export_jobs(state: State<'_, AppState>) -> Vec<RenderJobSnapshot> {
    state.render_queue.list_jobs()
}

#[tauri::command]
fn export_shotcut_mlt(state: State<'_, AppState>, output_path: String) -> Result<(), String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    export_mlt_file(&project, &output_path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn export_timeline(
    state: State<'_, AppState>,
    output_path: String,
    options: Option<ExportOptions>,
) -> Result<(), String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let opts = options.unwrap_or_default();
    tokio::task::spawn_blocking(move || export_project(&project, &output_path, &opts))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

fn main() {
    tracing_subscriber::fmt::init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let tick_handle = app.handle().clone();
            let export_handle = app.handle().clone();

            // Warm toolchain detection early
            let _ = toolchain();

            let decoder = Arc::new(FrameDecoder::with_budget_mb(512, 768));
            let compositor = Arc::new(Compositor::new(decoder));
            let initial_proj = Project::new("Untitled Edit");
            let store = ProjectStore::new(initial_proj.clone());

            let on_tick = Arc::new(move |tick: &PlaybackTick| {
                let _ = tick_handle.emit("playback-tick", tick);
            });
            let playback = Arc::new(PlaybackController::new(
                initial_proj,
                Arc::clone(&compositor),
                Some(on_tick),
            ));

            let playback_for_change = Arc::clone(&playback);
            let on_change = Arc::new(move |proj: &Project| {
                playback_for_change.sync_project(proj);
                let _ = handle.emit("project-updated", proj);
            });

            let on_export_progress = Arc::new(move |prog: &ExportProgress| {
                let _ = export_handle.emit("export-progress", prog);
            });
            let render_queue = Arc::new(RenderQueue::new(Some(on_export_progress)));

            let review_handle = app.handle().clone();
            let session = Arc::new(
                LiveSession::new(store, compositor, Some(on_change)).with_review_callback(
                    move || {
                        let _ = review_handle.emit("assistant-updated", ());
                    },
                ),
            );
            let ipc_session = Arc::clone(&session);
            let sock = default_socket_path();

            tauri::async_runtime::spawn(async move {
                if let Err(e) = serve_unix(ipc_session, sock).await {
                    tracing::error!("IPC server failed: {e}");
                }
            });

            app.manage(AppState {
                session,
                playback,
                media_cache: Arc::new(MediaCache::new()),
                render_queue,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_project,
            bridge::replace_project,
            bridge::read_project_file,
            bridge::get_assistant,
            bridge::set_automatic,
            bridge::submit_edit,
            bridge::save_captions,
            bridge::resolve_edit,
            bridge::audition_edit,
            bridge::monitor_source,
            bridge::render_adjustment,
            planner::plan_edit,
            planner::generate_video,
            get_engine_info,
            get_hardware_drivers,
            set_gpu_driver,
            set_audio_driver,
            get_activity,
            get_history,
            jump_to_history,
            dispatch_command,
            import_media_file,
            import_media_paths,
            transcribe_asset,
            generate_asset_proxy,
            undo_edit,
            redo_edit,
            save_project_file,
            load_project_file,
            get_latest_viewport_raw,
            render_ab_compare_raw,
            render_source_frame_raw,
            render_viewport_frame,
            playback_play,
            playback_pause,
            playback_toggle,
            playback_shuttle,
            playback_seek,
            playback_step_frames,
            playback_set_quality,
            playback_set_loop,
            playback_set_master_gain,
            get_playback_stats,
            get_video_scopes,
            get_waveform_peaks,
            get_asset_thumbnails,
            get_render_bar_cached_ranges,
            estimate_export_job,
            enqueue_export_job,
            cancel_export_job,
            list_export_jobs,
            export_shotcut_mlt,
            export_timeline,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ReFilm Studio");
}
