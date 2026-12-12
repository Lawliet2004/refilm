use crate::decoder::RgbaFrame;
use ab_glyph::{Font, FontArc, PxScale, ScaleFont};
use refilm_core::TextStyle;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static SYSTEM_FONT: OnceLock<Option<FontArc>> = OnceLock::new();

fn load_font() -> Option<&'static FontArc> {
    SYSTEM_FONT
        .get_or_init(|| {
            let candidates: Vec<PathBuf> = vec![
                PathBuf::from("/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"),
                PathBuf::from("/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"),
                PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
                PathBuf::from("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
                PathBuf::from("/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf"),
                PathBuf::from("/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf"),
                PathBuf::from("/System/Library/Fonts/Helvetica.ttc"),
                PathBuf::from("C:\\Windows\\Fonts\\segoeui.ttf"),
            ];
            for path in candidates {
                if let Ok(bytes) = std::fs::read(&path) {
                    if let Ok(font) = FontArc::try_from_vec(bytes) {
                        tracing::info!("ReFilm text engine loaded font: {}", path.display());
                        return Some(font);
                    }
                }
            }
            None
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
        width: u32,
        height: u32,
    ) -> RgbaFrame {
        let key = format!(
            "{width}x{height}|{:.1}|{}|{}|{:.2}|{}|{:.2}|{text}",
            style.font_size,
            style.color,
            style.bg_color,
            style.bg_opacity,
            style.align,
            style.position_y
        );
        if let Ok(g) = self.cache.lock() {
            if let Some(hit) = g.get(&key) {
                return hit.clone();
            }
        }

        let frame = rasterize_text_frame(text, style, width, height);
        if let Ok(mut g) = self.cache.lock() {
            if g.len() > 128 {
                g.clear();
            }
            g.insert(key, frame.clone());
        }
        frame
    }
}

pub fn rasterize_text_frame(text: &str, style: &TextStyle, width: u32, height: u32) -> RgbaFrame {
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

    let Some(font) = load_font() else {
        return RgbaFrame {
            width,
            height,
            data,
        };
    };

    // Scale font proportionally relative to 1080p reference height
    let px_size = (style.font_size * (height as f32 / 1080.0)).clamp(12.0, 240.0);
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
    let block_top = (center_y - total_text_h * 0.5).clamp(12.0, (h as f32) - total_text_h - 12.0);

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

    let shadow_off = (px_size * 0.05).round().max(1.0) as i32;
    let ascent = scaled_font.ascent();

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
            let gid = font.glyph_id(ch);
            if let Some(prev) = prev_glyph {
                caret_x += scaled_font.kern(prev, gid);
            }
            let glyph = gid.with_scale_and_position(scale, ab_glyph::point(caret_x, baseline_y));
            if let Some(outlined) = font.outline_glyph(glyph) {
                let bounds = outlined.px_bounds();
                // Subtle drop shadow for legibility
                outlined.draw(|gx, gy, cov| {
                    let px = bounds.min.x as i32 + gx as i32 + shadow_off;
                    let py = bounds.min.y as i32 + gy as i32 + shadow_off;
                    blend_pixel(&mut data, w, h, px, py, [0, 0, 0], cov * 0.55);
                });
                outlined.draw(|gx, gy, cov| {
                    let px = bounds.min.x as i32 + gx as i32;
                    let py = bounds.min.y as i32 + gy as i32;
                    blend_pixel(&mut data, w, h, px, py, fg_rgb, cov);
                });
            }
            caret_x += scaled_font.h_advance(gid);
            prev_glyph = Some(gid);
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
