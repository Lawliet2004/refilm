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
    // lut_size, 0, 0, 0
    lut_info: vec4<f32>,
};

@group(0) @binding(0) var tex_a: texture_2d<f32>;
@group(0) @binding(1) var tex_b: texture_2d<f32>;
@group(0) @binding(2) var layer_sampler: sampler;
@group(0) @binding(3) var<uniform> u: LayerUniforms;
@group(0) @binding(4) var lut_tex: texture_2d<f32>;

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
    let y_raw = textureSample(tex_a, layer_sampler, clamped).r;
    let uv_raw = textureSample(tex_b, layer_sampler, clamped).rg;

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

    let c0 = textureSample(lut_tex, layer_sampler, vec2<f32>(u0, g_coord)).rgb;
    let c1 = textureSample(lut_tex, layer_sampler, vec2<f32>(u1, g_coord)).rgb;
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

@fragment
fn fs_rgba(in: VsOut) -> @location(0) vec4<f32> {
    let texel = vec2<f32>(1.0 / max(u.trans_tex.z, 1.0), 1.0 / max(u.trans_tex.w, 1.0));
    var sampled = textureSample(tex_a, layer_sampler, in.uv);

    // 9-tap Gaussian Blur when blur_radius > 0
    let blur = u.fx_params.y;
    if (blur > 0.05) {
        let r = texel * blur;
        var acc = sampled * 0.25;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(r.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.125;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv - vec2<f32>(r.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.125;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(0.0, r.y), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.125;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv - vec2<f32>(0.0, r.y), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.125;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(r.x, r.y), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.0625;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(-r.x, r.y), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.0625;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(r.x, -r.y), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.0625;
        acc = acc + textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(-r.x, -r.y), vec2<f32>(0.0), vec2<f32>(1.0))) * 0.0625;
        sampled = acc;
    }

    // 5-tap Unsharp Mask Sharpen
    let sharp = u.color_extra.w;
    var rgb_base = sampled.rgb;
    if (sharp > 0.01) {
        let avg = (
            textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0))).rgb +
            textureSample(tex_a, layer_sampler, clamp(in.uv - vec2<f32>(texel.x, 0.0), vec2<f32>(0.0), vec2<f32>(1.0))).rgb +
            textureSample(tex_a, layer_sampler, clamp(in.uv + vec2<f32>(0.0, texel.y), vec2<f32>(0.0), vec2<f32>(1.0))).rgb +
            textureSample(tex_a, layer_sampler, clamp(in.uv - vec2<f32>(0.0, texel.y), vec2<f32>(0.0), vec2<f32>(1.0))).rgb
        ) * 0.25;
        rgb_base = clamp(rgb_base + (rgb_base - avg) * (sharp * 1.4), vec3<f32>(0.0), vec3<f32>(1.0));
    }

    let graded = apply_lumetri(rgb_base, in.uv);
    let crop_a = compute_crop_alpha(in.uv);
    let keyed = apply_chroma_key(graded, clamp(sampled.a * u.transform_b.z * crop_a, 0.0, 1.0));
    return apply_transition(keyed.rgb, keyed.a, in.uv);
}

@fragment
fn fs_nv12(in: VsOut) -> @location(0) vec4<f32> {
    let texel = vec2<f32>(1.0 / max(u.trans_tex.z, 1.0), 1.0 / max(u.trans_tex.w, 1.0));
    var rgb_base = sample_nv12_rgb(in.uv);

    let blur = u.fx_params.y;
    if (blur > 0.05) {
        let r = texel * blur;
        var acc = rgb_base * 0.25;
        acc = acc + sample_nv12_rgb(in.uv + vec2<f32>(r.x, 0.0)) * 0.125;
        acc = acc + sample_nv12_rgb(in.uv - vec2<f32>(r.x, 0.0)) * 0.125;
        acc = acc + sample_nv12_rgb(in.uv + vec2<f32>(0.0, r.y)) * 0.125;
        acc = acc + sample_nv12_rgb(in.uv - vec2<f32>(0.0, r.y)) * 0.125;
        acc = acc + sample_nv12_rgb(in.uv + vec2<f32>(r.x, r.y)) * 0.0625;
        acc = acc + sample_nv12_rgb(in.uv + vec2<f32>(-r.x, r.y)) * 0.0625;
        acc = acc + sample_nv12_rgb(in.uv + vec2<f32>(r.x, -r.y)) * 0.0625;
        acc = acc + sample_nv12_rgb(in.uv + vec2<f32>(-r.x, -r.y)) * 0.0625;
        rgb_base = acc;
    }

    let sharp = u.color_extra.w;
    if (sharp > 0.01) {
        let avg = (
            sample_nv12_rgb(in.uv + vec2<f32>(texel.x, 0.0)) +
            sample_nv12_rgb(in.uv - vec2<f32>(texel.x, 0.0)) +
            sample_nv12_rgb(in.uv + vec2<f32>(0.0, texel.y)) +
            sample_nv12_rgb(in.uv - vec2<f32>(0.0, texel.y))
        ) * 0.25;
        rgb_base = clamp(rgb_base + (rgb_base - avg) * (sharp * 1.4), vec3<f32>(0.0), vec3<f32>(1.0));
    }

    let graded = apply_lumetri(rgb_base, in.uv);
    let crop_a = compute_crop_alpha(in.uv);
    let keyed = apply_chroma_key(graded, clamp(u.transform_b.z * crop_a, 0.0, 1.0));
    return apply_transition(keyed.rgb, keyed.a, in.uv);
}
