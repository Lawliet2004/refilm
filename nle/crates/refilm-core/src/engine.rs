use crate::commands::{
    ActivityEntry, CheckpointInfo, Command, CommandOrigin, CommandResult, HistoryEntry,
};
use crate::model::{new_id, Clip, Effect, Keyframe, Marker, Project, Track};
use crate::time::{TimeUs, US_PER_SEC};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use thiserror::Error;

const MAX_UNDO_DEPTH: usize = 200;
const MIN_CLIP_DURATION_US: TimeUs = US_PER_SEC / 60;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("asset not found: {0}")]
    AssetNotFound(String),
    #[error("track not found: {0}")]
    TrackNotFound(String),
    #[error("clip not found: {0}")]
    ClipNotFound(String),
    #[error("track is locked: {0}")]
    TrackLocked(String),
    #[error("invalid operation: {0}")]
    InvalidOperation(String),
    #[error("checkpoint not found: {0}")]
    CheckpointNotFound(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

pub struct ProjectStore {
    pub(crate) project: Project,
    pub review: crate::ReviewState,
    undo_stack: Vec<(Project, String)>,
    redo_stack: Vec<(Project, String)>,
    current_label: String,
    checkpoints: HashMap<String, Project>,
    activity: Vec<ActivityEntry>,
}

impl ProjectStore {
    pub fn new(project: Project) -> Self {
        Self {
            project,
            review: crate::ReviewState::default(),
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            current_label: "New Project".into(),
            checkpoints: HashMap::new(),
            activity: Vec::new(),
        }
    }

    pub fn history(&self) -> Vec<HistoryEntry> {
        let mut out = Vec::with_capacity(self.undo_stack.len() + 1 + self.redo_stack.len());
        for (i, (proj, label)) in self.undo_stack.iter().enumerate() {
            out.push(HistoryEntry {
                index: i,
                revision: proj.revision,
                label: label.clone(),
                current: false,
            });
        }
        let cur_idx = self.undo_stack.len();
        out.push(HistoryEntry {
            index: cur_idx,
            revision: self.project.revision,
            label: self.current_label.clone(),
            current: true,
        });
        for (offset, (proj, label)) in self.redo_stack.iter().rev().enumerate() {
            out.push(HistoryEntry {
                index: cur_idx + 1 + offset,
                revision: proj.revision,
                label: label.clone(),
                current: false,
            });
        }
        out
    }

    pub fn jump_to_history(
        &mut self,
        target_index: usize,
        origin: CommandOrigin,
    ) -> Result<u64, CoreError> {
        let cur = self.undo_stack.len();
        let total = cur + 1 + self.redo_stack.len();
        if target_index >= total {
            return Err(CoreError::InvalidOperation(
                "history index out of range".into(),
            ));
        }
        if target_index < cur {
            let steps = cur - target_index;
            for _ in 0..steps {
                self.undo(origin)?;
            }
        } else if target_index > cur {
            let steps = target_index - cur;
            for _ in 0..steps {
                self.redo(origin)?;
            }
        }
        Ok(self.project.revision)
    }

    pub fn load_from_file(path: impl AsRef<Path>) -> Result<Self, CoreError> {
        let raw = fs::read_to_string(path)?;
        let mut project: Project = serde_json::from_str(&raw)?;
        for asset in &mut project.assets {
            asset.offline = !Path::new(&asset.path).is_file();
        }
        if project.settings.width == 0
            || project.settings.height == 0
            || project.settings.fps <= 0.0
        {
            return Err(CoreError::InvalidOperation(
                "Invalid sequence settings".into(),
            ));
        }
        Ok(Self::new(project))
    }

    pub fn save_to_file(&self, path: impl AsRef<Path>) -> Result<(), CoreError> {
        let json = serde_json::to_string_pretty(&self.project)?;
        if let Some(parent) = path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        // A failed write must leave the previous cut intact.
        let path = path.as_ref();
        let tmp = path.with_file_name(new_id(".refilm-save"));
        if let Err(error) = fs::write(&tmp, json).and_then(|_| fs::rename(&tmp, path)) {
            let _ = fs::remove_file(tmp);
            return Err(error.into());
        }
        Ok(())
    }

    pub fn project(&self) -> &Project {
        &self.project
    }

    pub fn activity(&self) -> &[ActivityEntry] {
        &self.activity
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn create_checkpoint(&mut self, name: impl Into<String>) -> CheckpointInfo {
        let name = name.into();
        let rev = self.project.revision;
        self.checkpoints.insert(name.clone(), self.project.clone());
        CheckpointInfo {
            name,
            revision: rev,
        }
    }

    pub fn list_checkpoints(&self) -> Vec<CheckpointInfo> {
        self.checkpoints
            .iter()
            .map(|(name, p)| CheckpointInfo {
                name: name.clone(),
                revision: p.revision,
            })
            .collect()
    }

    pub fn restore_checkpoint(
        &mut self,
        name: &str,
        origin: CommandOrigin,
    ) -> Result<u64, CoreError> {
        let snap = self
            .checkpoints
            .get(name)
            .cloned()
            .ok_or_else(|| CoreError::CheckpointNotFound(name.to_string()))?;
        self.push_undo_snapshot();
        let next_rev = self.project.revision + 1;
        self.project = snap;
        self.project.revision = next_rev;
        self.current_label = format!("Restore checkpoint '{name}'");
        self.redo_stack.clear();
        self.record_activity(origin, self.current_label.clone());
        Ok(self.project.revision)
    }

    pub fn undo(&mut self, origin: CommandOrigin) -> Result<u64, CoreError> {
        let (prev, prev_label) = self
            .undo_stack
            .pop()
            .ok_or_else(|| CoreError::InvalidOperation("nothing to undo".into()))?;
        self.redo_stack
            .push((self.project.clone(), self.current_label.clone()));
        let next_rev = self.project.revision + 1;
        self.project = prev;
        self.project.revision = next_rev;
        self.current_label = prev_label;
        self.record_activity(origin, "Undo".into());
        Ok(self.project.revision)
    }

    pub fn redo(&mut self, origin: CommandOrigin) -> Result<u64, CoreError> {
        let (next, next_label) = self
            .redo_stack
            .pop()
            .ok_or_else(|| CoreError::InvalidOperation("nothing to redo".into()))?;
        self.undo_stack
            .push((self.project.clone(), self.current_label.clone()));
        let next_rev = self.project.revision + 1;
        self.project = next;
        self.project.revision = next_rev;
        self.current_label = next_label;
        self.record_activity(origin, "Redo".into());
        Ok(self.project.revision)
    }

    pub fn dispatch(
        &mut self,
        cmd: Command,
        origin: CommandOrigin,
    ) -> Result<CommandResult, CoreError> {
        let summary = cmd.summary();
        let undoable = cmd.is_undoable();
        // Scrubbing and selection do not change the cut, invalidate a proposal,
        // allocate a full project snapshot or consume an undo step.
        if !undoable {
            apply_command(&mut self.project, cmd, &mut Vec::new())?;
            return Ok(CommandResult {
                revision: self.project.revision,
                created_ids: vec![],
                summary,
            });
        }
        let mut working = self.project.clone();
        let mut created_ids = Vec::new();

        apply_command(&mut working, cmd, &mut created_ids)?;
        for track in self.project.tracks.iter().filter(|t| t.locked) {
            if working
                .find_track(&track.id)
                .is_none_or(|t| t.clips != track.clips)
            {
                return Err(CoreError::TrackLocked(track.name.clone()));
            }
        }

        if undoable {
            self.push_undo_snapshot();
            self.redo_stack.clear();
            self.current_label = summary.clone();
        }
        working.revision = self.project.revision + 1;
        self.project = working;

        if undoable {
            self.record_activity(origin, summary.clone());
        }

        Ok(CommandResult {
            revision: self.project.revision,
            created_ids,
            summary,
        })
    }

    pub(crate) fn commit_review(&mut self, project: Project, label: String) {
        self.push_undo_snapshot();
        self.redo_stack.clear();
        self.project = project;
        self.current_label = label.clone();
        self.record_activity(CommandOrigin::AiAgent, label);
    }

    fn push_undo_snapshot(&mut self) {
        if self.undo_stack.len() >= MAX_UNDO_DEPTH {
            self.undo_stack.remove(0);
        }
        self.undo_stack
            .push((self.project.clone(), self.current_label.clone()));
    }

    fn record_activity(&mut self, origin: CommandOrigin, summary: String) {
        self.activity.push(ActivityEntry {
            revision: self.project.revision,
            origin,
            summary,
        });
        if self.activity.len() > 500 {
            self.activity.drain(0..100);
        }
    }
}

fn apply_command(
    project: &mut Project,
    cmd: Command,
    created_ids: &mut Vec<String>,
) -> Result<(), CoreError> {
    match cmd {
        Command::UpdateProjectSettings { name, settings } => {
            if let Some(n) = name {
                project.name = n;
            }
            if let Some(s) = settings {
                if s.width == 0
                    || s.height == 0
                    || s.width > 8192
                    || s.height > 8192
                    || !(1.0..=240.0).contains(&s.fps)
                    || !(8000..=192000).contains(&s.sample_rate)
                {
                    return Err(CoreError::InvalidOperation(
                        "Invalid resolution, frame rate or sample rate".into(),
                    ));
                }
                project.settings = s;
            }
        }
        Command::ImportMedia { asset } => {
            let id = asset.id.clone();
            if let Some(existing) = project.assets.iter_mut().find(|a| a.id == id) {
                *existing = asset;
            } else {
                project.assets.push(asset);
            }
            created_ids.push(id);
        }
        Command::RemoveMedia { asset_id } => {
            let before = project.assets.len();
            project.assets.retain(|a| a.id != asset_id);
            if project.assets.len() == before {
                return Err(CoreError::AssetNotFound(asset_id));
            }
            for track in &mut project.tracks {
                track.clips.retain(|c| c.asset_id != asset_id);
            }
        }
        Command::AddTrack { name, kind } => {
            let track = Track::new(name, kind);
            created_ids.push(track.id.clone());
            project.tracks.push(track);
        }
        Command::RemoveTrack { track_id } => {
            if project.tracks.len() <= 1 {
                return Err(CoreError::InvalidOperation(
                    "Cannot remove the last remaining track".into(),
                ));
            }
            let Some(pos) = project.tracks.iter().position(|t| t.id == track_id) else {
                return Err(CoreError::TrackNotFound(track_id));
            };
            if project.tracks[pos].locked {
                return Err(CoreError::InvalidOperation(format!(
                    "Unlock {} before removing it",
                    project.tracks[pos].name
                )));
            }
            project.tracks.remove(pos);
        }
        Command::RenameTrack { track_id, name } => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(CoreError::InvalidOperation(
                    "Track name cannot be empty".into(),
                ));
            }
            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            track.name = trimmed.to_string();
        }
        Command::ReorderTrack {
            track_id,
            new_index,
        } => {
            let Some(pos) = project.tracks.iter().position(|t| t.id == track_id) else {
                return Err(CoreError::TrackNotFound(track_id));
            };
            let track = project.tracks.remove(pos);
            let clamped = new_index.min(project.tracks.len());
            project.tracks.insert(clamped, track);
        }
        Command::RenameClip { clip_id, name } => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(CoreError::InvalidOperation(
                    "Clip name cannot be empty".into(),
                ));
            }
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.name = trimmed.to_string();
        }
        Command::SetTrackFlags {
            track_id,
            muted,
            solo,
            locked,
            visible,
        } => {
            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            if let Some(m) = muted {
                track.muted = m;
            }
            if let Some(s) = solo {
                track.solo = s;
            }
            if let Some(l) = locked {
                track.locked = l;
            }
            if let Some(v) = visible {
                track.visible = v;
            }
        }
        Command::AddClip {
            track_id,
            asset_id,
            name,
            timeline_start_us,
            source_in_us,
            duration_us,
            text,
            text_style,
            audio,
        } => {
            let (default_name, default_dur) =
                if asset_id == "title" || asset_id == "subtitle" || asset_id == "adjustment" {
                    let lbl = if asset_id == "adjustment" {
                        "Adjustment Layer"
                    } else if asset_id == "subtitle" {
                        "Caption"
                    } else {
                        "Title"
                    };
                    (lbl.to_string(), 3 * US_PER_SEC)
                } else {
                    let asset = project
                        .find_asset(&asset_id)
                        .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?;
                    (asset.name.clone(), asset.duration_us.max(US_PER_SEC))
                };
            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            if track.locked {
                return Err(CoreError::TrackLocked(track.id.clone()));
            }
            let src_in = source_in_us.unwrap_or(0).max(0);
            let dur = duration_us
                .unwrap_or((default_dur - src_in).max(MIN_CLIP_DURATION_US))
                .max(MIN_CLIP_DURATION_US);
            let mut clip = Clip::new(
                asset_id,
                name.unwrap_or(default_name),
                timeline_start_us.max(0),
                src_in,
                dur,
            );
            clip.text = text;
            clip.text_style = text_style;
            if let Some(audio) = audio {
                clip.audio = audio;
            }
            created_ids.push(clip.id.clone());
            track.clips.push(clip);
            track.sort_clips();
        }
        Command::RemoveClip { clip_id, ripple } => {
            let mut removed: Option<(usize, TimeUs, TimeUs)> = None;
            for (ti, track) in project.tracks.iter_mut().enumerate() {
                if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    let c = track.clips.remove(ci);
                    removed = Some((ti, c.timeline_end_us(), c.duration_us));
                    break;
                }
            }
            let Some((ti, removed_end, removed_dur)) = removed else {
                return Err(CoreError::ClipNotFound(clip_id));
            };
            if ripple {
                let track = &mut project.tracks[ti];
                for c in &mut track.clips {
                    if c.timeline_start_us >= removed_end {
                        c.timeline_start_us = (c.timeline_start_us - removed_dur).max(0);
                    }
                }
                track.sort_clips();
            }
            project.selected_clip_ids.retain(|id| id != &clip_id);
        }
        Command::MoveClip {
            clip_id,
            target_track_id,
            new_timeline_start_us,
        } => {
            let mut found: Option<(usize, Clip)> = None;
            for (ti, track) in project.tracks.iter_mut().enumerate() {
                if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    found = Some((ti, track.clips.remove(ci)));
                    break;
                }
            }
            let Some((orig_ti, mut clip)) = found else {
                return Err(CoreError::ClipNotFound(clip_id));
            };
            clip.timeline_start_us = new_timeline_start_us.max(0);
            let dest_ti = if let Some(tid) = target_track_id {
                project
                    .tracks
                    .iter()
                    .position(|t| t.id == tid)
                    .ok_or(CoreError::TrackNotFound(tid))?
            } else {
                orig_ti
            };
            if project.tracks[dest_ti].locked {
                return Err(CoreError::TrackLocked(project.tracks[dest_ti].id.clone()));
            }
            project.tracks[dest_ti].clips.push(clip);
            project.tracks[dest_ti].sort_clips();
        }
        Command::TrimClip {
            clip_id,
            delta_in_us,
            new_duration_us,
            ripple,
        } => {
            let mut target_info: Option<(usize, usize)> = None;
            for (ti, track) in project.tracks.iter().enumerate() {
                if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    target_info = Some((ti, ci));
                    break;
                }
            }
            let Some((ti, ci)) = target_info else {
                return Err(CoreError::ClipNotFound(clip_id));
            };
            let track = &mut project.tracks[ti];
            let old_end = track.clips[ci].timeline_end_us();

            if let Some(delta) = delta_in_us {
                let c = &mut track.clips[ci];
                let clamped_delta = delta
                    .max(-((c.source_in_us as f64 / c.speed).floor() as TimeUs))
                    .max(-c.timeline_start_us)
                    .min(c.duration_us - MIN_CLIP_DURATION_US);
                c.source_in_us += (clamped_delta as f64 * c.speed).round() as TimeUs;
                c.timeline_start_us = (c.timeline_start_us + clamped_delta).max(0);
                c.duration_us -= clamped_delta;
            }
            if let Some(dur) = new_duration_us {
                track.clips[ci].duration_us = dur.max(MIN_CLIP_DURATION_US);
            }

            let new_end = track.clips[ci].timeline_end_us();
            let end_shift = new_end - old_end;
            if ripple && end_shift != 0 {
                let id_ref = track.clips[ci].id.clone();
                for c in &mut track.clips {
                    if c.id != id_ref && c.timeline_start_us >= old_end {
                        c.timeline_start_us = (c.timeline_start_us + end_shift).max(0);
                    }
                }
            }
            track.sort_clips();
        }
        Command::SplitClip {
            clip_id,
            at_timeline_us,
        } => {
            let mut split_loc: Option<(usize, usize)> = None;
            for (ti, track) in project.tracks.iter().enumerate() {
                if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    split_loc = Some((ti, ci));
                    break;
                }
            }
            let Some((ti, ci)) = split_loc else {
                return Err(CoreError::ClipNotFound(clip_id));
            };
            let track = &mut project.tracks[ti];
            let left = &mut track.clips[ci];
            if at_timeline_us <= left.timeline_start_us + MIN_CLIP_DURATION_US
                || at_timeline_us >= left.timeline_end_us() - MIN_CLIP_DURATION_US
            {
                return Err(CoreError::InvalidOperation(
                    "split point must be strictly inside the clip".into(),
                ));
            }
            let left_dur = at_timeline_us - left.timeline_start_us;
            let right_dur = left.duration_us - left_dur;
            let right_src_in =
                left.source_in_us + ((left_dur as f64) * left.speed).round() as TimeUs;

            let mut right = left.clone();
            right.id = new_id("clp");
            right.timeline_start_us = at_timeline_us;
            right.source_in_us = right_src_in;
            right.duration_us = right_dur;
            // Shift keyframes on right half into its new local coordinate frame
            for kfs in right.keyframes.values_mut() {
                for kf in kfs.iter_mut() {
                    kf.time_us -= left_dur;
                }
                kfs.retain(|kf| kf.time_us >= 0);
            }
            for kfs in left.keyframes.values_mut() {
                kfs.retain(|kf| kf.time_us <= left_dur);
            }

            left.transition_out = None;
            right.transition_in = None;
            left.audio.fade_out_us = 0;
            right.audio.fade_in_us = 0;
            left.duration_us = left_dur;
            created_ids.push(right.id.clone());
            track.clips.push(right);
            track.sort_clips();
        }
        Command::SetClipSpeed { clip_id, speed } => {
            if !speed.is_finite() || speed <= 0.05 || speed > 16.0 {
                return Err(CoreError::InvalidOperation(
                    "speed must be between 0.05 and 16.0".into(),
                ));
            }
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            let ratio = clip.speed / speed;
            clip.speed = speed;
            clip.duration_us = ((clip.duration_us as f64) * ratio)
                .round()
                .max(MIN_CLIP_DURATION_US as f64) as TimeUs;
        }
        Command::UpdateTransform { clip_id, transform } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.transform = transform;
        }
        Command::UpdateColor { clip_id, color } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.color = color;
        }
        Command::UpdateAudio { clip_id, audio } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.audio = audio;
        }
        Command::AddEffect {
            clip_id,
            kind,
            params,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            let id = new_id("fx");
            created_ids.push(id.clone());
            clip.effects.push(Effect {
                id,
                kind,
                enabled: true,
                params,
            });
        }
        Command::RemoveEffect { clip_id, effect_id } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.effects.retain(|e| e.id != effect_id);
        }
        Command::SetKeyframe {
            clip_id,
            property,
            local_time_us,
            value,
            easing,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            let entry = clip.keyframes.entry(property).or_default();
            if let Some(existing) = entry.iter_mut().find(|k| k.time_us == local_time_us) {
                existing.value = value;
                existing.easing = easing;
            } else {
                entry.push(Keyframe {
                    time_us: local_time_us,
                    value,
                    easing,
                });
                entry.sort_by_key(|k| k.time_us);
            }
        }
        Command::AddMarker {
            time_us,
            label,
            color,
        } => {
            let id = new_id("mrk");
            created_ids.push(id.clone());
            project.markers.push(Marker {
                id,
                time_us: time_us.max(0),
                label,
                color: color.unwrap_or_else(|| "#3b82f6".into()),
            });
            project.markers.sort_by_key(|m| m.time_us);
        }
        Command::RemoveMarker { marker_id } => {
            project.markers.retain(|m| m.id != marker_id);
        }
        Command::SetPlayhead { time_us } => {
            project.playhead_us = time_us.max(0);
        }
        Command::SetSelection { clip_ids } => {
            project.selected_clip_ids = clip_ids;
        }
        Command::SetInOut {
            in_point_us,
            out_point_us,
        } => {
            project.in_point_us = in_point_us.map(|t| t.max(0));
            project.out_point_us = out_point_us.map(|t| t.max(0));
            if let (Some(i), Some(o)) = (project.in_point_us, project.out_point_us) {
                if o < i {
                    project.out_point_us = Some(i);
                }
            }
        }
        Command::SetUseProxies { enabled } => {
            project.use_proxies = enabled;
        }
        Command::SetAssetProxy {
            asset_id,
            proxy_path,
        } => {
            let asset = project
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id))?;
            asset.proxy_path = proxy_path;
        }
        Command::SetTrackAudio {
            track_id,
            gain,
            pan,
            targeted,
            sync_lock,
        } => {
            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            if let Some(g) = gain {
                track.gain = g.clamp(0.0, 4.0);
            }
            if let Some(p) = pan {
                track.pan = p.clamp(-1.0, 1.0);
            }
            if let Some(t) = targeted {
                track.targeted = t;
            }
            if let Some(s) = sync_lock {
                track.sync_lock = s;
            }
        }
        Command::SetClipEnabled { clip_id, enabled } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.enabled = enabled;
        }
        Command::SetClipBlendMode {
            clip_id,
            blend_mode,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.blend_mode = blend_mode;
        }
        Command::SetClipLabel {
            clip_id,
            label_color,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.label_color = label_color;
        }
        Command::SlipClip {
            clip_id,
            delta_source_in_us,
        } => {
            let mut found_asset_dur: Option<TimeUs> = None;
            for track in &project.tracks {
                if let Some(c) = track.clips.iter().find(|c| c.id == clip_id) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    found_asset_dur = project.find_asset(&c.asset_id).map(|a| a.duration_us);
                    break;
                }
            }
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            let max_src_in = found_asset_dur
                .map(|d| (d - ((clip.duration_us as f64) * clip.speed).round() as TimeUs).max(0))
                .unwrap_or(TimeUs::MAX / 2);
            clip.source_in_us = (clip.source_in_us + delta_source_in_us).clamp(0, max_src_in);
        }
        Command::RollEdit {
            left_clip_id,
            right_clip_id,
            delta_us,
        } => {
            let mut loc: Option<(usize, usize, usize)> = None;
            for (ti, track) in project.tracks.iter().enumerate() {
                if let (Some(li), Some(ri)) = (
                    track.clips.iter().position(|c| c.id == left_clip_id),
                    track.clips.iter().position(|c| c.id == right_clip_id),
                ) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    loc = Some((ti, li, ri));
                    break;
                }
            }
            let Some((ti, li, ri)) = loc else {
                return Err(CoreError::InvalidOperation(
                    "roll edit clips must be on the same track".into(),
                ));
            };
            let track = &mut project.tracks[ti];
            let min_delta = -(track.clips[li].duration_us - MIN_CLIP_DURATION_US);
            let max_delta =
                (track.clips[ri].duration_us - MIN_CLIP_DURATION_US).min(TimeUs::MAX / 4);
            let clamped = delta_us
                .max(min_delta)
                .max(-track.clips[ri].source_in_us)
                .min(max_delta);
            track.clips[li].duration_us += clamped;
            track.clips[ri].timeline_start_us += clamped;
            track.clips[ri].source_in_us = (track.clips[ri].source_in_us + clamped).max(0);
            track.clips[ri].duration_us -= clamped;
            track.sort_clips();
        }
        Command::RateStretchClip {
            clip_id,
            new_duration_us,
        } => {
            let target_dur = new_duration_us.max(MIN_CLIP_DURATION_US);
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            let source_span = (clip.duration_us as f64) * clip.speed;
            let new_speed = (source_span / target_dur as f64).clamp(0.05, 16.0);
            clip.speed = new_speed;
            clip.duration_us = target_dur;
        }
        Command::DuplicateClip {
            clip_id,
            target_track_id,
            new_timeline_start_us,
        } => {
            let mut found: Option<(usize, Clip)> = None;
            for (ti, track) in project.tracks.iter().enumerate() {
                if let Some(c) = track.clips.iter().find(|c| c.id == clip_id) {
                    found = Some((ti, c.clone()));
                    break;
                }
            }
            let Some((orig_ti, mut dup)) = found else {
                return Err(CoreError::ClipNotFound(clip_id));
            };
            dup.id = new_id("clp");
            dup.timeline_start_us = new_timeline_start_us.max(0);
            let dest_ti = if let Some(tid) = target_track_id {
                project
                    .tracks
                    .iter()
                    .position(|t| t.id == tid)
                    .ok_or(CoreError::TrackNotFound(tid))?
            } else {
                orig_ti
            };
            if project.tracks[dest_ti].locked {
                return Err(CoreError::TrackLocked(project.tracks[dest_ti].id.clone()));
            }
            created_ids.push(dup.id.clone());
            project.tracks[dest_ti].clips.push(dup);
            project.tracks[dest_ti].sort_clips();
        }
        Command::RemoveKeyframe {
            clip_id,
            property,
            local_time_us,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            if let Some(kfs) = clip.keyframes.get_mut(&property) {
                kfs.retain(|k| (k.time_us - local_time_us).abs() > 16_667);
                if kfs.is_empty() {
                    clip.keyframes.remove(&property);
                }
            }
        }
        Command::InsertClip {
            track_id,
            asset_id,
            timeline_start_us,
            source_in_us,
            duration_us,
            ripple,
        } => {
            let asset = project
                .find_asset(&asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id.clone()))?
                .clone();
            let src_in = source_in_us.unwrap_or(0).max(0);
            let dur = duration_us
                .unwrap_or((asset.duration_us - src_in).max(MIN_CLIP_DURATION_US))
                .max(MIN_CLIP_DURATION_US);
            let start = timeline_start_us.max(0);
            let end = start + dur;

            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            if track.locked {
                return Err(CoreError::TrackLocked(track.id.clone()));
            }

            if ripple {
                // Insert edit: split any clip spanning `start`, shift all clips >= `start` right by `dur`.
                let mut extra_clips = Vec::new();
                for c in &mut track.clips {
                    if c.timeline_start_us < start && c.timeline_end_us() > start {
                        let left_dur = start - c.timeline_start_us;
                        let right_dur = c.duration_us - left_dur;
                        let mut right = c.clone();
                        right.id = new_id("clp");
                        right.timeline_start_us = start + dur;
                        right.source_in_us += ((left_dur as f64) * c.speed).round() as TimeUs;
                        right.duration_us = right_dur;
                        c.duration_us = left_dur;
                        extra_clips.push(right);
                    } else if c.timeline_start_us >= start {
                        c.timeline_start_us += dur;
                    }
                }
                track.clips.extend(extra_clips);
            } else {
                // Overwrite edit: trim or remove overlapping ranges in [start, end).
                let mut rebuilt = Vec::with_capacity(track.clips.len() + 2);
                for mut c in track.clips.drain(..) {
                    let cs = c.timeline_start_us;
                    let ce = c.timeline_end_us();
                    if ce <= start || cs >= end {
                        rebuilt.push(c);
                    } else if cs < start && ce > end {
                        let right_offset = end - cs;
                        let mut right = c.clone();
                        right.id = new_id("clp");
                        right.timeline_start_us = end;
                        right.source_in_us += ((right_offset as f64) * c.speed).round() as TimeUs;
                        right.duration_us = ce - end;
                        c.duration_us = start - cs;
                        rebuilt.push(c);
                        rebuilt.push(right);
                    } else if cs < start {
                        c.duration_us = (start - cs).max(MIN_CLIP_DURATION_US);
                        rebuilt.push(c);
                    } else if ce > end {
                        let delta = end - cs;
                        c.timeline_start_us = end;
                        c.source_in_us += ((delta as f64) * c.speed).round() as TimeUs;
                        c.duration_us = (ce - end).max(MIN_CLIP_DURATION_US);
                        rebuilt.push(c);
                    }
                }
                track.clips = rebuilt;
            }

            let clip = Clip::new(asset.id, asset.name, start, src_in, dur);
            created_ids.push(clip.id.clone());
            track.clips.push(clip);
            track.sort_clips();
        }
        Command::RelinkMedia { asset_id, new_path } => {
            let asset = project
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id))?;
            asset.path = new_path;
            asset.offline = false;
            asset.offline = false;
        }
        Command::UpdateClipCrop { clip_id, crop } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            clip.crop = crop;
        }
        Command::SetClipTransition {
            clip_id,
            edge,
            transition,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            if edge == "out" {
                clip.transition_out = transition;
            } else {
                clip.transition_in = transition;
            }
        }
        Command::UpdateClipText {
            clip_id,
            text,
            style,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            if text.is_some() {
                clip.text = text;
            }
            if style.is_some() {
                clip.text_style = style;
            }
        }
        Command::UpdateEffect {
            clip_id,
            effect_id,
            enabled,
            params,
        } => {
            let clip = project
                .find_clip_mut(&clip_id)
                .ok_or_else(|| CoreError::ClipNotFound(clip_id))?;
            if let Some(fx) = clip.effects.iter_mut().find(|e| e.id == effect_id) {
                if let Some(en) = enabled {
                    fx.enabled = en;
                }
                if let Some(p) = params {
                    fx.params = p;
                }
            }
        }
        Command::SlideClip { clip_id, delta_us } => {
            let mut loc: Option<(usize, usize)> = None;
            for (ti, track) in project.tracks.iter().enumerate() {
                if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
                    if track.locked {
                        return Err(CoreError::TrackLocked(track.id.clone()));
                    }
                    loc = Some((ti, ci));
                    break;
                }
            }
            let Some((ti, ci)) = loc else {
                return Err(CoreError::ClipNotFound(clip_id));
            };
            let track = &mut project.tracks[ti];
            let mut clamped = delta_us;
            if clamped < 0 {
                let min_start = -track.clips[ci].timeline_start_us;
                clamped = clamped.max(min_start);
                if ci > 0 {
                    let prev_min = -(track.clips[ci - 1].duration_us - MIN_CLIP_DURATION_US);
                    clamped = clamped.max(prev_min);
                }
            } else if clamped > 0 && ci + 1 < track.clips.len() {
                let next_max = track.clips[ci + 1].duration_us - MIN_CLIP_DURATION_US;
                clamped = clamped.min(next_max);
            }
            let old_start = track.clips[ci].timeline_start_us;
            let old_end = track.clips[ci].timeline_end_us();
            track.clips[ci].timeline_start_us = (old_start + clamped).max(0);
            if ci > 0 && (track.clips[ci - 1].timeline_end_us() - old_start).abs() <= 50_000 {
                track.clips[ci - 1].duration_us =
                    (track.clips[ci - 1].duration_us + clamped).max(MIN_CLIP_DURATION_US);
            }
            if ci + 1 < track.clips.len()
                && (track.clips[ci + 1].timeline_start_us - old_end).abs() <= 50_000
            {
                let next = &mut track.clips[ci + 1];
                next.timeline_start_us = (next.timeline_start_us + clamped).max(0);
                next.source_in_us = (next.source_in_us + clamped).max(0);
                next.duration_us = (next.duration_us - clamped).max(MIN_CLIP_DURATION_US);
            }
            track.sort_clips();
        }
        Command::LinkClips {
            clip_a_id,
            clip_b_id,
        } => {
            if let Some(a) = project.find_clip_mut(&clip_a_id) {
                a.linked_clip_id = Some(clip_b_id.clone());
            }
            if let Some(b) = project.find_clip_mut(&clip_b_id) {
                b.linked_clip_id = Some(clip_a_id);
            }
        }
        Command::UnlinkClip { clip_id } => {
            let partner = project
                .find_clip(&clip_id)
                .and_then(|(_, c)| c.linked_clip_id.clone());
            if let Some(c) = project.find_clip_mut(&clip_id) {
                c.linked_clip_id = None;
            }
            if let Some(pid) = partner {
                if let Some(p) = project.find_clip_mut(&pid) {
                    p.linked_clip_id = None;
                }
            }
        }
        Command::LiftRange {
            start_us,
            end_us,
            track_ids,
        } => {
            apply_range_cut(project, start_us, end_us, &track_ids, false)?;
        }
        Command::ExtractRange {
            start_us,
            end_us,
            track_ids,
        } => {
            apply_range_cut(project, start_us, end_us, &track_ids, true)?;
        }
        Command::SetTrackEq { track_id, eq } => {
            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            track.eq = eq;
        }
        Command::SetTranscript { segments } => {
            project.transcripts = segments;
        }
        Command::Batch { commands, .. } => {
            for sub in commands {
                apply_command(project, sub, created_ids)?;
            }
        }
    }
    Ok(())
}

fn apply_range_cut(
    project: &mut Project,
    start_us: TimeUs,
    end_us: TimeUs,
    track_ids: &[String],
    ripple: bool,
) -> Result<(), CoreError> {
    let s = start_us.max(0);
    let e = end_us.max(s);
    let span = e - s;
    if span <= 0 {
        return Err(CoreError::InvalidOperation(
            "range end must be strictly after start".into(),
        ));
    }
    for track in &mut project.tracks {
        if track.locked {
            continue;
        }
        if !track_ids.is_empty() && !track_ids.iter().any(|id| id == &track.id) {
            continue;
        }
        let mut rebuilt = Vec::with_capacity(track.clips.len() + 2);
        for mut c in track.clips.drain(..) {
            let cs = c.timeline_start_us;
            let ce = c.timeline_end_us();
            if ce <= s {
                rebuilt.push(c);
            } else if cs >= e {
                if ripple {
                    c.timeline_start_us = (cs - span).max(0);
                }
                rebuilt.push(c);
            } else if cs < s && ce > e {
                let right_offset = e - cs;
                let mut right = c.clone();
                right.id = new_id("clp");
                right.timeline_start_us = if ripple { s } else { e };
                right.source_in_us += ((right_offset as f64) * c.speed).round() as TimeUs;
                right.duration_us = ce - e;
                c.duration_us = s - cs;
                rebuilt.push(c);
                rebuilt.push(right);
            } else if cs < s {
                c.duration_us = (s - cs).max(MIN_CLIP_DURATION_US);
                rebuilt.push(c);
            } else if ce > e {
                let delta = e - cs;
                c.timeline_start_us = if ripple { s } else { e };
                c.source_in_us += ((delta as f64) * c.speed).round() as TimeUs;
                c.duration_us = (ce - e).max(MIN_CLIP_DURATION_US);
                rebuilt.push(c);
            }
        }
        track.clips = rebuilt;
        track.sort_clips();
    }
    Ok(())
}
