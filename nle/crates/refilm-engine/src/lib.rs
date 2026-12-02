pub mod audio;
pub mod compositor;
pub mod decoder;
pub mod export;
pub mod media_cache;
pub mod playback;
pub mod probe;
pub mod scopes;

pub use audio::{AudioEngine, AudioLevels};
pub use compositor::Compositor;
pub use decoder::{
    compute_decode_dims, DecodedFrame, DecoderMetricsSnapshot, FrameDecoder, HwAccelMode,
    RgbaFrame,
};
pub use export::{export_project, ExportOptions};
pub use media_cache::{MediaCache, ThumbnailStrip, WaveformData};
pub use playback::{pack_raw_frame, PlaybackController, PlaybackStats, PlaybackTick};
pub use probe::{generate_proxy, probe_media, ProbeError};
pub use scopes::{compute_scopes, VideoScopes};

#[cfg(test)]
mod tests {
    use super::*;
    use refilm_core::{Command, CommandOrigin, Project, ProjectStore, US_PER_SEC};
    use std::sync::Arc;

    #[test]
    fn gpu_nv12_composite_scopes_waveforms_and_playback_work() {
        let clip = "/tmp/refilm_test_smoke.mp4";
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=30:duration=1",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                clip,
            ])
            .status()
            .expect("ffmpeg must be installed");
        assert!(status.success());

        let asset = probe_media(clip).unwrap();
        let asset_id = asset.id.clone();
        let mut store = ProjectStore::new(Project::new("Engine Test"));
        let v1 = store.project().tracks[0].id.clone();
        store
            .dispatch(Command::ImportMedia { asset }, CommandOrigin::Cli)
            .unwrap();
        store
            .dispatch(
                Command::AddClip {
                    track_id: v1,
                    asset_id: asset_id.clone(),
                    name: None,
                    timeline_start_us: 0,
                    source_in_us: Some(0),
                    duration_us: Some(US_PER_SEC),
                    text: None,
                },
                CommandOrigin::Cli,
            )
            .unwrap();

        let decoder = Arc::new(FrameDecoder::new(64));
        let comp = Compositor::new(Arc::clone(&decoder));
        let frame = comp.render_frame(store.project(), 200_000, 640, 360).unwrap();
        assert_eq!(frame.width, 640);
        assert_eq!(frame.height, 360);
        assert_eq!(frame.data.len(), 640 * 360 * 4);
        // Verify non-black rendered output from NV12 shader
        assert!(frame.data.chunks_exact(4).any(|px| px[0] > 20 || px[1] > 20 || px[2] > 20));

        let scopes = compute_scopes(&frame);
        assert_eq!(scopes.bins, 64);
        assert!(scopes.hist_luma.iter().any(|&v| v > 0));

        let cache = MediaCache::new();
        let peaks = cache.get_waveform_peaks(clip, 64).unwrap();
        assert_eq!(peaks.len(), 64);
        assert!(peaks.iter().any(|&p| p > 0.1));

        let pb = PlaybackController::new(store.project().clone(), Arc::new(comp), None);
        let stepped = pb.step_frames(3);
        assert_eq!(stepped, 100_000);
        let packed = pb.latest_frame_bytes();
        assert!(packed.len() > 24);
        let _ = std::fs::remove_file(clip);
    }
}
