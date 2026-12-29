use crate::toolchain::{toolchain, ToolchainInfo};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GpuAdapterInfo {
    pub index: usize,
    pub name: String,
    pub backend: String,
    pub device_type: String,
    pub vendor_id: u32,
    pub device_id: u32,
    pub driver: String,
    pub driver_info: String,
    pub is_preferred: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoCodecCapability {
    pub id: String,
    pub label: String,
    pub codec: String,
    pub hardware: bool,
    pub available: bool,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioDeviceInfo {
    pub host: String,
    pub name: String,
    pub is_default: bool,
    pub default_sample_rate: u32,
    pub max_channels: u16,
    pub supported_sample_rates: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareDriversReport {
    pub gpus: Vec<GpuAdapterInfo>,
    pub active_gpu_name: Option<String>,
    pub hw_decoders: Vec<String>,
    pub active_hw_decoder: String,
    pub encoders: Vec<VideoCodecCapability>,
    pub recommended_encoder: String,
    pub audio_devices: Vec<AudioDeviceInfo>,
    pub active_audio_device: Option<String>,
    pub active_audio_sample_rate: u32,
    pub active_audio_buffer_frames: u32,
    pub toolchain: ToolchainInfo,
}

pub fn enumerate_gpu_adapters() -> Vec<GpuAdapterInfo> {
    let instance = wgpu::Instance::default();
    let adapters = instance.enumerate_adapters(wgpu::Backends::all());
    let mut out = Vec::new();
    for (index, adapter) in adapters.into_iter().enumerate() {
        let info = adapter.get_info();
        let backend = format!("{:?}", info.backend);
        let device_type = format!("{:?}", info.device_type);
        let is_preferred = matches!(info.device_type, wgpu::DeviceType::DiscreteGpu)
            && matches!(
                info.backend,
                wgpu::Backend::Vulkan | wgpu::Backend::Metal | wgpu::Backend::Dx12
            );
        out.push(GpuAdapterInfo {
            index,
            name: info.name,
            backend,
            device_type,
            vendor_id: info.vendor,
            device_id: info.device,
            driver: info.driver,
            driver_info: info.driver_info,
            is_preferred,
        });
    }
    // Sort Discrete Vulkan/Metal/DX12 GPUs first for clarity
    out.sort_by_key(|a| match (a.device_type.as_str(), a.backend.as_str()) {
        ("DiscreteGpu", "Vulkan" | "Metal" | "Dx12") => 0,
        ("IntegratedGpu", "Vulkan" | "Metal" | "Dx12") => 1,
        ("DiscreteGpu", _) => 2,
        ("IntegratedGpu", _) => 3,
        _ => 4,
    });
    // Re-index after sorting
    for (i, item) in out.iter_mut().enumerate() {
        item.index = i;
    }
    out
}

#[derive(Debug, Clone)]
struct ProbedFfmpegCaps {
    hw_decoders: Vec<String>,
    encoders: Vec<VideoCodecCapability>,
    recommended_encoder: String,
}

static FFMPEG_CAPS: OnceLock<ProbedFfmpegCaps> = OnceLock::new();

fn verify_encoder_live(encoder_id: &str) -> bool {
    let mut cmd = toolchain().ffmpeg_command();
    cmd.args([
        "-hide_banner",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x144:r=25:d=0.08",
    ]);
    if encoder_id.ends_with("_vaapi") {
        cmd.args([
            "-vaapi_device",
            "/dev/dri/renderD128",
            "-vf",
            "format=nv12,hwupload",
        ]);
    } else {
        cmd.args(["-pix_fmt", "yuv420p"]);
    }
    cmd.args(["-c:v", encoder_id, "-frames:v", "2", "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

fn probe_ffmpeg_caps() -> &'static ProbedFfmpegCaps {
    FFMPEG_CAPS.get_or_init(|| {
        let tc = toolchain();
        let mut hw_decoders = Vec::new();
        if let Ok(out) = tc
            .ffmpeg_command()
            .args(["-hide_banner", "-hwaccels"])
            .output()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            for line in txt.lines().skip(1) {
                let m = line.trim();
                if !m.is_empty() {
                    hw_decoders.push(m.to_string());
                }
            }
        }

        let encoders_text = tc
            .ffmpeg_command()
            .args(["-hide_banner", "-encoders"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            .unwrap_or_default();

        let candidates: &[(&str, &str, &str, bool)] = &[
            ("h264_nvenc", "NVIDIA NVENC H.264", "h264", true),
            ("hevc_nvenc", "NVIDIA NVENC H.265 / HEVC", "hevc", true),
            ("av1_nvenc", "NVIDIA NVENC AV1", "av1", true),
            ("h264_vaapi", "AMD/Intel VAAPI H.264", "h264", true),
            ("hevc_vaapi", "AMD/Intel VAAPI H.265", "hevc", true),
            (
                "h264_videotoolbox",
                "Apple VideoToolbox H.264",
                "h264",
                true,
            ),
            ("h264_qsv", "Intel QuickSync H.264", "h264", true),
            ("prores_ks", "Apple ProRes 422 (Master)", "prores", false),
            ("dnxhd", "Avid DNxHR / DNxHD", "dnxhd", false),
            ("libx264", "CPU x264 H.264 (Software)", "h264", false),
            ("libx265", "CPU x265 HEVC (Software)", "hevc", false),
            ("libsvtav1", "CPU SVT-AV1 (Software)", "av1", false),
        ];

        let mut encoders = Vec::new();
        for &(id, label, codec, hardware) in candidates {
            let available = encoders_text.contains(id);
            let verified = if available && hardware {
                verify_encoder_live(id)
            } else {
                available
            };
            encoders.push(VideoCodecCapability {
                id: id.into(),
                label: label.into(),
                codec: codec.into(),
                hardware,
                available,
                verified,
            });
        }

        let recommended_encoder = encoders
            .iter()
            .find(|e| e.hardware && e.verified && e.codec == "h264")
            .or_else(|| encoders.iter().find(|e| e.verified && e.codec == "h264"))
            .map(|e| e.id.clone())
            .unwrap_or_else(|| "libx264".into());

        ProbedFfmpegCaps {
            hw_decoders,
            encoders,
            recommended_encoder,
        }
    })
}

pub fn available_hw_decoders() -> Vec<String> {
    probe_ffmpeg_caps().hw_decoders.clone()
}

pub fn available_video_encoders() -> Vec<VideoCodecCapability> {
    probe_ffmpeg_caps().encoders.clone()
}

pub fn recommended_h264_encoder() -> String {
    probe_ffmpeg_caps().recommended_encoder.clone()
}
