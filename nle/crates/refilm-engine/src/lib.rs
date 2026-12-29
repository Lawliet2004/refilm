pub mod audio;
pub mod compositor;
pub mod decoder;
pub mod export;
pub mod gpu_drivers;
pub mod ingest;
pub mod lut;
pub mod media_cache;
pub mod mlt_export;
pub mod playback;
mod plugins;
pub mod probe;
pub mod render_queue;
pub mod scopes;
mod software;
pub mod text_render;
pub mod toolchain;

pub use audio::{enumerate_audio_devices, mix_offline_pcm, AudioEngine, AudioLevels};
pub use compositor::Compositor;
pub use decoder::{
    compute_decode_dims, DecodedFrame, DecoderMetricsSnapshot, FrameDecoder, HwAccelMode, RgbaFrame,
};
pub use export::{
    estimate_export, export_project, export_project_with_compositor, resolve_encoder,
    ExportEstimate, ExportOptions, ExportProgress,
};
pub use gpu_drivers::{
    available_hw_decoders, available_video_encoders, enumerate_gpu_adapters,
    recommended_h264_encoder, AudioDeviceInfo, GpuAdapterInfo, HardwareDriversReport,
    VideoCodecCapability,
};
pub use ingest::{
    detect_scenes, run_asset_ingest, transcribe_asset_local, IngestProgressEvent, IngestResult,
    SceneCut,
};
pub use lut::{Lut3D, LutCache};
pub use media_cache::{MediaCache, ThumbnailStrip, WaveformData};
pub use mlt_export::{export_mlt_file, generate_mlt_xml, render_mlt_via_melt};
pub use playback::{pack_raw_frame, PlaybackController, PlaybackStats, PlaybackTick};
pub use probe::{generate_proxy, probe_media, ProbeError};
pub use render_queue::{ExportProgressCallback, RenderJobSnapshot, RenderQueue};
pub use scopes::{compute_scopes, VideoScopes};
pub use text_render::{rasterize_text_frame, TextRasterCache};
pub use toolchain::{toolchain, Toolchain, ToolchainInfo};

#[cfg(test)]
mod tests {
    use super::*;
    use refilm_core::{
        ClipTransition, Command, CommandOrigin, CropProps, Project, ProjectStore, TransitionKind,
        US_PER_SEC,
    };
    use std::sync::Arc;

    #[test]
    fn hardware_drivers_and_shotcut_toolchain_detect_cleanly() {
        let tc = toolchain();
        assert!(!tc.info.ffmpeg_path.is_empty());
        assert!(!tc.info.ffprobe_path.is_empty());
        let gpus = enumerate_gpu_adapters();
        assert!(!gpus.is_empty(), "expected at least one wgpu adapter");
        let encoders = available_video_encoders();
        assert!(
            encoders.iter().any(|e| e.verified),
            "expected at least one verified video encoder"
        );
        let audio_devs = enumerate_audio_devices();
        println!(
            "[HW REPORT] shotcut_bundle={} ffmpeg='{}' melt={:?} whisper={:?}",
            tc.info.uses_shotcut_bundle,
            tc.info.ffmpeg_version,
            tc.info.melt_version,
            tc.info.whisper_cli_path
        );
        println!(
            "[HW REPORT] GPUs: {:?}",
            gpus.iter()
                .map(|g| format!("{} ({} {})", g.name, g.backend, g.device_type))
                .collect::<Vec<_>>()
        );
        println!(
            "[HW REPORT] Verified Encoders: {:?}",
            encoders
                .iter()
                .filter(|e| e.verified)
                .map(|e| &e.id)
                .collect::<Vec<_>>()
        );
        println!("[HW REPORT] Audio Output Devices: {}", audio_devs.len());
    }

    #[test]
    fn gpu_nv12_composite_text_transitions_export_and_mlt_work() {
        let clip = "/tmp/refilm_test_smoke.mp4";
        let out_mp4 = "/tmp/refilm_test_export.mp4";
        let out_mlt = "/tmp/refilm_test_export.mlt";

        let status = toolchain()
            .ffmpeg_command()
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
        assert_eq!(asset.width, 640);
        assert_eq!(asset.height, 360);
        assert!(asset.codec.is_some());
        assert!(asset.file_size_bytes > 0);
        let asset_id = asset.id.clone();

        let mut store = ProjectStore::new(Project::new("Engine Test"));
        let v1 = store.project().tracks[0].id.clone();
        let v2 = store.project().tracks[1].id.clone();
        store
            .dispatch(Command::ImportMedia { asset }, CommandOrigin::Cli)
            .unwrap();
        let add_res = store
            .dispatch(
                Command::AddClip {
                    track_id: v1,
                    asset_id: asset_id.clone(),
                    name: None,
                    timeline_start_us: 0,
                    source_in_us: Some(0),
                    duration_us: Some(US_PER_SEC),
                    text: None,
                    text_style: None,
                    audio: None,
                },
                CommandOrigin::Cli,
            )
            .unwrap();
        let vid_clip_id = add_res.created_ids[0].clone();

        // Add transition + crop + title overlay on V2
        store
            .dispatch(
                Command::SetClipTransition {
                    clip_id: vid_clip_id.clone(),
                    edge: "in".into(),
                    transition: Some(ClipTransition {
                        kind: TransitionKind::CrossDissolve,
                        duration_us: 250_000,
                    }),
                },
                CommandOrigin::Cli,
            )
            .unwrap();
        store
            .dispatch(
                Command::UpdateClipCrop {
                    clip_id: vid_clip_id,
                    crop: CropProps {
                        left: 0.02,
                        right: 0.02,
                        top: 0.0,
                        bottom: 0.0,
                        feather: 0.01,
                    },
                },
                CommandOrigin::Cli,
            )
            .unwrap();
        store
            .dispatch(
                Command::AddClip {
                    track_id: v2,
                    asset_id: "title".into(),
                    name: Some("TOKYO DAY 3".into()),
                    timeline_start_us: 0,
                    source_in_us: Some(0),
                    duration_us: Some(US_PER_SEC),
                    text: Some("TOKYO · DAY 3".into()),
                    text_style: None,
                    audio: None,
                },
                CommandOrigin::Cli,
            )
            .unwrap();

        let decoder = Arc::new(FrameDecoder::new(64));
        let comp = Compositor::new(Arc::clone(&decoder));
        let frame = comp
            .render_frame(store.project(), 500_000, 640, 360)
            .unwrap();
        assert_eq!(frame.width, 640);
        assert_eq!(frame.height, 360);
        assert_eq!(frame.data.len(), 640 * 360 * 4);
        assert!(frame
            .data
            .chunks_exact(4)
            .any(|px| px[0] > 20 || px[1] > 20 || px[2] > 20));

        // Verify A/B split-screen comparison
        let ab = comp
            .render_ab_compare_frame(store.project(), store.project(), 500_000, 0.5, 640, 360)
            .unwrap();
        assert_eq!(ab.data.len(), 640 * 360 * 4);

        // Verify scopes & disk-cached waveforms
        let scopes = compute_scopes(&frame);
        assert_eq!(scopes.bins, 64);
        assert!(scopes.hist_luma.iter().any(|&v| v > 0));

        let cache = MediaCache::new();
        let peaks = cache.get_waveform_peaks(clip, 64).unwrap();
        assert_eq!(peaks.len(), 64);
        assert!(peaks.iter().any(|&p| p > 0.1));

        // Verify GPU-composited hardware/software export + audio mix
        let opts = ExportOptions {
            width: Some(640),
            height: Some(360),
            fps: Some(30.0),
            ..Default::default()
        };
        let cancel = std::sync::atomic::AtomicBool::new(false);
        export_project_with_compositor(
            store.project(),
            &comp,
            out_mp4,
            &opts,
            "test_job",
            &cancel,
            |_| {},
        )
        .unwrap();
        let exported = probe_media(out_mp4).unwrap();
        assert_eq!(exported.width, 640);
        assert_eq!(exported.height, 360);
        assert!(exported.has_audio);

        // Verify Shotcut MLT XML export
        export_mlt_file(store.project(), out_mlt).unwrap();
        let mlt_str = std::fs::read_to_string(out_mlt).unwrap();
        assert!(mlt_str.contains("<mlt") && mlt_str.contains("tractor0"));

        let pb = PlaybackController::new(store.project().clone(), Arc::new(comp), None);
        let stepped = pb.step_frames(3);
        assert_eq!(stepped, 100_000);
        let packed = pb.latest_frame_bytes();
        assert!(packed.len() > 24);

        let _ = std::fs::remove_file(clip);
        let _ = std::fs::remove_file(out_mp4);
        let _ = std::fs::remove_file(out_mlt);
    }
}
