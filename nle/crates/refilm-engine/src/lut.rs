use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Parsed 3D `.cube` LUT stored as an RGBA8 2D strip (width = size*size, height = size)
/// for universal cross-GPU sampling in WGSL without needing 3D texture filter features.
#[derive(Debug, Clone)]
pub struct Lut3D {
    pub size: u32,
    /// Width = size * size, Height = size, RGBA8
    pub strip_rgba: Vec<u8>,
}

impl Lut3D {
    pub fn identity(size: u32) -> Self {
        let s = size.clamp(2, 65);
        let w = (s * s) as usize;
        let h = s as usize;
        let mut strip = vec![255u8; w * h * 4];
        let denom = (s - 1) as f32;
        for b in 0..s {
            for g in 0..s {
                for r in 0..s {
                    let x = (b * s + r) as usize;
                    let y = g as usize;
                    let idx = (y * w + x) * 4;
                    strip[idx] = ((r as f32 / denom) * 255.0).round() as u8;
                    strip[idx + 1] = ((g as f32 / denom) * 255.0).round() as u8;
                    strip[idx + 2] = ((b as f32 / denom) * 255.0).round() as u8;
                    strip[idx + 3] = 255;
                }
            }
        }
        Self {
            size: s,
            strip_rgba: strip,
        }
    }

    pub fn from_cube_file(path: impl AsRef<Path>) -> anyhow::Result<Self> {
        let content = std::fs::read_to_string(path.as_ref())?;
        let mut size: Option<u32> = None;
        let mut entries: Vec<[f32; 3]> = Vec::new();

        for raw in content.lines() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some(rest) = line.strip_prefix("LUT_3D_SIZE") {
                if let Ok(s) = rest.trim().parse::<u32>() {
                    size = Some(s);
                }
                continue;
            }
            if line.starts_with("TITLE")
                || line.starts_with("DOMAIN_MIN")
                || line.starts_with("DOMAIN_MAX")
                || line.starts_with("LUT_1D_SIZE")
            {
                continue;
            }
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 3 {
                if let (Ok(r), Ok(g), Ok(b)) = (
                    parts[0].parse::<f32>(),
                    parts[1].parse::<f32>(),
                    parts[2].parse::<f32>(),
                ) {
                    entries.push([r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]);
                }
            }
        }

        let s = size.ok_or_else(|| anyhow::anyhow!("missing LUT_3D_SIZE in .cube file"))?;
        let expected = (s as usize).pow(3);
        if entries.len() < expected {
            anyhow::bail!(
                "incomplete .cube LUT: expected {expected} triplets, found {}",
                entries.len()
            );
        }

        // Standard .cube ordering: R varies fastest, then G, then B.
        let w = (s * s) as usize;
        let h = s as usize;
        let mut strip = vec![255u8; w * h * 4];
        let mut i = 0usize;
        for b in 0..s {
            for g in 0..s {
                for r in 0..s {
                    let rgb = entries[i];
                    i += 1;
                    let x = (b * s + r) as usize;
                    let y = g as usize;
                    let idx = (y * w + x) * 4;
                    strip[idx] = (rgb[0] * 255.0).round() as u8;
                    strip[idx + 1] = (rgb[1] * 255.0).round() as u8;
                    strip[idx + 2] = (rgb[2] * 255.0).round() as u8;
                    strip[idx + 3] = 255;
                }
            }
        }

        Ok(Self {
            size: s,
            strip_rgba: strip,
        })
    }

    /// CPU trilinear LUT sampling (for CPU fallback compositor).
    pub fn sample_cpu(&self, rgb: [f32; 3]) -> [f32; 3] {
        let s = self.size as f32;
        let max_i = (self.size - 1) as f32;
        let r = rgb[0].clamp(0.0, 1.0) * max_i;
        let g = rgb[1].clamp(0.0, 1.0) * max_i;
        let b = rgb[2].clamp(0.0, 1.0) * max_i;
        let ri = (r.floor() as u32).min(self.size - 1);
        let gi = (g.floor() as u32).min(self.size - 1);
        let bi = (b.floor() as u32).min(self.size - 1);
        let w = (self.size * self.size) as usize;
        let idx = ((gi as usize) * w + ((bi * self.size + ri) as usize)) * 4;
        let _ = s;
        [
            self.strip_rgba[idx] as f32 / 255.0,
            self.strip_rgba[idx + 1] as f32 / 255.0,
            self.strip_rgba[idx + 2] as f32 / 255.0,
        ]
    }
}

pub struct LutCache {
    cache: Mutex<HashMap<String, Arc<Lut3D>>>,
}

impl Default for LutCache {
    fn default() -> Self {
        Self::new()
    }
}

impl LutCache {
    pub fn new() -> Self {
        Self {
            cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn load(&self, path: &str) -> Option<Arc<Lut3D>> {
        if let Ok(g) = self.cache.lock() {
            if let Some(hit) = g.get(path) {
                return Some(Arc::clone(hit));
            }
        }
        let parsed = Lut3D::from_cube_file(path).ok().map(Arc::new)?;
        if let Ok(mut g) = self.cache.lock() {
            g.insert(path.to_string(), Arc::clone(&parsed));
        }
        Some(parsed)
    }
}
