use crate::time::{TimeUs, US_PER_SEC};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

pub fn new_id(prefix: &str) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    format!("{prefix}_{}", &raw[..10])
}

fn default_true() -> bool {
    true
}

fn default_one_f32() -> f32 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub settings: ProjectSettings,
    pub assets: Vec<MediaAsset>,
    pub tracks: Vec<Track>,
    pub markers: Vec<Marker>,
    pub playhead_us: TimeUs,
    #[serde(default)]
    pub in_point_us: Option<TimeUs>,
    #[serde(default)]
    pub out_point_us: Option<TimeUs>,
    #[serde(default)]
    pub use_proxies: bool,
    #[serde(default)]
    pub transcripts: Vec<TranscriptSegment>,
    pub selected_clip_ids: Vec<String>,
    pub revision: u64,
}

impl Project {
    pub fn new(name: impl Into<String>) -> Self {
        let mut v1 = Track::new("V1", TrackKind::Video);
        v1.targeted = true;
        let v2 = Track::new("V2", TrackKind::Video);
        let mut a1 = Track::new("A1", TrackKind::Audio);
        a1.targeted = true;
        let a2 = Track::new("A2", TrackKind::Audio);
        Self {
            schema_version: 3,
            id: new_id("proj"),
            name: name.into(),
            settings: ProjectSettings::default(),
            assets: Vec::new(),
            tracks: vec![v1, v2, a1, a2],
            markers: Vec::new(),
            playhead_us: 0,
            in_point_us: None,
            out_point_us: None,
            use_proxies: false,
            transcripts: Vec::new(),
            selected_clip_ids: Vec::new(),
            revision: 0,
        }
    }

    pub fn duration_us(&self) -> TimeUs {
        self.tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .map(|c| c.timeline_end_us())
            .max()
            .unwrap_or(0)
    }

    pub fn find_asset(&self, asset_id: &str) -> Option<&MediaAsset> {
        self.assets.iter().find(|a| a.id == asset_id)
    }

    pub fn find_track(&self, track_id: &str) -> Option<&Track> {
        self.tracks.iter().find(|t| t.id == track_id)
    }

    pub fn find_track_mut(&mut self, track_id: &str) -> Option<&mut Track> {
        self.tracks.iter_mut().find(|t| t.id == track_id)
    }

    pub fn find_clip(&self, clip_id: &str) -> Option<(&Track, &Clip)> {
        for track in &self.tracks {
            if let Some(clip) = track.clips.iter().find(|c| c.id == clip_id) {
                return Some((track, clip));
            }
        }
        None
    }

    pub fn find_clip_mut(&mut self, clip_id: &str) -> Option<&mut Clip> {
        for track in &mut self.tracks {
            if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                return Some(clip);
            }
        }
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub sample_rate: u32,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            fps: 30.0,
            sample_rate: 48_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaKind {
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaAsset {
    pub id: String,
    pub name: String,
    pub path: String,
    pub proxy_path: Option<String>,
    pub kind: MediaKind,
    pub duration_us: TimeUs,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    pub sample_rate: u32,
    #[serde(default)]
    pub codec: Option<String>,
    #[serde(default)]
    pub pix_fmt: Option<String>,
    #[serde(default)]
    pub bit_depth: Option<u8>,
    #[serde(default)]
    pub color_space: Option<String>,
    #[serde(default)]
    pub is_vfr: bool,
    #[serde(default)]
    pub audio_channels: u8,
    #[serde(default)]
    pub file_size_bytes: u64,
    #[serde(default)]
    pub has_alpha: bool,
    #[serde(default)]
    pub offline: bool,
    #[serde(default)]
    pub tags: Vec<String>,
}

impl MediaAsset {
    pub fn effective_path(&self) -> &str {
        self.proxy_path.as_deref().unwrap_or(&self.path)
    }

    pub fn path_for_playback(&self, use_proxies: bool) -> &str {
        if use_proxies {
            self.proxy_path.as_deref().unwrap_or(&self.path)
        } else {
            &self.path
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Video,
    Audio,
    Subtitle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub muted: bool,
    pub solo: bool,
    pub locked: bool,
    pub visible: bool,
    #[serde(default)]
    pub targeted: bool,
    #[serde(default = "default_true")]
    pub sync_lock: bool,
    #[serde(default = "default_one_f32")]
    pub gain: f32,
    #[serde(default)]
    pub pan: f32,
    #[serde(default)]
    pub eq: TrackEq,
    pub clips: Vec<Clip>,
}

impl Track {
    pub fn new(name: impl Into<String>, kind: TrackKind) -> Self {
        Self {
            id: new_id("trk"),
            name: name.into(),
            kind,
            muted: false,
            solo: false,
            locked: false,
            visible: true,
            targeted: false,
            sync_lock: true,
            gain: 1.0,
            pan: 0.0,
            eq: TrackEq::default(),
            clips: Vec::new(),
        }
    }

    pub fn sort_clips(&mut self) {
        self.clips.sort_by_key(|c| c.timeline_start_us);
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct TrackEq {
    /// Low shelf (~120 Hz) in dB (-12..+12)
    pub low_db: f32,
    /// Mid bell (~1.2 kHz) in dB (-12..+12)
    pub mid_db: f32,
    /// High shelf (~8 kHz) in dB (-12..+12)
    pub high_db: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BlendMode {
    #[default]
    Normal,
    Multiply,
    Screen,
    Overlay,
    Add,
    SoftLight,
    Difference,
}

#[derive(PartialEq, Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct CropProps {
    /// Normalized crop insets 0.0..0.5
    pub left: f32,
    pub right: f32,
    pub top: f32,
    pub bottom: f32,
    /// Edge feather 0.0..0.25
    pub feather: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKind {
    CrossDissolve,
    DipToBlack,
    DipToWhite,
    WipeLeft,
    WipeRight,
    WipeUp,
    WipeDown,
    PushLeft,
    Zoom,
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct ClipTransition {
    pub kind: TransitionKind,
    pub duration_us: TimeUs,
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct TextStyle {
    pub font_size: f32,
    pub color: String,
    pub bg_color: String,
    pub bg_opacity: f32,
    pub stroke_width: f32,
    /// "left" | "center" | "right"
    pub align: String,
    /// Normalized Y position (0.0 top .. 1.0 bottom, default 0.84 for captions, 0.50 for titles)
    pub position_y: f32,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self {
            font_size: 44.0,
            color: "#F2F4F8".into(),
            bg_color: "#0E0F11".into(),
            bg_opacity: 0.62,
            stroke_width: 1.5,
            align: "center".into(),
            position_y: 0.84,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptWord {
    pub text: String,
    pub start_us: TimeUs,
    pub end_us: TimeUs,
    #[serde(default)]
    pub filler: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptSegment {
    pub id: String,
    pub speaker: String,
    pub start_us: TimeUs,
    pub end_us: TimeUs,
    pub text: String,
    #[serde(default)]
    pub asset_id: Option<String>,
    #[serde(default)]
    pub clip_id: Option<String>,
    #[serde(default)]
    pub has_filler: bool,
    #[serde(default)]
    pub words: Vec<TranscriptWord>,
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Clip {
    pub id: String,
    pub asset_id: String,
    pub name: String,
    /// Where the clip starts on the timeline (microseconds).
    pub timeline_start_us: TimeUs,
    /// Source in-point inside the media asset (microseconds).
    pub source_in_us: TimeUs,
    /// Duration of this clip on the timeline (microseconds).
    pub duration_us: TimeUs,
    /// Playback speed multiplier (1.0 = normal).
    pub speed: f64,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub blend_mode: BlendMode,
    #[serde(default)]
    pub linked_clip_id: Option<String>,
    #[serde(default)]
    pub label_color: Option<String>,
    pub transform: Transform,
    #[serde(default)]
    pub crop: CropProps,
    #[serde(default)]
    pub transition_in: Option<ClipTransition>,
    #[serde(default)]
    pub transition_out: Option<ClipTransition>,
    pub color: ColorGrade,
    pub audio: AudioProps,
    pub effects: Vec<Effect>,
    pub keyframes: BTreeMap<String, Vec<Keyframe>>,
    pub text: Option<String>,
    #[serde(default)]
    pub text_style: Option<TextStyle>,
}

impl Clip {
    pub fn new(
        asset_id: impl Into<String>,
        name: impl Into<String>,
        timeline_start_us: TimeUs,
        source_in_us: TimeUs,
        duration_us: TimeUs,
    ) -> Self {
        Self {
            id: new_id("clp"),
            asset_id: asset_id.into(),
            name: name.into(),
            timeline_start_us,
            source_in_us,
            duration_us: duration_us.max(US_PER_SEC / 60),
            speed: 1.0,
            enabled: true,
            blend_mode: BlendMode::Normal,
            linked_clip_id: None,
            label_color: None,
            transform: Transform::default(),
            crop: CropProps::default(),
            transition_in: None,
            transition_out: None,
            color: ColorGrade::default(),
            audio: AudioProps::default(),
            effects: Vec::new(),
            keyframes: BTreeMap::new(),
            text: None,
            text_style: None,
        }
    }

    pub fn timeline_end_us(&self) -> TimeUs {
        self.timeline_start_us + self.duration_us
    }

    pub fn contains_timeline_us(&self, t: TimeUs) -> bool {
        t >= self.timeline_start_us && t < self.timeline_end_us()
    }

    /// Map a timeline timestamp to the corresponding source timestamp inside the asset.
    pub fn timeline_to_source_us(&self, timeline_us: TimeUs) -> Option<TimeUs> {
        if !self.contains_timeline_us(timeline_us) {
            return None;
        }
        let local = (timeline_us - self.timeline_start_us) as f64 * self.speed;
        Some(self.source_in_us + local.round() as TimeUs)
    }

    /// Evaluate a keyframed property at a clip-local timestamp, falling back to `default`.
    pub fn eval_property(&self, prop: &str, local_us: TimeUs, default: f32) -> f32 {
        let Some(kfs) = self.keyframes.get(prop) else {
            return default;
        };
        if kfs.is_empty() {
            return default;
        }
        if local_us <= kfs[0].time_us {
            return kfs[0].value;
        }
        let last = &kfs[kfs.len() - 1];
        if local_us >= last.time_us {
            return last.value;
        }
        for pair in kfs.windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            if local_us >= a.time_us && local_us <= b.time_us {
                let span = (b.time_us - a.time_us).max(1) as f32;
                let t = (local_us - a.time_us) as f32 / span;
                let eased = match a.easing {
                    Easing::Linear => t,
                    Easing::EaseIn => t * t,
                    Easing::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
                    Easing::EaseInOut => {
                        if t < 0.5 {
                            2.0 * t * t
                        } else {
                            1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
                        }
                    }
                    Easing::Hold => 0.0,
                };
                return a.value + (b.value - a.value) * eased;
            }
        }
        default
    }
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Transform {
    /// Normalized translation (-1.0..1.0 relative to canvas dimensions; 0.0 = centered).
    pub x: f32,
    pub y: f32,
    pub scale_x: f32,
    pub scale_y: f32,
    /// Rotation in degrees.
    pub rotation_deg: f32,
    /// Opacity 0.0..1.0.
    pub opacity: f32,
    #[serde(default)]
    pub anchor_x: f32,
    #[serde(default)]
    pub anchor_y: f32,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            opacity: 1.0,
            anchor_x: 0.0,
            anchor_y: 0.0,
        }
    }
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct ColorGrade {
    /// Exposure adjustment in EV (-2.0..2.0).
    pub exposure: f32,
    /// Contrast multiplier (0.0..2.0, 1.0 = neutral).
    pub contrast: f32,
    /// Saturation multiplier (0.0..2.0, 1.0 = neutral).
    pub saturation: f32,
    /// Temperature shift (-1.0 cool .. +1.0 warm).
    pub temperature: f32,
    /// Green-magenta tint (-1.0..1.0).
    #[serde(default)]
    pub tint: f32,
    /// Highlights recovery/boost (-1.0..1.0).
    #[serde(default)]
    pub highlights: f32,
    /// Shadows lift/crush (-1.0..1.0).
    #[serde(default)]
    pub shadows: f32,
    /// Whites point (-1.0..1.0).
    #[serde(default)]
    pub whites: f32,
    /// Blacks point (-1.0..1.0).
    #[serde(default)]
    pub blacks: f32,
    /// Vibrance (-1.0..1.0).
    #[serde(default)]
    pub vibrance: f32,
    /// Vignette amount (-1.0..1.0, positive darkens corners).
    #[serde(default)]
    pub vignette: f32,
    /// Sharpen intensity (0.0..1.0).
    #[serde(default)]
    pub sharpen: f32,
    pub lut_path: Option<String>,
    pub lut_strength: f32,
}

impl Default for ColorGrade {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            temperature: 0.0,
            tint: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            whites: 0.0,
            blacks: 0.0,
            vibrance: 0.0,
            vignette: 0.0,
            sharpen: 0.0,
            lut_path: None,
            lut_strength: 1.0,
        }
    }
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct AudioProps {
    /// Linear gain (1.0 = 0 dB, 0.0 = silent, 2.0 = +6 dB).
    pub gain: f32,
    /// Stereo pan (-1.0 left .. 1.0 right).
    pub pan: f32,
    pub muted: bool,
    pub fade_in_us: TimeUs,
    pub fade_out_us: TimeUs,
}

impl Default for AudioProps {
    fn default() -> Self {
        Self {
            gain: 1.0,
            pan: 0.0,
            muted: false,
            fade_in_us: 0,
            fade_out_us: 0,
        }
    }
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Effect {
    pub id: String,
    pub kind: String,
    pub enabled: bool,
    pub params: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Easing {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Hold,
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Keyframe {
    pub time_us: TimeUs,
    pub value: f32,
    pub easing: Easing,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Marker {
    pub id: String,
    pub time_us: TimeUs,
    pub label: String,
    pub color: String,
}
