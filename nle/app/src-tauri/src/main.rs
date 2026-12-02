#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine;
use refilm_core::{
    ActivityEntry, Command, CommandOrigin, HistoryEntry, Project, ProjectStore, TimeUs, TrackKind,
    US_PER_SEC,
};
use refilm_engine::{
    compute_scopes, export_project, generate_proxy, pack_raw_frame, probe_media, Compositor,
    ExportOptions, FrameDecoder, MediaCache, PlaybackController, PlaybackStats, PlaybackTick,
    VideoScopes,
};
use refilm_ipc::{default_socket_path, serve_unix, LiveSession};
use std::sync::Arc;
use tauri::ipc::Response;
use tauri::{Emitter, Manager, State};

struct AppState {
    session: Arc<LiveSession>,
    playback: Arc<PlaybackController>,
    media_cache: Arc<MediaCache>,
}

#[tauri::command]
fn get_project(state: State<'_, AppState>) -> Result<Project, String> {
    let guard = state.session.store.lock().map_err(|e| e.to_string())?;
    Ok(guard.project().clone())
}

#[tauri::command]
fn get_engine_info(state: State<'_, AppState>) -> serde_json::Value {
    let stats = state.playback.stats();
    serde_json::json!({
        "gpu": state.session.compositor.is_gpu_accelerated(),
        "gpu_adapter": stats.gpu_adapter,
        "audio_device_active": stats.audio_device_active,
        "ipc_socket": default_socket_path().display().to_string(),
    })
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
    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
    guard
        .dispatch(command, CommandOrigin::Gui)
        .map_err(|e| e.to_string())?;
    let snap = guard.project().clone();
    drop(guard);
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

    let proxy_dir = std::env::temp_dir().join("refilm-proxies");
    let proxy_path = tokio::task::spawn_blocking(move || generate_proxy(&asset, proxy_dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;

    let mut guard = state.session.store.lock().map_err(|e| e.to_string())?;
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
    let snap = guard.project().clone();
    drop(guard);
    if let Some(cb) = &state.session.on_change {
        cb(&snap);
    }
    Ok(snap)
}

/// Zero-PNG, zero-Base64 binary frame delivery straight into WebGL2 canvas.
#[tauri::command]
fn get_latest_viewport_raw(state: State<'_, AppState>) -> Response {
    Response::new(state.playback.latest_frame_bytes())
}

/// Render a Source Monitor frame directly as raw binary RGBA (24-byte header + pixels).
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
fn playback_pause(state: State<'_, AppState>) -> Result<TimeUs, String> {
    state.playback.pause();
    let t = state.playback.stats().tick.time_us;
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
fn playback_seek(state: State<'_, AppState>, time_us: TimeUs) {
    state.playback.seek(time_us);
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

/// Returns `[start_us, end_us]` cached spans on the timeline for Premiere's green/yellow render bar.
#[tauri::command]
fn get_render_bar_cached_ranges(state: State<'_, AppState>) -> Result<Vec<(TimeUs, TimeUs)>, String> {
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
            let cached_indices = decoder.cached_frame_indices(asset.path_for_playback(project.use_proxies));
            if cached_indices.is_empty() {
                continue;
            }
            // Merge contiguous cached frame runs that intersect this clip
            let mut run_start: Option<TimeUs> = None;
            let mut run_end: TimeUs = 0;
            for idx in cached_indices {
                let src_us = ((idx as f64 / fps) * US_PER_SEC as f64).round() as TimeUs;
                if src_us < clip.source_in_us {
                    continue;
                }
                let local_tl = (((src_us - clip.source_in_us) as f64) / clip.speed).round() as TimeUs;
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

            let session = Arc::new(LiveSession::new(store, compositor, Some(on_change)));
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
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_project,
            get_engine_info,
            get_activity,
            get_history,
            jump_to_history,
            dispatch_command,
            import_media_file,
            generate_asset_proxy,
            undo_edit,
            redo_edit,
            save_project_file,
            load_project_file,
            get_latest_viewport_raw,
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
            export_timeline,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ReFilm Studio");
}
