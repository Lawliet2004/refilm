//! Agent-facing operations beyond plain edits: looking, showing, waiting and
//! adjusting single properties. Edits still pass through `submit_for_project`,
//! so nothing here can bypass the editor's review.
use super::*;
use anyhow::{anyhow, bail, ensure};
use refilm_core::{edit_catalog, Clip, TrackKind};
use refilm_engine::RgbaFrame;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const CELL_GAP: u32 = 4;

/// Implemented by the desktop app. Playback, panels and the render queue live
/// there, while the session itself also runs headless.
pub trait StudioHost: Send + Sync {
    /// Drive the program monitor and return its state after the action.
    fn playback(&self, project: &Project, action: &PlaybackAction)
        -> anyhow::Result<PlaybackState>;
    fn show(&self, view: &ViewRequest) -> anyhow::Result<()>;
    fn export(
        &self,
        project: Project,
        path: String,
        options: ExportOptions,
    ) -> anyhow::Result<Value>;
    fn exports(&self) -> Vec<Value>;
    fn cancel_export(&self, job_id: &str) -> bool;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum PlaybackAction {
    Play { time_us: Option<TimeUs> },
    Pause,
    Toggle,
    Seek { time_us: TimeUs },
    Step { frames: i64 },
    Shuttle { rate: f64 },
    Loop { enabled: bool },
}

#[derive(Debug, Clone, Serialize)]
pub struct PlaybackState {
    pub time_us: TimeUs,
    pub playing: bool,
    pub rate: f64,
    pub loop_enabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Workspace {
    Editing,
    Color,
    Audio,
    Effects,
    Captions,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ViewRequest {
    pub workspace: Option<Workspace>,
    pub select_clip_ids: Option<Vec<String>>,
    pub source_asset_id: Option<String>,
    #[serde(default)]
    pub fit_timeline: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SheetMode {
    #[default]
    Clips,
    Even,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SheetRequest {
    #[serde(default)]
    pub mode: SheetMode,
    pub count: Option<usize>,
    pub from_us: Option<TimeUs>,
    pub to_us: Option<TimeUs>,
    pub cell_width: Option<u32>,
}

/// Partial changes. Each section is merged onto the clip's current values.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PropertyPatch {
    pub clip_ids: Vec<String>,
    pub label: Option<String>,
    pub transform: Option<Value>,
    pub color: Option<Value>,
    pub audio: Option<Value>,
    pub crop: Option<Value>,
    pub speed: Option<f64>,
    pub enabled: Option<bool>,
    pub blend_mode: Option<refilm_core::BlendMode>,
}

/// One line in the editor's agent activity log.
#[derive(Debug, Clone, Serialize)]
pub struct AgentCall {
    pub client: String,
    pub tool: String,
    pub time_ms: u64,
    pub took_ms: u64,
    pub ok: bool,
}

fn limits(section: &str, field: &str) -> Option<(f64, f64)> {
    Some(match (section, field) {
        ("transform", "x" | "y") => (-4., 4.),
        ("transform", "scale_x" | "scale_y") => (-20., 20.),
        ("transform", "rotation_deg") => (-3600., 3600.),
        ("transform", "opacity") => (0., 1.),
        ("transform", "anchor_x" | "anchor_y") => (-1., 1.),
        ("color", "exposure") => (-2., 2.),
        ("color", "contrast" | "saturation") => (0., 2.),
        ("color", "sharpen" | "lut_strength") => (0., 1.),
        ("color", _) => (-1., 1.),
        ("audio", "gain") => (0., 4.),
        ("audio", "pan") => (-1., 1.),
        ("audio", _) => (0., 86_400_000_000.),
        ("crop", "feather") => (0., 0.25),
        ("crop", _) => (0., 0.5),
        _ => return None,
    })
}

fn merge<T: Serialize + DeserializeOwned>(
    current: &T,
    patch: &Value,
    section: &str,
) -> anyhow::Result<T> {
    let mut merged = serde_json::to_value(current)?;
    let fields = merged.as_object_mut().expect("properties are objects");
    let changes = patch
        .as_object()
        .ok_or_else(|| anyhow!("{section} must be an object"))?;
    for (name, value) in changes {
        if !fields.contains_key(name) {
            let known: Vec<_> = fields.keys().map(String::as_str).collect();
            bail!("Unknown {section}.{name}. Use {}", known.join(", "));
        }
        if let (Some(n), Some((low, high))) = (value.as_f64(), limits(section, name)) {
            ensure!(
                (low..=high).contains(&n),
                "{section}.{name} must be between {low} and {high}"
            );
        }
        fields.insert(name.clone(), value.clone());
    }
    serde_json::from_value(merged).map_err(|e| anyhow!("Invalid {section}: {e}"))
}

fn property_commands(clip: &Clip, patch: &PropertyPatch) -> anyhow::Result<Vec<Command>> {
    let clip_id = || clip.id.clone();
    let mut out = Vec::new();
    if let Some(p) = &patch.transform {
        let transform = merge(&clip.transform, p, "transform")?;
        out.push(Command::UpdateTransform {
            clip_id: clip_id(),
            transform,
        });
    }
    if let Some(p) = &patch.color {
        let color = merge(&clip.color, p, "color")?;
        out.push(Command::UpdateColor {
            clip_id: clip_id(),
            color,
        });
    }
    if let Some(p) = &patch.audio {
        let audio = merge(&clip.audio, p, "audio")?;
        out.push(Command::UpdateAudio {
            clip_id: clip_id(),
            audio,
        });
    }
    if let Some(p) = &patch.crop {
        let crop = merge(&clip.crop, p, "crop")?;
        out.push(Command::UpdateClipCrop {
            clip_id: clip_id(),
            crop,
        });
    }
    if let Some(speed) = patch.speed {
        ensure!(
            (0.05..=16.).contains(&speed),
            "speed must be between 0.05 and 16"
        );
        out.push(Command::SetClipSpeed {
            clip_id: clip_id(),
            speed,
        });
    }
    if let Some(enabled) = patch.enabled {
        out.push(Command::SetClipEnabled {
            clip_id: clip_id(),
            enabled,
        });
    }
    if let Some(blend_mode) = patch.blend_mode {
        out.push(Command::SetClipBlendMode {
            clip_id: clip_id(),
            blend_mode,
        });
    }
    Ok(out)
}

/// Filter the edit reference by group or exact names.
pub fn describe_edits(group: Option<&str>, names: &[String]) -> anyhow::Result<Value> {
    let all = edit_catalog();
    if let Some(missing) = names.iter().find(|n| all.iter().all(|s| s.name != *n)) {
        bail!("Unknown command '{missing}'");
    }
    let commands: Vec<_> = all
        .into_iter()
        .filter(|s| group.is_none_or(|g| g == s.group))
        .filter(|s| names.is_empty() || names.iter().any(|n| n == s.name))
        .collect();
    Ok(
        json!({"note":"Replace example ids with real ones. Times are microseconds.","commands":commands}),
    )
}

fn sheet_times(project: &Project, req: &SheetRequest) -> anyhow::Result<Vec<TimeUs>> {
    let end = project.duration_us();
    ensure!(end > 0, "The timeline is empty");
    let from = req.from_us.unwrap_or(0).clamp(0, end - 1);
    let to = req.to_us.unwrap_or(end).clamp(from + 1, end);
    let count = req.count.unwrap_or(12).clamp(1, 25);
    let spread = |n: usize| -> Vec<TimeUs> {
        (0..n as i64)
            .map(|i| from + (to - from) * (2 * i + 1) / (2 * n as i64))
            .collect()
    };
    if req.mode == SheetMode::Even {
        return Ok(spread(count));
    }
    let mut times: Vec<_> = project
        .tracks
        .iter()
        .filter(|t| t.kind == TrackKind::Video && t.visible)
        .flat_map(|t| t.clips.iter().filter(|c| c.enabled))
        .filter(|c| c.timeline_start_us < to && c.timeline_end_us() > from)
        .map(|c| (c.timeline_start_us.max(from) + c.timeline_end_us().min(to)) / 2)
        .collect();
    times.sort_unstable();
    times.dedup();
    if times.is_empty() {
        return Ok(spread(count));
    }
    // Keep the first and last shot when there are more shots than cells.
    if times.len() > count {
        let last = times.len() - 1;
        times = (0..count)
            .map(|i| {
                times[if count == 1 {
                    0
                } else {
                    i * last / (count - 1)
                }]
            })
            .collect();
    }
    Ok(times)
}

fn compose_sheet(cells: &[RgbaFrame], columns: u32) -> RgbaFrame {
    let (w, h) = (cells[0].width, cells[0].height);
    let rows = (cells.len() as u32).div_ceil(columns);
    let mut sheet = RgbaFrame::black(
        columns * (w + CELL_GAP) - CELL_GAP,
        rows * (h + CELL_GAP) - CELL_GAP,
    );
    let stride = sheet.width as usize * 4;
    let line = w as usize * 4;
    for (i, cell) in cells.iter().enumerate() {
        let left = ((i as u32 % columns) * (w + CELL_GAP)) as usize * 4;
        let top = ((i as u32 / columns) * (h + CELL_GAP)) as usize;
        for y in 0..h as usize {
            let to = (top + y) * stride + left;
            sheet.data[to..to + line].copy_from_slice(&cell.data[y * line..(y + 1) * line]);
        }
    }
    sheet
}

fn measure(frame: &RgbaFrame) -> Value {
    let mut histogram = [0u64; 256];
    let (mut sum, mut saturation) = ([0f64; 3], 0f64);
    for px in frame.data.chunks_exact(4) {
        let [r, g, b] = [px[0], px[1], px[2]].map(f64::from);
        let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        histogram[luma.round().clamp(0., 255.) as usize] += 1;
        sum[0] += r;
        sum[1] += g;
        sum[2] += b;
        let (high, low) = (r.max(g).max(b), r.min(g).min(b));
        if high > 0. {
            saturation += (high - low) / high;
        }
    }
    let total = histogram.iter().sum::<u64>().max(1);
    let round = |n: f64| (n * 10.).round() / 10.;
    let pct = |n: f64| round(n / 255. * 100.);
    let point = |share: f64| {
        let mut seen = 0;
        let at = histogram.iter().position(|n| {
            seen += n;
            seen as f64 >= total as f64 * share
        });
        pct(at.unwrap_or(255) as f64)
    };
    let share = |n: u64| round(n as f64 / total as f64 * 100.);
    let mean = |n: f64| n / total as f64;
    let luma: f64 = histogram
        .iter()
        .enumerate()
        .map(|(i, n)| i as f64 * *n as f64)
        .sum();
    json!({
        "brightness": pct(mean(luma)),
        "black_point": point(0.01), "midpoint": point(0.5), "white_point": point(0.99),
        "crushed_pct": share(histogram[..=2].iter().sum()),
        "clipped_pct": share(histogram[253..].iter().sum()),
        "saturation": round(mean(saturation) * 100.),
        "red": pct(mean(sum[0])), "green": pct(mean(sum[1])), "blue": pct(mean(sum[2])),
        "warmth": round((mean(sum[0]) - mean(sum[2])) / 255. * 100.),
    })
}

impl LiveSession {
    pub fn set_host(&self, host: Arc<dyn StudioHost>) {
        let _ = self.host.set(host);
    }

    fn host(&self) -> anyhow::Result<&Arc<dyn StudioHost>> {
        self.host
            .get()
            .ok_or_else(|| anyhow!("Open ReFilm Studio on the desktop to use this tool"))
    }

    pub(crate) fn log_call(&self, call: AgentCall) {
        let mut log = self.calls.lock().unwrap();
        if log.len() == 60 {
            log.pop_front();
        }
        log.push_back(call.clone());
        drop(log);
        if let Some(cb) = &self.on_call {
            cb(&call);
        }
    }

    pub fn recent_calls(&self) -> Vec<AgentCall> {
        self.calls.lock().unwrap().iter().cloned().collect()
    }

    pub(crate) fn contact_sheet(&self, req: SheetRequest) -> anyhow::Result<Value> {
        let project = self.store.lock().unwrap().project().clone();
        let times = sheet_times(&project, &req)?;
        let even = |n: f64| ((n / 2.).round() as u32 * 2).max(16);
        let s = &project.settings;
        let width = even(f64::from(req.cell_width.unwrap_or(256).clamp(96, 480)));
        let height = even(f64::from(width) * f64::from(s.height) / f64::from(s.width));
        let cells = times
            .iter()
            .map(|t| self.compositor.render_frame(&project, *t, width, height))
            .collect::<anyhow::Result<Vec<_>>>()?;
        let columns = (cells.len() as f64).sqrt().ceil() as u32;
        let sheet = compose_sheet(&cells, columns);
        let png = Compositor::encode_png(&sheet)?;
        Ok(json!({
            "columns":columns, "times_us":times, "revision":project.revision,
            "png_base64":base64::engine::general_purpose::STANDARD.encode(&png)
        }))
    }

    pub(crate) fn measure_frame(&self, time_us: Option<TimeUs>) -> anyhow::Result<Value> {
        let project = self.store.lock().unwrap().project().clone();
        let at = time_us.unwrap_or(project.playhead_us);
        let frame = self.compositor.render_frame(&project, at, 320, 180)?;
        let mut out = measure(&frame);
        out["time_us"] = json!(at);
        Ok(out)
    }

    pub(crate) fn agent_history(&self, limit: usize) -> anyhow::Result<Value> {
        let store = self.store.lock().unwrap();
        let history = store.history();
        let recent = |n: usize| n.saturating_sub(limit);
        Ok(json!({
            "revision":store.project().revision,
            "history":&history[recent(history.len())..],
            "checkpoints":store.list_checkpoints(),
            "activity":&store.activity()[recent(store.activity().len())..],
        }))
    }

    pub(crate) fn set_properties(
        &self,
        patch: PropertyPatch,
        client: String,
        revision: Option<u64>,
        project_id: Option<&str>,
    ) -> anyhow::Result<Value> {
        ensure!(
            (1..=200).contains(&patch.clip_ids.len()),
            "Give 1 to 200 clip_ids"
        );
        let mut commands = Vec::new();
        let first = {
            let store = self.store.lock().unwrap();
            for id in &patch.clip_ids {
                let (_, clip) = store
                    .project()
                    .find_clip(id)
                    .ok_or_else(|| anyhow!("Unknown clip {id}"))?;
                commands.extend(property_commands(clip, &patch)?);
            }
            store
                .project()
                .find_clip(&patch.clip_ids[0])
                .unwrap()
                .1
                .name
                .clone()
        };
        ensure!(!commands.is_empty(), "Give at least one property to change");
        let label = patch.label.unwrap_or_else(|| match patch.clip_ids.len() {
            1 => format!("Adjust {first}"),
            n => format!("Adjust {n} clips"),
        });
        // The revision check below rejects this batch if the clips changed
        // after their current values were read.
        self.submit_for_project(
            Command::Batch { label, commands },
            client,
            revision,
            project_id,
        )
    }

    /// Block until the proposal is resolved. Called on a worker thread.
    pub(crate) fn wait_for_review(
        &self,
        id: Option<String>,
        timeout: Duration,
    ) -> anyhow::Result<Value> {
        let deadline = Instant::now() + timeout.min(Duration::from_secs(55));
        let mut seen = self.review_signal.0.lock().unwrap();
        let mut target = id;
        loop {
            {
                let store = self.store.lock().unwrap();
                let pending = store.review.pending.as_ref().map(|p| &p.id);
                if target.is_none() {
                    target = pending.cloned();
                }
                let done = store.review.last_outcome.as_ref();
                match (&target, pending) {
                    (Some(id), Some(p)) if p == id => {}
                    (Some(id), _) => {
                        let outcome = done.filter(|o| o.id == *id).ok_or_else(|| {
                            anyhow!("That edit is no longer pending. Read the timeline again.")
                        })?;
                        return Ok(json!({
                            "status": if outcome.accepted {"applied"} else {"dismissed"},
                            "id":id, "revision":store.project().revision
                        }));
                    }
                    (None, _) => {
                        return Ok(
                            json!({"status":"nothing_pending","revision":store.project().revision}),
                        )
                    }
                }
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(json!({"status":"awaiting_review","id":target}));
            }
            seen = self.review_signal.1.wait_timeout(seen, left).unwrap().0;
        }
    }

    pub(crate) fn control_playback(&self, action: PlaybackAction) -> anyhow::Result<Value> {
        let host = self.host()?;
        let project = self.store.lock().unwrap().project().clone();
        let end = project.duration_us();
        let action = match action {
            PlaybackAction::Seek { time_us } => PlaybackAction::Seek {
                time_us: time_us.clamp(0, end),
            },
            PlaybackAction::Play { time_us } => PlaybackAction::Play {
                time_us: time_us.map(|t| t.clamp(0, end)),
            },
            other => other,
        };
        let state = host.playback(&project, &action)?;
        self.store.lock().unwrap().dispatch(
            Command::SetPlayhead {
                time_us: state.time_us,
            },
            CommandOrigin::AiAgent,
        )?;
        Ok(serde_json::to_value(state)?)
    }

    pub(crate) fn show(&self, view: ViewRequest) -> anyhow::Result<Value> {
        let host = self.host()?;
        let selected = {
            let mut store = self.store.lock().unwrap();
            if let Some(id) = &view.source_asset_id {
                ensure!(
                    store.project().find_asset(id).is_some(),
                    "Unknown media {id}"
                );
            }
            if let Some(ids) = &view.select_clip_ids {
                if let Some(id) = ids
                    .iter()
                    .find(|id| store.project().find_clip(id).is_none())
                {
                    bail!("Unknown clip {id}");
                }
                store.dispatch(
                    Command::SetSelection {
                        clip_ids: ids.clone(),
                    },
                    CommandOrigin::AiAgent,
                )?;
            }
            store.project().selected_clip_ids.clone()
        };
        host.show(&view)?;
        Ok(json!({"selected":selected,"workspace":view.workspace}))
    }

    pub(crate) fn agent_export(
        &self,
        path: String,
        options: ExportOptions,
    ) -> anyhow::Result<Value> {
        let project = {
            let store = self.store.lock().unwrap();
            ensure!(
                store.review.automatic,
                "Export from ReFilm or enable automatic mode first"
            );
            store.project().clone()
        };
        let target = Path::new(&path);
        ensure!(target.is_absolute(), "Give an absolute output path");
        ensure!(
            target
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| {
                    ["mp4", "mov", "mkv"].contains(&e.to_ascii_lowercase().as_str())
                }),
            "Export to an .mp4, .mov or .mkv file"
        );
        ensure!(!target.exists(), "Choose an unused export path");
        ensure!(
            target.parent().is_some_and(Path::is_dir),
            "The export folder does not exist"
        );
        ensure!(project.duration_us() > 0, "The timeline is empty");
        match self.host.get() {
            Some(host) => host.export(project, path, options),
            None => {
                export_project(&project, &path, &options)?;
                Ok(json!({"status":"done","output_path":path}))
            }
        }
    }

    pub(crate) fn export_status(&self, job: Option<String>, cancel: bool) -> anyhow::Result<Value> {
        let host = self.host()?;
        if cancel {
            let id = job
                .as_deref()
                .ok_or_else(|| anyhow!("Give the job_id to cancel"))?;
            let mine = self.agent_jobs.lock().unwrap().iter().any(|j| j == id);
            ensure!(mine, "Only exports started over MCP can be cancelled here");
            ensure!(host.cancel_export(id), "Unknown export job");
        }
        let mut jobs = host.exports();
        if let Some(id) = &job {
            jobs.retain(|j| j["id"] == json!(id));
            ensure!(!jobs.is_empty(), "Unknown export job");
        }
        Ok(json!({"jobs":jobs}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use refilm_core::US_PER_SEC;
    use refilm_engine::FrameDecoder;

    fn session() -> (LiveSession, String) {
        let mut project = Project::new("Agent");
        for i in 0..6 {
            project.tracks[0].clips.push(Clip::new(
                "missing",
                "Shot",
                i * 2 * US_PER_SEC,
                0,
                2 * US_PER_SEC,
            ));
        }
        let id = project.tracks[0].clips[0].id.clone();
        let comp = Arc::new(Compositor::new(Arc::new(FrameDecoder::new(4))));
        (LiveSession::new(ProjectStore::new(project), comp, None), id)
    }

    #[test]
    fn partial_properties_keep_the_rest_and_need_review() {
        let (s, id) = session();
        {
            let mut store = s.store.lock().unwrap();
            let mut color = store.project().tracks[0].clips[0].color.clone();
            color.saturation = 1.4;
            store
                .dispatch(
                    Command::UpdateColor {
                        clip_id: id.clone(),
                        color,
                    },
                    CommandOrigin::Gui,
                )
                .unwrap();
        }
        let patch = |color: Value| PropertyPatch {
            clip_ids: vec![id.clone()],
            color: Some(color),
            ..Default::default()
        };
        let wrong = s.set_properties(patch(json!({"exposre":1})), "t".into(), Some(1), None);
        assert!(wrong.unwrap_err().to_string().contains("exposure"));
        assert!(s
            .set_properties(patch(json!({"exposure":9})), "t".into(), Some(1), None)
            .is_err());
        assert!(s
            .set_properties(patch(json!({"exposure":1})), "t".into(), Some(0), None)
            .is_err());
        let out = s
            .set_properties(patch(json!({"exposure":0.5})), "t".into(), Some(1), None)
            .unwrap();
        assert_eq!(out["status"], "awaiting_review");
        assert_eq!(
            s.store.lock().unwrap().project().tracks[0].clips[0]
                .color
                .exposure,
            0.
        );
        s.resolve_edit(out["id"].as_str().unwrap(), true).unwrap();
        let store = s.store.lock().unwrap();
        let color = &store.project().tracks[0].clips[0].color;
        assert_eq!((color.exposure, color.saturation), (0.5, 1.4));
    }

    #[test]
    fn waiting_ends_when_the_editor_decides() {
        let (s, _) = session();
        let s = Arc::new(s);
        let none = s.wait_for_review(None, Duration::from_millis(5)).unwrap();
        assert_eq!(none["status"], "nothing_pending");
        let marker = Command::AddMarker {
            time_us: 0,
            label: "x".into(),
            color: None,
        };
        let out = s.submit_edit(marker, "t".into(), None).unwrap();
        let id = out["id"].as_str().unwrap().to_owned();
        let early = s
            .wait_for_review(Some(id.clone()), Duration::from_millis(5))
            .unwrap();
        assert_eq!(early["status"], "awaiting_review");
        let waiting = {
            let (s, id) = (s.clone(), id.clone());
            std::thread::spawn(move || s.wait_for_review(Some(id), Duration::from_secs(5)).unwrap())
        };
        std::thread::sleep(Duration::from_millis(30));
        let start = Instant::now();
        s.resolve_edit(&id, false).unwrap();
        assert_eq!(waiting.join().unwrap()["status"], "dismissed");
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn sheets_cover_shots_in_order_and_fit_the_grid() {
        let (s, _) = session();
        let project = s.store.lock().unwrap().project().clone();
        let req = |mode, count| SheetRequest {
            mode,
            count: Some(count),
            ..Default::default()
        };
        let shots = sheet_times(&project, &req(SheetMode::Clips, 12)).unwrap();
        assert_eq!(shots, [1, 3, 5, 7, 9, 11].map(|s| s * US_PER_SEC));
        let few = sheet_times(&project, &req(SheetMode::Clips, 3)).unwrap();
        assert_eq!((few.len(), few[0], few[2]), (3, shots[0], shots[5]));
        assert_eq!(
            sheet_times(&project, &req(SheetMode::Even, 2)).unwrap(),
            [3, 9].map(|s| s * US_PER_SEC)
        );
        let mut white = RgbaFrame::black(4, 2);
        white.data.fill(255);
        let sheet = compose_sheet(&[RgbaFrame::black(4, 2), white.clone(), white], 2);
        assert_eq!((sheet.width, sheet.height), (12, 8));
        let red = |x: usize, y: usize| sheet.data[(y * 12 + x) * 4];
        assert_eq!(
            (red(0, 0), red(8, 0), red(0, 6), red(8, 6)),
            (0, 255, 255, 0)
        );
    }

    #[test]
    fn measurements_describe_the_picture() {
        let mut warm = RgbaFrame::black(8, 8);
        for px in warm.data.chunks_exact_mut(4) {
            px.copy_from_slice(&[255, 128, 0, 255]);
        }
        let m = measure(&warm);
        assert_eq!(
            (m["red"].as_f64(), m["blue"].as_f64()),
            (Some(100.), Some(0.))
        );
        assert_eq!(
            (m["warmth"].as_f64(), m["saturation"].as_f64()),
            (Some(100.), Some(100.))
        );
        assert_eq!(measure(&RgbaFrame::black(8, 8))["crushed_pct"], 100.);
    }

    #[test]
    fn headless_sessions_explain_missing_desktop_controls() {
        let (s, _) = session();
        let error = s
            .control_playback(PlaybackAction::Pause)
            .unwrap_err()
            .to_string();
        assert!(error.contains("ReFilm Studio"));
        assert!(s.show(ViewRequest::default()).is_err());
    }
}
