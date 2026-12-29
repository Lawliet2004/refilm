use crate::decoder::{DecodedFrame, FrameDecoder, RgbaFrame};
use crate::gpu_drivers::GpuAdapterInfo;
use crate::lut::{Lut3D, LutCache};
use crate::plugins::{self, PluginRunner};
use crate::software;
use crate::text_render::TextRasterCache;
use bytemuck::{Pod, Zeroable};
use refilm_core::{
    BlendMode, Clip, MaskMode, MaskShape, MediaAsset, MediaKind, Plugin, Project, TextStyle,
    TimeUs, Track, TrackKind, TransitionKind,
};
use std::sync::{Arc, Mutex, RwLock};

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
pub(crate) struct LayerUniforms {
    pub transform_a: [f32; 4], // x, y, scale_x, scale_y
    pub transform_b: [f32; 4], // cos_r, sin_r, opacity, dst_aspect
    pub fit_anchor: [f32; 4],  // fit_scale_x, fit_scale_y, anchor_x, anchor_y
    pub color_basic: [f32; 4], // exposure, contrast, saturation, temperature
    pub color_tone: [f32; 4],  // tint, highlights, shadows, whites
    pub color_extra: [f32; 4], // blacks, vibrance, vignette, sharpen
    pub crop_params: [f32; 4], // left, right, top, bottom
    pub fx_params: [f32; 4],   // crop_feather, blur_radius, chroma_strength, chroma_smooth
    pub fx_extra: [f32; 4],    // key_r, key_g, key_b, lut_strength
    pub trans_tex: [f32; 4],   // trans_mode, trans_progress, tex_w, tex_h
    pub lut_info: [f32; 4],    // lut_size, backdrop_mode, out_w, out_h
    pub style_a: [f32; 4],     // glow, mosaic, rgb_split, grain
    pub style_b: [f32; 4],     // invert, posterize, mirror, grain_seed
    pub mask_a: [f32; 4],      // x, y, half_width, half_height (in picture heights)
    pub mask_b: [f32; 4],      // cos, sin, feather, shape (0=none,1=rectangle,2=ellipse,3=line)
    pub mask_c: [f32; 4],      // limits effects only, invert
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LayerTextureKind {
    Rgba,
    Nv12,
}

/// Frames may sit a rounding error apart at 24 or 29.97 fps.
const TOUCHING_US: TimeUs = 17_000;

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
    /// A copy of the picture so far, for layers that depend on what is below.
    backdrop_tex: wgpu::Texture,
    backdrop_group: wgpu::BindGroup,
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
    nv12_normal: wgpu::RenderPipeline,
    nv12_multiply: wgpu::RenderPipeline,
    nv12_screen: wgpu::RenderPipeline,
    nv12_add: wgpu::RenderPipeline,
    backdrop: wgpu::RenderPipeline,
}

pub struct GpuState {
    pub instance: wgpu::Instance,
    pub adapter_name: String,
    pub adapter_info: GpuAdapterInfo,
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    pipelines: GpuPipelines,
    bind_group_layout: wgpu::BindGroupLayout,
    backdrop_layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    identity_lut: Arc<Lut3D>,
    plugins: PluginRunner,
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
            src_factor: wgpu::BlendFactor::One,
            dst_factor: wgpu::BlendFactor::OneMinusSrc,
            operation: wgpu::BlendOperation::Add,
        },
        alpha: wgpu::BlendComponent::OVER,
    }
}

fn blend_add() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent {
            src_factor: wgpu::BlendFactor::One,
            dst_factor: wgpu::BlendFactor::One,
            operation: wgpu::BlendOperation::Add,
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

        let backdrop_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("backdrop-bgl"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: true },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            }],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("composite-pipeline-layout"),
            bind_group_layouts: &[&bind_group_layout, &backdrop_layout],
            push_constant_ranges: &[],
        });

        let fmt = wgpu::TextureFormat::Rgba8Unorm;
        let pipe = |entry: &str, blend: wgpu::BlendState| {
            make_pipeline(&device, &pipeline_layout, &shader, entry, fmt, blend, entry)
        };
        let normal = wgpu::BlendState::ALPHA_BLENDING;
        let pipelines = GpuPipelines {
            rgba_normal: pipe("fs_rgba", normal),
            rgba_multiply: pipe("fs_rgba_weighed", blend_multiply()),
            rgba_screen: pipe("fs_rgba_weighed", blend_screen()),
            rgba_add: pipe("fs_rgba_weighed", blend_add()),
            nv12_normal: pipe("fs_nv12", normal),
            nv12_multiply: pipe("fs_nv12_weighed", blend_multiply()),
            nv12_screen: pipe("fs_nv12_weighed", blend_screen()),
            nv12_add: pipe("fs_nv12_weighed", blend_add()),
            backdrop: pipe("fs_backdrop", normal),
        };

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("layer-sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });

        let plugins = PluginRunner::new(&device);
        Some(Self {
            instance,
            plugins,
            adapter_name,
            adapter_info,
            device,
            queue,
            pipelines,
            bind_group_layout,
            backdrop_layout,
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
        let backdrop_tex = self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some("backdrop"),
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
        let backdrop_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("backdrop-bg"),
            layout: &self.backdrop_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(
                    &backdrop_tex.create_view(&wgpu::TextureViewDescriptor::default()),
                ),
            }],
        });
        PooledTarget {
            width,
            height,
            padded_bpr,
            target_tex,
            target_view,
            readback_buf,
            backdrop_tex,
            backdrop_group,
        }
    }

    fn pipeline_for(&self, kind: LayerTextureKind, layer: &RenderLayer) -> &wgpu::RenderPipeline {
        let p = &self.pipelines;
        if layer.adjustment {
            return &p.backdrop;
        }
        let nv12 = kind == LayerTextureKind::Nv12;
        let pick = |a, b| if nv12 { a } else { b };
        match layer.blend {
            BlendMode::Multiply => pick(&p.nv12_multiply, &p.rgba_multiply),
            BlendMode::Screen => pick(&p.nv12_screen, &p.rgba_screen),
            BlendMode::Add => pick(&p.nv12_add, &p.rgba_add),
            // The shader reads the backdrop and mixes these itself.
            BlendMode::Normal
            | BlendMode::Overlay
            | BlendMode::SoftLight
            | BlendMode::Difference => pick(&p.nv12_normal, &p.rgba_normal),
        }
    }
}

pub(crate) struct RenderLayer {
    pub frame: Arc<DecodedFrame>,
    /// Regrades the picture below instead of drawing its own.
    pub adjustment: bool,
    pub blend: BlendMode,
    pub uniforms: LayerUniforms,
    pub lut: Option<Arc<Lut3D>>,
}

impl RenderLayer {
    fn reads_backdrop(&self) -> bool {
        self.adjustment || backdrop_mode(self.blend) > 0.0
    }
}

fn backdrop_mode(blend: BlendMode) -> f32 {
    match blend {
        BlendMode::Overlay => 1.0,
        BlendMode::SoftLight => 2.0,
        BlendMode::Difference => 3.0,
        _ => 0.0,
    }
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

/// What a transition does to one clip at one moment.
#[derive(Clone, Copy)]
struct Moment {
    opacity: f32,
    mode: f32,
    progress: f32,
    shift: [f32; 2],
    scale: f32,
    blur: f32,
}
impl Default for Moment {
    fn default() -> Self {
        Self {
            opacity: 1.0,
            mode: 0.0,
            progress: 1.0,
            shift: [0.0; 2],
            scale: 1.0,
            blur: 0.0,
        }
    }
}

/// The side a pushed clip arrives from.
fn push_direction(kind: TransitionKind) -> Option<[f32; 2]> {
    match kind {
        TransitionKind::PushLeft => Some([1.0, 0.0]),
        TransitionKind::PushRight => Some([-1.0, 0.0]),
        TransitionKind::PushUp => Some([0.0, 1.0]),
        TransitionKind::PushDown => Some([0.0, -1.0]),
        _ => None,
    }
}

fn active(clip: &Clip, local: TimeUs, leaving: bool) -> Option<(TransitionKind, f32)> {
    let (tr, elapsed) = if leaving {
        (clip.transition_out.as_ref()?, clip.duration_us - local)
    } else {
        (clip.transition_in.as_ref()?, local)
    };
    (tr.duration_us > 0 && (0..tr.duration_us).contains(&elapsed))
        .then(|| (tr.kind, elapsed as f32 / tr.duration_us as f32))
}

/// Keep in sync with `transition` in app/src/engine/frame.ts.
fn eval_clip_transition(clip: &Clip, local_us: TimeUs) -> Moment {
    let mut m = Moment::default();
    for leaving in [false, true] {
        let Some((kind, p)) = active(clip, local_us, leaving) else {
            continue;
        };
        if let Some(from) = push_direction(kind) {
            let side = if leaving { p - 1.0 } else { 1.0 - p };
            m.shift[0] += from[0] * side;
            m.shift[1] += from[1] * side;
            continue;
        }
        let mode = match (kind, leaving) {
            (TransitionKind::DipToBlack, _) => 1.0,
            (TransitionKind::DipToWhite, _) => 2.0,
            (TransitionKind::WipeLeft, false) | (TransitionKind::WipeRight, true) => 3.0,
            (TransitionKind::WipeRight, false) | (TransitionKind::WipeLeft, true) => 4.0,
            (TransitionKind::WipeUp, false) | (TransitionKind::WipeDown, true) => 5.0,
            (TransitionKind::WipeDown, false) | (TransitionKind::WipeUp, true) => 6.0,
            (TransitionKind::Iris, _) => 7.0,
            _ => 0.0,
        };
        if mode > 0.0 {
            m.mode = mode;
            m.progress = m.progress.min(p);
            continue;
        }
        m.opacity *= p;
        match kind {
            TransitionKind::Zoom if leaving => m.scale *= 1.0 + 0.15 * (1.0 - p),
            TransitionKind::Zoom => m.scale *= 0.85 + 0.15 * p,
            TransitionKind::Blur => m.blur = 0.06 * (1.0 - p),
            _ => {}
        }
    }
    m
}

/// At a cut, the clip on the other side stays visible beneath a transition,
/// played from the media beyond its own edge. Dips cover the frame themselves,
/// and a cut with a transition on both sides goes through black.
fn beneath<'a>(track: &'a Track, clip: &Clip, local: TimeUs) -> Option<(&'a Clip, [f32; 2])> {
    for leaving in [false, true] {
        let Some((kind, p)) = active(clip, local, leaving) else {
            continue;
        };
        if matches!(
            kind,
            TransitionKind::DipToBlack | TransitionKind::DipToWhite
        ) {
            continue;
        }
        let other = track.clips.iter().find(|o| {
            o.id != clip.id
                && o.enabled
                && o.text.is_none()
                && if leaving {
                    o.transition_in.is_none()
                        && (o.timeline_start_us - clip.timeline_end_us()).abs() <= TOUCHING_US
                } else {
                    o.transition_out.is_none()
                        && (o.timeline_end_us() - clip.timeline_start_us).abs() <= TOUCHING_US
                }
        });
        if let Some(other) = other {
            let along = if leaving { p } else { -p };
            let from = push_direction(kind).unwrap_or_default();
            return Some((other, [from[0] * along, from[1] * along]));
        }
    }
    None
}

/// The mask as the shaders read it. `aspect` is that of the clip's picture.
pub(crate) fn mask_numbers(clip: &Clip, local: TimeUs, aspect: f32) -> [[f32; 4]; 3] {
    let Some(m) = clip.mask else {
        return [[0.0; 4]; 3];
    };
    let at = |name: &str, v: f32| clip.eval_property(&format!("mask.{name}"), local, v);
    let (sin, cos) = at("rotation_deg", m.rotation_deg).to_radians().sin_cos();
    let shape = match m.shape {
        MaskShape::Rectangle => 1.0,
        MaskShape::Ellipse => 2.0,
        MaskShape::Line => 3.0,
    };
    let flag = |on: bool| f32::from(u8::from(on));
    [
        [
            at("x", m.x),
            at("y", m.y),
            (at("width", m.width) * aspect * 0.5).max(0.0005),
            (at("height", m.height) * 0.5).max(0.0005),
        ],
        [cos, sin, at("feather", m.feather).clamp(0.001, 0.5), shape],
        [flag(m.mode == MaskMode::Effects), flag(m.invert), 0.0, 0.0],
    ]
}

#[derive(Default)]
struct Look {
    blur: f32,
    key: [f32; 5], // strength, smoothness, r, g, b
    style_a: [f32; 4],
    style_b: [f32; 4],
}

fn hex_rgb(text: &str) -> Option<[f32; 3]> {
    let s = text.trim().trim_start_matches('#');
    if s.len() != 6 || !s.is_ascii() {
        return None;
    }
    let part = |i| Some(u8::from_str_radix(&s[i..i + 2], 16).ok()? as f32 / 255.0);
    Some([part(0)?, part(2)?, part(4)?])
}

/// Read the effect stack. `amount` runs from 0 to 100 and can be animated with
/// `effect.<id>.amount` keyframes. Keep in sync with `lookOf` in frame.ts.
fn read_effects(clip: &Clip, local_us: TimeUs) -> Look {
    let mut look = Look::default();
    for fx in clip.effects.iter().filter(|fx| fx.enabled) {
        let number = |name: &str, fallback: f32| {
            let value = fx.params.get(name).and_then(|v| v.as_f64());
            clip.eval_property(
                &format!("effect.{}.{name}", fx.id),
                local_us,
                value.map_or(fallback, |v| v as f32),
            )
        };
        let amount = || (number("amount", 50.0) / 100.0).clamp(0.0, 1.0);
        let kind = fx.kind.to_ascii_lowercase().replace([' ', '-'], "_");
        match kind.as_str() {
            "glow" => look.style_a[0] = amount(),
            "mosaic" => look.style_a[1] = amount(),
            "rgb_split" => look.style_a[2] = amount(),
            "grain" => {
                look.style_a[3] = amount();
                look.style_b[3] = ((local_us / 41_667) % 997) as f32 * 1.7;
            }
            "invert" => look.style_b[0] = amount(),
            "posterize" => look.style_b[1] = amount(),
            "mirror" => look.style_b[2] = 1.0,
            k if k.contains("blur") => {
                // Earlier projects stored a radius in pixels.
                let radius = match fx.params.get("radius").and_then(|v| v.as_f64()) {
                    Some(px) => px as f32 / 1080.0,
                    None => amount() * 0.08,
                };
                look.blur = look.blur.max(radius.clamp(0.0, 0.2));
            }
            k if k.contains("key") || k.contains("chroma") => {
                let [r, g, b] = fx
                    .params
                    .get("color")
                    .and_then(|v| v.as_str())
                    .and_then(hex_rgb)
                    .unwrap_or([0.0, 0.85, 0.2]);
                look.key = [
                    number("similarity", 0.32).clamp(0.0, 1.0),
                    number("smoothness", 0.12).clamp(0.0, 1.0),
                    r,
                    g,
                    b,
                ];
            }
            _ => {}
        }
    }
    look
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
            adjustment: false,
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
                lut_info: [2.0, 0.0, width as f32, height as f32],
                style_a: [0.0; 4],
                style_b: [0.0; 4],
                mask_a: [0.0; 4],
                mask_b: [0.0; 4],
                mask_c: [0.0; 4],
            },
        };
        let gpu_guard = self.gpu.read().unwrap();
        if let Some(ref gpu) = *gpu_guard {
            self.render_gpu_readback(gpu, &[layer], width, height)
        } else {
            Ok(software::render(&[layer], width, height))
        }
    }

    /// Render for viewing. A clip that cannot be read is left out, so one bad
    /// file does not blank the whole picture.
    pub fn render_frame(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        width: u32,
        height: u32,
    ) -> anyhow::Result<RgbaFrame> {
        self.render(project, timeline_us, width, height, false)
    }

    /// Render for delivery. Anything missing is an error.
    pub fn render_final_frame(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        width: u32,
        height: u32,
    ) -> anyhow::Result<RgbaFrame> {
        self.render(project, timeline_us, width, height, true)
    }

    fn render(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        width: u32,
        height: u32,
        strict: bool,
    ) -> anyhow::Result<RgbaFrame> {
        let layers = self.collect_layers(project, timeline_us, width, height, strict)?;
        if layers.is_empty() {
            return Ok(RgbaFrame::black(width, height));
        }
        let gpu_guard = self.gpu.read().unwrap();
        if let Some(ref gpu) = *gpu_guard {
            self.render_gpu_readback(gpu, &layers, width, height)
        } else {
            Ok(software::render(&layers, width, height))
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
        let layers = self.collect_layers(project, timeline_us, width, height, false)?;
        // An outside view cannot be copied, which these layers need.
        if layers.iter().any(RenderLayer::reads_backdrop) {
            return Ok(false);
        }
        let mut pool = gpu.pool.lock().unwrap();
        self.prepare_target(gpu, &mut pool, width, height);
        self.upload_layers_into_pool(gpu, &mut pool.slots, &layers);
        let target = pool.target.as_ref().unwrap();

        let mut encoder = gpu
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("direct-surface-encoder"),
            });
        self.record_composite_pass(gpu, &pool.slots, &layers, target, target_view, &mut encoder);
        gpu.queue.submit(Some(encoder.finish()));
        Ok(true)
    }

    fn prepare_target(&self, gpu: &GpuState, pool: &mut GpuPool, width: u32, height: u32) {
        if !pool
            .target
            .as_ref()
            .is_some_and(|t| t.width == width && t.height == height)
        {
            pool.target = Some(gpu.create_target(width, height));
        }
    }

    fn collect_layers(
        &self,
        project: &Project,
        timeline_us: TimeUs,
        width: u32,
        height: u32,
        strict: bool,
    ) -> anyhow::Result<Vec<RenderLayer>> {
        let mut layers: Vec<RenderLayer> = Vec::new();
        let of_kind = |kind| project.tracks.iter().filter(move |t| t.kind == kind);
        // Keep all text lanes above the video stack, including newly added V tracks.
        for track in of_kind(TrackKind::Video).chain(of_kind(TrackKind::Subtitle)) {
            if !track.visible {
                continue;
            }
            for clip in &track.clips {
                if !clip.enabled || !clip.contains_timeline_us(timeline_us) {
                    continue;
                }
                let local = timeline_us - clip.timeline_start_us;
                let mut place = |clip: &Clip, local: TimeUs, moment: Moment| {
                    match self.layer_for(project, clip, local, moment, width, height) {
                        Ok(layer) => layers.extend(layer),
                        Err(e) if strict => return Err(e),
                        Err(e) => tracing::warn!("{} is not available: {e}", clip.name),
                    }
                    Ok(())
                };
                if clip.text.is_none() {
                    if let Some((other, shift)) = beneath(track, clip, local) {
                        let still = Moment {
                            shift,
                            ..Moment::default()
                        };
                        place(other, timeline_us - other.timeline_start_us, still)?;
                    }
                }
                place(clip, local, eval_clip_transition(clip, local))?;
            }
        }
        Ok(layers)
    }

    fn layer_for(
        &self,
        project: &Project,
        clip: &Clip,
        local: TimeUs,
        mut moment: Moment,
        width: u32,
        height: u32,
    ) -> anyhow::Result<Option<RenderLayer>> {
        let adjustment = clip.asset_id == "adjustment";
        let frame = if adjustment {
            Arc::new(DecodedFrame::Rgba(RgbaFrame::black(1, 1)))
        } else if let Some(text) = &clip.text {
            let style = clip.text_style.clone().unwrap_or_else(|| {
                let mut s = TextStyle::default();
                if clip.asset_id == "title" {
                    s.position_y = 0.50;
                    s.font_size = 56.0;
                    s.bg_opacity = 0.35;
                }
                s
            });
            let motion = style.animation.at(local, clip.duration_us);
            moment.opacity *= motion.opacity;
            moment.shift[1] += motion.offset_y;
            moment.scale *= motion.scale;
            Arc::new(DecodedFrame::Rgba(self.text_cache.render_text_overlay(
                text,
                &style,
                motion.reveal,
                width,
                height,
            )))
        } else {
            let Some(asset) = project.find_asset(&clip.asset_id) else {
                return Ok(None);
            };
            if asset.kind == MediaKind::Audio {
                return Ok(None);
            }
            // A transition can ask for media past the end. Hold the last frame.
            let last = if asset.duration_us > 0 && asset.kind == MediaKind::Video {
                let frame = (1_000_000.0 / asset.fps.max(1.0)) as TimeUs;
                (asset.duration_us - frame).max(0)
            } else {
                TimeUs::MAX
            };
            self.decoder.decode_native_frame(
                asset.path_for_playback(project.use_proxies),
                clip.source_us_at(local).min(last),
                asset.width,
                asset.height,
                asset.fps,
                width,
                height,
                asset.kind == MediaKind::Image,
            )?
        };
        // Generated layers cover the frame. Media is fitted inside it.
        let generated = adjustment || clip.text.is_some();
        let (fw, fh) = if generated {
            (width, height)
        } else {
            (frame.width(), frame.height())
        };
        let frame = self.with_plugins(project, clip, local, frame)?;
        let [mask_a, mask_b, mask_c] = mask_numbers(clip, local, fw as f32 / fh.max(1) as f32);
        let (fit_x, fit_y) = compute_aspect_fit(fw, fh, width, height);
        let t = &clip.transform;
        let c = &clip.color;
        let tf = |name: &str, v: f32| clip.eval_property(&format!("transform.{name}"), local, v);
        let col = |name: &str, v: f32| clip.eval_property(&format!("color.{name}"), local, v);
        // Positive angles turn clockwise. Clip space points up, hence the sign.
        let rot = -tf("rotation_deg", t.rotation_deg).to_radians();
        let look = read_effects(clip, local);
        let lut = c.lut_path.as_deref().and_then(|p| self.lut_cache.load(p));
        let lut_strength = if lut.is_some() {
            c.lut_strength.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let uniforms = LayerUniforms {
            transform_a: [
                tf("x", t.x) + moment.shift[0],
                tf("y", t.y) + moment.shift[1],
                tf("scale_x", t.scale_x) * moment.scale,
                tf("scale_y", t.scale_y) * moment.scale,
            ],
            transform_b: [
                rot.cos(),
                rot.sin(),
                tf("opacity", t.opacity).clamp(0.0, 1.0) * moment.opacity,
                (width as f32 / height.max(1) as f32).max(0.1),
            ],
            fit_anchor: [fit_x, fit_y, t.anchor_x, t.anchor_y],
            color_basic: [
                col("exposure", c.exposure),
                col("contrast", c.contrast),
                col("saturation", c.saturation),
                col("temperature", c.temperature),
            ],
            color_tone: [
                col("tint", c.tint),
                col("highlights", c.highlights),
                col("shadows", c.shadows),
                col("whites", c.whites),
            ],
            color_extra: [
                col("blacks", c.blacks),
                col("vibrance", c.vibrance),
                col("vignette", c.vignette),
                col("sharpen", c.sharpen),
            ],
            crop_params: [
                clip.crop.left,
                clip.crop.right,
                clip.crop.top,
                clip.crop.bottom,
            ],
            fx_params: [
                clip.crop.feather,
                look.blur.max(moment.blur),
                look.key[0],
                look.key[1],
            ],
            fx_extra: [look.key[2], look.key[3], look.key[4], lut_strength],
            trans_tex: [moment.mode, moment.progress, fw as f32, fh as f32],
            lut_info: [
                lut.as_ref().map_or(2.0, |l| l.size as f32),
                backdrop_mode(clip.blend_mode),
                width as f32,
                height as f32,
            ],
            style_a: look.style_a,
            style_b: look.style_b,
            mask_a,
            mask_b,
            mask_c,
        };
        Ok(Some(RenderLayer {
            frame,
            adjustment,
            blend: clip.blend_mode,
            uniforms,
            lut,
        }))
    }

    /// Run the user's own effects on the clip's picture. They need a graphics
    /// adapter, and an adjustment layer has no picture of its own.
    fn with_plugins(
        &self,
        project: &Project,
        clip: &Clip,
        local: TimeUs,
        frame: Arc<DecodedFrame>,
    ) -> anyhow::Result<Arc<DecodedFrame>> {
        if clip.asset_id == "adjustment" || project.plugins.is_empty() {
            return Ok(frame);
        }
        let jobs = plugins::jobs(project, clip, local, frame.width(), frame.height());
        let guard = self.gpu.read().unwrap();
        let (Some(gpu), false) = (guard.as_ref(), jobs.is_empty()) else {
            return Ok(frame);
        };
        let done = gpu
            .plugins
            .run(&gpu.device, &gpu.queue, &frame.to_rgba(), &jobs)?;
        Ok(Arc::new(DecodedFrame::Rgba(done)))
    }

    /// Compile a plugin without using it, to explain what is wrong with it.
    pub fn check_plugin(&self, plugin: &Plugin) -> Result<(), String> {
        match self.gpu.read().unwrap().as_ref() {
            Some(gpu) => gpu.plugins.build(&gpu.device, plugin).map(drop),
            None => Err("Plugins need a graphics adapter".into()),
        }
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
        target: &PooledTarget,
        target_view: &wgpu::TextureView,
        encoder: &mut wgpu::CommandEncoder,
    ) {
        let begin = |encoder: &mut wgpu::CommandEncoder, load| {
            encoder
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("composite-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: target_view,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load,
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                })
                .forget_lifetime()
        };
        let mut pass = begin(encoder, wgpu::LoadOp::Clear(wgpu::Color::BLACK));
        for (slot, layer) in slots.iter().zip(layers) {
            if layer.reads_backdrop() {
                drop(pass);
                encoder.copy_texture_to_texture(
                    target.target_tex.as_image_copy(),
                    target.backdrop_tex.as_image_copy(),
                    wgpu::Extent3d {
                        width: target.width,
                        height: target.height,
                        depth_or_array_layers: 1,
                    },
                );
                pass = begin(encoder, wgpu::LoadOp::Load);
            }
            pass.set_pipeline(gpu.pipeline_for(slot.kind, layer));
            pass.set_bind_group(0, &slot.bind_group, &[]);
            pass.set_bind_group(1, &target.backdrop_group, &[]);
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
        self.prepare_target(gpu, &mut pool, width, height);
        self.upload_layers_into_pool(gpu, &mut pool.slots, layers);
        let target = pool.target.as_ref().unwrap();

        let mut encoder = gpu
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("composite-encoder"),
            });

        self.record_composite_pass(
            gpu,
            &pool.slots,
            layers,
            target,
            &target.target_view,
            &mut encoder,
        );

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
