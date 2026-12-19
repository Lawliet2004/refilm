use crate::model::{
    AudioProps, BlendMode, ClipTransition, ColorGrade, CropProps, Easing, Effect, MediaAsset,
    ProjectSettings, TextStyle, TrackEq, TrackKind, TranscriptSegment, Transform,
};
use crate::time::TimeUs;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandOrigin {
    Gui,
    Cli,
    AiAgent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    UpdateProjectSettings {
        name: Option<String>,
        settings: Option<ProjectSettings>,
    },
    ImportMedia {
        asset: MediaAsset,
    },
    RemoveMedia {
        asset_id: String,
    },
    AddTrack {
        name: String,
        kind: TrackKind,
    },
    RemoveTrack {
        track_id: String,
    },
    RenameTrack {
        track_id: String,
        name: String,
    },
    ReorderTrack {
        track_id: String,
        new_index: usize,
    },
    RenameClip {
        clip_id: String,
        name: String,
    },
    SetTrackFlags {
        track_id: String,
        muted: Option<bool>,
        solo: Option<bool>,
        locked: Option<bool>,
        visible: Option<bool>,
    },
    AddClip {
        track_id: String,
        asset_id: String,
        name: Option<String>,
        timeline_start_us: TimeUs,
        source_in_us: Option<TimeUs>,
        duration_us: Option<TimeUs>,
        text: Option<String>,
        text_style: Option<TextStyle>,
        audio: Option<AudioProps>,
    },
    RemoveClip {
        clip_id: String,
        #[serde(default)]
        ripple: bool,
    },
    MoveClip {
        clip_id: String,
        target_track_id: Option<String>,
        new_timeline_start_us: TimeUs,
    },
    TrimClip {
        clip_id: String,
        /// Delta to add to the left edge (positive shrinks from left, negative expands left).
        delta_in_us: Option<TimeUs>,
        /// New total duration on the timeline.
        new_duration_us: Option<TimeUs>,
        #[serde(default)]
        ripple: bool,
    },
    SplitClip {
        clip_id: String,
        at_timeline_us: TimeUs,
    },
    SetClipSpeed {
        clip_id: String,
        speed: f64,
    },
    UpdateTransform {
        clip_id: String,
        transform: Transform,
    },
    UpdateColor {
        clip_id: String,
        color: ColorGrade,
    },
    UpdateAudio {
        clip_id: String,
        audio: AudioProps,
    },
    AddEffect {
        clip_id: String,
        kind: String,
        #[serde(default)]
        params: BTreeMap<String, serde_json::Value>,
    },
    RemoveEffect {
        clip_id: String,
        effect_id: String,
    },
    SetKeyframe {
        clip_id: String,
        property: String,
        local_time_us: TimeUs,
        value: f32,
        easing: Easing,
    },
    AddMarker {
        time_us: TimeUs,
        label: String,
        color: Option<String>,
    },
    RemoveMarker {
        marker_id: String,
    },
    SetPlayhead {
        time_us: TimeUs,
    },
    SetSelection {
        clip_ids: Vec<String>,
    },
    SetInOut {
        in_point_us: Option<TimeUs>,
        out_point_us: Option<TimeUs>,
    },
    SetUseProxies {
        enabled: bool,
    },
    SetAssetProxy {
        asset_id: String,
        proxy_path: Option<String>,
    },
    SetTrackAudio {
        track_id: String,
        gain: Option<f32>,
        pan: Option<f32>,
        targeted: Option<bool>,
        sync_lock: Option<bool>,
    },
    SetClipEnabled {
        clip_id: String,
        enabled: bool,
    },
    SetClipBlendMode {
        clip_id: String,
        blend_mode: BlendMode,
    },
    SetClipLabel {
        clip_id: String,
        label_color: Option<String>,
    },
    SlipClip {
        clip_id: String,
        delta_source_in_us: TimeUs,
    },
    RollEdit {
        left_clip_id: String,
        right_clip_id: String,
        delta_us: TimeUs,
    },
    RateStretchClip {
        clip_id: String,
        new_duration_us: TimeUs,
    },
    DuplicateClip {
        clip_id: String,
        target_track_id: Option<String>,
        new_timeline_start_us: TimeUs,
    },
    RemoveKeyframe {
        clip_id: String,
        property: String,
        local_time_us: TimeUs,
    },
    InsertClip {
        track_id: String,
        asset_id: String,
        timeline_start_us: TimeUs,
        source_in_us: Option<TimeUs>,
        duration_us: Option<TimeUs>,
        #[serde(default)]
        ripple: bool,
    },
    RelinkMedia {
        asset_id: String,
        new_path: String,
    },
    UpdateClipCrop {
        clip_id: String,
        crop: CropProps,
    },
    SetClipTransition {
        clip_id: String,
        /// "in" or "out"
        edge: String,
        transition: Option<ClipTransition>,
    },
    UpdateClipText {
        clip_id: String,
        text: Option<String>,
        style: Option<TextStyle>,
    },
    UpdateEffect {
        clip_id: String,
        effect_id: String,
        enabled: Option<bool>,
        params: Option<BTreeMap<String, serde_json::Value>>,
    },
    SlideClip {
        clip_id: String,
        delta_us: TimeUs,
    },
    LinkClips {
        clip_a_id: String,
        clip_b_id: String,
    },
    UnlinkClip {
        clip_id: String,
    },
    LiftRange {
        start_us: TimeUs,
        end_us: TimeUs,
        #[serde(default)]
        track_ids: Vec<String>,
    },
    ExtractRange {
        start_us: TimeUs,
        end_us: TimeUs,
        #[serde(default)]
        track_ids: Vec<String>,
    },
    SetTrackEq {
        track_id: String,
        eq: TrackEq,
    },
    SetTranscript {
        segments: Vec<TranscriptSegment>,
    },
    Batch {
        label: String,
        commands: Vec<Command>,
    },
}

impl Command {
    pub fn summary(&self) -> String {
        match self {
            Command::UpdateProjectSettings { .. } => "Update project settings".into(),
            Command::ImportMedia { asset } => format!("Import media '{}'", asset.name),
            Command::RemoveMedia { asset_id } => format!("Remove media {asset_id}"),
            Command::AddTrack { name, .. } => format!("Add track '{name}'"),
            Command::RemoveTrack { track_id } => format!("Remove track {track_id}"),
            Command::RenameTrack { name, .. } => format!("Rename track to '{name}'"),
            Command::ReorderTrack { track_id, .. } => format!("Reorder track {track_id}"),
            Command::RenameClip { name, .. } => format!("Rename clip to '{name}'"),
            Command::SetTrackFlags { track_id, .. } => format!("Update track {track_id}"),
            Command::AddClip {
                asset_id, track_id, ..
            } => format!("Add clip ({asset_id}) to {track_id}"),
            Command::RemoveClip { clip_id, ripple } => {
                if *ripple {
                    format!("Ripple delete clip {clip_id}")
                } else {
                    format!("Remove clip {clip_id}")
                }
            }
            Command::MoveClip { clip_id, .. } => format!("Move clip {clip_id}"),
            Command::TrimClip {
                clip_id, ripple, ..
            } => {
                if *ripple {
                    format!("Ripple trim clip {clip_id}")
                } else {
                    format!("Trim clip {clip_id}")
                }
            }
            Command::SplitClip { clip_id, .. } => format!("Split clip {clip_id}"),
            Command::SetClipSpeed { clip_id, speed } => {
                format!("Set speed of {clip_id} to {speed:.2}x")
            }
            Command::UpdateTransform { clip_id, .. } => format!("Update transform on {clip_id}"),
            Command::UpdateColor { clip_id, .. } => format!("Update color on {clip_id}"),
            Command::UpdateAudio { clip_id, .. } => format!("Update audio on {clip_id}"),
            Command::AddEffect { clip_id, kind, .. } => format!("Add effect '{kind}' to {clip_id}"),
            Command::RemoveEffect {
                clip_id, effect_id, ..
            } => format!("Remove effect {effect_id} from {clip_id}"),
            Command::SetKeyframe {
                clip_id, property, ..
            } => format!("Keyframe {property} on {clip_id}"),
            Command::AddMarker { label, .. } => format!("Add marker '{label}'"),
            Command::RemoveMarker { marker_id } => format!("Remove marker {marker_id}"),
            Command::SetPlayhead { .. } => "Seek playhead".into(),
            Command::SetSelection { .. } => "Update selection".into(),
            Command::SetInOut { .. } => "Set In/Out points".into(),
            Command::SetUseProxies { enabled } => {
                if *enabled {
                    "Enable proxies".into()
                } else {
                    "Disable proxies".into()
                }
            }
            Command::SetAssetProxy { asset_id, .. } => format!("Attach proxy to {asset_id}"),
            Command::SetTrackAudio { track_id, .. } => format!("Update track {track_id} mixer"),
            Command::SetClipEnabled { clip_id, enabled } => {
                if *enabled {
                    format!("Enable clip {clip_id}")
                } else {
                    format!("Disable clip {clip_id}")
                }
            }
            Command::SetClipBlendMode { clip_id, .. } => format!("Set blend mode on {clip_id}"),
            Command::SetClipLabel { clip_id, .. } => format!("Set label on {clip_id}"),
            Command::SlipClip { clip_id, .. } => format!("Slip clip {clip_id}"),
            Command::RollEdit {
                left_clip_id,
                right_clip_id,
                ..
            } => format!("Roll edit {left_clip_id} / {right_clip_id}"),
            Command::RateStretchClip { clip_id, .. } => format!("Rate stretch {clip_id}"),
            Command::DuplicateClip { clip_id, .. } => format!("Duplicate clip {clip_id}"),
            Command::RemoveKeyframe {
                clip_id, property, ..
            } => format!("Remove keyframe {property} on {clip_id}"),
            Command::InsertClip {
                asset_id, ripple, ..
            } => {
                if *ripple {
                    format!("Insert clip ({asset_id})")
                } else {
                    format!("Overwrite clip ({asset_id})")
                }
            }
            Command::RelinkMedia { asset_id, .. } => format!("Relink media {asset_id}"),
            Command::UpdateClipCrop { clip_id, .. } => format!("Update crop on {clip_id}"),
            Command::SetClipTransition { clip_id, edge, .. } => {
                format!("Set {edge} transition on {clip_id}")
            }
            Command::UpdateClipText { clip_id, .. } => format!("Update text on {clip_id}"),
            Command::UpdateEffect { clip_id, .. } => format!("Update effect on {clip_id}"),
            Command::SlideClip { clip_id, .. } => format!("Slide clip {clip_id}"),
            Command::LinkClips { .. } => "Link clips".into(),
            Command::UnlinkClip { clip_id } => format!("Unlink clip {clip_id}"),
            Command::LiftRange { .. } => "Lift range".into(),
            Command::ExtractRange { .. } => "Extract range".into(),
            Command::SetTrackEq { track_id, .. } => format!("Update EQ on {track_id}"),
            Command::SetTranscript { .. } => "Update transcript".into(),
            Command::Batch { label, .. } => label.clone(),
        }
    }

    /// True if this command mutates project content and should push an undo snapshot.
    pub fn is_undoable(&self) -> bool {
        !matches!(
            self,
            Command::SetPlayhead { .. } | Command::SetSelection { .. }
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub index: usize,
    pub revision: u64,
    pub label: String,
    pub current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandResult {
    pub revision: u64,
    pub created_ids: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityEntry {
    pub revision: u64,
    pub origin: CommandOrigin,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckpointInfo {
    pub name: String,
    pub revision: u64,
}

impl From<(String, String, BTreeMap<String, serde_json::Value>)> for Effect {
    fn from((id, kind, params): (String, String, BTreeMap<String, serde_json::Value>)) -> Self {
        Self {
            id,
            kind,
            enabled: true,
            params,
        }
    }
}
