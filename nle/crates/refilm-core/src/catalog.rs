//! A reference of every edit an agent can send, served on demand over MCP.
//! Keeping it out of the tool list saves context, and the tests below fail when
//! a command is added or its fields change without updating the reference.
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize)]
pub struct EditSpec {
    pub name: &'static str,
    pub group: &'static str,
    pub about: &'static str,
    pub example: Value,
}

/// Commands that never belong in an agent's edit. View state has its own tools,
/// and media is probed on import rather than described by the caller.
pub const RESERVED_COMMANDS: [&str; 8] = [
    "set_selection",
    "set_playhead",
    "import_media",
    "set_asset_proxy",
    "set_transcript",
    // Carries a whole clip. Agents use duplicate_clip.
    "paste_clip",
    // Code is only added by the person at the editor.
    "install_plugin",
    "remove_plugin",
];

pub fn edit_catalog() -> Vec<EditSpec> {
    let spec = |group, name, about, fields: Value| {
        let mut example = fields;
        example["type"] = json!(name);
        EditSpec {
            name,
            group,
            about,
            example,
        }
    };
    let mut out = Vec::with_capacity(48);
    let cut = |name, about, fields| spec("cut", name, about, fields);
    out.extend([
        cut("insert_clip", "Place media on a track. ripple pushes later clips, otherwise it overwrites.",
            json!({"track_id":"trk","asset_id":"ast","timeline_start_us":0,"source_in_us":0,"duration_us":2000000,"ripple":true})),
        cut("split_clip", "Cut a clip in two at a timeline time inside it.",
            json!({"clip_id":"clp","at_timeline_us":4000000})),
        cut("trim_clip", "delta_in_us moves the left edge (positive shortens). new_duration_us sets the length.",
            json!({"clip_id":"clp","delta_in_us":500000,"new_duration_us":3000000,"ripple":true})),
        cut("move_clip", "Move in time and optionally to another track of the same kind.",
            json!({"clip_id":"clp","target_track_id":"trk","new_timeline_start_us":6000000})),
        cut("remove_clip", "Delete a clip. ripple closes the gap; on the main video track, sync-locked tracks follow.",
            json!({"clip_id":"clp","ripple":true})),
        cut("duplicate_clip", "Copy a clip with its settings.",
            json!({"clip_id":"clp","target_track_id":null,"new_timeline_start_us":9000000})),
        cut("slip_clip", "Change which part of the source shows without moving the clip.",
            json!({"clip_id":"clp","delta_source_in_us":250000})),
        cut("slide_clip", "Move a clip between its neighbours, adjusting both.",
            json!({"clip_id":"clp","delta_us":250000})),
        cut("roll_edit", "Move the cut between two adjacent clips.",
            json!({"left_clip_id":"clp_a","right_clip_id":"clp_b","delta_us":-250000})),
        cut("rate_stretch_clip", "Fit a clip to a duration by changing its speed.",
            json!({"clip_id":"clp","new_duration_us":3000000})),
        cut("freeze_frame", "Hold the frame at a time inside the clip for duration_us, pushing the rest later.",
            json!({"clip_id":"clp","at_timeline_us":4000000,"duration_us":2000000})),
        cut("set_clip_speed", "1.0 is normal speed. The duration follows, and later clips move only if they would overlap.",
            json!({"clip_id":"clp","speed":0.5})),
        cut("set_clip_reverse", "Play a clip backwards.", json!({"clip_id":"clp","reverse":true})),
        cut("set_speed_ramp", "Vary the speed along a clip. at runs from 0 (start) to 1 (end); speed multiplies the clip speed. The duration follows. [] removes the ramp.",
            json!({"clip_id":"clp","points":[{"at":0.0,"speed":1.0},{"at":0.5,"speed":0.3},{"at":1.0,"speed":1.0}]})),
        cut("create_multicam", "Place 2 to 9 recordings of the same moment as one clip. offset_us is each recording's own time at a shared instant.",
            json!({"name":"Interview","angles":[{"asset_id":"ast_a","name":"Wide","offset_us":0},{"asset_id":"ast_b","name":"Close","offset_us":1200000}],
                "track_id":"trk","audio_track_id":null,"audio_asset_id":null,"timeline_start_us":0})),
        cut("switch_angle", "Show another camera of a multicam clip from at_timeline_us on. null switches the whole clip.",
            json!({"clip_id":"clp","asset_id":"ast_b","at_timeline_us":4000000})),
        cut("lift_range", "Remove a range and leave a gap. Empty track_ids means every track.",
            json!({"start_us":1000000,"end_us":2000000,"track_ids":[]})),
        cut("extract_range", "Remove a range and close the gap.",
            json!({"start_us":1000000,"end_us":2000000,"track_ids":[]})),
        cut("link_clips", "Link a picture clip with its sound.",
            json!({"clip_a_id":"clp_a","clip_b_id":"clp_b"})),
        cut("unlink_clip", "Remove a clip's link.", json!({"clip_id":"clp"})),
    ]);
    let look = |name, about, fields| spec("clip", name, about, fields);
    out.extend([
        look("add_clip", "Add a title with asset_id \"title\" on a subtitle track, or asset_id \"adjustment\" on a video track to grade everything below it. For media use insert_clip.",
            json!({"track_id":"trk","asset_id":"title","name":"Opening","timeline_start_us":0,"source_in_us":null,"duration_us":3000000,
                "text":"Opening","text_style":{"font_size":94.0,"color":"#FFFFFF","bg_color":"#000000","bg_opacity":0.0,"stroke_width":0.0,"align":"center","position_y":0.5},"audio":null})),
        look("update_clip_text", "Replace the words or the style of a title. style also takes stroke_color, shadow (0 to 1), font (sans, serif, mono) and animation (none, fade, rise, pop, typewriter).",
            json!({"clip_id":"clp","text":"New words","style":null})),
        look("set_clip_transition", "edge is in or out. kind: cross_dissolve, dip_to_black, dip_to_white, wipe_left, wipe_right, wipe_up, wipe_down, push_left, push_right, push_up, push_down, iris, blur, zoom. Between touching clips, set it on one side of the cut and the other clip shows through. null removes it.",
            json!({"clip_id":"clp","edge":"in","transition":{"kind":"cross_dissolve","duration_us":500000}})),
        look("set_keyframe", "Animate transform.x, transform.y, transform.scale_x, transform.scale_y, transform.rotation_deg, transform.opacity, audio.gain, any color value such as color.exposure, effect.<effect_id>.amount, or mask.x, mask.y, mask.width, mask.height, mask.rotation_deg and mask.feather. local_time_us counts from the clip start. easing: linear, ease_in, ease_out, ease_in_out, hold.",
            json!({"clip_id":"clp","property":"transform.scale_x","local_time_us":0,"value":1.0,"easing":"ease_in_out"})),
        look("set_keyframes", "Replace the whole animation of one property. [] removes it.",
            json!({"clip_id":"clp","property":"mask.x","keyframes":[{"time_us":0,"value":0.0,"easing":"linear"}]})),
        look("set_clip_mask", "Draw a shape on the clip. shape: rectangle, ellipse, line. mode cut hides the outside; effects limits effects and color to the inside. x and y run from -0.5 to 0.5 around the middle; width, height and feather are shares of the picture. null removes it.",
            json!({"clip_id":"clp","mask":{"shape":"ellipse","mode":"cut","x":0.0,"y":0.0,"width":0.4,"height":0.5,"rotation_deg":0.0,"feather":0.03,"invert":false}})),
        look("remove_keyframe", "Delete one keyframe.",
            json!({"clip_id":"clp","property":"transform.scale_x","local_time_us":0})),
        look("update_transform", "Replace the whole transform. set_clip_properties changes single fields.",
            json!({"clip_id":"clp","transform":{"x":0.0,"y":0.0,"scale_x":1.2,"scale_y":1.2,"rotation_deg":0.0,"opacity":1.0,"anchor_x":0.0,"anchor_y":0.0}})),
        look("update_color", "Replace the whole grade. set_clip_properties changes single fields.",
            json!({"clip_id":"clp","color":{"exposure":0.2,"contrast":1.1,"saturation":1.05,"temperature":0.1,"lut_path":null,"lut_strength":1.0}})),
        look("update_audio", "Replace the clip's sound settings. gain 1.0 is 0 dB.",
            json!({"clip_id":"clp","audio":{"gain":0.8,"pan":0.0,"muted":false,"fade_in_us":250000,"fade_out_us":500000}})),
        look("update_clip_crop", "Insets from 0.0 to 0.5 of the frame.",
            json!({"clip_id":"clp","crop":{"left":0.0,"right":0.0,"top":0.1,"bottom":0.1,"feather":0.0}})),
        look("set_clip_blend_mode", "normal, multiply, screen, overlay, add, soft_light or difference.",
            json!({"clip_id":"clp","blend_mode":"screen"})),
        look("set_clip_enabled", "Hide or silence a clip without deleting it.",
            json!({"clip_id":"clp","enabled":false})),
        look("rename_clip", "Change the clip's label.", json!({"clip_id":"clp","name":"Hero shot"})),
        look("set_clip_label", "Set a label color, or null to clear it.",
            json!({"clip_id":"clp","label_color":"#7a8fdc"})),
        look("add_effect", "Attach an effect. amount runs from 0 to 100. Kinds: blur, glow, mosaic, rgb_split, grain, invert, posterize (amount), mirror (no parameters), chroma_key (color, similarity 0 to 1, smoothness 0 to 1).",
            json!({"clip_id":"clp","kind":"blur","params":{"amount":20.0}})),
        look("update_effect", "Toggle an effect or change its parameters.",
            json!({"clip_id":"clp","effect_id":"fx","enabled":true,"params":null})),
        look("remove_effect", "Detach an effect.", json!({"clip_id":"clp","effect_id":"fx"})),
    ]);
    let track = |name, about, fields| spec("track", name, about, fields);
    out.extend([
        track(
            "add_track",
            "kind is video, audio or subtitle.",
            json!({"name":"V3","kind":"video"}),
        ),
        track(
            "rename_track",
            "Change a track's name.",
            json!({"track_id":"trk","name":"Dialogue"}),
        ),
        track(
            "reorder_track",
            "Move a track in the stack. Later video tracks draw on top.",
            json!({"track_id":"trk","new_index":2}),
        ),
        track(
            "remove_track",
            "Delete a track and its clips.",
            json!({"track_id":"trk"}),
        ),
        track(
            "set_track_flags",
            "Mute, solo or hide a track. Only the editor can lock tracks.",
            json!({"track_id":"trk","muted":true,"solo":null,"locked":null,"visible":null}),
        ),
        track(
            "set_track_audio",
            "Mix a track. gain 1.0 is 0 dB, pan runs from -1.0 to 1.0.",
            json!({"track_id":"trk","gain":0.7,"pan":0.0,"targeted":null,"sync_lock":null}),
        ),
        track(
            "set_track_eq",
            "Three bands from -12 to 12 dB.",
            json!({"track_id":"trk","eq":{"low_db":-3.0,"mid_db":0.0,"high_db":2.0}}),
        ),
    ]);
    let seq = |name, about, fields| spec("sequence", name, about, fields);
    out.extend([
        seq("update_project_settings", "Rename the project or change the sequence. Either field can be null.",
            json!({"name":"Launch film","settings":{"width":1080,"height":1920,"fps":30.0,"sample_rate":48000}})),
        seq("add_marker", "Leave a note on the timeline.",
            json!({"time_us":4000000,"label":"Beat drop","color":"#ffc179"})),
        seq("remove_marker", "Delete a marker.", json!({"marker_id":"mrk"})),
        seq("set_in_out", "Set the range used by looping and export. null clears a point.",
            json!({"in_point_us":0,"out_point_us":15000000})),
        seq("set_use_proxies", "Play lighter copies when they exist.", json!({"enabled":true})),
        seq("remove_media", "Remove a source and every clip that uses it.", json!({"asset_id":"ast"})),
        seq("relink_media", "Point a source at a new file.",
            json!({"asset_id":"ast","new_path":"/absolute/path/clip.mp4"})),
        seq("batch", "Up to 500 edits previewed, applied and undone as one.",
            json!({"label":"Tighten the opening","commands":[
                {"type":"split_clip","clip_id":"clp","at_timeline_us":4000000},
                {"type":"add_marker","time_us":4000000,"label":"New cut","color":null}]})),
    ]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Command;
    use std::collections::BTreeSet;

    #[test]
    fn every_example_is_a_real_command() {
        for spec in edit_catalog() {
            serde_json::from_value::<Command>(spec.example.clone())
                .unwrap_or_else(|e| panic!("{}: {e}", spec.name));
        }
    }

    #[test]
    fn catalog_covers_every_command() {
        // Serde lists the accepted tags when it meets an unknown one, so the
        // enum itself is the source of truth.
        let error = serde_json::from_value::<Command>(json!({"type":"?"}))
            .unwrap_err()
            .to_string();
        let actual: BTreeSet<_> = error
            .split_once("expected one of")
            .expect("serde lists variants")
            .1
            .split('`')
            .skip(1)
            .step_by(2)
            .map(str::to_owned)
            .collect();
        let documented: BTreeSet<_> = edit_catalog()
            .iter()
            .map(|s| s.name)
            .chain(RESERVED_COMMANDS)
            .map(str::to_owned)
            .collect();
        assert_eq!(actual, documented);
    }
}
