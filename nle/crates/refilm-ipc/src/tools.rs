//! The MCP tool list. It lives beside the session so the server and the editor's
//! own Agent control window always describe the same tools.
use serde_json::{json, Value};

pub const INSTRUCTIONS: &str = "You control the ReFilm Studio editor that is open on this computer. \
Start with get_timeline_state and keep its id and revision; every edit needs both. Times are microseconds \
unless a field asks for a timecode. Look before and after you cut with capture_contact_sheet or capture_viewport. \
Send related edits as one batch. In review mode an edit waits for the person at the editor: call wait_for_review, \
never resend it. playback and set_view only change what the person sees, so use them to show your work.";

const TC: &str = "Timecode such as 4.5s, 850ms or 00:01:12.500.";

struct Kind {
    read: bool,
    destructive: bool,
}
const READ: Kind = Kind {
    read: true,
    destructive: false,
};
const VIEW: Kind = Kind {
    read: false,
    destructive: false,
};
const EDIT: Kind = Kind {
    read: false,
    destructive: true,
};

fn tool(
    group: &str,
    name: &str,
    title: &str,
    about: &str,
    kind: Kind,
    props: Value,
    required: &[&str],
) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": about,
        "inputSchema": {"type":"object","properties":props,"required":required,"additionalProperties":false},
        "annotations": {"readOnlyHint":kind.read,"destructiveHint":kind.destructive,"openWorldHint":false},
        "_meta": {"refilm/group":group}
    })
}

pub fn tool_definitions() -> Vec<Value> {
    let range = |low: f64, high: f64| json!({"type":"number","minimum":low,"maximum":high});
    let guard = |mut props: Value| {
        props["project_id"] = json!({"type":"string","description":"id from get_timeline_state."});
        props["revision"] =
            json!({"type":"integer","minimum":0,"description":"revision from get_timeline_state."});
        props
    };
    vec![
        tool("Look", "get_timeline_state", "Read the timeline",
            "Read tracks, media and clips as compact rows in microseconds. Use next_offset to page. Pass project_id and if_revision for a cheap change check, clip_id for one clip in full, transcript_asset_id for transcript rows, or full for everything including file paths.",
            READ, json!({
                "full":{"type":"boolean"},"clip_id":{"type":"string"},"project_id":{"type":"string"},
                "if_revision":{"type":"integer"},"transcript_asset_id":{"type":"string"},
                "offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":200}
            }), &[]),
        tool("Look", "capture_viewport", "See one frame",
            "Render the composited frame at a timecode, or at the playhead, as a PNG.",
            READ, json!({
                "timecode":{"type":"string","description":TC},
                "width":{"type":"integer","minimum":16,"maximum":1920,"default":640},
                "height":{"type":"integer","minimum":16,"maximum":1920,"default":360}
            }), &[]),
        tool("Look", "capture_contact_sheet", "See the whole cut",
            "Render several frames in one PNG grid, far cheaper than single captures. mode clips shows the middle of each shot, mode even spaces frames over the range. The reply lists the time of each cell, left to right and top to bottom.",
            READ, json!({
                "mode":{"type":"string","enum":["clips","even"],"default":"clips"},
                "count":{"type":"integer","minimum":1,"maximum":25,"default":12},
                "from":{"type":"string","description":TC},"to":{"type":"string","description":TC},
                "cell_width":{"type":"integer","minimum":96,"maximum":480,"default":256}
            }), &[]),
        tool("Look", "measure_frame", "Read the scopes",
            "Measure exposure, clipping, contrast, saturation and color cast at a timecode, as numbers from 0 to 100. Use it to match shots or check a grade.",
            READ, json!({"timecode":{"type":"string","description":TC}}), &[]),
        tool("Look", "get_history", "Read the edit history",
            "List undo history, checkpoints and recent activity with who made each change.",
            READ, json!({"limit":{"type":"integer","minimum":1,"maximum":200,"default":30}}), &[]),
        tool("Show", "playback", "Control playback",
            "Play, pause, seek, step or shuttle the program monitor. Returns the playhead. Never changes the cut.",
            VIEW, json!({
                "action":{"type":"string","enum":["play","pause","toggle","seek","step","shuttle","loop"]},
                "timecode":{"type":"string","description":"For seek, or where to start for play. "},
                "frames":{"type":"integer","description":"For step. Negative goes back.","default":1},
                "rate":{"type":"number","minimum":-8,"maximum":8,"description":"For shuttle. 1 is normal speed."},
                "enabled":{"type":"boolean","description":"For loop."}
            }), &["action"]),
        tool("Show", "set_view", "Arrange the editor",
            "Switch workspace, select clips, open media in the source monitor, or zoom the timeline to fit. Never changes the cut.",
            VIEW, json!({
                "workspace":{"type":"string","enum":["editing","color","audio","effects","captions"]},
                "select_clip_ids":{"type":"array","items":{"type":"string"},"maxItems":500},
                "source_asset_id":{"type":"string"},
                "fit_timeline":{"type":"boolean"}
            }), &[]),
        tool("Edit", "dispatch_edit", "Edit the timeline",
            "Submit one command or a batch of up to 500 for review; applies at once in automatic mode. Common commands: insert_clip, split_clip, trim_clip, move_clip, remove_clip, add_clip (titles), set_clip_transition, set_keyframe, add_track, add_marker. Call describe_edits for fields. Example: {\"type\":\"batch\",\"label\":\"Rough cut\",\"commands\":[{\"type\":\"split_clip\",\"clip_id\":\"...\",\"at_timeline_us\":4000000}]}. Never resend a pending edit.",
            EDIT, guard(json!({"command":{"type":"object"}})), &["command","project_id","revision"]),
        tool("Edit", "set_clip_properties", "Adjust clips",
            "Change only the given properties on one or more clips; everything else stays. Goes through the same review as dispatch_edit.",
            EDIT, guard(json!({
                "clip_ids":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":200},
                "label":{"type":"string","description":"Short summary shown to the editor."},
                "transform":{"type":"object","description":"x and y move by a fraction of the frame, scale 1.0 is 100%.","properties":{
                    "x":range(-4.,4.),"y":range(-4.,4.),"scale_x":range(-20.,20.),"scale_y":range(-20.,20.),
                    "rotation_deg":range(-3600.,3600.),"opacity":range(0.,1.),"anchor_x":range(-1.,1.),"anchor_y":range(-1.,1.)}},
                "color":{"type":"object","description":"contrast and saturation are 1.0 when neutral, the rest 0.0.","properties":{
                    "exposure":range(-2.,2.),"contrast":range(0.,2.),"saturation":range(0.,2.),"temperature":range(-1.,1.),"tint":range(-1.,1.),
                    "highlights":range(-1.,1.),"shadows":range(-1.,1.),"whites":range(-1.,1.),"blacks":range(-1.,1.),"vibrance":range(-1.,1.),
                    "vignette":range(-1.,1.),"sharpen":range(0.,1.),"lut_path":{"type":["string","null"]},"lut_strength":range(0.,1.)}},
                "audio":{"type":"object","properties":{
                    "gain":range(0.,4.),"pan":range(-1.,1.),"muted":{"type":"boolean"},
                    "fade_in_us":{"type":"integer","minimum":0},"fade_out_us":{"type":"integer","minimum":0}}},
                "crop":{"type":"object","properties":{
                    "left":range(0.,0.5),"right":range(0.,0.5),"top":range(0.,0.5),"bottom":range(0.,0.5),"feather":range(0.,0.25)}},
                "speed":range(0.05,16.),
                "enabled":{"type":"boolean"},
                "blend_mode":{"type":"string","enum":["normal","multiply","screen","overlay","add","soft_light","difference"]}
            })), &["clip_ids","project_id","revision"]),
        tool("Edit", "describe_edits", "Look up edit commands",
            "List every command dispatch_edit accepts with its purpose and a valid example. Filter by group or by exact names.",
            READ, json!({
                "group":{"type":"string","enum":["cut","clip","track","sequence"]},
                "names":{"type":"array","items":{"type":"string"}}
            }), &[]),
        tool("Edit", "import_media", "Import a file",
            "Bring a local video, image or audio file into the project, including generated footage. Give track_id to insert it in the same edit (at the end unless start_us is set).",
            EDIT, guard(json!({
                "path":{"type":"string","description":"Absolute path."},
                "track_id":{"type":"string"},"start_us":{"type":"integer","minimum":0}
            })), &["path","project_id","revision"]),
        tool("Edit", "wait_for_review", "Wait for approval",
            "Wait until the person applies or dismisses the pending edit, then return the outcome and the new revision. Returns awaiting_review on timeout; call it again.",
            READ, json!({
                "id":{"type":"string","description":"id returned by the edit. Defaults to the pending one."},
                "timeout_s":{"type":"integer","minimum":1,"maximum":55,"default":45}
            }), &[]),
        tool("Protect", "create_checkpoint", "Save a checkpoint",
            "Save a named snapshot before a risky series of edits.",
            VIEW, json!({"name":{"type":"string"}}), &["name"]),
        tool("Protect", "restore_checkpoint", "Restore a checkpoint",
            "Return to a named snapshot. Automatic mode only.",
            EDIT, json!({"name":{"type":"string"}}), &["name"]),
        tool("Protect", "undo", "Undo", "Undo the last edit. Automatic mode only.", EDIT, json!({}), &[]),
        tool("Protect", "redo", "Redo", "Redo the last undone edit. Automatic mode only.", EDIT, json!({}), &[]),
        tool("Deliver", "export_video", "Export the video",
            "Queue an export to a new file and return its job id at once; follow it with export_status. Automatic mode only.",
            EDIT, json!({
                "output_path":{"type":"string","description":"Absolute path of a new .mp4, .mov or .mkv file."},
                "width":{"type":"integer","minimum":16,"maximum":8192},"height":{"type":"integer","minimum":16,"maximum":8192},
                "fps":{"type":"number","minimum":1,"maximum":240},
                "crf":{"type":"integer","minimum":0,"maximum":51,"default":18},
                "preset":{"type":"string","default":"fast"},
                "use_in_out_range":{"type":"boolean","default":false}
            }), &["output_path"]),
        tool("Deliver", "export_status", "Follow exports",
            "Read progress for export jobs, or cancel one that you started.",
            VIEW, json!({"job_id":{"type":"string"},"cancel":{"type":"boolean","default":false}}), &[]),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn tools_are_unique_closed_and_small() {
        let tools = tool_definitions();
        let names: HashSet<_> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names.len(), tools.len());
        for t in &tools {
            let props = t["inputSchema"]["properties"].as_object().unwrap();
            for name in t["inputSchema"]["required"].as_array().unwrap() {
                assert!(props.contains_key(name.as_str().unwrap()), "{}", t["name"]);
            }
        }
        // The list is sent to the model in every conversation.
        assert!(json!(tools).to_string().len() < 13_000);
    }
}
