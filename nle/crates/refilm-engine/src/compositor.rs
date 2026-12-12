use crate::decoder::{DecodedFrame, FrameDecoder, RgbaFrame};
use crate::gpu_drivers::GpuAdapterInfo;
use crate::lut::{Lut3D, LutCache};
use crate::text_render::TextRasterCache;
use bytemuck::{Pod, Zeroable};
use refilm_core::{
    BlendMode, Clip, MediaAsset, MediaKind, Project, TextStyle, TimeUs, TrackKind, TransitionKind,
};
use std::sync::{Arc, Mutex, RwLock};

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct LayerUniforms {
    transform_a: [f32; 4], // x, y, scale_x, scale_y
    transform_b: [f32; 4], // cos_r, sin_r, opacity, dst_aspect
    fit_anchor: [f32; 4],  // fit_scale_x, fit_scale_y, anchor_x, anchor_y
    color_basic: [f32; 4], // exposure, contrast, saturation, temperature
    color_tone: [f32; 4],  // tint, highlights, shadows, whites
    color_extra: [f32; 4], // blacks, vibrance, vignette, sharpen
    crop_params: [f32; 4], // left, right, top, bottom
    fx_params: [f32; 4],   // crop_feather, blur_radius, chroma_strength, chroma_smooth
    fx_extra: [f32; 4],    // key_r, key_g, key_b, lut_strength
    trans_tex: [f32; 4],   // trans_mode, trans_progress, tex_w, tex_h
    lut_info: [f32; 4],    // lut_size, 0, 0, 0
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LayerTextureKind {
    Rgba,
    Nv12,
}

struct PooledLayerSlot {
    kind: LayerTextureKind,
    width: u32,
    height: u32,
    lut_size: u32,
    tex_a: wgpu::Texture,
    tex_b: wgpu::Texture,
    lut_tex: wgpu::Texture,
    uniform_buf: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
}

struct PooledTarget {
    width: u32,
    height: u32,
    padded_bpr: u32,
    target_tex: wgpu::Texture,
    target_view: wgpu::TextureView,
    readback_buf: wgpu::Buffer,
}

struct GpuPool {
    target: Option<PooledTarget>,
    slots: Vec<PooledLayerSlot>,
}

struct GpuPipelines {
    rgba_normal: wgpu::RenderPipeline,
    rgba_multiply: wgpu::RenderPipeline,
    rgba_screen: wgpu::RenderPipeline,
    rgba_add: wgpu::RenderPipeline,
    rgba_difference: wgpu::RenderPipeline,
    nv12_normal: wgpu::RenderPipeline,
    nv12_multiply: wgpu::RenderPipeline,
    nv12_screen: wgpu::RenderPipeline,
    nv12_add: wgpu::RenderPipeline,
    nv12_difference: wgpu::RenderPipeline,
}

pub struct GpuState {
    pub instance: wgpu::Instance,
    pub adapter_name: String,
    pub adapter_info: GpuAdapterInfo,
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    pipelines: GpuPipelines,
    bind_group_layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    identity_lut: Arc<Lut3D>,
    pool: Mutex<GpuPool>,
}

fn make_pipeline(
    device: &wgpu::Device,
    layout: &wgpu::PipelineLayout,
    shader: &wgpu::ShaderModule,
    frag_entry: &str,
    format: wgpu::TextureFormat,
    blend: wgpu::BlendState,
    label: &str,
) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(label),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: Some("vs_main"),
            buffers: &[],
            compilation_options: Default::default(),
        },
        fragment: Some(wgpu::FragmentState {
            module: shader,
            entry_point: Some(frag_entry),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: Some(blend),
                write_mask: wgpu::ColorWrites::ALL,
            })],
            compilation_options: Default::default(),
        }),
        primitive: wgpu::PrimitiveState::default(),
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        multiview: None,
        cache: None,
    })
}

fn blend_multiply() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::Dst,
            dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
            operation: wgpu::BlendOperation::Add,
        },
        alpha: wgpu::BlendComponent::OVER,
    }
}

fn blend_screen() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::SrcAlpha,
            dst_factor: wgpu::BlendFactor::OneMinusSrc,
            operation: wgpu::BlendOperation::Add,
        },
        alpha: wgpu::BlendComponent::OVER,
    }
}

fn blend_add() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::SrcAlpha,
            dst_factor: wgpu::BlendFactor::One,
            operation: wgpu::BlendOperation::Add,
        },
        alpha: wgpu::BlendComponent::OVER,
    }
}

fn blend_difference() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::SrcAlpha,
            dst_factor: wgpu::BlendFactor::One,
            operation: wgpu::BlendOperation::ReverseSubtract,
        },
        alpha: wgpu::BlendComponent::OVER,
    }
}

impl GpuState {
    fn try_init(preferred_name: Option<&str>) -> Option<Self> {
        let instance = wgpu::Instance::default();

        let chosen_adapter = if let Some(target_name) = preferred_name {
            instance
                .enumerate_adapters(wgpu::Backends::all())
                .into_iter()
                .find(|a| a.get_info().name.eq_ignore_ascii_case(target_name))
                .or_else(|| {
                    pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
                        power_preference: wgpu::PowerPreference::HighPerformance,
                        compatible_surface: None,
                        force_fallback_adapter: false,
                    }))
                })
        } else {
            pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: None,
                force_fallback_adapter: false,
            }))
        }?;

        let raw_info = chosen_adapter.get_info();
        let adapter_name = raw_info.name.clone();
        let adapter_info = GpuAdapterInfo {
            index: 0,
            name: raw_info.name,
            backend: format!("{:?}", raw_info.backend),
            device_type: format!("{:?}", raw_info.device_type),
            vendor_id: raw_info.vendor,
            device_id: raw_info.device,
            driver: raw_info.driver,
            driver_info: raw_info.driver_info,
            is_preferred: matches!(raw_info.device_type, wgpu::DeviceType::DiscreteGpu),
        };

        let (device, queue) = pollster::block_on(chosen_adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("refilm-gpu-compositor"),
                required_features: wgpu::Features::empty(),
                required_limits:
                    wgpu::Limits::downlevel_defaults().using_resolution(chosen_adapter.limits()),
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .ok()?;

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("refilm-composite-wgsl"),
            source: wgpu::ShaderSource::Wgsl(include_str!("composite.wgsl").into()),
        });

        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("layer-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 4,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("composite-pipeline-layout"),
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let fmt = wgpu::TextureFormat::Rgba8Unorm;
        let pipelines = GpuPipelines {
            rgba_normal: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_rgba",
                fmt,
                wgpu::BlendState::ALPHA_BLENDING,
                "rgba-normal",
            ),
            rgba_multiply: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_rgba",
                fmt,
                blend_multiply(),
                "rgba-multiply",
            ),
            rgba_screen: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_rgba",
                fmt,
                blend_screen(),
                "rgba-screen",
            ),
            rgba_add: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_rgba",
                fmt,
                blend_add(),
                "rgba-add",
            ),
            rgba_difference: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_rgba",
                fmt,
                blend_difference(),
                "rgba-difference",
            ),
            nv12_normal: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_nv12",
                fmt,
                wgpu::BlendState::ALPHA_BLENDING,
                "nv12-normal",
            ),
            nv12_multiply: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_nv12",
                fmt,
                blend_multiply(),
                "nv12-multiply",
            ),
            nv12_screen: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_nv12",
                fmt,
                blend_screen(),
                "nv12-screen",
            ),
            nv12_add: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_nv12",
                fmt,
                blend_add(),
                "nv12-add",
            ),
            nv12_difference: make_pipeline(
                &device,
                &pipeline_layout,
                &shader,
                "fs_nv12",
                fmt,
                blend_difference(),
                "nv12-difference",
            ),
        };

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("layer-sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });

        Some(Self {
            instance,
            adapter_name,
            adapter_info,
            device,
            queue,
            pipelines,
            bind_group_layout,
            sampler,
            identity_lut: Arc::new(Lut3D::identity(2)),
            pool: Mutex::new(GpuPool {
                target: None,
                slots: Vec::new(),
            }),
        })
    }

    fn create_slot(
        &self,
        kind: LayerTextureKind,
        width: u32,
        height: u32,
        lut_size: u32,
    ) -> PooledLayerSlot {
        let (tex_a, tex_b) = match kind {
            LayerTextureKind::Nv12 => {
                let y_tex = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("nv12-y"),
                    size: wgpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::R8Unorm,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                });
                let uv_tex = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("nv12-uv"),
                    size: wgpu::Extent3d {
                        width: (width / 2).max(1),
                        height: (height / 2).max(1),
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rg8Unorm,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                });
                (y_tex, uv_tex)
            }
            LayerTextureKind::Rgba => {
                let rgba_tex = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("layer-rgba"),
                    size: wgpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rgba8Unorm,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                });
                let dummy = self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("dummy-1x1"),
                    size: wgpu::Extent3d {
                        width: 1,
                        height: 1,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: wgpu::TextureFormat::Rg8Unorm,
                    usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                    view_formats: &[],
                });
                (rgba_tex, dummy)
            }
        };

        let lut_s = lut_size.clamp(2, 65);
        let lut_tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("layer-lut3d-strip"),
            size: wgpu::Extent3d {
                width: lut_s * lut_s,
                height: lut_s,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });

        let view_a = tex_a.create_view(&wgpu::TextureViewDescriptor::default());
        let view_b = tex_b.create_view(&wgpu::TextureViewDescriptor::default());
        let view_lut = lut_tex.create_view(&wgpu::TextureViewDescriptor::default());
        let uniform_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("layer-uniforms"),
            size: std::mem::size_of::<LayerUniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("layer-bg"),
            layout: &self.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&view_a),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&view_b),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: uniform_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 4,
                    resource: wgpu::BindingResource::TextureView(&view_lut),
                },
            ],
        });

        PooledLayerSlot {
            kind,
            width,
            height,
            lut_size: lut_s,
            tex_a,
            tex_b,
            lut_tex,
            uniform_buf,
            bind_group,
        }
    }

    fn create_target(&self, width: u32, height: u32) -> PooledTarget {
        let target_tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("target-rgba"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let target_view = target_tex.create_view(&wgpu::TextureViewDescriptor::default());
        let unpadded_bpr = width * 4;
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let padded_bpr = unpadded_bpr.div_ceil(align) * align;
        let readback_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("readback-buf"),
            size: (padded_bpr * height) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        PooledTarget {
            width,
            height,
            padded_bpr,
            target_tex,
            target_view,
            readback_buf,
        }
    }

    fn pipeline_for(&self, kind: LayerTextureKind, blend: BlendMode) -> &wgpu::RenderPipeline {
        match (kind, blend) {
            (LayerTextureKind::Nv12, BlendMode::Normal) => &self.pipelines.nv12_normal,
            (LayerTextureKind::Nv12, BlendMode::Multiply) => &self.pipelines.nv12_multiply,
            (
                LayerTextureKind::Nv12,
                BlendMode::Screen | BlendMode::Overlay | BlendMode::SoftLight,
            ) => &self.pipelines.nv12_screen,
            (LayerTextureKind::Nv12, BlendMode::Add) => &self.pipelines.nv12_add,
            (LayerTextureKind::Nv12, BlendMode::Difference) => &self.pipelines.nv12_difference,
            (LayerTextureKind::Rgba, BlendMode::Normal) => &self.pipelines.rgba_normal,
            (LayerTextureKind::Rgba, BlendMode::Multiply) => &self.pipelines.rgba_multiply,
            (
                LayerTextureKind::Rgba,
                BlendMode::Screen | BlendMode::Overlay | BlendMode::SoftLight,
            ) => &self.pipelines.rgba_screen,
            (LayerTextureKind::Rgba, BlendMode::Add) => &self.pipelines.rgba_add,
            (LayerTextureKind::Rgba, BlendMode::Difference) => &self.pipelines.rgba_difference,
        }
    }
}

struct RenderLayer {
    frame: Arc<DecodedFrame>,
    blend: BlendMode,
    uniforms: LayerUniforms,
    lut: Option<Arc<Lut3D>>,
}

fn compute_aspect_fit(src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> (f32, f32) {
    let src_aspect = (src_w.max(1) as f32) / (src_h.max(1) as f32);
    let dst_aspect = (dst_w.max(1) as f32) / (dst_h.max(1) as f32);
    if (src_aspect - dst_aspect).abs() < 0.002 {
        (1.0, 1.0)
    } else if src_aspect > dst_aspect {
        (1.0, dst_aspect / src_aspect)
    } else {
        (src_aspect / dst_aspect, 1.0)
    }
}

fn eval_clip_transition(clip: &Clip, local_us: TimeUs) -> (f32, f32, f32, f32, f32) {
    // Returns (opacity_mult, trans_mode, trans_progress, offset_x, scale_mult)
    let mut op = 1.0f32;
    let mut mode = 0.0f32;
    let mut prog = 1.0f32;
    let mut ox = 0.0f32;
    let mut sm = 1.0f32;

    if let Some(ref tr) = clip.transition_in {
        if tr.duration_us > 0 && local_us < tr.duration_us {
            let p = (local_us as f32 / tr.duration_us as f32).clamp(0.0, 1.0);
            match tr.kind {
                TransitionKind::CrossDissolve => op *= p,
                TransitionKind::DipToBlack => {
                    mode = 1.0;
                    prog = p;
                }
                TransitionKind::DipToWhite => {
                    mode = 2.0;
                    prog = p;
                }
                TransitionKind::WipeLeft => {
                    mode = 3.0;
                    prog = p;
                }
                TransitionKind::WipeRight => {
                    mode = 4.0;
                    prog = p;
                }
                TransitionKind::WipeUp => {
                    mode = 5.0;
                    prog = p;
                }
                TransitionKind::WipeDown => {
                    mode = 6.0;
                    prog = p;
                }
                TransitionKind::PushLeft => {
                    ox += 1.0 - p;
                }
                TransitionKind::Zoom => {
                    sm *= 0.85 + 0.15 * p;
                    op *= p;
                }
            }
        }
    }

    if let Some(ref tr) = clip.transition_out {
        let rem = clip.duration_us - local_us;
        if tr.duration_us > 0 && rem < tr.duration_us {
            let p = (rem as f32 / tr.duration_us as f32).clamp(0.0, 1.0);
            match tr.kind {
                TransitionKind::CrossDissolve => op *= p,
                TransitionKind::DipToBlack => {
                    mode = 1.0;
                    prog = prog.min(p);
                }
                TransitionKind::DipToWhite => {
                    mode = 2.0;
                    prog = prog.min(p);
                }
                TransitionKind::WipeLeft => {
                    mode = 4.0;
                    prog = prog.min(p);
                }
                TransitionKind::WipeRight => {
                    mode = 3.0;
                    prog = prog.min(p);
                }
                TransitionKind::WipeUp => {
                    mode = 6.0;
                    prog = prog.min(p);
                }
                TransitionKind::WipeDown => {
                    mode = 5.0;
                    prog = prog.min(p);
                }
                TransitionKind::PushLeft => {
                    ox -= 1.0 - p;
                }
                TransitionKind::Zoom => {
                    sm *= 1.0 + 0.15 * (1.0 - p);
                    op *= p;
                }
            }
        }
    }

    (op, mode, prog, ox, sm)
}

fn extract_fx_params(clip: &Clip) -> (f32, f32, f32, [f32; 3]) {
    // Returns (blur_radius, chroma_strength, chroma_smooth, chroma_rgb)
    let mut blur = 0.0f32;
    let mut ck_strength = 0.0f32;
    let mut ck_smooth = 0.12f32;
    let mut ck_rgb = [0.0f32, 0.85f32, 0.2f32]; // classic green screen default

    for fx in &clip.effects {
        if !fx.enabled {
            continue;
        }
        let kind = fx.kind.to_ascii_lowercase();
        if kind.contains("blur") {
            let r = fx
                .params
                .get("radius")
                .or_else(|| fx.params.get("amount"))
                .and_then(|v| v.as_f64())
                .unwrap_or(4.0) as f32;
            blur = blur.max(r.clamp(0.0, 32.0));
        } else if kind.contains("chroma") || kind.contains("key") {
            ck_strength = fx
                .params
                .get("similarity")
                .or_else(|| fx.params.get("strength"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.32) as f32;
            ck_smooth = fx
                .params
                .get("smoothness")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.12) as f32;
            if let Some(color_str) = fx.params.get("color").and_then(|v| v.as_str()) {
                let s = color_str.trim().trim_start_matches('#');
                if s.len() == 6 {
                    if let (Ok(r), Ok(g), Ok(b)) = (
                        u8::from_str_radix(&s[0..2], 16),
                        u8::from_str_radix(&s[2..4], 16),
                        u8::from_str_radix(&s[4..6], 16),
                    ) {
                        ck_rgb = [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0];
                    }
                }
            }
        }
    }
    (blur, ck_strength, ck_smooth, ck_rgb)
}

pub struct Compositor {
    gpu: RwLock<Option<GpuState>>,
    decoder: Arc<FrameDecoder>,
    text_cache: TextRasterCache,
    lut_cache: LutCache,
}

impl Compositor {
    pub fn new(decoder: Arc<FrameDecoder>) -> Self {
        let gpu = GpuState::try_init(None);
        if let Some(ref g) = gpu {
            tracing::info!(
                "ReFilm GPU compositor initialized (wgpu NV12 + Lumetri + LUT + Fx) on {} ({})",
                g.adapter_name,
                g.adapter_info.backend
            );
        } else {
            tracing::warn!("wgpu adapter unavailable; falling back to CPU compositor");
        }
        Self {
            gpu: RwLock::new(gpu),
            decoder,
            text_cache: TextRasterCache::new(),
            lut_cache: LutCache::new(),
        }
    }

    /// Hot-switch the active GPU adapter at runtime (or pass `None` / `"cpu"` to use software fallback).
    pub fn switch_gpu_adapter(&self, adapter_name: Option<&str>) -> Option<GpuAdapterInfo> {
        let next = match adapter_name {
            Some(n) if n.eq_ignore_ascii_case("cpu") || n.eq_ignore_ascii_case("software") => None,
            other => GpuState::try_init(other),
        };
        let info = next.as_ref().map(|g| g.adapter_info.clone());
        if let Ok(mut guard) = self.gpu.write() {
            *guard = next;
        }
        info
    }

    pub fn is_gpu_accelerated(&self) -> bool {
        self.gpu.read().map(|g| g.is_some()).unwrap_or(false)
    }

    pub fn adapter_name(&self) -> Option<String> {
        self.gpu
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|s| s.adapter_name.clone()))
    }

    pub fn adapter_info(&self) -> Option<GpuAdapterInfo> {
        self.gpu
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(|s| s.adapter_info.clone()))
    }

    pub fn decoder(&self) -> &Arc<FrameDecoder> {
        &self.decoder
    }

    pub fn render_source_frame(
        &self,
        asset: &MediaAsset,
        source_us: TimeUs,
        width: u32,
        height: u32,
        use_proxies: bool,
    ) -> anyhow::Result<RgbaFrame> {
        let is_image = asset.kind == MediaKind::Image;
        if asset.kind == MediaKind::Audio {
            return Ok(RgbaFrame::black(width, height));
        }
        let frame = self.decoder.decode_native_frame(
            asset.path_for_playback(use_proxies),
            source_us,
            asset.width,
            asset.height,
            asset.fps,
            width,
            height,
            is_image,
        )?;
        let fw = frame.width();
        let fh = frame.height();
        let (fit_x, fit_y) = compute_aspect_fit(fw, fh, width, height);
        let dst_aspect = (width as f32 / height.max(1) as f32).max(0.1);
        let layer = RenderLayer {
            frame,
            blend: BlendMode::Normal,
            lut: None,
            uniforms: LayerUniforms {
                transform_a: [0.0, 0.0, 1.0, 1.0],
                transform_b: [1.0, 0.0, 1.0, dst_aspect],
                fit_anchor: [fit_x, fit_y, 0.0, 0.0],
                color_basic: [0.0, 1.0, 1.0, 0.0],
                color_tone: [0.0, 0.0, 0.0, 0.0],
                color_extra: [0.0, 0.0, 0.0, 0.0],
                crop_params: [0.0; 4],
                fx_params: [0.0; 4],
                fx_extra: [0.0; 4],
                trans_tex: [0.0, 1.0, fw as f32, fh as f32],
                lut_info: [2.0, 0.0, 0.0, 0.0],
            },
        };
        let gpu_guard = self.gpu.read().unwrap();
        if let Some(ref gpu) = *gpu_guard {
            self.render_gpu_readback(gpu, &[layer], width, height)
        } else {
            Ok(self.render_cpu(&[layer], width, height))
        }
    }

    pub fn render_frame(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        width: u32,
        height: u32,
    ) -> anyhow::Result<RgbaFrame> {
        let layers = self.collect_layers(project, timeline_us, width, height)?;
        if layers.is_empty() {
            return Ok(RgbaFrame::black(width, height));
        }
        let gpu_guard = self.gpu.read().unwrap();
        if let Some(ref gpu) = *gpu_guard {
            self.render_gpu_readback(gpu, &layers, width, height)
        } else {
            Ok(self.render_cpu(&layers, width, height))
        }
    }

    /// Render side-by-side split-screen A/B comparison between two timelines (used by Agent Proposal Review).
    pub fn render_ab_compare_frame(
        &self,
        project_a: &Project,
        project_b: &Project,
        timeline_us: TimeUs,
        split_ratio: f32,
        width: u32,
        height: u32,
    ) -> anyhow::Result<RgbaFrame> {
        let frame_a = self.render_frame(project_a, timeline_us, width, height)?;
        let frame_b = self.render_frame(project_b, timeline_us, width, height)?;
        let split_x = ((width as f32) * split_ratio.clamp(0.05, 0.95)).round() as usize;
        let w = width as usize;
        let h = height as usize;
        let mut out = frame_a.data;
        for y in 0..h {
            let row = y * w * 4;
            let split_off = row + split_x * 4;
            let row_end = row + w * 4;
            if split_off < row_end {
                out[split_off..row_end].copy_from_slice(&frame_b.data[split_off..row_end]);
            }
            // Crisp 2px amber divider line (#E8A94A)
            for dx in 0..2 {
                let x = split_x.saturating_add(dx).min(w.saturating_sub(1));
                let idx = row + x * 4;
                out[idx] = 232;
                out[idx + 1] = 169;
                out[idx + 2] = 74;
                out[idx + 3] = 255;
            }
        }
        Ok(RgbaFrame {
            width,
            height,
            data: out,
        })
    }

    pub fn render_to_texture_view(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        target_view: &wgpu::TextureView,
        width: u32,
        height: u32,
    ) -> anyhow::Result<bool> {
        let gpu_guard = self.gpu.read().unwrap();
        let Some(ref gpu) = *gpu_guard else {
            return Ok(false);
        };
        let layers = self.collect_layers(project, timeline_us, width, height)?;
        let mut pool = gpu.pool.lock().unwrap();
        self.upload_layers_into_pool(gpu, &mut pool.slots, &layers);

        let mut encoder = gpu
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("direct-surface-encoder"),
            });
        self.record_composite_pass(gpu, &pool.slots, &layers, target_view, &mut encoder);
        gpu.queue.submit(Some(encoder.finish()));
        Ok(true)
    }

    fn collect_layers(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        width: u32,
        height: u32,
    ) -> anyhow::Result<Vec<RenderLayer>> {
        let dst_aspect = (width as f32 / height.max(1) as f32).max(0.1);
        let mut layers: Vec<RenderLayer> = Vec::new();
        let mut active_adjustment_grade: Option<&Clip> = None;

        // Keep all text lanes above the video stack, including newly added V tracks.
        for track in project
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .chain(
                project
                    .tracks
                    .iter()
                    .filter(|t| t.kind == TrackKind::Subtitle),
            )
        {
            if track.kind == TrackKind::Audio || !track.visible {
                continue;
            }
            for clip in &track.clips {
                if !clip.enabled || !clip.contains_timeline_us(timeline_us) {
                    continue;
                }
                let local_us = timeline_us - clip.timeline_start_us;

                // Adjustment Layer: accumulates color grade onto all underlying layers
                if clip.asset_id == "adjustment" {
                    active_adjustment_grade = Some(clip);
                    continue;
                }

                // Title / Caption / Subtitle GPU overlay
                if clip.asset_id == "title"
                    || clip.asset_id == "subtitle"
                    || track.kind == TrackKind::Subtitle
                {
                    if let Some(ref text) = clip.text {
                        let style = clip.text_style.clone().unwrap_or_else(|| {
                            let mut s = TextStyle::default();
                            if clip.asset_id == "title" {
                                s.position_y = 0.50;
                                s.font_size = 56.0;
                                s.bg_opacity = 0.35;
                            }
                            s
                        });
                        let rgba = self
                            .text_cache
                            .render_text_overlay(text, &style, width, height);
                        let (tr_op, tr_mode, tr_prog, tr_ox, tr_sm) =
                            eval_clip_transition(clip, local_us);
                        let x =
                            clip.eval_property("transform.x", local_us, clip.transform.x) + tr_ox;
                        let y = clip.eval_property("transform.y", local_us, clip.transform.y);
                        let sx = clip.eval_property(
                            "transform.scale_x",
                            local_us,
                            clip.transform.scale_x,
                        ) * tr_sm;
                        let sy = clip.eval_property(
                            "transform.scale_y",
                            local_us,
                            clip.transform.scale_y,
                        ) * tr_sm;
                        let rot = clip
                            .eval_property(
                                "transform.rotation_deg",
                                local_us,
                                clip.transform.rotation_deg,
                            )
                            .to_radians();
                        let opacity = clip.eval_property(
                            "transform.opacity",
                            local_us,
                            clip.transform.opacity,
                        ) * tr_op;

                        layers.push(RenderLayer {
                            frame: Arc::new(DecodedFrame::Rgba(rgba)),
                            blend: clip.blend_mode,
                            lut: None,
                            uniforms: LayerUniforms {
                                transform_a: [x, y, sx, sy],
                                transform_b: [rot.cos(), rot.sin(), opacity, dst_aspect],
                                fit_anchor: [
                                    1.0,
                                    1.0,
                                    clip.transform.anchor_x,
                                    clip.transform.anchor_y,
                                ],
                                color_basic: [0.0, 1.0, 1.0, 0.0],
                                color_tone: [0.0; 4],
                                color_extra: [0.0; 4],
                                crop_params: [
                                    clip.crop.left,
                                    clip.crop.right,
                                    clip.crop.top,
                                    clip.crop.bottom,
                                ],
                                fx_params: [clip.crop.feather, 0.0, 0.0, 0.0],
                                fx_extra: [0.0; 4],
                                trans_tex: [tr_mode, tr_prog, width as f32, height as f32],
                                lut_info: [2.0, 0.0, 0.0, 0.0],
                            },
                        });
                    }
                    continue;
                }

                let Some(src_us) = clip.timeline_to_source_us(timeline_us) else {
                    continue;
                };
                let Some(asset) = project.find_asset(&clip.asset_id) else {
                    continue;
                };
                if asset.kind == MediaKind::Audio {
                    continue;
                }
                let is_image = asset.kind == MediaKind::Image;
                let frame = self.decoder.decode_native_frame(
                    asset.path_for_playback(project.use_proxies),
                    src_us,
                    asset.width,
                    asset.height,
                    asset.fps,
                    width,
                    height,
                    is_image,
                )?;
                let fw = frame.width();
                let fh = frame.height();

                let (tr_op, tr_mode, tr_prog, tr_ox, tr_sm) = eval_clip_transition(clip, local_us);
                let x = clip.eval_property("transform.x", local_us, clip.transform.x) + tr_ox;
                let y = clip.eval_property("transform.y", local_us, clip.transform.y);
                let sx = clip.eval_property("transform.scale_x", local_us, clip.transform.scale_x)
                    * tr_sm;
                let sy = clip.eval_property("transform.scale_y", local_us, clip.transform.scale_y)
                    * tr_sm;
                let rot = clip
                    .eval_property(
                        "transform.rotation_deg",
                        local_us,
                        clip.transform.rotation_deg,
                    )
                    .to_radians();
                let opacity =
                    clip.eval_property("transform.opacity", local_us, clip.transform.opacity)
                        * tr_op;

                let (fit_x, fit_y) = compute_aspect_fit(fw, fh, width, height);
                let (blur, ck_strength, ck_smooth, ck_rgb) = extract_fx_params(clip);

                let lut = clip
                    .color
                    .lut_path
                    .as_deref()
                    .and_then(|p| self.lut_cache.load(p));
                let lut_strength = if lut.is_some() {
                    clip.color.lut_strength.clamp(0.0, 1.0)
                } else {
                    0.0
                };
                let lut_size = lut.as_ref().map(|l| l.size as f32).unwrap_or(2.0);

                layers.push(RenderLayer {
                    frame,
                    blend: clip.blend_mode,
                    lut,
                    uniforms: LayerUniforms {
                        transform_a: [x, y, sx, sy],
                        transform_b: [rot.cos(), rot.sin(), opacity, dst_aspect],
                        fit_anchor: [
                            fit_x,
                            fit_y,
                            clip.transform.anchor_x,
                            clip.transform.anchor_y,
                        ],
                        color_basic: [
                            clip.eval_property("color.exposure", local_us, clip.color.exposure),
                            clip.eval_property("color.contrast", local_us, clip.color.contrast),
                            clip.eval_property("color.saturation", local_us, clip.color.saturation),
                            clip.eval_property(
                                "color.temperature",
                                local_us,
                                clip.color.temperature,
                            ),
                        ],
                        color_tone: [
                            clip.color.tint,
                            clip.color.highlights,
                            clip.color.shadows,
                            clip.color.whites,
                        ],
                        color_extra: [
                            clip.color.blacks,
                            clip.color.vibrance,
                            clip.color.vignette,
                            clip.color.sharpen,
                        ],
                        crop_params: [
                            clip.crop.left,
                            clip.crop.right,
                            clip.crop.top,
                            clip.crop.bottom,
                        ],
                        fx_params: [clip.crop.feather, blur, ck_strength, ck_smooth],
                        fx_extra: [ck_rgb[0], ck_rgb[1], ck_rgb[2], lut_strength],
                        trans_tex: [tr_mode, tr_prog, fw as f32, fh as f32],
                        lut_info: [lut_size, 0.0, 0.0, 0.0],
                    },
                });
            }
        }

        // Apply active Adjustment Layer grade cleanly onto underlying video layers
        if let Some(adj) = active_adjustment_grade {
            let adj_lut = adj
                .color
                .lut_path
                .as_deref()
                .and_then(|p| self.lut_cache.load(p));
            for layer in &mut layers {
                layer.uniforms.color_basic[0] += adj.color.exposure;
                layer.uniforms.color_basic[1] *= adj.color.contrast;
                layer.uniforms.color_basic[2] *= adj.color.saturation;
                layer.uniforms.color_basic[3] += adj.color.temperature;
                layer.uniforms.color_tone[0] += adj.color.tint;
                layer.uniforms.color_tone[1] += adj.color.highlights;
                layer.uniforms.color_tone[2] += adj.color.shadows;
                layer.uniforms.color_tone[3] += adj.color.whites;
                layer.uniforms.color_extra[0] += adj.color.blacks;
                layer.uniforms.color_extra[1] += adj.color.vibrance;
                layer.uniforms.color_extra[2] += adj.color.vignette;
                layer.uniforms.color_extra[3] += adj.color.sharpen;
                if layer.lut.is_none() {
                    if let Some(ref l) = adj_lut {
                        layer.lut = Some(Arc::clone(l));
                        layer.uniforms.fx_extra[3] = adj.color.lut_strength.clamp(0.0, 1.0);
                        layer.uniforms.lut_info[0] = l.size as f32;
                    }
                }
            }
        }

        Ok(layers)
    }

    fn upload_layers_into_pool(
        &self,
        gpu: &GpuState,
        slots: &mut Vec<PooledLayerSlot>,
        layers: &[RenderLayer],
    ) {
        for (i, layer) in layers.iter().enumerate() {
            let (kind, fw, fh) = match &*layer.frame {
                DecodedFrame::Nv12 { width, height, .. } => {
                    (LayerTextureKind::Nv12, *width, *height)
                }
                DecodedFrame::Rgba(f) => (LayerTextureKind::Rgba, f.width, f.height),
            };
            let lut_ref = layer.lut.as_ref().unwrap_or(&gpu.identity_lut);
            let lut_s = lut_ref.size;

            let needs_create = match slots.get(i) {
                Some(s) => s.kind != kind || s.width != fw || s.height != fh || s.lut_size != lut_s,
                None => true,
            };

            if needs_create {
                let slot = gpu.create_slot(kind, fw, fh, lut_s);
                if i < slots.len() {
                    slots[i] = slot;
                } else {
                    slots.push(slot);
                }
            }

            let slot = &slots[i];
            match &*layer.frame {
                DecodedFrame::Nv12 {
                    width,
                    height,
                    y_plane,
                    uv_plane,
                } => {
                    gpu.queue.write_texture(
                        wgpu::TexelCopyTextureInfo {
                            texture: &slot.tex_a,
                            mip_level: 0,
                            origin: wgpu::Origin3d::ZERO,
                            aspect: wgpu::TextureAspect::All,
                        },
                        y_plane,
                        wgpu::TexelCopyBufferLayout {
                            offset: 0,
                            bytes_per_row: Some(*width),
                            rows_per_image: Some(*height),
                        },
                        wgpu::Extent3d {
                            width: *width,
                            height: *height,
                            depth_or_array_layers: 1,
                        },
                    );
                    let uv_w = (*width / 2).max(1);
                    let uv_h = (*height / 2).max(1);
                    gpu.queue.write_texture(
                        wgpu::TexelCopyTextureInfo {
                            texture: &slot.tex_b,
                            mip_level: 0,
                            origin: wgpu::Origin3d::ZERO,
                            aspect: wgpu::TextureAspect::All,
                        },
                        uv_plane,
                        wgpu::TexelCopyBufferLayout {
                            offset: 0,
                            bytes_per_row: Some(uv_w * 2),
                            rows_per_image: Some(uv_h),
                        },
                        wgpu::Extent3d {
                            width: uv_w,
                            height: uv_h,
                            depth_or_array_layers: 1,
                        },
                    );
                }
                DecodedFrame::Rgba(f) => {
                    gpu.queue.write_texture(
                        wgpu::TexelCopyTextureInfo {
                            texture: &slot.tex_a,
                            mip_level: 0,
                            origin: wgpu::Origin3d::ZERO,
                            aspect: wgpu::TextureAspect::All,
                        },
                        &f.data,
                        wgpu::TexelCopyBufferLayout {
                            offset: 0,
                            bytes_per_row: Some(4 * f.width),
                            rows_per_image: Some(f.height),
                        },
                        wgpu::Extent3d {
                            width: f.width,
                            height: f.height,
                            depth_or_array_layers: 1,
                        },
                    );
                }
            }

            // Upload 3D LUT strip
            let lut_w = lut_ref.size * lut_ref.size;
            gpu.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &slot.lut_tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &lut_ref.strip_rgba,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(4 * lut_w),
                    rows_per_image: Some(lut_ref.size),
                },
                wgpu::Extent3d {
                    width: lut_w,
                    height: lut_ref.size,
                    depth_or_array_layers: 1,
                },
            );

            gpu.queue
                .write_buffer(&slot.uniform_buf, 0, bytemuck::bytes_of(&layer.uniforms));
        }
    }

    fn record_composite_pass(
        &self,
        gpu: &GpuState,
        slots: &[PooledLayerSlot],
        layers: &[RenderLayer],
        target_view: &wgpu::TextureView,
        encoder: &mut wgpu::CommandEncoder,
    ) {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("composite-pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: target_view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        for (i, layer) in layers.iter().enumerate() {
            let slot = &slots[i];
            let pipe = gpu.pipeline_for(slot.kind, layer.blend);
            pass.set_pipeline(pipe);
            pass.set_bind_group(0, &slot.bind_group, &[]);
            pass.draw(0..6, 0..1);
        }
    }

    fn render_gpu_readback(
        &self,
        gpu: &GpuState,
        layers: &[RenderLayer],
        width: u32,
        height: u32,
    ) -> anyhow::Result<RgbaFrame> {
        let mut pool = gpu.pool.lock().unwrap();
        let needs_target = match &pool.target {
            Some(t) => t.width != width || t.height != height,
            None => true,
        };
        if needs_target {
            pool.target = Some(gpu.create_target(width, height));
        }

        self.upload_layers_into_pool(gpu, &mut pool.slots, layers);
        let target = pool.target.as_ref().unwrap();

        let mut encoder = gpu
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("composite-encoder"),
            });

        self.record_composite_pass(gpu, &pool.slots, layers, &target.target_view, &mut encoder);

        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &target.target_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &target.readback_buf,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(target.padded_bpr),
                    rows_per_image: Some(height),
                },
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );

        gpu.queue.submit(Some(encoder.finish()));

        let unpadded_bpr = width * 4;
        let padded_bpr = target.padded_bpr;
        let slice = target.readback_buf.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        gpu.device.poll(wgpu::Maintain::Wait);
        rx.recv()??;

        let mapped = slice.get_mapped_range();
        let mut out = if padded_bpr == unpadded_bpr {
            mapped[..(unpadded_bpr * height) as usize].to_vec()
        } else {
            let mut v = Vec::with_capacity((unpadded_bpr * height) as usize);
            for row in 0..height {
                let start = (row * padded_bpr) as usize;
                let end = start + unpadded_bpr as usize;
                v.extend_from_slice(&mapped[start..end]);
            }
            v
        };
        out.truncate((unpadded_bpr * height) as usize);
        drop(mapped);
        target.readback_buf.unmap();

        Ok(RgbaFrame {
            width,
            height,
            data: out,
        })
    }

    fn render_cpu(&self, layers: &[RenderLayer], width: u32, height: u32) -> RgbaFrame {
        let mut out = RgbaFrame::black(width, height);
        for layer in layers {
            let rgba = layer.frame.to_rgba();
            let opacity = layer.uniforms.transform_b[2].clamp(0.0, 1.0);
            let exp_mult = 2.0f32.powf(layer.uniforms.color_basic[0]);
            let contrast = layer.uniforms.color_basic[1];
            let copy_w = width.min(rgba.width) as usize;
            let copy_h = height.min(rgba.height) as usize;
            for py in 0..copy_h {
                for px in 0..copy_w {
                    let si = (py * rgba.width as usize + px) * 4;
                    let di = (py * width as usize + px) * 4;
                    let a = (rgba.data[si + 3] as f32 / 255.0) * opacity;
                    let inv = 1.0 - a;
                    for c in 0..3 {
                        let mut v = (rgba.data[si + c] as f32 / 255.0) * exp_mult;
                        v = (v - 0.5) * contrast + 0.5;
                        let s = v.clamp(0.0, 1.0);
                        let d = out.data[di + c] as f32 / 255.0;
                        out.data[di + c] = ((s * a + d * inv).clamp(0.0, 1.0) * 255.0) as u8;
                    }
                    out.data[di + 3] = 255;
                }
            }
        }
        out
    }

    pub fn encode_png(frame: &RgbaFrame) -> anyhow::Result<Vec<u8>> {
        let mut buf = std::io::Cursor::new(Vec::new());
        image::write_buffer_with_format(
            &mut buf,
            &frame.data,
            frame.width,
            frame.height,
            image::ColorType::Rgba8,
            image::ImageFormat::Png,
        )?;
        Ok(buf.into_inner())
    }
}
