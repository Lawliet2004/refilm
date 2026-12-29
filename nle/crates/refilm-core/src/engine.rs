use crate::commands::{
    ActivityEntry, CheckpointInfo, Command, CommandOrigin, CommandResult, HistoryEntry, RampPoint,
};
use crate::model::{
    new_id, Angle, Clip, Easing, Effect, Keyframe, Marker, MediaKind, Multicam, Plugin, Project,
    Track, TrackKind, MAX_RAMP, MIN_RAMP, PLUGIN_PARAMS, RAMP,
};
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
        repair_links(&mut working);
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

/// Animation is anchored to the media, so a cut shifts it. Keyframes outside
/// the clip are kept: they still shape the curve inside it, and return when the
/// edge is dragged back out.
fn shift_keyframes(clip: &mut Clip, by: TimeUs) {
    for key in clip.keyframes.values_mut().flatten() {
        key.time_us -= by;
    }
}

/// Remove `by` from the start of a clip and keep its end in place.
fn cut_head(clip: &mut Clip, by: TimeUs) {
    clip.source_in_us = clip.source_us_at(by);
    clip.timeline_start_us += by;
    clip.duration_us = (clip.duration_us - by).max(MIN_CLIP_DURATION_US);
    shift_keyframes(clip, by);
    clip.transition_in = None;
    clip.audio.fade_in_us = 0;
}

fn cut_tail(clip: &mut Clip, duration: TimeUs) {
    clip.duration_us = duration.max(MIN_CLIP_DURATION_US);
    clip.transition_out = None;
    clip.audio.fade_out_us = 0;
}

/// The part of `clip` after local time `at`, as a new clip.
fn right_half(clip: &Clip, at: TimeUs) -> Clip {
    let mut right = clip.clone();
    right.id = new_id("clp");
    cut_head(&mut right, at);
    right
}

/// A link is a pair. Anything one-sided is left over from a cut or a deletion.
fn repair_links(project: &mut Project) {
    let links: HashMap<String, String> = project
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .filter_map(|c| Some((c.id.clone(), c.linked_clip_id.clone()?)))
        .collect();
    if links.is_empty() {
        return;
    }
    for clip in project.tracks.iter_mut().flat_map(|t| &mut t.clips) {
        if let Some(other) = &clip.linked_clip_id {
            if links.get(other) != Some(&clip.id) {
                clip.linked_clip_id = None;
            }
        }
    }
}

fn locate(project: &Project, clip_id: &str) -> Result<(usize, usize), CoreError> {
    for (ti, track) in project.tracks.iter().enumerate() {
        if let Some(ci) = track.clips.iter().position(|c| c.id == clip_id) {
            if track.locked {
                return Err(CoreError::TrackLocked(track.id.clone()));
            }
            return Ok((ti, ci));
        }
    }
    Err(CoreError::ClipNotFound(clip_id.to_string()))
}

/// Source media available from `source_in_us`, in timeline time. Stills, titles
/// and held frames have no limit.
fn longest_duration(project: &Project, clip: &Clip) -> TimeUs {
    match project.find_asset(&clip.asset_id) {
        Some(a) if a.kind != MediaKind::Image && a.duration_us > 0 && !clip.freeze => {
            let room = if clip.reverse {
                -clip.source_in_us
            } else {
                a.duration_us - clip.source_in_us
            };
            (clip.local_for_offset(room as f64).floor() as TimeUs).max(MIN_CLIP_DURATION_US)
        }
        _ => TimeUs::MAX / 4,
    }
}

/// How far the start can move left before the source runs out.
fn head_room(project: &Project, clip: &Clip) -> TimeUs {
    if clip.freeze {
        return TimeUs::MAX / 4;
    }
    let before = if clip.reverse {
        match project.find_asset(&clip.asset_id) {
            Some(a) if a.kind != MediaKind::Image && a.duration_us > 0 => {
                (a.duration_us - clip.source_in_us).max(0)
            }
            _ => return TimeUs::MAX / 4,
        }
    } else {
        -clip.source_in_us
    };
    (-clip.local_for_offset(before as f64)).floor() as TimeUs
}

/// The linked partner, while both halves still cover the same stretch of time.
/// Trims, slips and speed changes apply to the pair.
fn paired(project: &Project, ti: usize, ci: usize) -> Option<(usize, usize)> {
    let clip = &project.tracks[ti].clips[ci];
    let (pt, pc) = locate(project, clip.linked_clip_id.as_deref()?).ok()?;
    let other = &project.tracks[pt].clips[pc];
    (pt != ti
        && other.timeline_start_us == clip.timeline_start_us
        && other.duration_us == clip.duration_us
        && other.speed == clip.speed
        && other.reverse == clip.reverse
        && other.ramp() == clip.ramp())
    .then_some((pt, pc))
}

fn accepts(track: &Track, from: &Track, clip: &Clip) -> Result<(), CoreError> {
    let generated = clip.text.is_some() || clip.asset_id == "adjustment";
    if track.kind == from.kind
        || (generated && track.kind != TrackKind::Audio && from.kind != TrackKind::Audio)
    {
        return Ok(());
    }
    Err(CoreError::InvalidOperation(format!(
        "{} cannot hold this kind of clip",
        track.name
    )))
}

fn close_or_open(track: &mut Track, from: TimeUs, delta: TimeUs, except: Option<&str>) {
    for c in &mut track.clips {
        if c.timeline_start_us >= from && Some(c.id.as_str()) != except {
            c.timeline_start_us = (c.timeline_start_us + delta).max(0);
        }
    }
}

/// Ripples on the main video track carry the sync-locked tracks with them, so
/// titles, music and effects keep their place against the picture. A track only
/// closes up as far as its own gap allows.
fn ripple_synced(
    project: &mut Project,
    source: usize,
    from: TimeUs,
    delta: TimeUs,
    skip: Option<&str>,
) {
    let main = project
        .tracks
        .iter()
        .position(|t| t.kind == TrackKind::Video);
    if main != Some(source) || delta == 0 {
        return;
    }
    for (ti, track) in project.tracks.iter_mut().enumerate() {
        if ti == source
            || track.locked
            || !track.sync_lock
            || skip.is_some_and(|id| track.clips.iter().any(|c| c.id == id))
        {
            continue;
        }
        let Some(first) = track
            .clips
            .iter()
            .map(|c| c.timeline_start_us)
            .filter(|s| *s >= from)
            .min()
        else {
            continue;
        };
        let before = track
            .clips
            .iter()
            .filter(|c| c.timeline_start_us < from)
            .map(|c| c.timeline_end_us())
            .max()
            .unwrap_or(0);
        close_or_open(track, from, delta.max((before - first).min(0)), None);
    }
}

/// After a clip grows, move later clips only as far as needed to stay clear.
fn push_overlap(track: &mut Track, clip_id: &str, old_end: TimeUs) {
    let Some(end) = track
        .clips
        .iter()
        .find(|c| c.id == clip_id)
        .map(|c| c.timeline_end_us())
    else {
        return;
    };
    let next = track
        .clips
        .iter()
        .filter(|c| c.id != clip_id && c.timeline_start_us >= old_end)
        .map(|c| c.timeline_start_us)
        .min();
    if let Some(next) = next.filter(|n| *n < end) {
        close_or_open(track, old_end, end - next, Some(clip_id));
    }
}

/// Change speed and scale everything timed inside the clip with it.
fn retime(clip: &mut Clip, speed: f64) {
    let ratio = clip.speed / speed;
    let scale = |us: TimeUs| (us as f64 * ratio).round() as TimeUs;
    clip.speed = speed;
    clip.duration_us = scale(clip.duration_us).max(MIN_CLIP_DURATION_US);
    for key in clip.keyframes.values_mut().flatten() {
        key.time_us = scale(key.time_us);
    }
}

fn set_speed(project: &mut Project, ti: usize, ci: usize, speed: f64) {
    let pair = paired(project, ti, ci);
    for (t, c) in std::iter::once((ti, ci)).chain(pair) {
        let clip = &mut project.tracks[t].clips[c];
        let (id, old_end) = (clip.id.clone(), clip.timeline_end_us());
        retime(clip, speed);
        push_overlap(&mut project.tracks[t], &id, old_end);
    }
}

/// The speed curve decides the duration, so it has its own command.
fn check_animatable(property: &str) -> Result<(), CoreError> {
    if property == RAMP {
        return Err(CoreError::InvalidOperation(
            "Use set_speed_ramp to vary the speed".into(),
        ));
    }
    Ok(())
}

/// Reverse a curve in time. Each stretch keeps its shape.
fn mirror_ramp(keys: &mut [Keyframe], duration: TimeUs) {
    let easings: Vec<Easing> = keys.iter().map(|k| k.easing).collect();
    keys.reverse();
    let last = keys.len() - 1;
    for (i, key) in keys.iter_mut().enumerate() {
        key.time_us = duration - key.time_us;
        key.easing = match easings[last.saturating_sub(i + 1)] {
            Easing::EaseIn => Easing::EaseOut,
            Easing::EaseOut => Easing::EaseIn,
            other => other,
        };
    }
}

/// Animation that follows the picture rather than the clip.
const MASK_KEYS: &str = "mask.";

fn set_ramp(clip: &mut Clip, points: &[RampPoint]) {
    let before = clip.clone();
    let span = clip.source_offset(clip.duration_us as f64).abs();
    let old = clip.duration_us as f64;
    clip.keyframes.remove(RAMP);
    let keys = |length: f64| {
        let mut keys: Vec<Keyframe> = points
            .iter()
            .map(|p| Keyframe {
                time_us: (p.at * length).round() as TimeUs,
                value: p.speed as f32,
                easing: Easing::EaseInOut,
            })
            .collect();
        keys.sort_by_key(|k| k.time_us);
        keys.dedup_by_key(|k| k.time_us);
        keys
    };
    // Measure the curve over a unit clip, then fit it to the media it must play.
    const UNIT: f64 = 1e9;
    let mut length = span / clip.speed;
    if !points.is_empty() {
        clip.keyframes.insert(RAMP.into(), keys(UNIT));
        length = span * UNIT / clip.source_offset(UNIT).abs();
        clip.keyframes.insert(RAMP.into(), keys(length));
    }
    clip.duration_us = (length.round() as TimeUs).max(MIN_CLIP_DURATION_US);
    // Other animation keeps its place along the clip.
    let ratio = clip.duration_us as f64 / old;
    let timing = clip.clone();
    for (name, keys) in &mut clip.keyframes {
        if name.starts_with(MASK_KEYS) {
            // A mask belongs to what it covers, so it stays with that moment.
            for key in keys {
                let offset = before.source_offset(key.time_us as f64);
                key.time_us = timing.local_for_offset(offset).round() as TimeUs;
            }
        } else if name != RAMP {
            for key in keys {
                key.time_us = (key.time_us as f64 * ratio).round() as TimeUs;
            }
        }
    }
}

fn create_multicam(
    project: &mut Project,
    created_ids: &mut Vec<String>,
    name: String,
    angles: Vec<Angle>,
    (track_id, audio_track_id): (&str, Option<&str>),
    audio_asset_id: Option<&str>,
    start: TimeUs,
) -> Result<(), CoreError> {
    let invalid = |text: &str| Err(CoreError::InvalidOperation(text.into()));
    if !(2..=9).contains(&angles.len()) {
        return invalid("Choose between two and nine cameras");
    }
    // Only the stretch every camera recorded can be switched freely.
    let (mut from, mut to) = (TimeUs::MIN, TimeUs::MAX);
    for (i, angle) in angles.iter().enumerate() {
        let asset = project
            .find_asset(&angle.asset_id)
            .ok_or_else(|| CoreError::AssetNotFound(angle.asset_id.clone()))?;
        if asset.kind != MediaKind::Video {
            return invalid("Every camera must be a video");
        }
        if angles[..i].iter().any(|a| a.asset_id == angle.asset_id) {
            return invalid("Each camera can be used once");
        }
        from = from.max(-angle.offset_us);
        to = to.min(asset.duration_us - angle.offset_us);
    }
    if to - from < US_PER_SEC / 2 {
        return invalid("These recordings do not overlap");
    }
    let place = |project: &mut Project, track_id: &str, angle: &Angle, group: Option<&str>| {
        let asset = project.find_asset(&angle.asset_id).cloned();
        let track = project
            .find_track_mut(track_id)
            .ok_or_else(|| CoreError::TrackNotFound(track_id.into()))?;
        if track.locked {
            return Err(CoreError::TrackLocked(track.id.clone()));
        }
        let sound = group.is_none();
        let fits = if sound {
            track.kind == TrackKind::Audio && asset.is_some_and(|a| a.has_audio)
        } else {
            track.kind == TrackKind::Video
        };
        if !fits {
            return Err(CoreError::InvalidOperation(format!(
                "{} cannot hold this kind of clip",
                track.name
            )));
        }
        clear_range(track, start, start + to - from);
        let mut clip = Clip::new(
            &angle.asset_id,
            if sound { &angle.name } else { &name },
            start,
            from + angle.offset_us,
            to - from,
        );
        clip.multicam_id = group.map(str::to_owned);
        let id = clip.id.clone();
        track.clips.push(clip);
        track.sort_clips();
        Ok(id)
    };
    let group = new_id("cam");
    let picture = place(project, track_id, &angles[0], Some(&group))?;
    if let (Some(track), Some(asset)) = (audio_track_id, audio_asset_id) {
        let angle = angles
            .iter()
            .find(|a| a.asset_id == asset)
            .ok_or_else(|| CoreError::AssetNotFound(asset.into()))?;
        let sound = place(project, track, angle, None)?;
        // One recording carries the sound all the way through.
        if let Some(clip) = project.find_clip_mut(&picture) {
            clip.audio.muted = true;
            clip.linked_clip_id = Some(sound.clone());
        }
        if let Some(clip) = project.find_clip_mut(&sound) {
            clip.linked_clip_id = Some(picture.clone());
        }
    }
    project.multicams.push(Multicam {
        id: group,
        name,
        angles,
    });
    created_ids.push(picture);
    Ok(())
}

fn switch_angle(
    project: &mut Project,
    created_ids: &mut Vec<String>,
    clip_id: &str,
    asset_id: &str,
    at: Option<TimeUs>,
) -> Result<(), CoreError> {
    let (ti, ci) = locate(project, clip_id)?;
    let clip = &project.tracks[ti].clips[ci];
    if clip.asset_id == asset_id {
        return Ok(());
    }
    let group = project
        .multicams
        .iter()
        .find(|m| Some(&m.id) == clip.multicam_id.as_ref())
        .ok_or_else(|| CoreError::InvalidOperation("This is not a multicam clip".into()))?;
    let offset = |id: &str| group.angles.iter().find(|a| a.asset_id == id);
    let (Some(old), Some(new)) = (offset(&clip.asset_id), offset(asset_id)) else {
        return Err(CoreError::AssetNotFound(asset_id.into()));
    };
    let shift = new.offset_us - old.offset_us;
    let near = MIN_CLIP_DURATION_US;
    let inside =
        at.filter(|t| *t > clip.timeline_start_us + near && *t < clip.timeline_end_us() - near);
    let mut part = clip.clone();
    if let Some(at) = inside {
        cut_head(&mut part, at - clip.timeline_start_us);
    }
    let (low, high) = part.source_range();
    let length = project.find_asset(asset_id).map_or(0, |a| a.duration_us);
    // A frame of tolerance, since cameras start at slightly different moments.
    if low + shift < -50_000 || high + shift > length + 50_000 {
        return Err(CoreError::InvalidOperation(format!(
            "{} was not recording here",
            new.name
        )));
    }
    let target = match inside {
        Some(at) => {
            let right = split_at(project, clip_id, at)?;
            // The sound stays in one piece, so it no longer pairs with one part.
            for clip in project.tracks.iter_mut().flat_map(|t| &mut t.clips) {
                if clip.id == clip_id || clip.linked_clip_id.as_deref() == Some(clip_id) {
                    clip.linked_clip_id = None;
                }
            }
            created_ids.push(right.clone());
            right
        }
        None => clip_id.to_string(),
    };
    if let Some(clip) = project.find_clip_mut(&target) {
        clip.asset_id = asset_id.to_string();
        clip.source_in_us = (clip.source_in_us + shift).clamp(0, length);
    }
    Ok(())
}

fn check_plugin(plugin: &Plugin) -> Result<(), CoreError> {
    let plain = |s: &str| {
        !s.is_empty()
            && s.len() <= 64
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    let shader_name = |s: &str| {
        s.len() <= 32
            && s.starts_with(|c: char| c.is_ascii_alphabetic())
            && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && !matches!(s, "time" | "size")
    };
    let problem = if !plain(&plugin.id) || plugin.name.trim().is_empty() || plugin.name.len() > 60 {
        "A plugin needs a short name and an id made of letters, digits, dots and dashes"
    } else if plugin.code.trim().is_empty() || plugin.code.len() > 65_536 {
        "The plugin code must be between 1 byte and 64 KB"
    } else if plugin.params.len() > PLUGIN_PARAMS {
        "A plugin can have up to eight settings"
    } else if plugin.params.iter().any(|p| {
        !shader_name(&p.id)
            || !(p.min.is_finite() && p.max.is_finite() && p.min < p.max)
            || !(p.min..=p.max).contains(&p.default)
    }) {
        "A plugin setting needs an id, a range and a default inside it"
    } else {
        return Ok(());
    };
    Err(CoreError::InvalidOperation(problem.into()))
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
            let src_in = source_in_us.unwrap_or(0).max(0);
            let media_limit = longest_duration(project, &Clip::new(&asset_id, "", 0, src_in, 0));
            let track = project
                .find_track_mut(&track_id)
                .ok_or_else(|| CoreError::TrackNotFound(track_id))?;
            if track.locked {
                return Err(CoreError::TrackLocked(track.id.clone()));
            }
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
            clip.duration_us = clip.duration_us.min(media_limit);
            created_ids.push(clip.id.clone());
            track.clips.push(clip);
            track.sort_clips();
        }
        Command::PasteClip {
            track_id,
            timeline_start_us,
            clip,
        } => {
            let mut clip = *clip;
            let source = project.find_asset(&clip.asset_id);
            let generated = clip.text.is_some() || clip.asset_id == "adjustment";
            if source.is_none() && !generated {
                return Err(CoreError::InvalidOperation(format!(
                    "The media for {} is no longer in this project",
                    clip.name
                )));
            }
            let kind = source.map(|a| a.kind);
            let sound = source.is_some_and(|a| a.has_audio);
            if !(clip.speed >= 0.05 && clip.speed <= 16.0) {
                return Err(CoreError::InvalidOperation("Invalid clip speed".into()));
            }
            clip.source_in_us = clip.source_in_us.max(0);
            clip.duration_us = clip
                .duration_us
                .min(longest_duration(project, &clip))
                .max(MIN_CLIP_DURATION_US);
            clip.id = new_id("clp");
            clip.linked_clip_id = None;
            clip.timeline_start_us = timeline_start_us.max(0);
            let track = project
                .find_track_mut(&track_id)
                .ok_or(CoreError::TrackNotFound(track_id))?;
            if track.locked {
                return Err(CoreError::TrackLocked(track.id.clone()));
            }
            let fits = match track.kind {
                TrackKind::Audio => sound,
                TrackKind::Video => kind != Some(MediaKind::Audio),
                TrackKind::Subtitle => generated,
            };
            if !fits {
                return Err(CoreError::InvalidOperation(format!(
                    "{} cannot hold this kind of clip",
                    track.name
                )));
            }
            created_ids.push(clip.id.clone());
            track.clips.push(clip);
            track.sort_clips();
        }
        Command::RemoveClip { clip_id, ripple } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let gone = project.tracks[ti].clips.remove(ci);
            if ripple {
                let (end, delta) = (gone.timeline_end_us(), -gone.duration_us);
                close_or_open(&mut project.tracks[ti], end, delta, None);
                // Deleting a linked pair sends both halves. Each closes its own
                // track, and the first one carries everything else.
                let partner = gone.linked_clip_id.as_deref();
                if partner.is_none_or(|id| project.find_clip(id).is_some()) {
                    ripple_synced(project, ti, end, delta, partner);
                }
                project.tracks[ti].sort_clips();
            }
            project.selected_clip_ids.retain(|id| id != &clip_id);
        }
        Command::MoveClip {
            clip_id,
            target_track_id,
            new_timeline_start_us,
        } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let dest = match target_track_id {
                Some(id) => project
                    .tracks
                    .iter()
                    .position(|t| t.id == id)
                    .ok_or(CoreError::TrackNotFound(id))?,
                None => ti,
            };
            if project.tracks[dest].locked {
                return Err(CoreError::TrackLocked(project.tracks[dest].id.clone()));
            }
            accepts(
                &project.tracks[dest],
                &project.tracks[ti],
                &project.tracks[ti].clips[ci],
            )?;
            let mut clip = project.tracks[ti].clips.remove(ci);
            let start = new_timeline_start_us.max(0);
            let delta = start - clip.timeline_start_us;
            clip.timeline_start_us = start;
            let partner = clip.linked_clip_id.clone().filter(|_| delta != 0);
            project.tracks[dest].clips.push(clip);
            project.tracks[dest].sort_clips();
            // The other half of a linked pair keeps its offset.
            if let Some((pt, pc)) = partner.and_then(|id| locate(project, &id).ok()) {
                let other = &mut project.tracks[pt].clips[pc];
                other.timeline_start_us = (other.timeline_start_us + delta).max(0);
                project.tracks[pt].sort_clips();
            }
        }
        Command::TrimClip {
            clip_id,
            delta_in_us,
            new_duration_us,
            ripple,
        } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let mut both = vec![(ti, ci)];
            both.extend(paired(project, ti, ci));
            let clip = &project.tracks[ti].clips[ci];
            let (old_start, old_end) = (clip.timeline_start_us, clip.timeline_end_us());
            let room = |f: &dyn Fn(&Clip) -> TimeUs| {
                let all = both.iter().map(|(t, c)| f(&project.tracks[*t].clips[*c]));
                all.min().unwrap_or(0)
            };
            // A ripple trim closes the gap, so the start may pass zero here.
            let floor = if ripple { TimeUs::MIN / 4 } else { -old_start };
            let delta = delta_in_us
                .unwrap_or(0)
                .max(-room(&|c| head_room(project, c)))
                .max(floor)
                .min(clip.duration_us - MIN_CLIP_DURATION_US);
            let limit = room(&|c| {
                let mut c = c.clone();
                c.source_in_us = c.source_us_at(delta);
                shift_keyframes(&mut c, delta);
                longest_duration(project, &c)
            });
            let duration = new_duration_us
                .unwrap_or(clip.duration_us - delta)
                .min(limit)
                .max(MIN_CLIP_DURATION_US);
            let start = if ripple { old_start } else { old_start + delta };
            let shift = start + duration - old_end;
            let ids: Vec<String> = both
                .iter()
                .map(|(t, c)| project.tracks[*t].clips[*c].id.clone())
                .collect();
            for (t, c) in &both {
                let clip = &mut project.tracks[*t].clips[*c];
                clip.source_in_us = clip.source_us_at(delta);
                clip.timeline_start_us = start;
                clip.duration_us = duration;
                shift_keyframes(clip, delta);
            }
            for (i, (t, _)) in both.iter().enumerate() {
                if ripple && shift != 0 {
                    close_or_open(&mut project.tracks[*t], old_end, shift, Some(&ids[i]));
                    let partner = ids.get(1 - i).map(String::as_str);
                    ripple_synced(project, *t, old_end, shift, partner);
                }
                project.tracks[*t].sort_clips();
            }
        }
        Command::SplitClip {
            clip_id,
            at_timeline_us,
        } => {
            let right = split_at(project, &clip_id, at_timeline_us)?;
            created_ids.push(right);
        }
        Command::FreezeFrame {
            clip_id,
            at_timeline_us,
            duration_us,
        } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let clip = &project.tracks[ti].clips[ci];
            let is_video = project
                .find_asset(&clip.asset_id)
                .is_some_and(|a| a.kind == MediaKind::Video);
            if !is_video || !clip.contains_timeline_us(at_timeline_us) {
                return Err(CoreError::InvalidOperation(
                    "Choose a moment inside a video clip".into(),
                ));
            }
            let pair =
                paired(project, ti, ci).map(|(t, c)| (t, project.tracks[t].clips[c].id.clone()));
            let clip = &project.tracks[ti].clips[ci];
            let hold = duration_us.clamp(MIN_CLIP_DURATION_US, 600 * US_PER_SEC);
            let local = at_timeline_us - clip.timeline_start_us;
            let mut still = clip.clone();
            still.id = new_id("clp");
            still.linked_clip_id = None;
            cut_head(&mut still, local);
            cut_tail(&mut still, hold);
            still.speed = 1.0;
            still.reverse = false;
            still.freeze = true;
            still.audio.muted = true;
            // Hold the look of the moment, not the rest of the animation.
            still.keyframes.clear();
            hold_animated_values(&project.tracks[ti].clips[ci], local, &mut still);
            // Too close to an edge to split, so the hold goes beside the clip.
            let near = MIN_CLIP_DURATION_US;
            let clip = &project.tracks[ti].clips[ci];
            let at = if local <= near {
                clip.timeline_start_us
            } else if local >= clip.duration_us - near {
                clip.timeline_end_us()
            } else {
                split_at(project, &clip_id, at_timeline_us)?;
                at_timeline_us
            };
            still.timeline_start_us = at;
            // Linked sound pauses with the picture.
            let partner = pair.map(|(t, id)| {
                let _ = split_at(project, &id, at);
                close_or_open(&mut project.tracks[t], at, hold, None);
                id
            });
            close_or_open(&mut project.tracks[ti], at, hold, None);
            ripple_synced(project, ti, at, hold, partner.as_deref());
            created_ids.push(still.id.clone());
            project.tracks[ti].clips.push(still);
            project.tracks[ti].sort_clips();
        }
        Command::SetClipSpeed { clip_id, speed } => {
            if !speed.is_finite() || speed < 0.05 || speed > 16.0 {
                return Err(CoreError::InvalidOperation(
                    "speed must be between 0.05 and 16.0".into(),
                ));
            }
            let (ti, ci) = locate(project, &clip_id)?;
            set_speed(project, ti, ci, speed);
        }
        Command::SetClipReverse { clip_id, reverse } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let clip = &project.tracks[ti].clips[ci];
            if clip.freeze || clip.text.is_some() || clip.asset_id == "adjustment" {
                return Err(CoreError::InvalidOperation(
                    "Only video and audio can play backwards".into(),
                ));
            }
            let pair = paired(project, ti, ci);
            for (t, c) in std::iter::once((ti, ci)).chain(pair) {
                let clip = &mut project.tracks[t].clips[c];
                if clip.reverse == reverse {
                    continue;
                }
                // The same media plays from its other end, with the ramp mirrored.
                clip.source_in_us = clip.source_us_at(clip.duration_us);
                clip.reverse = reverse;
                let duration = clip.duration_us;
                // A mask belongs to what it covers, so it turns around too.
                for (name, keys) in &mut clip.keyframes {
                    if name == RAMP || name.starts_with(MASK_KEYS) {
                        mirror_ramp(keys, duration);
                    }
                }
            }
        }
        Command::SetSpeedRamp { clip_id, points } => {
            let valid = |p: &RampPoint| {
                (0.0..=1.0).contains(&p.at) && (MIN_RAMP..=MAX_RAMP).contains(&p.speed)
            };
            if points.len() > 32 || !points.iter().all(valid) {
                return Err(CoreError::InvalidOperation(
                    "A speed ramp takes up to 32 points, each between 0.05 and 16 times".into(),
                ));
            }
            let (ti, ci) = locate(project, &clip_id)?;
            let clip = &project.tracks[ti].clips[ci];
            if clip.freeze || clip.text.is_some() || clip.asset_id == "adjustment" {
                return Err(CoreError::InvalidOperation(
                    "Only video and audio can change speed".into(),
                ));
            }
            let pair = paired(project, ti, ci);
            for (t, c) in std::iter::once((ti, ci)).chain(pair) {
                let clip = &mut project.tracks[t].clips[c];
                let (id, old_end) = (clip.id.clone(), clip.timeline_end_us());
                set_ramp(clip, &points);
                push_overlap(&mut project.tracks[t], &id, old_end);
            }
        }
        Command::SetKeyframes {
            clip_id,
            property,
            mut keyframes,
        } => {
            check_animatable(&property)?;
            if keyframes.len() > 5000 || keyframes.iter().any(|k| !k.value.is_finite()) {
                return Err(CoreError::InvalidOperation("Invalid keyframes".into()));
            }
            let (ti, ci) = locate(project, &clip_id)?;
            keyframes.sort_by_key(|k| k.time_us);
            keyframes.dedup_by_key(|k| k.time_us);
            let clip = &mut project.tracks[ti].clips[ci];
            if keyframes.is_empty() {
                clip.keyframes.remove(&property);
            } else {
                clip.keyframes.insert(property, keyframes);
            }
        }
        Command::SetClipMask { clip_id, mask } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let clip = &mut project.tracks[ti].clips[ci];
            clip.mask = mask;
            if mask.is_none() {
                clip.keyframes.retain(|name, _| !name.starts_with("mask."));
            }
        }
        Command::CreateMulticam {
            name,
            angles,
            track_id,
            audio_track_id,
            audio_asset_id,
            timeline_start_us,
        } => create_multicam(
            project,
            created_ids,
            name,
            angles,
            (&track_id, audio_track_id.as_deref()),
            audio_asset_id.as_deref(),
            timeline_start_us.max(0),
        )?,
        Command::SwitchAngle {
            clip_id,
            asset_id,
            at_timeline_us,
        } => switch_angle(project, created_ids, &clip_id, &asset_id, at_timeline_us)?,
        Command::InstallPlugin { plugin } => {
            check_plugin(&plugin)?;
            match project.plugins.iter_mut().find(|p| p.id == plugin.id) {
                Some(old) => *old = plugin,
                None => project.plugins.push(plugin),
            }
        }
        Command::RemovePlugin { plugin_id } => {
            let before = project.plugins.len();
            project.plugins.retain(|p| p.id != plugin_id);
            if project.plugins.len() == before {
                return Err(CoreError::InvalidOperation("plugin not found".into()));
            }
            let kind = format!("plugin:{plugin_id}");
            for clip in project.tracks.iter_mut().flat_map(|t| &mut t.clips) {
                clip.effects.retain(|e| e.kind != kind);
            }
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
            let before = clip.effects.len();
            clip.effects.retain(|e| e.id != effect_id);
            if clip.effects.len() == before {
                return Err(CoreError::InvalidOperation("effect not found".into()));
            }
        }
        Command::SetKeyframe {
            clip_id,
            property,
            local_time_us,
            value,
            easing,
        } => {
            check_animatable(&property)?;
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
            let before = project.markers.len();
            project.markers.retain(|m| m.id != marker_id);
            if project.markers.len() == before {
                return Err(CoreError::InvalidOperation("marker not found".into()));
            }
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
            let (ti, ci) = locate(project, &clip_id)?;
            let mut both = vec![(ti, ci)];
            both.extend(paired(project, ti, ci));
            let mut delta = delta_source_in_us;
            for (t, c) in &both {
                let clip = &project.tracks[*t].clips[*c];
                let (low, high) = clip.source_range();
                let last = match project.find_asset(&clip.asset_id) {
                    Some(a) if a.kind != MediaKind::Image && a.duration_us > 0 && !clip.freeze => {
                        (a.duration_us - high).max(0)
                    }
                    _ => TimeUs::MAX / 4,
                };
                delta = delta.clamp(-low, last);
            }
            for (t, c) in &both {
                project.tracks[*t].clips[*c].source_in_us += delta;
            }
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
            let longest = longest_duration(project, &project.tracks[ti].clips[li]);
            let (left, right) = (&project.tracks[ti].clips[li], &project.tracks[ti].clips[ri]);
            let delta = delta_us
                .max(MIN_CLIP_DURATION_US - left.duration_us)
                .max(-head_room(project, right))
                .min(right.duration_us - MIN_CLIP_DURATION_US)
                .min(longest - left.duration_us);
            let track = &mut project.tracks[ti];
            track.clips[li].duration_us += delta;
            let right = &mut track.clips[ri];
            right.source_in_us = right.source_us_at(delta);
            right.timeline_start_us += delta;
            right.duration_us -= delta;
            shift_keyframes(right, delta);
            track.sort_clips();
        }
        Command::RateStretchClip {
            clip_id,
            new_duration_us,
        } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let clip = &project.tracks[ti].clips[ci];
            if clip.freeze || clip.text.is_some() {
                return Err(CoreError::InvalidOperation(
                    "Only video and audio can be stretched".into(),
                ));
            }
            // A ramp scales with the clip, so its shape is kept.
            let span = clip.duration_us as f64 * clip.speed;
            let target = new_duration_us.max(MIN_CLIP_DURATION_US) as f64;
            // The duration follows the speed that was possible, so the two agree.
            set_speed(project, ti, ci, (span / target).clamp(0.05, 16.0));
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
            dup.linked_clip_id = None;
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
            accepts(&project.tracks[dest_ti], &project.tracks[orig_ti], &dup)?;
            created_ids.push(dup.id.clone());
            project.tracks[dest_ti].clips.push(dup);
            project.tracks[dest_ti].sort_clips();
        }
        Command::RemoveKeyframe {
            clip_id,
            property,
            local_time_us,
        } => {
            check_animatable(&property)?;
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
            let clip = Clip::new(&asset.id, &asset.name, 0, src_in, dur);
            let dur = dur.min(longest_duration(project, &clip));
            let start = timeline_start_us.max(0);
            let end = start + dur;

            let ti = project
                .tracks
                .iter()
                .position(|t| t.id == track_id)
                .ok_or(CoreError::TrackNotFound(track_id))?;
            let track = &mut project.tracks[ti];
            if track.locked {
                return Err(CoreError::TrackLocked(track.id.clone()));
            }
            let fits = match track.kind {
                TrackKind::Audio => asset.has_audio,
                TrackKind::Video => asset.kind != MediaKind::Audio,
                TrackKind::Subtitle => false,
            };
            if !fits {
                return Err(CoreError::InvalidOperation(format!(
                    "{} cannot hold {}",
                    track.name, asset.name
                )));
            }
            // Adding to the end of a track moves nothing, on this track or others.
            let rippled = ripple && track.clips.iter().any(|c| c.timeline_end_us() > start);

            if ripple {
                // Insert edit: split any clip spanning `start`, then make room.
                let mut extra = Vec::new();
                for c in &mut track.clips {
                    if c.timeline_start_us < start && c.timeline_end_us() > start {
                        let at = start - c.timeline_start_us;
                        extra.push(right_half(c, at));
                        cut_tail(c, at);
                    }
                }
                track.clips.extend(extra);
                close_or_open(track, start, dur, None);
            } else {
                clear_range(track, start, end);
            }

            let clip = Clip::new(asset.id, asset.name, start, src_in, dur);
            created_ids.push(clip.id.clone());
            track.clips.push(clip);
            track.sort_clips();
            if rippled {
                ripple_synced(project, ti, start, dur, None);
            }
        }
        Command::RelinkMedia { asset_id, new_path } => {
            let asset = project
                .assets
                .iter_mut()
                .find(|a| a.id == asset_id)
                .ok_or_else(|| CoreError::AssetNotFound(asset_id))?;
            asset.path = new_path;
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
            let fx = clip
                .effects
                .iter_mut()
                .find(|e| e.id == effect_id)
                .ok_or_else(|| CoreError::InvalidOperation("effect not found".into()))?;
            if let Some(en) = enabled {
                fx.enabled = en;
            }
            // Only the given parameters change.
            fx.params.extend(params.unwrap_or_default());
        }
        Command::SlideClip { clip_id, delta_us } => {
            let (ti, ci) = locate(project, &clip_id)?;
            let clips = &project.tracks[ti].clips;
            let (start, end) = (clips[ci].timeline_start_us, clips[ci].timeline_end_us());
            let touching = |a: TimeUs, b: TimeUs| (a - b).abs() <= 50_000;
            let prev = ci.checked_sub(1).map(|i| &clips[i]);
            let next = clips.get(ci + 1);
            let mut delta = delta_us.max(-start);
            let mut joined = (false, false);
            if let Some(p) = prev {
                joined.0 = touching(p.timeline_end_us(), start);
                if joined.0 {
                    delta = delta
                        .max(MIN_CLIP_DURATION_US - p.duration_us)
                        .min(longest_duration(project, p) - p.duration_us);
                } else {
                    delta = delta.max(p.timeline_end_us() - start);
                }
            }
            if let Some(n) = next {
                joined.1 = touching(n.timeline_start_us, end);
                if joined.1 {
                    delta = delta
                        .min(n.duration_us - MIN_CLIP_DURATION_US)
                        .max(-head_room(project, n));
                } else {
                    delta = delta.min(n.timeline_start_us - end);
                }
            }
            let track = &mut project.tracks[ti];
            track.clips[ci].timeline_start_us += delta;
            if joined.0 {
                track.clips[ci - 1].duration_us += delta;
            }
            if joined.1 {
                let n = &mut track.clips[ci + 1];
                n.source_in_us = n.source_us_at(delta);
                n.timeline_start_us += delta;
                n.duration_us -= delta;
                shift_keyframes(n, delta);
            }
            track.sort_clips();
        }
        Command::LinkClips {
            clip_a_id,
            clip_b_id,
        } => {
            if clip_a_id == clip_b_id {
                return Err(CoreError::InvalidOperation(
                    "Choose two clips to link".into(),
                ));
            }
            for (id, other) in [(&clip_a_id, &clip_b_id), (&clip_b_id, &clip_a_id)] {
                let (ti, ci) = locate(project, id)?;
                project.tracks[ti].clips[ci].linked_clip_id = Some(other.clone());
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
        clear_range(track, s, e);
        if ripple {
            close_or_open(track, e, -span, None);
        }
        track.sort_clips();
    }
    Ok(())
}

/// Empty [start, end) on a track, trimming whatever crosses it.
fn clear_range(track: &mut Track, start: TimeUs, end: TimeUs) {
    let mut kept = Vec::with_capacity(track.clips.len() + 1);
    for mut c in track.clips.drain(..) {
        let (cs, ce) = (c.timeline_start_us, c.timeline_end_us());
        if ce <= start || cs >= end {
            kept.push(c);
            continue;
        }
        if ce > end {
            let mut right = right_half(&c, end - cs);
            if cs >= start {
                right.id = c.id.clone();
            }
            kept.push(right);
        }
        if cs < start {
            cut_tail(&mut c, start - cs);
            kept.push(c);
        }
    }
    track.clips = kept;
    track.sort_clips();
}

fn split_at(project: &mut Project, clip_id: &str, at_us: TimeUs) -> Result<String, CoreError> {
    let (ti, ci) = locate(project, clip_id)?;
    let clip = &project.tracks[ti].clips[ci];
    if at_us <= clip.timeline_start_us + MIN_CLIP_DURATION_US
        || at_us >= clip.timeline_end_us() - MIN_CLIP_DURATION_US
    {
        return Err(CoreError::InvalidOperation(
            "split point must be strictly inside the clip".into(),
        ));
    }
    let local = at_us - clip.timeline_start_us;
    let mut right = right_half(clip, local);
    // When the other half of a pair was cut at the same time, link the two new
    // right halves. Until then the copied link points at the left partner.
    if let Some(partner) = right.linked_clip_id.clone() {
        let twin = project.tracks.iter().flat_map(|t| &t.clips).find(|c| {
            c.timeline_start_us == at_us
                && c.id != partner
                && c.linked_clip_id.as_deref() == Some(clip_id)
        });
        if let Some(twin) = twin.map(|c| c.id.clone()) {
            right.linked_clip_id = Some(twin.clone());
            if let Some(c) = project.find_clip_mut(&twin) {
                c.linked_clip_id = Some(right.id.clone());
            }
        }
    }
    let id = right.id.clone();
    let track = &mut project.tracks[ti];
    cut_tail(&mut track.clips[ci], local);
    track.clips.push(right);
    track.sort_clips();
    Ok(id)
}

fn hold_animated_values(from: &Clip, local: TimeUs, to: &mut Clip) {
    let t = &mut to.transform;
    let c = &mut to.color;
    for (name, field) in [
        ("transform.x", &mut t.x),
        ("transform.y", &mut t.y),
        ("transform.scale_x", &mut t.scale_x),
        ("transform.scale_y", &mut t.scale_y),
        ("transform.rotation_deg", &mut t.rotation_deg),
        ("transform.opacity", &mut t.opacity),
        ("color.exposure", &mut c.exposure),
        ("color.contrast", &mut c.contrast),
        ("color.saturation", &mut c.saturation),
        ("color.temperature", &mut c.temperature),
    ] {
        *field = from.eval_property(name, local, *field);
    }
}
