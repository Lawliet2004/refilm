//! One test per editing rule that once produced a wrong cut.
use refilm_core::*;
use serde_json::{json, Value};

const S: TimeUs = US_PER_SEC;

struct Desk {
    store: ProjectStore,
}
impl Desk {
    /// V1, V2, A1, A2 with a ten-second video that has sound.
    fn new() -> Self {
        let mut project = Project::new("Test");
        project.assets = serde_json::from_value(json!([
            {"id":"vid","name":"vid.mp4","path":"/v.mp4","kind":"video","duration_us":10*S,"width":1920,"height":1080,"fps":30.0,"has_audio":true,"sample_rate":48000},
            {"id":"vid2","name":"vid2.mp4","path":"/w.mp4","kind":"video","duration_us":20*S,"width":1920,"height":1080,"fps":30.0,"has_audio":true,"sample_rate":48000},
            {"id":"mus","name":"mus.mp3","path":"/m.mp3","kind":"audio","duration_us":60*S,"width":0,"height":0,"fps":0.0,"has_audio":true,"sample_rate":48000}
        ])).unwrap();
        Self {
            store: ProjectStore::new(project),
        }
    }
    fn track(&self, i: usize) -> String {
        self.store.project().tracks[i].id.clone()
    }
    fn add(
        &mut self,
        track: usize,
        asset: &str,
        start: TimeUs,
        source: TimeUs,
        len: TimeUs,
    ) -> String {
        let track = self.track(track);
        self.run(json!({"type":"add_clip","track_id":track,"asset_id":asset,"timeline_start_us":start,"source_in_us":source,"duration_us":len}))
    }
    fn try_run(&mut self, command: Value) -> Result<CommandResult, CoreError> {
        self.store
            .dispatch(serde_json::from_value(command).unwrap(), CommandOrigin::Gui)
    }
    fn run(&mut self, command: Value) -> String {
        self.try_run(command)
            .unwrap()
            .created_ids
            .last()
            .cloned()
            .unwrap_or_default()
    }
    fn clip(&self, id: &str) -> &Clip {
        self.store.project().find_clip(id).unwrap().1
    }
    fn starts(&self, track: usize) -> Vec<TimeUs> {
        self.store.project().tracks[track]
            .clips
            .iter()
            .map(|c| c.timeline_start_us)
            .collect()
    }
}

#[test]
fn linked_clips_move_together_and_split_into_two_pairs() {
    let mut d = Desk::new();
    let v = d.add(0, "vid", 0, 0, 4 * S);
    let a = d.add(2, "vid", 0, 0, 4 * S);
    d.run(json!({"type":"link_clips","clip_a_id":v,"clip_b_id":a}));
    d.run(json!({"type":"move_clip","clip_id":v,"new_timeline_start_us":S}));
    assert_eq!(d.clip(&a).timeline_start_us, S);
    d.run(json!({"type":"batch","label":"Split","commands":[
        {"type":"split_clip","clip_id":v,"at_timeline_us":3*S},
        {"type":"split_clip","clip_id":a,"at_timeline_us":3*S}]}));
    let p = d.store.project();
    let (vr, ar) = (&p.tracks[0].clips[1], &p.tracks[2].clips[1]);
    assert_eq!(vr.linked_clip_id.as_ref(), Some(&ar.id));
    assert_eq!(ar.linked_clip_id.as_ref(), Some(&vr.id));
    assert_eq!(d.clip(&v).linked_clip_id.as_ref(), Some(&a));
    d.run(json!({"type":"remove_clip","clip_id":v}));
    assert_eq!(d.clip(&a).linked_clip_id, None);
}

#[test]
fn a_cut_leaves_the_animation_unchanged() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 0, 8 * S);
    for (t, v) in [(0, 1.0), (8 * S, 2.0)] {
        d.run(json!({"type":"set_keyframe","clip_id":c,"property":"transform.scale_x","local_time_us":t,"value":v,"easing":"ease_in_out"}));
    }
    let before = d.clip(&c).eval_property("transform.scale_x", 5 * S, 1.0);
    let right = d.run(json!({"type":"split_clip","clip_id":c,"at_timeline_us":3*S}));
    assert!(
        (d.clip(&right)
            .eval_property("transform.scale_x", 2 * S, 1.0)
            - before)
            .abs()
            < 1e-5
    );
    // Trimming the start moves the keyframes with the picture as well.
    d.run(json!({"type":"trim_clip","clip_id":right,"delta_in_us":S}));
    assert!((d.clip(&right).eval_property("transform.scale_x", S, 1.0) - before).abs() < 1e-5);
}

#[test]
fn trims_stop_at_the_end_of_the_media() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 6 * S, 2 * S);
    d.run(json!({"type":"trim_clip","clip_id":c,"new_duration_us":30*S}));
    assert_eq!(d.clip(&c).duration_us, 4 * S);
}

#[test]
fn ripple_trimming_the_start_closes_the_gap() {
    let mut d = Desk::new();
    let a = d.add(0, "vid", 0, 0, 4 * S);
    d.add(0, "vid", 4 * S, 0, 4 * S);
    d.run(json!({"type":"trim_clip","clip_id":a,"delta_in_us":S,"ripple":true}));
    assert_eq!(d.clip(&a).source_in_us, S);
    assert_eq!(d.starts(0), [0, 3 * S]);
}

#[test]
fn main_track_ripples_carry_sync_locked_tracks() {
    let mut d = Desk::new();
    let a = d.add(0, "vid", 0, 0, 4 * S);
    d.add(0, "vid", 4 * S, 0, 4 * S);
    d.add(1, "title", 5 * S, 0, S);
    d.add(2, "mus", 0, 0, 5 * S);
    d.add(2, "mus", 6 * S, 0, S);
    d.add(3, "mus", 5 * S, 0, S);
    let free = d.track(3);
    d.run(json!({"type":"set_track_audio","track_id":free,"sync_lock":false}));
    d.run(json!({"type":"remove_clip","clip_id":a,"ripple":true}));
    assert_eq!(d.starts(0), [0]);
    assert_eq!(d.starts(1), [S]);
    // Music under the cut stays put and the next cue closes up to it, never into it.
    assert_eq!(d.starts(2), [0, 5 * S]);
    assert_eq!(d.starts(3), [5 * S]);
}

#[test]
fn appending_moves_nothing_on_other_tracks() {
    let mut d = Desk::new();
    d.add(0, "vid", 0, 0, 2 * S);
    d.add(2, "mus", 3 * S, 0, S);
    let v1 = d.track(0);
    d.run(json!({"type":"insert_clip","track_id":v1,"asset_id":"vid","timeline_start_us":2*S,"duration_us":S,"ripple":true}));
    assert_eq!(d.starts(2), [3 * S]);
}

#[test]
fn roll_and_slide_respect_speed() {
    let mut d = Desk::new();
    let a = d.add(0, "vid", 0, 0, 2 * S);
    let b = d.add(0, "vid", 2 * S, 4 * S, 6 * S);
    d.run(json!({"type":"set_clip_speed","clip_id":b,"speed":2.0}));
    d.run(json!({"type":"roll_edit","left_clip_id":a,"right_clip_id":b,"delta_us":S}));
    assert_eq!(d.clip(&b).source_in_us, 6 * S);
    assert_eq!(d.clip(&b).duration_us, 2 * S);
}

#[test]
fn slowing_a_clip_never_covers_the_next_one() {
    let mut d = Desk::new();
    let a = d.add(0, "vid", 0, 0, 2 * S);
    d.add(0, "vid", 3 * S, 0, 2 * S);
    d.run(json!({"type":"set_clip_speed","clip_id":a,"speed":0.5}));
    assert_eq!(d.starts(0), [0, 4 * S]);
    // An impossible stretch reports the duration it could reach.
    d.run(json!({"type":"rate_stretch_clip","clip_id":a,"new_duration_us":10}));
    let c = d.clip(&a);
    assert_eq!(c.speed, 16.0);
    assert_eq!(c.duration_us, 2 * S / 16);
}

#[test]
fn freeze_frame_holds_one_moment_and_pushes_the_rest() {
    let mut d = Desk::new();
    let a = d.add(0, "vid", 0, S, 4 * S);
    let still =
        d.run(json!({"type":"freeze_frame","clip_id":a,"at_timeline_us":2*S,"duration_us":3*S}));
    assert_eq!(d.starts(0), [0, 2 * S, 5 * S]);
    let c = d.clip(&still);
    assert_eq!(c.timeline_to_source_us(2 * S), Some(3 * S));
    assert_eq!(c.timeline_to_source_us(4 * S), Some(3 * S));
    assert_eq!(d.store.project().tracks[0].clips[2].source_in_us, 3 * S);
}

#[test]
fn overwriting_trims_edges_cleanly() {
    let mut d = Desk::new();
    let a = d.add(0, "vid", 0, 0, 9 * S);
    d.run(json!({"type":"set_clip_transition","clip_id":a,"edge":"out","transition":{"kind":"cross_dissolve","duration_us":S}}));
    let v1 = d.track(0);
    d.run(json!({"type":"insert_clip","track_id":v1,"asset_id":"vid","timeline_start_us":3*S,"duration_us":2*S,"ripple":false}));
    let clips = &d.store.project().tracks[0].clips;
    assert_eq!(clips.len(), 3);
    assert!(clips[0].transition_out.is_none());
    assert!(clips[2].transition_out.is_some());
    assert_eq!(clips[2].source_in_us, 5 * S);
}

#[test]
fn impossible_edits_are_refused() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 0, S);
    let (v1, a1) = (d.track(0), d.track(2));
    for command in [
        json!({"type":"move_clip","clip_id":c,"target_track_id":a1,"new_timeline_start_us":0}),
        json!({"type":"insert_clip","track_id":v1,"asset_id":"mus","timeline_start_us":0}),
        json!({"type":"update_effect","clip_id":c,"effect_id":"nope","enabled":true}),
        json!({"type":"remove_effect","clip_id":c,"effect_id":"nope"}),
        json!({"type":"remove_marker","marker_id":"nope"}),
        json!({"type":"link_clips","clip_a_id":c,"clip_b_id":"nope"}),
    ] {
        assert!(d.try_run(command.clone()).is_err(), "{command}");
    }
}

#[test]
fn projects_saved_before_these_fields_still_open() {
    let mut old = serde_json::to_value(Desk::new().store.project()).unwrap();
    old["tracks"][0]["clips"] =
        json!([serde_json::to_value(Clip::new("title", "T", 0, 0, S)).unwrap()]);
    let clip = &mut old["tracks"][0]["clips"][0];
    clip.as_object_mut().unwrap().remove("freeze");
    clip["text_style"] = json!({"font_size":44.0,"color":"#fff","bg_color":"#000","bg_opacity":0.0,"stroke_width":0.0,"align":"center","position_y":0.5});
    let p: Project = serde_json::from_value(old).unwrap();
    assert_eq!(
        p.tracks[0].clips[0].text_style.as_ref().unwrap().animation,
        TextAnimation::None
    );
}

#[test]
fn a_linked_pair_is_trimmed_retimed_slipped_and_frozen_as_one() {
    let mut d = Desk::new();
    let v = d.add(0, "vid", 0, S, 4 * S);
    let a = d.add(2, "vid", 0, S, 4 * S);
    d.add(0, "vid", 4 * S, 0, S);
    d.add(2, "mus", 4 * S, 0, S);
    d.run(json!({"type":"link_clips","clip_a_id":v,"clip_b_id":a}));
    d.run(json!({"type":"trim_clip","clip_id":v,"delta_in_us":S,"ripple":true}));
    assert_eq!((d.starts(0), d.starts(2)), (vec![0, 3 * S], vec![0, 3 * S]));
    assert_eq!(
        (d.clip(&a).source_in_us, d.clip(&a).duration_us),
        (2 * S, 3 * S)
    );
    d.run(json!({"type":"slip_clip","clip_id":a,"delta_source_in_us":S}));
    assert_eq!(d.clip(&v).source_in_us, 3 * S);
    d.run(json!({"type":"freeze_frame","clip_id":v,"at_timeline_us":S,"duration_us":S}));
    assert_eq!(
        (d.starts(0), d.starts(2)),
        (vec![0, S, 2 * S, 4 * S], vec![0, 2 * S, 4 * S])
    );
    d.run(json!({"type":"set_clip_speed","clip_id":v,"speed":0.5}));
    assert_eq!(d.clip(&a).speed, 0.5);
}

#[test]
fn pasting_a_removed_clip_keeps_everything_set_on_it() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, S, 4 * S);
    d.run(json!({"type":"set_clip_speed","clip_id":c,"speed":2.0}));
    d.run(json!({"type":"add_effect","clip_id":c,"kind":"blur","params":{"amount":20.0}}));
    let copied = serde_json::to_value(d.clip(&c)).unwrap();
    d.run(json!({"type":"remove_clip","clip_id":c}));
    let (v1, a1) = (d.track(0), d.track(2));
    let pasted = d.run(
        json!({"type":"paste_clip","track_id":v1,"timeline_start_us":S,"clip":copied.clone()}),
    );
    assert_ne!(pasted, c);
    let clip = d.clip(&pasted);
    assert_eq!(
        (clip.speed, clip.effects.len(), clip.source_in_us),
        (2.0, 1, S)
    );
    let mut gone = copied;
    gone["asset_id"] = json!("deleted");
    assert!(d
        .try_run(json!({"type":"paste_clip","track_id":a1,"timeline_start_us":0,"clip":gone}))
        .is_err());
}

fn ramp(d: &mut Desk, c: &str) {
    d.run(json!({"type":"set_speed_ramp","clip_id":c,"points":[
        {"at":0.0,"speed":1.0},{"at":0.5,"speed":0.25},{"at":1.0,"speed":1.0}]}));
}
fn close(a: i64, b: i64) {
    assert!((a - b).abs() <= 40, "{a} is not close to {b}");
}

#[test]
fn a_speed_ramp_plays_the_same_media_over_a_new_duration() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 5 * S, 4 * S);
    ramp(&mut d, &c);
    let clip = d.clip(&c);
    // The average of a smooth curve between 1 and 0.25 is 0.625.
    close(clip.duration_us, (4.0 * S as f64 / 0.625) as i64);
    let (from, to) = clip.source_range();
    close(from, 5 * S);
    close(to, 9 * S);
    close(
        clip.local_for_offset(2.0 * S as f64) as i64,
        clip.duration_us / 2,
    );
    // A cut leaves every frame where it was.
    let at = 2 * S;
    let (whole, next) = (clip.source_us_at(at + S), clip.source_us_at(at));
    let right = d.run(json!({"type":"split_clip","clip_id":c,"at_timeline_us":at}));
    close(d.clip(&right).source_in_us, next);
    close(d.clip(&right).source_us_at(S), whole);
    // Removing the ramp gives the plain duration back.
    d.run(json!({"type":"set_speed_ramp","clip_id":c,"points":[]}));
    close(d.clip(&c).duration_us, next - 5 * S);
    assert!(d.try_run(json!({"type":"set_keyframe","clip_id":c,"property":"speed","local_time_us":0,"value":2.0,"easing":"linear"})).is_err());
}

#[test]
fn a_reversed_clip_runs_down_from_the_end_and_edits_stay_exact() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 5 * S, 4 * S);
    d.run(json!({"type":"set_clip_reverse","clip_id":c,"reverse":true}));
    let clip = d.clip(&c);
    assert_eq!(
        (clip.source_in_us, clip.source_us_at(S), clip.duration_us),
        (9 * S, 8 * S, 4 * S)
    );
    // The tail can grow until the media starts, and the head until it ends.
    d.run(json!({"type":"trim_clip","clip_id":c,"new_duration_us":60 * S}));
    assert_eq!(d.clip(&c).duration_us, 9 * S);
    d.run(json!({"type":"trim_clip","clip_id":c,"delta_in_us":2 * S}));
    assert_eq!(
        (d.clip(&c).source_in_us, d.clip(&c).duration_us),
        (7 * S, 7 * S)
    );
    d.run(json!({"type":"slip_clip","clip_id":c,"delta_source_in_us":-5 * S}));
    assert_eq!(d.clip(&c).source_range(), (0, 7 * S));
    let right = d.run(json!({"type":"split_clip","clip_id":c,"at_timeline_us":5 * S}));
    assert_eq!(d.clip(&right).source_in_us, 4 * S);
    // Reversing a ramp mirrors it, and doing it twice changes nothing.
    let r = d.add(1, "vid", 0, 0, 4 * S);
    d.run(json!({"type":"set_speed_ramp","clip_id":r,"points":[{"at":0.0,"speed":2.0},{"at":1.0,"speed":0.5}]}));
    let before = d.clip(&r).clone();
    d.run(json!({"type":"set_clip_reverse","clip_id":r,"reverse":true}));
    let turned = d.clip(&r).clone();
    close(
        turned.source_us_at(S),
        before.source_us_at(before.duration_us - S),
    );
    d.run(json!({"type":"set_clip_reverse","clip_id":r,"reverse":false}));
    close(d.clip(&r).source_in_us, before.source_in_us);
    assert_eq!(d.clip(&r).keyframes, before.keyframes);
}

#[test]
fn multicam_switches_keep_every_camera_in_sync() {
    let mut d = Desk::new();
    let (v, a) = (d.track(0), d.track(2));
    let make = |b: i64| {
        json!({"type":"create_multicam","name":"Talk","track_id":v,"audio_track_id":a,"audio_asset_id":"vid","timeline_start_us":0,
        "angles":[{"asset_id":"vid","name":"Wide","offset_us":0},{"asset_id":"vid2","name":"Close","offset_us":b}]})
    };
    assert!(d.try_run(make(500 * S)).is_err());
    let c = d.run(make(3 * S));
    let whole = d.clip(&c).duration_us;
    assert!(d.clip(&c).audio.muted && d.clip(&c).linked_clip_id.is_some());
    let right =
        d.run(json!({"type":"switch_angle","clip_id":c,"asset_id":"vid2","at_timeline_us":2 * S}));
    let clip = d.clip(&right);
    assert_eq!(
        (clip.asset_id.as_str(), clip.source_in_us, clip.duration_us),
        ("vid2", 5 * S, whole - 2 * S)
    );
    // The sound is still one piece.
    assert_eq!(d.store.project().tracks[2].clips.len(), 1);
    assert_eq!(d.store.project().tracks[2].clips[0].duration_us, whole);
    d.run(json!({"type":"switch_angle","clip_id":right,"asset_id":"vid","at_timeline_us":null}));
    assert_eq!(d.clip(&right).source_in_us, 2 * S);
}

#[test]
fn masks_and_plugins_are_stored_and_cleaned_up() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 0, 4 * S);
    d.run(json!({"type":"set_clip_mask","clip_id":c,"mask":{"shape":"rectangle","width":0.2}}));
    d.run(
        json!({"type":"set_keyframes","clip_id":c,"property":"mask.x","keyframes":[
        {"time_us":S,"value":0.2,"easing":"linear"},{"time_us":0,"value":0.0,"easing":"linear"}]}),
    );
    assert_eq!(d.clip(&c).keyframes["mask.x"][0].time_us, 0);
    assert_eq!(d.clip(&c).mask.unwrap().height, 0.5);
    d.run(json!({"type":"set_clip_mask","clip_id":c,"mask":null}));
    assert!(d.clip(&c).keyframes.is_empty());
    let plugin = json!({"id":"tint","name":"Tint","params":[{"id":"amount","name":"Amount","default":50.0}],"code":"vec4 effect(vec2 uv) { return pick(uv); }"});
    d.run(json!({"type":"install_plugin","plugin":plugin}));
    d.run(json!({"type":"add_effect","clip_id":c,"kind":"plugin:tint","params":{}}));
    d.run(json!({"type":"remove_plugin","plugin_id":"tint"}));
    assert!(d.clip(&c).effects.is_empty());
    assert!(d
        .try_run(json!({"type":"install_plugin","plugin":{"id":"bad id","name":"x","code":"x"}}))
        .is_err());
}

#[test]
fn a_tracked_mask_stays_on_its_subject_when_the_timing_changes() {
    let mut d = Desk::new();
    let c = d.add(0, "vid", 0, 2 * S, 6 * S);
    d.run(json!({"type":"set_clip_mask","clip_id":c,"mask":{}}));
    d.run(json!({"type":"set_keyframes","clip_id":c,"property":"mask.x","keyframes":[
        {"time_us":0,"value":0.0,"easing":"linear"},{"time_us":S * 3 / 2,"value":0.15,"easing":"linear"},
        {"time_us":6 * S,"value":0.6,"easing":"linear"}]}));
    for change in [
        json!({"type":"set_speed_ramp","clip_id":c,"points":[{"at":0.0,"speed":3.0},{"at":1.0,"speed":0.4}]}),
        json!({"type":"set_clip_reverse","clip_id":c,"reverse":true}),
        json!({"type":"set_clip_speed","clip_id":c,"speed":2.0}),
    ] {
        d.run(change);
        let clip = d.clip(&c);
        let mut now: Vec<_> = clip.keyframes["mask.x"]
            .iter()
            .map(|k| (clip.source_us_at(k.time_us), k.value))
            .collect();
        now.sort_by_key(|m| m.0);
        for (m, (at, value)) in now
            .iter()
            .zip([(2 * S, 0.0), (S * 7 / 2, 0.15), (8 * S, 0.6)])
        {
            close(m.0, at);
            assert_eq!(m.1, value);
        }
    }
    let (from, to) = d.clip(&c).source_range();
    close(from, 2 * S);
    close(to, 8 * S);
}
