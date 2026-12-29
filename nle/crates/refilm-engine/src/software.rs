//! The effect chain of composite.wgsl for computers without a usable graphics
//! adapter. Every function here has a counterpart with the same name there.
use crate::compositor::{LayerUniforms, RenderLayer};
use crate::decoder::RgbaFrame;
use refilm_core::BlendMode;

type Rgb = [f32; 3];
fn luma(c: Rgb) -> f32 {
    c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722
}
fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    [0, 1, 2].map(|i| a[i] + (b[i] - a[i]) * t)
}

struct Picture<'a>(&'a RgbaFrame);
impl Picture<'_> {
    fn texel(&self, x: i32, y: i32) -> [f32; 4] {
        let x = x.clamp(0, self.0.width as i32 - 1) as usize;
        let y = y.clamp(0, self.0.height as i32 - 1) as usize;
        let i = (y * self.0.width as usize + x) * 4;
        [0, 1, 2, 3].map(|c| self.0.data[i + c] as f32 / 255.0)
    }
    fn fetch(&self, uv: [f32; 2]) -> [f32; 4] {
        let x = uv[0].clamp(0.0, 1.0) * self.0.width as f32 - 0.5;
        let y = uv[1].clamp(0.0, 1.0) * self.0.height as f32 - 0.5;
        let (fx, fy) = (x - x.floor(), y - y.floor());
        let (x, y) = (x.floor() as i32, y.floor() as i32);
        let [a, b, c, d] =
            [(x, y), (x + 1, y), (x, y + 1), (x + 1, y + 1)].map(|(x, y)| self.texel(x, y));
        [0, 1, 2, 3].map(|i| {
            let top = a[i] + (b[i] - a[i]) * fx;
            top + (c[i] + (d[i] - c[i]) * fx - top) * fy
        })
    }
    fn soft(&self, uv: [f32; 2], radius: f32, aspect: f32) -> [f32; 4] {
        let first = self.fetch(uv);
        let mut acc = [
            first[0] * first[3],
            first[1] * first[3],
            first[2] * first[3],
            first[3],
        ];
        let mut total = 1.0;
        for i in 0..24 {
            let n = (i as f32 + 0.5) / 24.0;
            let (sin, cos) = (i as f32 * 2.39996).sin_cos();
            let w = (-2.0 * n).exp();
            let r = n.sqrt() * radius;
            let s = self.fetch([uv[0] + cos / aspect * r, uv[1] + sin * r]);
            for c in 0..3 {
                acc[c] += s[c] * s[3] * w;
            }
            acc[3] += s[3] * w;
            total += w;
        }
        let a = acc[3].max(0.0001 * total);
        [acc[0] / a, acc[1] / a, acc[2] / a, acc[3] / total]
    }
}

fn hash(p: [f32; 2]) -> f32 {
    let mut q = [
        (p[0] * 0.1031).rem_euclid(1.0),
        (p[1] * 0.1030).rem_euclid(1.0),
    ];
    let d = q[0] * (q[1] + 33.33) + q[1] * (q[0] + 33.33);
    q = [q[0] + d, q[1] + d];
    ((q[0] + q[1]) * q[1]).rem_euclid(1.0)
}

fn mask_alpha(u: &LayerUniforms, uv: [f32; 2], aspect: f32) -> f32 {
    let [x, y, half_w, half_h] = u.mask_a;
    let [cos, sin, feather, shape] = u.mask_b;
    if shape < 0.5 {
        return 1.0;
    }
    let p = [(uv[0] - 0.5 - x) * aspect, uv[1] - 0.5 - y];
    let q = [p[0] * cos + p[1] * sin, p[1] * cos - p[0] * sin];
    let d = if shape < 1.5 {
        (q[0].abs() - half_w).max(q[1].abs() - half_h)
    } else if shape < 2.5 {
        ((q[0] / half_w).hypot(q[1] / half_h) - 1.0) * half_w.min(half_h)
    } else {
        q[1]
    };
    let a = 1.0 - smoothstep(-feather, feather, d);
    if u.mask_c[1] > 0.5 {
        1.0 - a
    } else {
        a
    }
}

fn crop_alpha(u: &LayerUniforms, uv: [f32; 2]) -> f32 {
    let feather = u.fx_params[0].max(0.0005);
    let sides = [uv[0], 1.0 - uv[0], uv[1], 1.0 - uv[1]];
    let mut a = 1.0;
    for (inset, at) in u.crop_params.into_iter().zip(sides) {
        if inset > 0.0001 {
            a *= smoothstep(inset - feather, inset + feather, at);
        }
    }
    a
}

fn lut(layer: &RenderLayer, rgb: Rgb) -> Option<Rgb> {
    let lut = layer.lut.as_ref()?;
    let n = lut.size as usize;
    let at = rgb.map(|v| v.clamp(0.0, 1.0) * (n - 1) as f32);
    let low = at.map(|v| (v as usize).min(n - 1));
    let mut out = [0.0; 3];
    for corner in 0..8 {
        let mut weight = 1.0;
        let mut index = [0; 3];
        for c in 0..3 {
            let part = at[c] - low[c] as f32;
            let up = corner >> c & 1;
            weight *= if up == 1 { part } else { 1.0 - part };
            index[c] = (low[c] + up).min(n - 1);
        }
        let [r, g, b] = index;
        let i = (g * n * n + b * n + r) * 4;
        for c in 0..3 {
            out[c] += weight * lut.strip_rgba[i + c] as f32 / 255.0;
        }
    }
    Some(out)
}

fn lumetri(layer: &RenderLayer, mut rgb: Rgb, uv: [f32; 2]) -> Rgb {
    let u = &layer.uniforms;
    let [exposure, contrast, saturation, temperature] = u.color_basic;
    let [tint, highlights, shadows, whites] = u.color_tone;
    let [blacks, vibrance, vignette, _] = u.color_extra;
    let (temp, tint) = (temperature * 0.16, tint * 0.12);
    let shift = [temp + tint * 0.5, -tint, tint * 0.5 - temp];
    for c in 0..3 {
        rgb[c] = (rgb[c] + shift[c]) * exposure.exp2();
        rgb[c] += blacks * 0.15 * (1.0 - rgb[c]) + whites * 0.15 * rgb[c];
    }
    let y = luma(rgb).clamp(0.0, 1.0);
    let lift = shadows * 0.25 * (1.0 - y) * (1.0 - y) + highlights * 0.25 * y * y;
    rgb = rgb.map(|v| (v + lift - 0.5) * contrast + 0.5);
    let high = rgb[0].max(rgb[1]).max(rgb[2]);
    let low = rgb[0].min(rgb[1]).min(rgb[2]);
    let boost = 1.0 + vibrance * (1.0 - (high - low).clamp(0.0, 1.0));
    rgb = mix([luma(rgb); 3], rgb, boost);
    rgb = mix([luma(rgb); 3], rgb, saturation);
    if u.fx_extra[3] > 0.001 {
        if let Some(graded) = lut(layer, rgb) {
            rgb = mix(rgb, graded, u.fx_extra[3].clamp(0.0, 1.0));
        }
    }
    let (dx, dy) = (uv[0] * 2.0 - 1.0, uv[1] * 2.0 - 1.0);
    let falloff = (1.0 - vignette * 0.55 * (dx * dx + dy * dy)).clamp(0.0, 2.0);
    rgb.map(|v| (v * falloff).clamp(0.0, 1.0))
}

fn shade(
    layer: &RenderLayer,
    source: &Picture,
    layer_uv: [f32; 2],
    screen: [f32; 2],
) -> (Rgb, f32) {
    let u = &layer.uniforms;
    let [tex_w, tex_h] = [u.trans_tex[2].max(1.0), u.trans_tex[3].max(1.0)];
    let aspect = tex_w / tex_h;
    let [glow, mosaic, split, grain] = u.style_a;
    let [invert, posterize, mirror, seed] = u.style_b;
    let start = if layer.adjustment { screen } else { layer_uv };
    let mut uv = start;
    if mirror > 0.5 {
        uv[0] = 0.5 - (uv[0] - 0.5).abs();
    }
    if mosaic > 0.001 {
        let rows = 120.0 + (8.0 - 120.0) * mosaic.sqrt();
        let cells = [rows * aspect, rows];
        uv = [0, 1].map(|i| ((uv[i] * cells[i]).floor() + 0.5) / cells[i]);
    }
    let blur = u.fx_params[1];
    let mut base = if blur > 0.0005 {
        source.soft(uv, blur, aspect)
    } else {
        source.fetch(uv)
    };
    if split > 0.001 {
        let r = source.fetch([uv[0] + split * 0.03, uv[1]]);
        let b = source.fetch([uv[0] - split * 0.03, uv[1]]);
        base = [r[0], base[1], b[2], base[3].max(r[3]).max(b[3])];
    }
    let (mut rgb, mut alpha) = ([base[0], base[1], base[2]], base[3]);
    let sharp = u.color_extra[3];
    if sharp > 0.01 {
        let (dx, dy) = (1.0 / tex_w, 1.0 / tex_h);
        let near = [[dx, 0.0], [-dx, 0.0], [0.0, dy], [0.0, -dy]]
            .map(|d| source.fetch([uv[0] + d[0], uv[1] + d[1]]));
        for c in 0..3 {
            let avg = near.iter().map(|n| n[c]).sum::<f32>() * 0.25;
            rgb[c] = (rgb[c] + (rgb[c] - avg) * sharp * 1.4).clamp(0.0, 1.0);
        }
    }
    let strength = u.fx_params[2];
    if strength > 0.001 {
        let distance = (0..3)
            .map(|c| (rgb[c] - u.fx_extra[c]).powi(2))
            .sum::<f32>()
            .sqrt();
        let mask = smoothstep(strength, strength + u.fx_params[3].max(0.04), distance);
        rgb = mix([luma(rgb); 3], rgb, (mask * 1.15).clamp(0.25, 1.0));
        alpha *= mask;
    }
    if glow > 0.001 {
        let halo = source.soft(uv, 0.05, aspect);
        for c in 0..3 {
            let h = ((halo[c] - 0.45).max(0.0) * 1.8 * glow).clamp(0.0, 1.0);
            rgb[c] = 1.0 - (1.0 - rgb[c]) * (1.0 - h);
        }
    }
    rgb = lumetri(layer, rgb, uv);
    if posterize > 0.001 {
        let steps = (16.0 + (2.0 - 16.0) * posterize + 0.5).floor();
        rgb = rgb.map(|v| ((v * steps).floor() / (steps - 1.0)).clamp(0.0, 1.0));
    }
    rgb = rgb.map(|v| v + (1.0 - 2.0 * v) * invert);
    if grain > 0.001 {
        let speck = [
            (uv[0] * 540.0 * aspect).floor() + seed,
            (uv[1] * 540.0).floor() + seed,
        ];
        let n = (hash(speck) - 0.5) * grain * 0.4;
        rgb = rgb.map(|v| (v + n).clamp(0.0, 1.0));
    }
    let mask = mask_alpha(u, layer_uv, aspect);
    if u.mask_c[0] > 0.5 {
        let plain = source.fetch(start);
        rgb = mix([plain[0], plain[1], plain[2]], rgb, mask);
        alpha = plain[3] + (alpha - plain[3]) * mask;
    } else {
        alpha *= mask;
    }
    alpha = (alpha * u.transform_b[2] * crop_alpha(u, layer_uv)).clamp(0.0, 1.0);
    let p = u.trans_tex[1].clamp(0.0, 1.0);
    let edge = |at: f32| 1.0 - smoothstep(p - 0.015, p + 0.015, at);
    match u.trans_tex[0].round() as i32 {
        7 => {
            let d = ((layer_uv[0] - 0.5) * aspect).hypot(layer_uv[1] - 0.5);
            let r = p * (aspect.hypot(1.0) * 0.5 + 0.02);
            alpha *= 1.0 - smoothstep(r - 0.01, r + 0.01, d);
        }
        _ if p >= 0.999 => {}
        1 => rgb = rgb.map(|v| v * p),
        2 => rgb = rgb.map(|v| 1.0 + (v - 1.0) * p),
        3 => alpha *= edge(1.0 - layer_uv[0]),
        4 => alpha *= edge(layer_uv[0]),
        5 => alpha *= edge(1.0 - layer_uv[1]),
        6 => alpha *= edge(layer_uv[1]),
        _ => {}
    }
    (rgb, alpha)
}

fn blend(mode: BlendMode, b: f32, s: f32) -> f32 {
    match mode {
        BlendMode::Normal => s,
        BlendMode::Multiply => b * s,
        BlendMode::Screen => b + s - b * s,
        BlendMode::Add => (b + s).min(1.0),
        BlendMode::Difference => (b - s).abs(),
        BlendMode::Overlay if b <= 0.5 => 2.0 * b * s,
        BlendMode::Overlay => 1.0 - 2.0 * (1.0 - b) * (1.0 - s),
        BlendMode::SoftLight if s <= 0.5 => b - (1.0 - 2.0 * s) * b * (1.0 - b),
        BlendMode::SoftLight => {
            let d = if b <= 0.25 {
                ((16.0 * b - 12.0) * b + 4.0) * b
            } else {
                b.sqrt()
            };
            b + (2.0 * s - 1.0) * (d - b)
        }
    }
}

fn draw(out: &mut RgbaFrame, layer: &RenderLayer) {
    let u = &layer.uniforms;
    let [x, y, sx, sy] = u.transform_a;
    let [cos, sin, opacity, aspect] = u.transform_b;
    let [fit_x, fit_y, ax, ay] = u.fit_anchor;
    if sx == 0.0 || sy == 0.0 || opacity <= 0.0 {
        return;
    }
    // An adjustment layer reads the picture so far while replacing it.
    let source = if layer.adjustment {
        out.clone()
    } else {
        layer.frame.to_rgba()
    };
    let source = Picture(&source);
    let (width, height) = (out.width as usize, out.height as usize);
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get().min(8));
    let rows = height.div_ceil(threads).max(1);
    std::thread::scope(|scope| {
        for (part, lines) in out.data.chunks_mut(rows * width * 4).enumerate() {
            let source = &source;
            scope.spawn(move || {
                for (i, pixel) in lines.chunks_exact_mut(4).enumerate() {
                    let px = ((i % width) as f32 + 0.5) / width as f32;
                    let py = ((part * rows + i / width) as f32 + 0.5) / height as f32;
                    // Undo vs_main to find where this pixel falls on the layer.
                    let rx = (px * 2.0 - 1.0 - (x + ax) * 2.0) * aspect;
                    let ry = 1.0 - py * 2.0 + (y + ay) * 2.0;
                    let qx = (rx * cos + ry * sin) / aspect / sx;
                    let qy = (ry * cos - rx * sin) / sy;
                    let uv = [
                        ((qx + ax * 2.0) / fit_x + 1.0) * 0.5,
                        (1.0 - (qy - ay * 2.0) / fit_y) * 0.5,
                    ];
                    if !uv.iter().all(|v| (0.0..1.0).contains(v)) {
                        continue;
                    }
                    let (rgb, alpha) = shade(layer, source, uv, [px, py]);
                    for c in 0..3 {
                        let below = pixel[c] as f32 / 255.0;
                        let mixed = blend(layer.blend, below, rgb[c]);
                        let v = below + (mixed - below) * alpha;
                        pixel[c] = (v.clamp(0.0, 1.0) * 255.0).round() as u8;
                    }
                }
            });
        }
    });
}

pub fn render(layers: &[RenderLayer], width: u32, height: u32) -> RgbaFrame {
    let mut out = RgbaFrame::black(width, height);
    for layer in layers {
        draw(&mut out, layer);
    }
    out
}
