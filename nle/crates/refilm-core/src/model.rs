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
    /// Cameras that recorded the same moment.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub multicams: Vec<Multicam>,
    /// Effects added by the user. They travel with the project.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub plugins: Vec<Plugin>,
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
            multicams: Vec::new(),
            plugins: Vec::new(),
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

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Angle {
    pub asset_id: String,
    pub name: String,
    /// Where this recording is when the group's clock reads zero.
    pub offset_us: TimeUs,
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Multicam {
    pub id: String,
    pub name: String,
    pub angles: Vec<Angle>,
}

#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct PluginParam {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub min: f32,
    #[serde(default = "default_param_max")]
    pub max: f32,
    pub default: f32,
}
fn default_param_max() -> f32 {
    100.0
}

/// A picture effect written as a GLSL function. It only ever runs on the
/// graphics card, so it cannot reach files or the network.
#[derive(PartialEq, Debug, Clone, Serialize, Deserialize)]
pub struct Plugin {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub about: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub params: Vec<PluginParam>,
    pub code: String,
}
/// Plugin parameters reach the shader as eight numbers.
pub const PLUGIN_PARAMS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MaskShape {
    Rectangle,
    #[default]
    Ellipse,
    /// Everything above a straight line.
    Line,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MaskMode {
    /// Hide the picture outside the shape.
    #[default]
    Cut,
    /// Keep the whole picture and limit effects and color to the shape.
    Effects,
}

/// A shape drawn on the clip's own picture, so it follows the clip when that
/// moves. Each number can be animated with `mask.<name>` keyframes.
#[derive(PartialEq, Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(default)]
pub struct Mask {
    pub shape: MaskShape,
    pub mode: MaskMode,
    /// Centre, as a distance from the middle of the picture (-0.5..0.5).
    pub x: f32,
    pub y: f32,
    /// Size as a share of the picture's width and height.
    pub width: f32,
    pub height: f32,
    pub rotation_deg: f32,
    /// Soft edge as a share of the picture's height, 0.0..0.5.
    pub feather: f32,
    pub invert: bool,
}

impl Default for Mask {
    fn default() -> Self {
        Self {
            shape: MaskShape::Ellipse,
            mode: MaskMode::Cut,
            x: 0.0,
            y: 0.0,
            width: 0.4,
            height: 0.5,
            rotation_deg: 0.0,
            feather: 0.03,
            invert: false,
        }
    }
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
    PushRight,
    PushUp,
    PushDown,
    Iris,
    Blur,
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
    #[serde(default = "default_stroke_color")]
    pub stroke_color: String,
    /// Drop shadow strength, 0.0..1.0.
    #[serde(default = "default_shadow")]
    pub shadow: f32,
    #[serde(default)]
    pub font: TextFont,
    #[serde(default)]
    pub animation: TextAnimation,
}

fn default_stroke_color() -> String {
    "#14141C".into()
}
fn default_shadow() -> f32 {
    0.55
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TextFont {
    #[default]
    Sans,
    Serif,
    Mono,
}

/// How a title arrives, and for most of them how it leaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TextAnimation {
    #[default]
    None,
    Fade,
    Rise,
    Pop,
    Typewriter,
}

/// One frame of a text animation.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextMotion {
    pub opacity: f32,
    /// Vertical shift as a fraction of the frame height, positive is down.
    pub offset_y: f32,
    pub scale: f32,
    /// Share of the characters on screen.
    pub reveal: f32,
}

impl TextAnimation {
    /// Keep in sync with `textMotion` in the browser engine (frame.ts).
    pub fn at(self, local_us: TimeUs, duration_us: TimeUs) -> TextMotion {
        let mut m = TextMotion {
            opacity: 1.0,
            offset_y: 0.0,
            scale: 1.0,
            reveal: 1.0,
        };
        if self == TextAnimation::None {
            return m;
        }
        let window = (duration_us as f32 / 3.0).clamp(1.0, 500_000.0);
        let enter = (local_us as f32 / window).clamp(0.0, 1.0);
        let leave = ((duration_us - local_us) as f32 / window).clamp(0.0, 1.0);
        let soft = |n: f32| 1.0 - (1.0 - n).powi(3);
        match self {
            TextAnimation::None => {}
            TextAnimation::Fade => m.opacity = enter.min(leave),
            TextAnimation::Rise => {
                m.opacity = enter.min(leave);
                m.offset_y = 0.06 * (1.0 - soft(enter));
            }
            TextAnimation::Pop => {
                // Overshoots slightly, then settles.
                let n = enter - 1.0;
                m.scale = 1.0 + 2.7 * n * n * n + 1.7 * n * n;
                m.opacity = (enter * 3.0).min(1.0).min(leave);
            }
            TextAnimation::Typewriter => {
                let typing = (duration_us as f32 * 0.5).clamp(1.0, 2_000_000.0);
                m.reveal = (local_us as f32 / typing).clamp(0.0, 1.0);
            }
        }
        m
    }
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
            stroke_color: default_stroke_color(),
            shadow: default_shadow(),
            font: TextFont::default(),
            animation: TextAnimation::default(),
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
    /// Media time of the clip's first frame (microseconds). A reversed clip runs
    /// down from here.
    pub source_in_us: TimeUs,
    /// Duration of this clip on the timeline (microseconds).
    pub duration_us: TimeUs,
    /// Playback speed multiplier (1.0 = normal).
    pub speed: f64,
    /// Hold the frame at `source_in_us` for the whole clip.
    #[serde(default)]
    pub freeze: bool,
    /// Play backwards.
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub mask: Option<Mask>,
    /// The group of cameras this clip can switch between.
    #[serde(default)]
    pub multicam_id: Option<String>,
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

/// Keyframes that multiply the clip's speed. Set them with `set_speed_ramp`,
/// which also fits the duration.
pub const RAMP: &str = "speed";
pub const MIN_RAMP: f64 = 0.05;
pub const MAX_RAMP: f64 = 16.0;

/// Area under the curve from the first key to `t`, negative before it.
fn ramp_area(keys: &[Keyframe], t: f64) -> f64 {
    let first = &keys[0];
    let start = first.time_us as f64;
    if t <= start {
        return (t - start) * first.value as f64;
    }
    let mut area = 0.0;
    for pair in keys.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        let (from, span) = (a.time_us as f64, (b.time_us - a.time_us).max(1) as f64);
        let part = ((t - from) / span).min(1.0);
        area += span * (a.value as f64 * part + (b.value - a.value) as f64 * a.easing.area(part));
        if t <= b.time_us as f64 {
            return area;
        }
    }
    let last = &keys[keys.len() - 1];
    area + (t - last.time_us as f64) * last.value as f64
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
            freeze: false,
            reverse: false,
            mask: None,
            multicam_id: None,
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
        Some(self.source_us_at(timeline_us - self.timeline_start_us))
    }

    /// Source time for a clip-local time. Times before the start or after the
    /// end are allowed: a transition shows media beyond the cut.
    pub fn source_us_at(&self, local_us: TimeUs) -> TimeUs {
        if self.freeze {
            return self.source_in_us;
        }
        (self.source_in_us + self.source_offset(local_us as f64).round() as TimeUs).max(0)
    }

    pub fn ramp(&self) -> Option<&[Keyframe]> {
        let keys = self.keyframes.get(RAMP)?;
        (!keys.is_empty()).then_some(keys)
    }

    /// Playback rate at a clip-local time. Negative while playing backwards.
    pub fn velocity(&self, local_us: TimeUs) -> f64 {
        let ramp = self.eval_property(RAMP, local_us, 1.0) as f64;
        self.speed * ramp * if self.reverse { -1.0 } else { 1.0 }
    }

    /// Media time travelled since the clip's first frame. This is the speed
    /// curve's area, so ramps stay exact when the clip is cut or trimmed.
    /// Keep in sync with `sourceOffset` in app/src/engine/timing.ts.
    pub fn source_offset(&self, local_us: f64) -> f64 {
        let travelled = match self.ramp() {
            Some(keys) => ramp_area(keys, local_us) - ramp_area(keys, 0.0),
            None => local_us,
        };
        travelled * self.speed * if self.reverse { -1.0 } else { 1.0 }
    }

    /// Clip-local time at which the media has moved by `offset_us`.
    pub fn local_for_offset(&self, offset_us: f64) -> f64 {
        let flat = offset_us / self.speed * if self.reverse { -1.0 } else { 1.0 };
        if self.ramp().is_none() {
            return flat;
        }
        let forward = if self.reverse { -offset_us } else { offset_us };
        let area = |local: f64| self.source_offset(local).abs() * local.signum();
        // The multiplier stays within the limits below, which brackets the answer.
        let (mut low, mut high) = (flat / MAX_RAMP - 1.0, flat / MIN_RAMP + 1.0);
        if flat < 0.0 {
            (low, high) = (flat / MIN_RAMP - 1.0, flat / MAX_RAMP + 1.0);
        }
        for _ in 0..60 {
            let mid = (low + high) * 0.5;
            if area(mid) < forward {
                low = mid;
            } else {
                high = mid;
            }
        }
        (low + high) * 0.5
    }

    /// The stretch of media this clip plays, whichever way it runs.
    pub fn source_range(&self) -> (TimeUs, TimeUs) {
        let (a, b) = (self.source_in_us, self.source_us_at(self.duration_us));
        (a.min(b), a.max(b))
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
                return a.value + (b.value - a.value) * a.easing.at(t);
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

impl Easing {
    pub fn at(self, t: f32) -> f32 {
        match self {
            Easing::Linear => t,
            Easing::EaseIn => t * t,
            Easing::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
            Easing::EaseInOut if t < 0.5 => 2.0 * t * t,
            Easing::EaseInOut => 1.0 - (-2.0 * t + 2.0).powi(2) / 2.0,
            Easing::Hold => 0.0,
        }
    }

    /// Area under `at` from 0 to `t`.
    fn area(self, t: f64) -> f64 {
        match self {
            Easing::Linear => t * t / 2.0,
            Easing::EaseIn => t * t * t / 3.0,
            Easing::EaseOut => t * t - t * t * t / 3.0,
            Easing::EaseInOut if t < 0.5 => 2.0 * t * t * t / 3.0,
            Easing::EaseInOut => t - 0.5 + 2.0 * (1.0 - t).powi(3) / 3.0,
            Easing::Hold => 0.0,
        }
    }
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
