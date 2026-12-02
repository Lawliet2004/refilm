pub mod commands;
pub mod engine;
pub mod model;
pub mod time;

pub use commands::{
    ActivityEntry, CheckpointInfo, Command, CommandOrigin, CommandResult, HistoryEntry,
};
pub use engine::{CoreError, ProjectStore};
pub use model::*;
pub use time::*;

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_asset() -> MediaAsset {
        MediaAsset {
            id: "ast_demo".into(),
            name: "clip.mp4".into(),
            path: "/tmp/clip.mp4".into(),
            proxy_path: None,
            kind: MediaKind::Video,
            duration_us: 10 * US_PER_SEC,
            width: 1920,
            height: 1080,
            fps: 30.0,
            has_audio: true,
            sample_rate: 48_000,
        }
    }

    #[test]
    fn split_ripple_and_undo_work_atomically() {
        let mut store = ProjectStore::new(Project::new("Test Edit"));
        let v1_id = store.project().tracks[0].id.clone();

        store
            .dispatch(
                Command::ImportMedia {
                    asset: sample_asset(),
                },
                CommandOrigin::Cli,
            )
            .unwrap();

        let add_res = store
            .dispatch(
                Command::AddClip {
                    track_id: v1_id.clone(),
                    asset_id: "ast_demo".into(),
                    name: None,
                    timeline_start_us: 0,
                    source_in_us: None,
                    duration_us: None,
                    text: None,
                },
                CommandOrigin::Gui,
            )
            .unwrap();
        let clip_id = add_res.created_ids[0].clone();

        // Split at 4 seconds -> [0..4s] and [4s..10s]
        let split_res = store
            .dispatch(
                Command::SplitClip {
                    clip_id: clip_id.clone(),
                    at_timeline_us: 4 * US_PER_SEC,
                },
                CommandOrigin::AiAgent,
            )
            .unwrap();
        let right_id = split_res.created_ids[0].clone();
        assert_eq!(store.project().tracks[0].clips.len(), 2);
        assert_eq!(store.project().tracks[0].clips[0].duration_us, 4 * US_PER_SEC);
        assert_eq!(store.project().tracks[0].clips[1].source_in_us, 4 * US_PER_SEC);
        assert_eq!(store.project().tracks[0].clips[1].duration_us, 6 * US_PER_SEC);

        // Ripple delete left clip -> right clip shifts to 0s
        store
            .dispatch(
                Command::RemoveClip {
                    clip_id: clip_id.clone(),
                    ripple: true,
                },
                CommandOrigin::AiAgent,
            )
            .unwrap();
        assert_eq!(store.project().tracks[0].clips.len(), 1);
        assert_eq!(store.project().tracks[0].clips[0].id, right_id);
        assert_eq!(store.project().tracks[0].clips[0].timeline_start_us, 0);

        // Undo brings back both clips
        store.undo(CommandOrigin::Gui).unwrap();
        assert_eq!(store.project().tracks[0].clips.len(), 2);
        assert_eq!(store.project().tracks[0].clips[1].timeline_start_us, 4 * US_PER_SEC);
    }

    #[test]
    fn checkpoints_restore_ai_edits() {
        let mut store = ProjectStore::new(Project::new("AI Safety"));
        let v1_id = store.project().tracks[0].id.clone();
        store
            .dispatch(
                Command::ImportMedia {
                    asset: sample_asset(),
                },
                CommandOrigin::Gui,
            )
            .unwrap();
        store.create_checkpoint("before_ai");

        store
            .dispatch(
                Command::AddClip {
                    track_id: v1_id,
                    asset_id: "ast_demo".into(),
                    name: None,
                    timeline_start_us: 0,
                    source_in_us: None,
                    duration_us: None,
                    text: None,
                },
                CommandOrigin::AiAgent,
            )
            .unwrap();
        assert_eq!(store.project().tracks[0].clips.len(), 1);

        store
            .restore_checkpoint("before_ai", CommandOrigin::Gui)
            .unwrap();
        assert_eq!(store.project().tracks[0].clips.len(), 0);
    }

    #[test]
    fn parse_and_format_timecodes() {
        assert_eq!(parse_timecode("12.5s").unwrap(), 12_500_000);
        assert_eq!(parse_timecode("500ms").unwrap(), 500_000);
        assert_eq!(parse_timecode("00:01:02.250").unwrap(), 62_250_000);
        assert_eq!(format_timecode(62_250_000), "00:01:02.250");
        assert_eq!(format_smpte_timecode(US_PER_SEC + 500_000, 30.0, false), "00:00:01:15");
    }

    #[test]
    fn slip_roll_rate_stretch_and_insert_work() {
        let mut store = ProjectStore::new(Project::new("Premiere Tools"));
        let v1_id = store.project().tracks[0].id.clone();
        store
            .dispatch(
                Command::ImportMedia {
                    asset: sample_asset(),
                },
                CommandOrigin::Gui,
            )
            .unwrap();
        let a = store
            .dispatch(
                Command::AddClip {
                    track_id: v1_id.clone(),
                    asset_id: "ast_demo".into(),
                    name: None,
                    timeline_start_us: 0,
                    source_in_us: Some(US_PER_SEC),
                    duration_us: Some(3 * US_PER_SEC),
                    text: None,
                },
                CommandOrigin::Gui,
            )
            .unwrap()
            .created_ids[0]
            .clone();

        // Slip forward 1s
        store
            .dispatch(
                Command::SlipClip {
                    clip_id: a.clone(),
                    delta_source_in_us: US_PER_SEC,
                },
                CommandOrigin::Gui,
            )
            .unwrap();
        assert_eq!(store.project().tracks[0].clips[0].source_in_us, 2 * US_PER_SEC);
        assert_eq!(store.project().tracks[0].clips[0].timeline_start_us, 0);

        // Rate stretch 3s -> 1.5s doubles speed to 2.0x
        store
            .dispatch(
                Command::RateStretchClip {
                    clip_id: a.clone(),
                    new_duration_us: 1_500_000,
                },
                CommandOrigin::Gui,
            )
            .unwrap();
        assert!((store.project().tracks[0].clips[0].speed - 2.0).abs() < 0.01);

        // Insert edit at 0.5s ripples existing clip cleanly
        store
            .dispatch(
                Command::InsertClip {
                    track_id: v1_id,
                    asset_id: "ast_demo".into(),
                    timeline_start_us: 500_000,
                    source_in_us: Some(0),
                    duration_us: Some(US_PER_SEC),
                    ripple: true,
                },
                CommandOrigin::Gui,
            )
            .unwrap();
        assert_eq!(store.project().tracks[0].clips.len(), 3);
        assert_eq!(store.project().tracks[0].clips[1].timeline_start_us, 500_000);
        assert_eq!(store.project().tracks[0].clips[2].timeline_start_us, 1_500_000);

        // History tracks steps and supports jump
        let hist = store.history();
        assert!(hist.len() >= 4);
        assert!(hist.last().unwrap().current);
        store.jump_to_history(1, CommandOrigin::Gui).unwrap();
        assert_eq!(store.project().tracks[0].clips.len(), 0);
    }
}
