//! Desktop side of the agent tools: playback, panels and the render queue.
use refilm_core::Project;
use refilm_engine::{ExportOptions, PlaybackController, RenderQueue};
use refilm_ipc::{PlaybackAction, PlaybackState, StudioHost, ViewRequest};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use tauri::{AppHandle, Emitter};

pub struct DesktopHost {
    pub app: AppHandle,
    pub playback: Arc<PlaybackController>,
    pub render_queue: Arc<RenderQueue>,
}

impl StudioHost for DesktopHost {
    fn playback(
        &self,
        project: &Project,
        action: &PlaybackAction,
    ) -> anyhow::Result<PlaybackState> {
        let player = &self.playback;
        // The source monitor shares this engine. Hand it back to the sequence
        // before an agent drives it.
        let before = player.stats().tick;
        if before.project_id != project.id {
            player.pause();
            player.sync_project(project);
        }
        self.app.emit("agent-playback", action)?;
        match *action {
            PlaybackAction::Play { time_us } => {
                let at_end = before.time_us >= project.duration_us();
                if let Some(t) = time_us.or(at_end.then_some(0)) {
                    player.seek(t);
                }
                player.play();
            }
            PlaybackAction::Pause => player.pause(),
            PlaybackAction::Toggle => {
                player.toggle_play();
            }
            PlaybackAction::Seek { time_us } => player.seek(time_us),
            PlaybackAction::Step { frames } => {
                player.step_frames(frames);
            }
            PlaybackAction::Shuttle { rate } => player.set_shuttle(rate),
            PlaybackAction::Loop { enabled } => player.set_loop(enabled),
        }
        let tick = player.stats().tick;
        Ok(PlaybackState {
            time_us: tick.time_us,
            playing: tick.playing,
            rate: tick.rate,
            loop_enabled: tick.loop_enabled,
        })
    }

    fn show(&self, view: &ViewRequest) -> anyhow::Result<()> {
        Ok(self.app.emit("agent-view", view)?)
    }

    fn export(
        &self,
        project: Project,
        path: String,
        options: ExportOptions,
    ) -> anyhow::Result<Value> {
        let label = Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| project.name.clone());
        let (w, h) = (
            options.width.unwrap_or(project.settings.width),
            options.height.unwrap_or(project.settings.height),
        );
        let fps = options.fps.unwrap_or(project.settings.fps);
        let job = self
            .render_queue
            .enqueue(project, label, "MCP".into(), path, options);
        self.app.emit(
            "export-queued",
            json!({"job":job,"resolution":format!("{w} × {h}"),"fps":fps}),
        )?;
        Ok(serde_json::to_value(job)?)
    }

    fn exports(&self) -> Vec<Value> {
        self.render_queue
            .list_jobs()
            .iter()
            .filter_map(|j| serde_json::to_value(j).ok())
            .collect()
    }

    fn cancel_export(&self, job_id: &str) -> bool {
        self.render_queue.cancel(job_id)
    }
}
