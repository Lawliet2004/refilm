#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod host;
mod planner;

use refilm_core::{Command, CommandOrigin, HistoryEntry, Plugin, Project, ProjectStore, TimeUs};
use refilm_engine::{
    available_hw_decoders, available_video_encoders, enumerate_audio_devices,
    enumerate_gpu_adapters, export_mlt_file, generate_proxy, probe_media, recommended_h264_encoder,
    run_asset_ingest, toolchain, transcribe_asset_local, Compositor, ExportOptions, ExportProgress,
    FrameDecoder, HardwareDriversReport, HwAccelMode, MediaCache, PlaybackController, PlaybackTick,
    RenderJobSnapshot, RenderQueue,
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
    state.playback.sync_project(&snap);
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
    if !view_only {
        state.playback.sync_project(&snap);
    }
    Ok(snap)
}

/// Selection changes on every click. Skip the full project round trip.
#[tauri::command]
fn select_clips(state: State<'_, AppState>, clip_ids: Vec<String>) -> Result<(), String> {
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard
        .dispatch(Command::SetSelection { clip_ids }, CommandOrigin::Gui)
        .map(|_| ())
        .map_err(|e| e.to_string())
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
fn save_project_file(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard.save_to_file(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_latest_viewport_raw(state: State<'_, AppState>) -> Response {
    Response::new(state.playback.latest_frame_bytes())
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
fn export_shotcut_mlt(state: State<'_, AppState>, output_path: String) -> Result<(), String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    export_mlt_file(&project, &output_path).map_err(|e| e.to_string())
}

/// Small grey pictures of a stretch of video, one byte per pixel, for tracking.
#[tauri::command]
async fn sample_luma(
    state: State<'_, AppState>,
    asset_id: String,
    start_us: TimeUs,
    duration_us: TimeUs,
    fps: f64,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    if !(1.0..=60.0).contains(&fps)
        || !(16..=640).contains(&width)
        || !(16..=640).contains(&height)
        || !(0..=30_000_000).contains(&duration_us)
    {
        return Err("Invalid tracking range".into());
    }
    let path = asset_path(&state, &asset_id)?;
    let filter = format!("fps={fps},scale={width}:{height}:flags=area,format=gray");
    let args = [
        "-ss".into(),
        format!("{:.6}", start_us.max(0) as f64 / 1e6),
        "-i".into(),
        path,
        "-t".into(),
        format!("{:.6}", duration_us as f64 / 1e6),
        "-an".into(),
        "-vf".into(),
        filter,
        "-f".into(),
        "rawvideo".into(),
        "pipe:1".into(),
    ];
    ffmpeg_bytes(args.into()).await
}

/// Loudness over time as 32-bit floats, 200 a second, for lining up cameras.
#[tauri::command]
async fn sound_envelope(state: State<'_, AppState>, asset_id: String) -> Result<Response, String> {
    let path = asset_path(&state, &asset_id)?;
    // Rectify, then average each 5 ms by resampling.
    let filter = "aformat=channel_layouts=mono,aresample=8000,aeval=abs(val(0)):c=same,lowpass=f=80,aresample=200:osf=flt";
    let args = ["-i", &path, "-vn", "-af", filter, "-f", "f32le", "pipe:1"];
    ffmpeg_bytes(args.map(str::to_owned).into()).await
}

fn asset_path(state: &State<'_, AppState>, asset_id: &str) -> Result<String, String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    let asset = guard.project().find_asset(asset_id);
    Ok(asset
        .ok_or_else(|| format!("asset not found: {asset_id}"))?
        .path
        .clone())
}

async fn ffmpeg_bytes(args: Vec<String>) -> Result<Response, String> {
    tokio::task::spawn_blocking(move || {
        let out = toolchain()
            .ffmpeg_command()
            .args(["-v", "error", "-nostdin"])
            .args(args)
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(Response::new(out.stdout))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One camera's picture, for the multicam view.
#[tauri::command]
async fn angle_frame(
    state: State<'_, AppState>,
    asset_id: String,
    time_us: TimeUs,
    width: u32,
    height: u32,
) -> Result<Response, String> {
    let (asset, proxies) = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        let project = guard.project();
        let asset = project.find_asset(&asset_id).cloned();
        (
            asset.ok_or_else(|| format!("asset not found: {asset_id}"))?,
            project.use_proxies,
        )
    };
    let comp = state.session.compositor.clone();
    let (w, h) = (width.clamp(32, 640), height.clamp(32, 640));
    tokio::task::spawn_blocking(move || {
        let frame = comp
            .render_source_frame(&asset, time_us, w, h, proxies)
            .and_then(|f| Compositor::encode_png(&f))
            .map_err(|e| e.to_string())?;
        Ok(Response::new(frame))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Compile a plugin and report what is wrong with it.
#[tauri::command]
async fn check_plugin(state: State<'_, AppState>, plugin: Plugin) -> Result<(), String> {
    let comp = state.session.compositor.clone();
    tokio::task::spawn_blocking(move || comp.check_plugin(&plugin))
        .await
        .map_err(|e| e.to_string())?
}

/// Save the picture at one moment as a full-size PNG.
#[tauri::command]
async fn export_frame(
    state: State<'_, AppState>,
    path: String,
    time_us: TimeUs,
) -> Result<(), String> {
    let project = {
        let guard = state.session.store.lock().map_err(|e| e.to_string())?;
        guard.project().clone()
    };
    let comp = state.session.compositor.clone();
    tokio::task::spawn_blocking(move || {
        let (w, h) = (project.settings.width, project.settings.height);
        let frame = comp
            .render_final_frame(&project, time_us, w, h)
            .map_err(|e| e.to_string())?;
        let png = Compositor::encode_png(&frame).map_err(|e| e.to_string())?;
        std::fs::write(&path, png).map_err(|e| format!("{path}: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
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
            let call_handle = app.handle().clone();
            let session = Arc::new(
                LiveSession::new(store, compositor, Some(on_change))
                    .with_review_callback(move || {
                        let _ = review_handle.emit("assistant-updated", ());
                    })
                    .with_call_callback(move |call| {
                        let _ = call_handle.emit("agent-call", call);
                    }),
            );
            session.set_host(Arc::new(host::DesktopHost {
                app: app.handle().clone(),
                playback: Arc::clone(&playback),
                render_queue: Arc::clone(&render_queue),
            }));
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
            bridge::get_agent_tools,
            select_clips,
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
            get_history,
            jump_to_history,
            dispatch_command,
            import_media_paths,
            transcribe_asset,
            generate_asset_proxy,
            save_project_file,
            get_latest_viewport_raw,
            playback_pause,
            playback_shuttle,
            playback_seek,
            playback_set_quality,
            playback_set_loop,
            playback_set_master_gain,
            get_waveform_peaks,
            get_asset_thumbnails,
            enqueue_export_job,
            cancel_export_job,
            export_shotcut_mlt,
            export_frame,
            sample_luma,
            sound_envelope,
            angle_frame,
            check_plugin,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ReFilm Studio");
}
