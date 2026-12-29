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
    // crop_left, crop_right, crop_top, crop_bottom
    crop_params: vec4<f32>,
    // crop_feather, blur_radius, chroma_strength, chroma_smooth
    fx_params: vec4<f32>,
    // chroma_key_r, chroma_key_g, chroma_key_b, lut_strength
    fx_extra: vec4<f32>,
    // transition_mode (0=none,1=dip_black,2=dip_white,3=wipe_l,4=wipe_r,5=wipe_u,6=wipe_d), progress (0..1), tex_w, tex_h
    trans_tex: vec4<f32>,
    // lut_size, backdrop_mode (0=none,1=overlay,2=soft_light,3=difference), out_w, out_h
    lut_info: vec4<f32>,
    // glow, mosaic, rgb_split, grain (all 0..1)
    style_a: vec4<f32>,
    // invert, posterize, mirror (0 or 1), grain_seed
    style_b: vec4<f32>,
    // x, y, half_width, half_height (in picture heights)
    mask_a: vec4<f32>,
    // cos, sin, feather, shape (0=none,1=rectangle,2=ellipse,3=line)
    mask_b: vec4<f32>,
    // limits effects only, invert
    mask_c: vec4<f32>,
};

@group(0) @binding(0) var tex_a: texture_2d<f32>;
@group(0) @binding(1) var tex_b: texture_2d<f32>;
@group(0) @binding(2) var layer_sampler: sampler;
@group(0) @binding(3) var<uniform> u: LayerUniforms;
@group(0) @binding(4) var lut_tex: texture_2d<f32>;
// Everything already drawn below this layer.
@group(1) @binding(0) var backdrop: texture_2d<f32>;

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

fn sample_nv12_rgb(uv: vec2<f32>) -> vec3<f32> {
    let clamped = clamp(uv, vec2<f32>(0.0), vec2<f32>(1.0));
    let y_raw = textureSampleLevel(tex_a, layer_sampler, clamped, 0.0).r;
    let uv_raw = textureSampleLevel(tex_b, layer_sampler, clamped, 0.0).rg;

    let y = (y_raw - 16.0 / 255.0) * 1.16438356;
    let cb = uv_raw.x - 0.5;
    let cr = uv_raw.y - 0.5;

    let r = y + 1.79274107 * cr;
    let g = y - 0.21324861 * cb - 0.53290933 * cr;
    let b = y + 2.11240179 * cb;
    return clamp(vec3<f32>(r, g, b), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn sample_lut3d(rgb: vec3<f32>) -> vec3<f32> {
    let size = max(u.lut_info.x, 2.0);
    let max_idx = size - 1.0;
    let b_scaled = clamp(rgb.b, 0.0, 1.0) * max_idx;
    let b0 = floor(b_scaled);
    let b1 = min(b0 + 1.0, max_idx);
    let frac_b = b_scaled - b0;

    let r_coord = (clamp(rgb.r, 0.0, 1.0) * max_idx + 0.5) / size;
    let g_coord = (clamp(rgb.g, 0.0, 1.0) * max_idx + 0.5) / size;

    let u0 = (b0 + r_coord) / size;
    let u1 = (b1 + r_coord) / size;

    let c0 = textureSampleLevel(lut_tex, layer_sampler, vec2<f32>(u0, g_coord), 0.0).rgb;
    let c1 = textureSampleLevel(lut_tex, layer_sampler, vec2<f32>(u1, g_coord), 0.0).rgb;
    return mix(c0, c1, frac_b);
}

fn compute_crop_alpha(uv: vec2<f32>) -> f32 {
    let left = u.crop_params.x;
    let right = u.crop_params.y;
    let top = u.crop_params.z;
    let bottom = u.crop_params.w;
    let feather = max(u.fx_params.x, 0.0005);

    var a = 1.0;
    if (left > 0.0001) {
        a = a * smoothstep(left - feather, left + feather, uv.x);
    }
    if (right > 0.0001) {
        a = a * smoothstep(right - feather, right + feather, 1.0 - uv.x);
    }
    if (top > 0.0001) {
        a = a * smoothstep(top - feather, top + feather, uv.y);
    }
    if (bottom > 0.0001) {
        a = a * smoothstep(bottom - feather, bottom + feather, 1.0 - uv.y);
    }
    return clamp(a, 0.0, 1.0);
}

fn apply_lumetri(rgb_in: vec3<f32>, uv: vec2<f32>) -> vec3<f32> {
    var rgb = rgb_in;

    // White balance: temperature & tint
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

    // Vibrance
    let max_c = max(rgb.r, max(rgb.g, rgb.b));
    let min_c = min(rgb.r, min(rgb.g, rgb.b));
    let cur_sat = max_c - min_c;
    let luma1 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    let vib_factor = 1.0 + u.color_extra.y * (1.0 - clamp(cur_sat, 0.0, 1.0));
    rgb = mix(vec3<f32>(luma1), rgb, vib_factor);

    // Master Saturation
    let luma2 = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3<f32>(luma2), rgb, u.color_basic.z);

    // 3D LUT blend
    if (u.fx_extra.w > 0.001) {
        let lut_rgb = sample_lut3d(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)));
        rgb = mix(rgb, lut_rgb, clamp(u.fx_extra.w, 0.0, 1.0));
    }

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

fn apply_chroma_key(rgb_in: vec3<f32>, alpha_in: f32) -> vec4<f32> {
    let strength = u.fx_params.z;
    if (strength <= 0.001) {
        return vec4<f32>(rgb_in, alpha_in);
    }
    let key = u.fx_extra.xyz;
    let smooth_w = max(u.fx_params.w, 0.04);
    let dist = distance(rgb_in, key);
    let mask = smoothstep(strength, strength + smooth_w, dist);
    // Gentle green/blue spill suppression near key boundary
    let luma = dot(rgb_in, vec3<f32>(0.2126, 0.7152, 0.0722));
    let despill = mix(vec3<f32>(luma), rgb_in, clamp(mask * 1.15, 0.25, 1.0));
    return vec4<f32>(despill, alpha_in * mask);
}

fn apply_transition(rgb_in: vec3<f32>, alpha_in: f32, uv: vec2<f32>) -> vec4<f32> {
    let mode = i32(round(u.trans_tex.x));
    let p = clamp(u.trans_tex.y, 0.0, 1.0);
    if (mode == 0 || p >= 0.999) {
        return vec4<f32>(rgb_in, alpha_in);
    }
    if (mode == 1) {
        // Dip to Black
        return vec4<f32>(rgb_in * p, alpha_in);
    }
    if (mode == 2) {
        // Dip to White
        return vec4<f32>(mix(vec3<f32>(1.0), rgb_in, p), alpha_in);
    }
    if (mode == 3) {
        // Wipe Left -> Right
        let m = smoothstep(p - 0.015, p + 0.015, 1.0 - uv.x);
        return vec4<f32>(rgb_in, alpha_in * (1.0 - m));
    }
    if (mode == 4) {
        // Wipe Right -> Left
        let m = smoothstep(p - 0.015, p + 0.015, uv.x);
        return vec4<f32>(rgb_in, alpha_in * (1.0 - m));
    }
    if (mode == 5) {
        // Wipe Top -> Bottom
        let m = smoothstep(p - 0.015, p + 0.015, 1.0 - uv.y);
        return vec4<f32>(rgb_in, alpha_in * (1.0 - m));
    }
    if (mode == 6) {
        // Wipe Bottom -> Top
        let m = smoothstep(p - 0.015, p + 0.015, uv.y);
        return vec4<f32>(rgb_in, alpha_in * (1.0 - m));
    }
    return vec4<f32>(rgb_in, alpha_in);
}

fn iris_or_transition(rgb: vec3<f32>, alpha: f32, uv: vec2<f32>) -> vec4<f32> {
    if (i32(round(u.trans_tex.x)) == 7) {
        let p = clamp(u.trans_tex.y, 0.0, 1.0);
        let aspect = u.trans_tex.z / max(u.trans_tex.w, 1.0);
        let d = length((uv - vec2<f32>(0.5)) * vec2<f32>(aspect, 1.0));
        let r = p * (length(vec2<f32>(aspect, 1.0)) * 0.5 + 0.02);
        return vec4<f32>(rgb, alpha * (1.0 - smoothstep(r - 0.01, r + 0.01, d)));
    }
    return apply_transition(rgb, alpha, uv);
}

// Source kinds share one effect chain, so every effect works on every clip.
const SRC_RGBA: i32 = 0;
const SRC_NV12: i32 = 1;
const SRC_BACKDROP: i32 = 2;

fn fetch(kind: i32, uv_in: vec2<f32>) -> vec4<f32> {
    let uv = clamp(uv_in, vec2<f32>(0.0), vec2<f32>(1.0));
    if (kind == SRC_NV12) { return vec4<f32>(sample_nv12_rgb(uv), 1.0); }
    if (kind == SRC_BACKDROP) { return vec4<f32>(textureSampleLevel(backdrop, layer_sampler, uv, 0.0).rgb, 1.0); }
    return textureSampleLevel(tex_a, layer_sampler, uv, 0.0);
}

// Transparent texels hold black, so average colour by coverage.
fn premul(c: vec4<f32>) -> vec4<f32> { return vec4<f32>(c.rgb * c.a, c.a); }
fn unpremul(c: vec4<f32>) -> vec4<f32> { return vec4<f32>(c.rgb / max(c.a, 0.0001), c.a); }

// 24 points on a golden-angle spiral. radius is a share of the picture height.
// Keep in sync with app/src/engine/color.ts.
fn soft(kind: i32, uv: vec2<f32>, radius: f32) -> vec4<f32> {
    let aspect = u.trans_tex.z / max(u.trans_tex.w, 1.0);
    var acc = premul(fetch(kind, uv));
    var total = 1.0;
    for (var i = 0; i < 24; i = i + 1) {
        let n = (f32(i) + 0.5) / 24.0;
        let angle = f32(i) * 2.39996;
        let w = exp(-2.0 * n);
        let offset = vec2<f32>(cos(angle) / aspect, sin(angle)) * sqrt(n) * radius;
        acc = acc + premul(fetch(kind, uv + offset)) * w;
        total = total + w;
    }
    return unpremul(acc / total);
}

fn hash(p: vec2<f32>) -> f32 {
    var q = fract(p * vec2<f32>(0.1031, 0.1030));
    q = q + vec2<f32>(dot(q, q.yx + vec2<f32>(33.33)));
    return fract((q.x + q.y) * q.y);
}

// Keep in sync with app/src/engine/color.ts, software.rs and plugins.rs.
fn mask_alpha(uv: vec2<f32>, aspect: f32) -> f32 {
    let shape = u.mask_b.w;
    if (shape < 0.5) { return 1.0; }
    let p = (uv - 0.5 - u.mask_a.xy) * vec2<f32>(aspect, 1.0);
    let q = vec2<f32>(p.x * u.mask_b.x + p.y * u.mask_b.y, p.y * u.mask_b.x - p.x * u.mask_b.y);
    let size = u.mask_a.zw;
    var d = q.y;
    if (shape < 1.5) {
        d = max(abs(q.x) - size.x, abs(q.y) - size.y);
    } else if (shape < 2.5) {
        d = (length(q / size) - 1.0) * min(size.x, size.y);
    }
    let a = 1.0 - smoothstep(-u.mask_b.z, u.mask_b.z, d);
    return mix(a, 1.0 - a, u.mask_c.y);
}

fn overlay(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
    return select(1.0 - 2.0 * (1.0 - b) * (1.0 - s), 2.0 * b * s, b <= vec3<f32>(0.5));
}
fn soft_light(b: vec3<f32>, s: vec3<f32>) -> vec3<f32> {
    let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= vec3<f32>(0.25));
    return select(b + (2.0 * s - 1.0) * (d - b), b - (1.0 - 2.0 * s) * b * (1.0 - b), s <= vec3<f32>(0.5));
}

fn shade(kind: i32, layer_uv: vec2<f32>, screen: vec2<f32>) -> vec4<f32> {
    let size = max(u.trans_tex.zw, vec2<f32>(1.0));
    let aspect = size.x / size.y;
    // An adjustment layer reads what is behind it; its own shape is the mask.
    var uv = select(layer_uv, screen, kind == SRC_BACKDROP);
    if (u.style_b.z > 0.5) { uv.x = 0.5 - abs(uv.x - 0.5); }
    if (u.style_a.y > 0.001) {
        let rows = mix(120.0, 8.0, sqrt(u.style_a.y));
        let cells = vec2<f32>(rows * aspect, rows);
        uv = (floor(uv * cells) + 0.5) / cells;
    }
    var base = fetch(kind, uv);
    if (u.fx_params.y > 0.0005) { base = soft(kind, uv, u.fx_params.y); }
    if (u.style_a.z > 0.001) {
        let shift = vec2<f32>(u.style_a.z * 0.03, 0.0);
        let r = fetch(kind, uv + shift);
        let b = fetch(kind, uv - shift);
        base = vec4<f32>(r.r, base.g, b.b, max(base.a, max(r.a, b.a)));
    }
    var rgb = base.rgb;
    let sharp = u.color_extra.w;
    if (sharp > 0.01) {
        let texel = 1.0 / size;
        let avg = (fetch(kind, uv + vec2<f32>(texel.x, 0.0)).rgb + fetch(kind, uv - vec2<f32>(texel.x, 0.0)).rgb +
            fetch(kind, uv + vec2<f32>(0.0, texel.y)).rgb + fetch(kind, uv - vec2<f32>(0.0, texel.y)).rgb) * 0.25;
        rgb = clamp(rgb + (rgb - avg) * (sharp * 1.4), vec3<f32>(0.0), vec3<f32>(1.0));
    }
    // Key on the camera's colours, before the grade changes them.
    let keyed = apply_chroma_key(rgb, base.a);
    rgb = keyed.rgb;
    if (u.style_a.x > 0.001) {
        let halo = max(soft(kind, uv, 0.05).rgb - vec3<f32>(0.45), vec3<f32>(0.0)) * 1.8 * u.style_a.x;
        rgb = 1.0 - (1.0 - rgb) * (1.0 - clamp(halo, vec3<f32>(0.0), vec3<f32>(1.0)));
    }
    rgb = apply_lumetri(rgb, uv);
    if (u.style_b.y > 0.001) {
        let steps = floor(mix(16.0, 2.0, u.style_b.y) + 0.5);
        rgb = clamp(floor(rgb * steps) / (steps - 1.0), vec3<f32>(0.0), vec3<f32>(1.0));
    }
    rgb = mix(rgb, 1.0 - rgb, u.style_b.x);
    if (u.style_a.w > 0.001) {
        let speck = floor(uv * vec2<f32>(540.0 * aspect, 540.0));
        rgb = clamp(rgb + (hash(speck + u.style_b.w) - 0.5) * u.style_a.w * 0.4, vec3<f32>(0.0), vec3<f32>(1.0));
    }
    var coverage = keyed.a;
    let inside = mask_alpha(layer_uv, aspect);
    if (u.mask_c.x > 0.5) {
        let plain = fetch(kind, select(layer_uv, screen, kind == SRC_BACKDROP));
        rgb = mix(plain.rgb, rgb, inside);
        coverage = mix(plain.a, coverage, inside);
    } else {
        coverage = coverage * inside;
    }
    let alpha = clamp(coverage * u.transform_b.z * compute_crop_alpha(layer_uv), 0.0, 1.0);
    let result = iris_or_transition(rgb, alpha, layer_uv);
    let mode = i32(round(u.lut_info.y));
    if (mode == 0) { return result; }
    let below = textureSampleLevel(backdrop, layer_sampler, screen, 0.0).rgb;
    if (mode == 1) { return vec4<f32>(overlay(below, result.rgb), result.a); }
    if (mode == 3) { return vec4<f32>(abs(below - result.rgb), result.a); }
    return vec4<f32>(soft_light(below, result.rgb), result.a);
}

// Multiply, screen and add use fixed-function blending, which
// needs the colour weighted by coverage first.
fn weigh(c: vec4<f32>) -> vec4<f32> { return vec4<f32>(c.rgb * c.a, c.a); }

@fragment
fn fs_rgba(in: VsOut) -> @location(0) vec4<f32> { return shade(SRC_RGBA, in.uv, in.pos.xy / u.lut_info.zw); }
@fragment
fn fs_nv12(in: VsOut) -> @location(0) vec4<f32> { return shade(SRC_NV12, in.uv, in.pos.xy / u.lut_info.zw); }
@fragment
fn fs_backdrop(in: VsOut) -> @location(0) vec4<f32> { return shade(SRC_BACKDROP, in.uv, in.pos.xy / u.lut_info.zw); }
@fragment
fn fs_rgba_weighed(in: VsOut) -> @location(0) vec4<f32> { return weigh(shade(SRC_RGBA, in.uv, in.pos.xy / u.lut_info.zw)); }
@fragment
fn fs_nv12_weighed(in: VsOut) -> @location(0) vec4<f32> { return weigh(shade(SRC_NV12, in.uv, in.pos.xy / u.lut_info.zw)); }
