struct LayerUniforms {
    // x, y, scale_x, scale_y
    transform_a: vec4<f32>,
    // cos_r, sin_r, opacity, dst_aspect
    transform_b: vec4<f32>,
    // fit_scale_x, fit_scale_y, anchor_x, anchor_y
    fit_anchor: vec4<f32>,
    // exposure, contrast, saturation, temperature
    color_basic: vec4<f32>,
    // tint, highlights, shadows, whites
    color_tone: vec4<f32>,
    // blacks, vibrance, vignette, sharpen
    color_extra: vec4<f32>,
};

@group(0) @binding(0) var tex_a: texture_2d<f32>;
@group(0) @binding(1) var tex_b: texture_2d<f32>;
@group(0) @binding(2) var layer_sampler: sampler;
@group(0) @binding(3) var<uniform> u: LayerUniforms;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VsOut {
    var corners = array<vec2<f32>, 6>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>( 1.0, -1.0),
        vec2<f32>( 1.0,  1.0),
        vec2<f32>(-1.0, -1.0),
        vec2<f32>( 1.0,  1.0),
        vec2<f32>(-1.0,  1.0),
    );
    var uvs = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 0.0),
    );

    let p = corners[idx];
    // Letterbox/pillarbox aspect-fit in NDC, shifted by anchor
    let fx = (p.x * u.fit_anchor.x) - u.fit_anchor.z * 2.0;
    let fy = (p.y * u.fit_anchor.y) + u.fit_anchor.w * 2.0;

    let sx = fx * u.transform_a.z;
    let sy = fy * u.transform_a.w;
    let aspect = u.transform_b.w;
    let cos_r = u.transform_b.x;
    let sin_r = u.transform_b.y;

    let rx = (sx * aspect * cos_r - sy * sin_r) / aspect;
    let ry = sx * aspect * sin_r + sy * cos_r;

    var out: VsOut;
    out.pos = vec4<f32>(
        rx + (u.transform_a.x + u.fit_anchor.z) * 2.0,
        ry - (u.transform_a.y + u.fit_anchor.w) * 2.0,
        0.0,
        1.0
    );
    out.uv = uvs[idx];
    return out;
}

fn apply_lumetri(rgb_in: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    var rgb = rgb_in;

    // White balance: temperature (blue <-> amber) & tint (green <-> magenta)
    let temp = u.color_basic.w * 0.16;
    let tint = u.color_tone.x * 0.12;
    rgb = vec3<f32>(
        rgb.r + temp + tint * 0.5,
        rgb.g - tint,
        rgb.b - temp + tint * 0.5
    );

    // Exposure (EV)
    rgb = rgb * exp2(u.color_basic.x);

    // Whites & Blacks endpoints
    let blacks = u.color_extra.x * 0.15;
    let whites = u.color_tone.w * 0.15;
    rgb = rgb + vec3<f32>(blacks) * (vec3<f32>(1.0) - rgb) + vec3<f32>(whites) * rgb;

    // Shadows & Highlights tonal masks
    let luma0 = clamp(dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    let shadow_mask = (1.0 - luma0) * (1.0 - luma0);
    let highlight_mask = luma0 * luma0;
    rgb = rgb + vec3<f32>(u.color_tone.z * 0.25 * shadow_mask + u.color_tone.y * 0.25 * highlight_mask);

    // Contrast around mid-gray
    rgb = (rgb - vec3<f32>(0.5)) * u.color_basic.y + vec3<f32>(0.5);

    // Vibrance (boosts less-saturated pixels more)
    let max_c = max(rgb.r, max(rgb.g, rgb.b));
    let min_c = min(rgb.r, min(rgb.g, rgb.b));
    let cur_sat = max_c - min_c;
    let luma1 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let vib_factor = 1.0 + u.color_extra.y * (1.0 - clamp(cur_sat, 0.0, 1.0));
    rgb = mix(vec3<f32>(luma1), rgb, vib_factor);

    // Master Saturation
    let luma2 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3<f32>(luma2), rgb, u.color_basic.z);

    // Vignette
    let vig = u.color_extra.z;
    if (abs(vig) > 0.001) {
        let centered = (uv - vec2<f32>(0.5)) * 2.0;
        let dist2 = dot(centered, centered);
        let factor = clamp(1.0 - vig * 0.55 * dist2, 0.0, 2.0);
        rgb = rgb * factor;
    }

    return clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_rgba(in: VsOut) -> @location(0) vec4<f32> {
    let sampled = textureSample(tex_a, layer_sampler, in.uv);
    let rgb = apply_lumetri(sampled.rgb, in.uv);
    let alpha = clamp(sampled.a * u.transform_b.z, 0.0, 1.0);
    return vec4<f32>(rgb, alpha);
}

@fragment
fn fs_nv12(in: VsOut) -> @location(0) vec4<f32> {
    // BT.709 limited-range NV12 -> RGB conversion directly on GPU
    let y_raw = textureSample(tex_a, layer_sampler, in.uv).r;
    let uv_raw = textureSample(tex_b, layer_sampler, in.uv).rg;

    let y = (y_raw - 16.0 / 255.0) * 1.16438356;
    let cb = uv_raw.x - 0.5;
    let cr = uv_raw.y - 0.5;

    let r = y + 1.79274107 * cr;
    let g = y - 0.21324861 * cb - 0.53290933 * cr;
    let b = y + 2.11240179 * cb;

    let rgb = apply_lumetri(clamp(vec3<f32>(r, g, b), vec3<f32>(0.0), vec3<f32>(1.0)), in.uv);
    let alpha = clamp(u.transform_b.z, 0.0, 1.0);
    return vec4<f32>(rgb, alpha);
}
