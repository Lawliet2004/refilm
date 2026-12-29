//! Picture effects added by the user. Each is a GLSL function that wgpu
//! translates and validates, so a broken plugin is an error, never a crash.
//! The browser wraps the same function in app/src/engine/plugins.ts.
use crate::compositor::mask_numbers;
use crate::decoder::RgbaFrame;
use refilm_core::{Clip, MaskMode, Plugin, Project, TimeUs, PLUGIN_PARAMS};
use std::{borrow::Cow, collections::HashMap, sync::Arc, sync::Mutex};

const HEAD: &str = r#"#version 450
layout(set=0, binding=0) uniform texture2D refilm_picture;
layout(set=0, binding=1) uniform sampler refilm_sampler;
layout(set=0, binding=2) uniform Refilm { vec4 a; vec4 b; vec4 c; vec4 mask_a; vec4 mask_b; vec4 mask_c; } refilm;
layout(location=0) out vec4 refilm_pixel;
#define u_time refilm.c.x
#define u_size refilm.c.yz
#define refilm_uv (gl_FragCoord.xy / refilm.c.yz)
vec4 pick(vec2 p) { return textureLod(sampler2D(refilm_picture, refilm_sampler), clamp(p, 0.0, 1.0), 0.0); }
"#;
const TAIL: &str = r#"
float refilm_mask(vec2 uv) {
  float shape = refilm.mask_b.w;
  if (shape < 0.5) { return 1.0; }
  vec2 p = (uv - 0.5 - refilm.mask_a.xy) * vec2(refilm.c.y / refilm.c.z, 1.0);
  vec2 q = vec2(p.x * refilm.mask_b.x + p.y * refilm.mask_b.y, p.y * refilm.mask_b.x - p.x * refilm.mask_b.y);
  vec2 size = refilm.mask_a.zw;
  float d = q.y;
  if (shape < 1.5) { d = max(abs(q.x) - size.x, abs(q.y) - size.y); }
  else if (shape < 2.5) { d = (length(q / size) - 1.0) * min(size.x, size.y); }
  float a = 1.0 - smoothstep(-refilm.mask_b.z, refilm.mask_b.z, d);
  return mix(a, 1.0 - a, refilm.mask_c.y);
}
void main() {
  refilm_pixel = mix(pick(refilm_uv), clamp(effect(refilm_uv), 0.0, 1.0), refilm_mask(refilm_uv));
}
"#;
const VERTEX: &str = r#"
@vertex fn main(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    let xy = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4<f32>(xy * 2.0 - 1.0, 0.0, 1.0);
}"#;

fn source(plugin: &Plugin) -> String {
    let mut out = String::from(HEAD);
    for (i, p) in plugin.params.iter().take(PLUGIN_PARAMS).enumerate() {
        let part = ["x", "y", "z", "w"][i % 4];
        let set = if i < 4 { "a" } else { "b" };
        out.push_str(&format!("#define u_{} refilm.{set}.{part}\n", p.id));
    }
    out + &plugin.code + TAIL
}

/// One effect ready to draw.
pub struct Job<'a> {
    plugin: &'a Plugin,
    numbers: [f32; 24],
}

/// Enabled plugin effects on a clip, in order, with their settings right now.
pub fn jobs<'a>(project: &'a Project, clip: &Clip, local: TimeUs, w: u32, h: u32) -> Vec<Job<'a>> {
    let mut out = Vec::new();
    for fx in clip.effects.iter().filter(|fx| fx.enabled) {
        let Some(plugin) = fx
            .kind
            .strip_prefix("plugin:")
            .and_then(|id| project.plugins.iter().find(|p| p.id == id))
        else {
            continue;
        };
        let mut numbers = [0.0; 24];
        for (slot, p) in numbers.iter_mut().zip(&plugin.params).take(PLUGIN_PARAMS) {
            let own = fx.params.get(&p.id).and_then(|v| v.as_f64());
            let value = own.map_or(p.default, |v| v as f32);
            let key = format!("effect.{}.{}", fx.id, p.id);
            *slot = clip
                .eval_property(&key, local, value)
                .clamp(p.min.min(p.max), p.max.max(p.min));
        }
        numbers[8] = local as f32 / 1_000_000.0;
        numbers[9] = w as f32;
        numbers[10] = h as f32;
        // A mask that cuts is applied later, with everything else on the clip.
        if clip.mask.is_some_and(|m| m.mode == MaskMode::Effects) {
            let [a, b, c] = mask_numbers(clip, local, w as f32 / h.max(1) as f32);
            numbers[12..16].copy_from_slice(&a);
            numbers[16..20].copy_from_slice(&b);
            numbers[20..24].copy_from_slice(&c);
        }
        out.push(Job { plugin, numbers });
    }
    out
}

type Built = Result<Arc<wgpu::RenderPipeline>, String>;
pub struct PluginRunner {
    layout: wgpu::BindGroupLayout,
    pipeline_layout: wgpu::PipelineLayout,
    vertex: wgpu::ShaderModule,
    sampler: wgpu::Sampler,
    built: Mutex<HashMap<String, Built>>,
}

const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;

impl PluginRunner {
    pub fn new(device: &wgpu::Device) -> Self {
        let entry = |binding, ty| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty,
            count: None,
        };
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("plugin-bgl"),
            entries: &[
                entry(
                    0,
                    wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                ),
                entry(
                    1,
                    wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                ),
                entry(
                    2,
                    wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                ),
            ],
        });
        Self {
            pipeline_layout: device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("plugin-layout"),
                bind_group_layouts: &[&layout],
                push_constant_ranges: &[],
            }),
            layout,
            vertex: device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("plugin-vertex"),
                source: wgpu::ShaderSource::Wgsl(VERTEX.into()),
            }),
            sampler: device.create_sampler(&wgpu::SamplerDescriptor {
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                ..Default::default()
            }),
            built: Mutex::new(HashMap::new()),
        }
    }

    pub fn build(&self, device: &wgpu::Device, plugin: &Plugin) -> Built {
        let code = source(plugin);
        let mut built = self.built.lock().unwrap();
        if let Some(hit) = built.get(&code) {
            return hit.clone();
        }
        device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("plugin"),
            source: wgpu::ShaderSource::Glsl {
                shader: Cow::Borrowed(&code),
                stage: wgpu::naga::ShaderStage::Fragment,
                defines: Default::default(),
            },
        });
        let mut problem = pollster::block_on(device.pop_error_scope());
        let mut pipeline = None;
        if problem.is_none() {
            device.push_error_scope(wgpu::ErrorFilter::Validation);
            pipeline = Some(
                device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                    label: Some("plugin"),
                    layout: Some(&self.pipeline_layout),
                    vertex: wgpu::VertexState {
                        module: &self.vertex,
                        entry_point: Some("main"),
                        buffers: &[],
                        compilation_options: Default::default(),
                    },
                    fragment: Some(wgpu::FragmentState {
                        module: &module,
                        entry_point: Some("main"),
                        targets: &[Some(FORMAT.into())],
                        compilation_options: Default::default(),
                    }),
                    primitive: wgpu::PrimitiveState::default(),
                    depth_stencil: None,
                    multisample: wgpu::MultisampleState::default(),
                    multiview: None,
                    cache: None,
                }),
            );
            problem = pollster::block_on(device.pop_error_scope());
        }
        let result = match (problem, pipeline) {
            (None, Some(p)) => Ok(Arc::new(p)),
            (Some(e), _) => Err(e.to_string()),
            _ => Err("The plugin could not be compiled".into()),
        };
        if built.len() > 64 {
            built.clear();
        }
        built.insert(code, result.clone());
        result
    }

    /// Draw the effects one after another onto a copy of the picture.
    pub fn run(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        frame: &RgbaFrame,
        jobs: &[Job],
    ) -> anyhow::Result<RgbaFrame> {
        let size = wgpu::Extent3d {
            width: frame.width,
            height: frame.height,
            depth_or_array_layers: 1,
        };
        let texture = || {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some("plugin-picture"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: FORMAT,
                usage: wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_DST
                    | wgpu::TextureUsages::COPY_SRC
                    | wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            })
        };
        let (mut from, mut to) = (texture(), texture());
        queue.write_texture(
            from.as_image_copy(),
            &frame.data,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(frame.width * 4),
                rows_per_image: Some(frame.height),
            },
            size,
        );
        let mut encoder = device.create_command_encoder(&Default::default());
        for job in jobs {
            let pipeline = self
                .build(device, job.plugin)
                .map_err(|e| anyhow::anyhow!("{}: {e}", job.plugin.name))?;
            let numbers = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("plugin-settings"),
                size: 96,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            queue.write_buffer(&numbers, 0, bytemuck::cast_slice(&job.numbers));
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("plugin-bg"),
                layout: &self.layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: wgpu::BindingResource::TextureView(
                            &from.create_view(&Default::default()),
                        ),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::Sampler(&self.sampler),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: numbers.as_entire_binding(),
                    },
                ],
            });
            let target = to.create_view(&Default::default());
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("plugin"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &target,
                    resolve_target: None,
                    ops: wgpu::Operations::default(),
                })],
                ..Default::default()
            });
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..3, 0..1);
            drop(pass);
            std::mem::swap(&mut from, &mut to);
        }
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        let row = (frame.width * 4).div_ceil(align) * align;
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("plugin-readback"),
            size: (row * frame.height) as u64,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        encoder.copy_texture_to_buffer(
            from.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(row),
                    rows_per_image: Some(frame.height),
                },
            },
            size,
        );
        queue.submit(Some(encoder.finish()));
        let (tx, rx) = std::sync::mpsc::channel();
        buffer.slice(..).map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        device.poll(wgpu::Maintain::Wait);
        rx.recv()??;
        let mapped = buffer.slice(..).get_mapped_range();
        let data = mapped
            .chunks_exact(row as usize)
            .flat_map(|line| &line[..frame.width as usize * 4])
            .copied()
            .collect();
        Ok(RgbaFrame {
            width: frame.width,
            height: frame.height,
            data,
        })
    }
}
