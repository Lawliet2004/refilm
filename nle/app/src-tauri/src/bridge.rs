use super::{AppState, Command, Project, ProjectStore, State, TimeUs};
use crate::planner;
use refilm_core::{MAX_RAMP, MIN_RAMP};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Manager};

pub(super) fn workspace() -> PathBuf {
    std::env::var_os("REFILM_WORKSPACE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../..")
                .canonicalize()
                .unwrap_or_default()
        })
}

fn mcp_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok();
    let candidates = [
        std::env::var_os("REFILM_MCP_PATH").map(PathBuf::from),
        exe.as_ref()
            .and_then(|e| e.parent())
            .map(|p| p.join("refilm-mcp")),
        Some(
            workspace()
                .join("nle/target")
                .join(if cfg!(debug_assertions) {
                    "debug"
                } else {
                    "release"
                })
                .join("refilm-mcp"),
        ),
        Some(workspace().join("nle/target/release/refilm-mcp")),
        planner::binary("refilm-mcp"),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
        .and_then(|p| p.canonicalize().ok())
}

fn localize(project: &mut Project, dir: Option<PathBuf>) -> Result<(), String> {
    let settings = &project.settings;
    if !(1..=8192).contains(&settings.width)
        || !(1..=8192).contains(&settings.height)
        || !(1.0..=240.0).contains(&settings.fps)
        || settings.sample_rate == 0
    {
        return Err("Invalid sequence settings".into());
    }
    for t in &mut project.tracks {
        if t.clips.iter().any(|c| {
            c.timeline_start_us < 0
                || c.source_in_us < 0
                || c.duration_us <= 0
                || c.timeline_start_us.checked_add(c.duration_us).is_none()
                || c.speed <= 0.0
                || !c.speed.is_finite()
                || c.ramp().is_some_and(|keys| {
                    keys.iter()
                        .any(|k| !(MIN_RAMP..=MAX_RAMP).contains(&f64::from(k.value)))
                })
        }) {
            return Err(format!("Invalid clip timing on {}", t.name));
        }
        t.clips.sort_by_key(|c| c.timeline_start_us);
    }
    let packaged = dir.map(|d| d.join("reel"));
    let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/reel");
    for asset in &mut project.assets {
        // Only the known bundled IDs can resolve into application resources.
        if let Some(stem) = asset.id.strip_prefix("reel-") {
            let ext = match stem {
                "Ridgeline" | "Switchbacks" | "Summit" | "Glacier" | "Falls" | "Afterglow"
                | "Clouds" | "Valley" => Some("mp4"),
                "Altitude" | "Wind" | "Cascade" => Some("mp3"),
                _ => None,
            };
            if let Some(ext) = ext {
                let file = format!("{stem}.{ext}");
                if asset.path.starts_with("/reel/") || !Path::new(&asset.path).is_file() {
                    if let Some(path) = packaged
                        .iter()
                        .chain(std::iter::once(&dev))
                        .map(|d| d.join(&file))
                        .find(|p| p.is_file())
                    {
                        asset.path = path
                            .canonicalize()
                            .unwrap_or(path)
                            .to_string_lossy()
                            .into_owned();
                    }
                }
            }
        }
        asset.offline = !Path::new(&asset.path).is_file();
        if asset
            .proxy_path
            .as_ref()
            .is_some_and(|s| !Path::new(s).is_file())
        {
            asset.proxy_path = None;
        }
    }
    project.playhead_us = project.playhead_us.clamp(0, project.duration_us().max(0));
    Ok(())
}

#[tauri::command]
pub(super) fn replace_project(
    app: AppHandle,
    state: State<'_, AppState>,
    mut project: Project,
) -> Result<Project, String> {
    localize(&mut project, app.path().resource_dir().ok())?;
    state.playback.pause();
    let mut store = state.session.store.lock().map_err(|e| e.to_string())?;
    *store = ProjectStore::new(project.clone());
    drop(store);
    if let Some(cb) = &state.session.on_change {
        cb(&project);
    }
    Ok(project)
}

#[tauri::command]
pub(super) async fn save_captions(path: String, text: String) -> Result<(), String> {
    let output = PathBuf::from(path);
    if !output
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("srt"))
    {
        return Err("Choose a file ending in .srt".into());
    }
    let tmp = output.with_file_name(refilm_core::new_id(".refilm-captions"));
    let result = async {
        tokio::fs::write(&tmp, text).await?;
        tokio::fs::rename(&tmp, output).await
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    result.map_err(|e| e.to_string())
}

#[tauri::command]
pub(super) async fn read_project_file(path: String) -> Result<Project, String> {
    tokio::task::spawn_blocking(move || {
        ProjectStore::load_from_file(path)
            .map(|s| s.project().clone())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(super) fn get_assistant(state: State<'_, AppState>) -> Result<Value, String> {
    let store = state.session.store.lock().map_err(|e| e.to_string())?;
    let mut info = json!(store.review);
    drop(store);
    info["listening"] = json!(state.session.listening.load(Ordering::Acquire));
    info["last_request"] = json!(state
        .session
        .last_request
        .lock()
        .map_err(|e| e.to_string())?
        .clone());
    info["calls"] = json!(state.session.recent_calls());
    info["mcp_path"] = json!(mcp_path());
    info["codex"] = json!(planner::binary("codex").is_some());
    info["t3"] = json!(planner::binary("t3").is_some() && workspace().is_dir());
    info["t3_choices"] = json!(planner::choices());
    info["generation"] = json!(std::env::var_os("GEMINI_API_KEY").is_some_and(|v| !v.is_empty()));
    Ok(info)
}
#[tauri::command]
pub(super) fn get_agent_tools() -> Vec<Value> {
    refilm_ipc::tool_definitions()
}
#[tauri::command]
pub(super) fn set_automatic(state: State<'_, AppState>, automatic: bool) -> Result<(), String> {
    let mut store = state.session.store.lock().map_err(|e| e.to_string())?;
    if store.review.pending.is_some() {
        return Err("Review the pending edit first.".into());
    }
    store.review.automatic = automatic;
    Ok(())
}
#[tauri::command]
pub(super) fn submit_edit(
    state: State<'_, AppState>,
    command: Command,
    client: String,
    revision: u64,
    project_id: String,
) -> Result<Value, String> {
    state
        .session
        .submit_for_project(command, client, Some(revision), Some(&project_id))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(super) fn resolve_edit(
    state: State<'_, AppState>,
    id: String,
    accept: bool,
) -> Result<Project, String> {
    state.playback.pause();
    let project = state
        .session
        .resolve_edit(&id, accept)
        .map_err(|e| e.to_string())?;
    if !accept {
        state.playback.sync_project(&project);
    }
    Ok(project)
}

/// Switch both video and audio to a private copy of the proposal. Saving, history,
/// IPC reads and exports all continue to see the committed project.
#[tauri::command]
pub(super) fn audition_edit(
    state: State<'_, AppState>,
    id: Option<String>,
    time_us: TimeUs,
) -> Result<(), String> {
    let store = state.session.store.lock().map_err(|e| e.to_string())?;
    let mut snapshot = if let Some(id) = id {
        store
            .review
            .pending
            .as_ref()
            .filter(|d| d.id == id && d.base_revision == store.project().revision)
            .ok_or("Preview expired. Return to the current timeline.")?
            .preview
            .clone()
    } else {
        store.project().clone()
    };
    drop(store);
    snapshot.playhead_us = time_us.clamp(0, snapshot.duration_us().max(0));
    state.playback.pause();
    state.playback.sync_project(&snapshot);
    Ok(())
}

/// Audition an asset without moving the edit playhead or adding it to the cut.
#[tauri::command]
pub(super) fn monitor_source(state: State<'_, AppState>, asset_id: String) -> Result<(), String> {
    let store = state.session.store.lock().map_err(|e| e.to_string())?;
    let a = store
        .project()
        .find_asset(&asset_id)
        .or_else(|| store.review.pending.as_ref()?.preview.find_asset(&asset_id))
        .cloned()
        .ok_or("Source media unavailable")?;
    let mut p = Project::new("Source");
    p.id = format!("source:{}", a.id);
    p.use_proxies = store.project().use_proxies;
    drop(store);
    let audio = a.kind == refilm_core::MediaKind::Audio;
    let track = if audio { 2 } else { 0 };
    if !audio {
        p.settings.width = a.width.max(2);
        p.settings.height = a.height.max(2);
        if a.fps > 0. {
            p.settings.fps = a.fps;
        }
    }
    p.tracks[track]
        .clips
        .push(refilm_core::Clip::new(&a.id, &a.name, 0, 0, a.duration_us));
    p.assets.push(a);
    state.playback.pause();
    state.playback.sync_project(&p);
    state.playback.seek(0);
    Ok(())
}

/// Temporary inspector and pointer changes never enter undo history.
#[tauri::command]
pub(super) async fn render_adjustment(
    state: State<'_, AppState>,
    clip: refilm_core::Clip,
    time_us: TimeUs,
    width: u32,
    height: u32,
) -> Result<tauri::ipc::Response, String> {
    let mut project = state
        .session
        .store
        .lock()
        .map_err(|e| e.to_string())?
        .project()
        .clone();
    let target = project
        .find_clip_mut(&clip.id)
        .ok_or("Clip is no longer in this project.")?;
    if target.asset_id != clip.asset_id {
        return Err("Source changed.".into());
    }
    target.transform = clip.transform;
    target.color = clip.color;
    target.crop = clip.crop;
    target.keyframes = clip.keyframes;
    target.text = clip.text;
    target.text_style = clip.text_style;
    target.effects = clip.effects;
    target.blend_mode = clip.blend_mode;
    target.transition_in = clip.transition_in;
    target.transition_out = clip.transition_out;
    let comp = state.session.compositor.clone();
    let bytes = tokio::task::spawn_blocking(move || {
        let frame = comp
            .render_frame(
                &project,
                time_us,
                width.clamp(2, 1280),
                height.clamp(2, 720),
            )
            .map_err(|e| e.to_string())?;
        Ok::<_, String>(refilm_engine::pack_raw_frame(0, time_us, &frame))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn demo_resolves_offline_media() {
        let mut p = Project::new("Portable");
        let a=serde_json::from_value(json!({"id":"reel-Summit","name":"Summit.mp4","path":"/reel/Summit.mp4",
            "kind":"video","width":1280,"height":720,"fps":24.0,"duration_us":6000000,"has_audio":false,"sample_rate":0})).unwrap();
        p.assets.push(a);
        localize(&mut p, None).unwrap();
        assert!(!p.assets[0].offline);
        assert!(Path::new(&p.assets[0].path).is_absolute());
    }
}
