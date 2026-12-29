use crate::decoder::RgbaFrame;
use ab_glyph::{Font, FontArc, PxScale, ScaleFont};
use refilm_core::{TextFont, TextStyle};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const SANS: &[&str] = &[
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf",
    "/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "C:\\Windows\\Fonts\\segoeui.ttf",
];
const SERIF: &[&str] = &[
    "/usr/share/fonts/truetype/noto/NotoSerif-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
    "C:\\Windows\\Fonts\\georgiab.ttf",
];
const MONO: &[&str] = &[
    "/usr/share/fonts/truetype/noto/NotoSansMono-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
    "/System/Library/Fonts/Menlo.ttc",
    "C:\\Windows\\Fonts\\consolab.ttf",
];

fn load_font(family: TextFont) -> Option<&'static FontArc> {
    static LOADED: [OnceLock<Option<FontArc>>; 3] = [const { OnceLock::new() }; 3];
    let (slot, files) = match family {
        TextFont::Sans => (0, SANS),
        TextFont::Serif => (1, SERIF),
        TextFont::Mono => (2, MONO),
    };
    LOADED[slot]
        .get_or_init(|| {
            // A missing family falls back to plain text rather than to nothing.
            files
                .iter()
                .chain(SANS)
                .map(PathBuf::from)
                .find_map(|path| FontArc::try_from_vec(std::fs::read(path).ok()?).ok())
        })
        .as_ref()
}

fn parse_hex_color(hex: &str, fallback: [u8; 3]) -> [u8; 3] {
    let s = hex.trim().trim_start_matches('#');
    if s.len() == 6 {
        if let (Ok(r), Ok(g), Ok(b)) = (
            u8::from_str_radix(&s[0..2], 16),
            u8::from_str_radix(&s[2..4], 16),
            u8::from_str_radix(&s[4..6], 16),
        ) {
            return [r, g, b];
        }
    }
    fallback
}

fn blend_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, rgb: [u8; 3], alpha: f32) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 || alpha <= 0.001 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    let a = alpha.clamp(0.0, 1.0);
    let dst_a = buf[idx + 3] as f32 / 255.0;
    let out_a = a + dst_a * (1.0 - a);
    if out_a <= 1e-5 {
        return;
    }
    let mix_c = |src: u8, dst: u8| -> u8 {
        (((src as f32) * a + (dst as f32) * dst_a * (1.0 - a)) / out_a).clamp(0.0, 255.0) as u8
    };
    buf[idx] = mix_c(rgb[0], buf[idx]);
    buf[idx + 1] = mix_c(rgb[1], buf[idx + 1]);
    buf[idx + 2] = mix_c(rgb[2], buf[idx + 2]);
    buf[idx + 3] = (out_a * 255.0).clamp(0.0, 255.0) as u8;
}

fn draw_rounded_rect(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rx: i32,
    ry: i32,
    rw: i32,
    rh: i32,
    radius: f32,
    rgb: [u8; 3],
    opacity: f32,
) {
    if opacity <= 0.01 || rw <= 0 || rh <= 0 {
        return;
    }
    let r = radius.min((rw as f32) * 0.5).min((rh as f32) * 0.5);
    let x0 = rx.max(0);
    let y0 = ry.max(0);
    let x1 = (rx + rw).min(w as i32);
    let y1 = (ry + rh).min(h as i32);

    for py in y0..y1 {
        for px in x0..x1 {
            let lx = (px - rx) as f32 + 0.5;
            let ly = (py - ry) as f32 + 0.5;
            let dx = if lx < r {
                r - lx
            } else if lx > rw as f32 - r {
                lx - (rw as f32 - r)
            } else {
                0.0
            };
            let dy = if ly < r {
                r - ly
            } else if ly > rh as f32 - r {
                ly - (rh as f32 - r)
            } else {
                0.0
            };
            let dist = (dx * dx + dy * dy).sqrt();
            let cov = if dist <= r - 0.5 {
                1.0
            } else if dist >= r + 0.5 {
                0.0
            } else {
                (r + 0.5 - dist).clamp(0.0, 1.0)
            };
            if cov > 0.0 {
                blend_pixel(buf, w, h, px, py, rgb, opacity * cov);
            }
        }
    }
}

pub struct TextRasterCache {
    cache: Mutex<HashMap<String, RgbaFrame>>,
}

impl Default for TextRasterCache {
    fn default() -> Self {
        Self::new()
    }
}

impl TextRasterCache {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn render_text_overlay(
        &self,
        text: &str,
        style: &TextStyle,
        reveal: f32,
        width: u32,
        height: u32,
    ) -> RgbaFrame {
        // Every field of the style changes the picture, so all of it is the key.
        let total = text.chars().count();
        let shown = (total as f32 * reveal.clamp(0.0, 1.0)).round() as usize;
        let key = format!("{width}x{height}|{shown}|{style:?}|{text}");
        if let Ok(g) = self.cache.lock() {
            if let Some(hit) = g.get(&key) {
                return hit.clone();
            }
        }

        let frame = rasterize_text_frame(text, style, shown, width, height);
        if let Ok(mut g) = self.cache.lock() {
            // Full-size frames: at 4K, 24 of them already take 800 MB.
            let limit = (256 * 1024 * 1024 / frame.data.len().max(1)).clamp(2, 128);
            if g.len() >= limit {
                g.clear();
            }
            g.insert(key, frame.clone());
        }
        frame
    }
}

/// `shown` characters are drawn, laid out as if all of them were.
pub fn rasterize_text_frame(
    text: &str,
    style: &TextStyle,
    shown: usize,
    width: u32,
    height: u32,
) -> RgbaFrame {
    let w = width.max(16) as usize;
    let h = height.max(16) as usize;
    let mut data = vec![0u8; w * h * 4];
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return RgbaFrame {
            width,
            height,
            data,
        };
    }

    let Some(font) = load_font(style.font) else {
        return RgbaFrame {
            width,
            height,
            data,
        };
    };

    // Scale font proportionally relative to 1080p reference height
    let px_size = (style.font_size * (height as f32 / 1080.0)).clamp(4.0, 1200.0);
    let scale = PxScale::from(px_size);
    let scaled_font = font.as_scaled(scale);
    let max_line_w = (w as f32) * 0.84;

    // Word-wrap lines
    let mut lines: Vec<String> = Vec::new();
    for raw_line in trimmed.lines() {
        let mut cur = String::new();
        for word in raw_line.split_whitespace() {
            let candidate = if cur.is_empty() {
                word.to_string()
            } else {
                format!("{cur} {word}")
            };
            let cand_w = measure_line_width(&scaled_font, &candidate);
            if cand_w > max_line_w && !cur.is_empty() {
                lines.push(cur);
                cur = word.to_string();
            } else {
                cur = candidate;
            }
        }
        if !cur.is_empty() {
            lines.push(cur);
        }
    }
    if lines.is_empty() {
        return RgbaFrame {
            width,
            height,
            data,
        };
    }

    let line_height = (scaled_font.height() * 1.24).max(px_size);
    let total_text_h = line_height * lines.len() as f32;
    let max_actual_w = lines
        .iter()
        .map(|l| measure_line_width(&scaled_font, l))
        .fold(0.0f32, f32::max);

    let center_y = (style.position_y.clamp(0.1, 0.94)) * (h as f32);
    // Text taller than the frame starts at the top.
    let block_top = (center_y - total_text_h * 0.5)
        .min(h as f32 - total_text_h - 12.0)
        .max(12.0);

    let pad_x = (px_size * 0.45).round();
    let pad_y = (px_size * 0.24).round();
    let box_w = (max_actual_w + pad_x * 2.0).round() as i32;
    let box_h = (total_text_h + pad_y * 2.0).round() as i32;
    let box_x = match style.align.as_str() {
        "left" => ((w as f32) * 0.08).round() as i32,
        "right" => ((w as f32) * 0.92).round() as i32 - box_w,
        _ => ((w as i32) - box_w) / 2,
    };
    let box_y = (block_top - pad_y).round() as i32;

    let bg_rgb = parse_hex_color(&style.bg_color, [14, 15, 17]);
    let fg_rgb = parse_hex_color(&style.color, [242, 244, 248]);

    draw_rounded_rect(
        &mut data,
        w,
        h,
        box_x,
        box_y,
        box_w,
        box_h,
        (px_size * 0.22).clamp(4.0, 18.0),
        bg_rgb,
        style.bg_opacity,
    );

    let ascent = scaled_font.ascent();
    // Collect the letters first, so an outline or shadow never covers a neighbour.
    let mut mask = vec![0f32; w * h];
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0usize, 0usize);
    let mut left = shown;

    for (li, line) in lines.iter().enumerate() {
        let lw = measure_line_width(&scaled_font, line);
        let start_x = match style.align.as_str() {
            "left" => box_x as f32 + pad_x,
            "right" => (box_x + box_w) as f32 - pad_x - lw,
            _ => (w as f32 - lw) * 0.5,
        };
        let baseline_y = block_top + (li as f32) * line_height + ascent;

        let mut caret_x = start_x;
        let mut prev_glyph = None;
        for ch in line.chars() {
            if left == 0 {
                break;
            }
            left -= 1;
            let gid = font.glyph_id(ch);
            if let Some(prev) = prev_glyph {
                caret_x += scaled_font.kern(prev, gid);
            }
            let glyph = gid.with_scale_and_position(scale, ab_glyph::point(caret_x, baseline_y));
            if let Some(outlined) = font.outline_glyph(glyph) {
                let bounds = outlined.px_bounds();
                outlined.draw(|gx, gy, cov| {
                    let px = bounds.min.x as i32 + gx as i32;
                    let py = bounds.min.y as i32 + gy as i32;
                    if px < 0 || py < 0 || px >= w as i32 || py >= h as i32 {
                        return;
                    }
                    let (px, py) = (px as usize, py as usize);
                    mask[py * w + px] = mask[py * w + px].max(cov);
                    (x0, y0) = (x0.min(px), y0.min(py));
                    (x1, y1) = (x1.max(px + 1), y1.max(py + 1));
                });
            }
            caret_x += scaled_font.h_advance(gid);
            prev_glyph = Some(gid);
        }
        // The space where a line wrapped was typed too.
        left = left.saturating_sub(1);
    }

    let shadow_off = (px_size * 0.05).round().max(1.0) as i32;
    let stroke = (style.stroke_width * height as f32 / 1080.0).clamp(0.0, 40.0);
    let stroke_rgb = parse_hex_color(&style.stroke_color, [20, 20, 28]);
    let pad = shadow_off + stroke.ceil() as i32 + 1;
    let at = |x: i32, y: i32| {
        if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
            0.0
        } else {
            mask[y as usize * w + x as usize]
        }
    };
    let ring: Vec<(i32, i32)> = (0..24)
        .flat_map(|i| {
            let (sin, cos) = (i as f32 * std::f32::consts::TAU / 24.0).sin_cos();
            [stroke, stroke * 0.5].map(|r| ((cos * r).round() as i32, (sin * r).round() as i32))
        })
        .collect();
    if x1 > x0 {
        let xs = (x0 as i32 - pad).max(0)..(x1 as i32 + pad).min(w as i32);
        for y in (y0 as i32 - pad).max(0)..(y1 as i32 + pad).min(h as i32) {
            for x in xs.clone() {
                let shade = at(x - shadow_off, y - shadow_off) * style.shadow.clamp(0.0, 1.0);
                blend_pixel(&mut data, w, h, x, y, [0, 0, 0], shade);
                let fill = at(x, y);
                if stroke > 0.05 {
                    // Outlines under a pixel wide fade instead of vanishing.
                    let edge = ring
                        .iter()
                        .fold(fill, |m, (dx, dy)| m.max(at(x + dx, y + dy)));
                    blend_pixel(&mut data, w, h, x, y, stroke_rgb, edge * stroke.min(1.0));
                }
                blend_pixel(&mut data, w, h, x, y, fg_rgb, fill);
            }
        }
    }

    RgbaFrame {
        width,
        height,
        data,
    }
}

fn measure_line_width<F: Font>(scaled: &ab_glyph::PxScaleFont<&F>, line: &str) -> f32 {
    let mut w = 0.0f32;
    let mut prev = None;
    for ch in line.chars() {
        let gid = scaled.font().glyph_id(ch);
        if let Some(p) = prev {
            w += scaled.kern(p, gid);
        }
        w += scaled.h_advance(gid);
        prev = Some(gid);
    }
    w
}
