use crate::decoder::RgbaFrame;
use serde::{Deserialize, Serialize};

/// Compact video scope telemetry for the Premiere-style Lumetri Scopes panel.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoScopes {
    pub bins: usize,
    pub cols: usize,
    /// Normalized 0..255 density grids (flattened cols * rows, rows = 32)
    pub rows: usize,
    pub luma_wave: Vec<u8>,
    pub parade_r: Vec<u8>,
    pub parade_g: Vec<u8>,
    pub parade_b: Vec<u8>,
    /// 64-bin histograms (normalized 0..255)
    pub hist_r: Vec<u8>,
    pub hist_g: Vec<u8>,
    pub hist_b: Vec<u8>,
    pub hist_luma: Vec<u8>,
    /// 48x48 Cb/Cr vectorscope density grid (0..255)
    pub vec_size: usize,
    pub vectorscope: Vec<u8>,
}

/// Compute RGB Parade, Luma Waveform, Histogram, and Vectorscope in < 1 ms.
pub fn compute_scopes(frame: &RgbaFrame) -> VideoScopes {
    const COLS: usize = 96;
    const ROWS: usize = 32;
    const BINS: usize = 64;
    const VEC_SIZE: usize = 48;

    let mut luma_raw = vec![0u32; COLS * ROWS];
    let mut pr_raw = vec![0u32; COLS * ROWS];
    let mut pg_raw = vec![0u32; COLS * ROWS];
    let mut pb_raw = vec![0u32; COLS * ROWS];

    let mut hr = vec![0u32; BINS];
    let mut hg = vec![0u32; BINS];
    let mut hb = vec![0u32; BINS];
    let mut hl = vec![0u32; BINS];
    let mut vec_raw = vec![0u32; VEC_SIZE * VEC_SIZE];

    let w = frame.width as usize;
    let h = frame.height as usize;
    if w > 0 && h > 0 && frame.data.len() >= w * h * 4 {
        let step_x = (w / 192).max(1);
        let step_y = (h / 108).max(1);

        let mut py = 0;
        while py < h {
            let row_off = py * w * 4;
            let mut px = 0;
            while px < w {
                let idx = row_off + px * 4;
                let r = frame.data[idx] as f32 / 255.0;
                let g = frame.data[idx + 1] as f32 / 255.0;
                let b = frame.data[idx + 2] as f32 / 255.0;
                let luma = (0.2126 * r + 0.7152 * g + 0.0722 * b).clamp(0.0, 1.0);

                let col = (px * COLS / w).min(COLS - 1);
                let rl = ((luma * (ROWS - 1) as f32).round() as usize).min(ROWS - 1);
                let rr = ((r * (ROWS - 1) as f32).round() as usize).min(ROWS - 1);
                let rg = ((g * (ROWS - 1) as f32).round() as usize).min(ROWS - 1);
                let rb = ((b * (ROWS - 1) as f32).round() as usize).min(ROWS - 1);

                luma_raw[rl * COLS + col] += 1;
                pr_raw[rr * COLS + col] += 1;
                pg_raw[rg * COLS + col] += 1;
                pb_raw[rb * COLS + col] += 1;

                hr[((r * (BINS - 1) as f32) as usize).min(BINS - 1)] += 1;
                hg[((g * (BINS - 1) as f32) as usize).min(BINS - 1)] += 1;
                hb[((b * (BINS - 1) as f32) as usize).min(BINS - 1)] += 1;
                hl[((luma * (BINS - 1) as f32) as usize).min(BINS - 1)] += 1;

                // BT.709 Cb/Cr (-0.5..0.5)
                let cb = (-0.1146 * r - 0.3854 * g + 0.5 * b) + 0.5;
                let cr = (0.5 * r - 0.4542 * g - 0.0458 * b) + 0.5;
                let vx = ((cb.clamp(0.0, 1.0) * (VEC_SIZE - 1) as f32) as usize).min(VEC_SIZE - 1);
                let vy = (((1.0 - cr.clamp(0.0, 1.0)) * (VEC_SIZE - 1) as f32) as usize)
                    .min(VEC_SIZE - 1);
                vec_raw[vy * VEC_SIZE + vx] += 1;

                px += step_x;
            }
            py += step_y;
        }
    }

    let normalize = |src: &[u32], gamma: f32| -> Vec<u8> {
        let max_v = (*src.iter().max().unwrap_or(&1)).max(1) as f32;
        src.iter()
            .map(|&v| ((v as f32 / max_v).powf(gamma) * 255.0).clamp(0.0, 255.0) as u8)
            .collect()
    };

    VideoScopes {
        bins: BINS,
        cols: COLS,
        rows: ROWS,
        luma_wave: normalize(&luma_raw, 0.45),
        parade_r: normalize(&pr_raw, 0.45),
        parade_g: normalize(&pg_raw, 0.45),
        parade_b: normalize(&pb_raw, 0.45),
        hist_r: normalize(&hr, 0.7),
        hist_g: normalize(&hg, 0.7),
        hist_b: normalize(&hb, 0.7),
        hist_luma: normalize(&hl, 0.7),
        vec_size: VEC_SIZE,
        vectorscope: normalize(&vec_raw, 0.38),
    }
}
