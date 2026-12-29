use crate::toolchain::toolchain;
use lru::LruCache;
use refilm_core::{us_to_secs, TimeUs};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{BufReader, Read};
use std::num::NonZeroUsize;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Instant;

#[derive(Debug, Clone)]
pub struct RgbaFrame {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbaFrame {
    pub fn black(width: u32, height: u32) -> Self {
        let mut data = vec![0u8; (width * height * 4) as usize];
        for chunk in data.chunks_exact_mut(4) {
            chunk[3] = 255;
        }
        Self {
            width,
            height,
            data,
        }
    }
}

/// Native GPU-ready decoded frame.
/// Video frames stay in NV12 (1.5 B/px) all the way to wgpu textures;
/// images with alpha stay RGBA8.
#[derive(Debug, Clone)]
pub enum DecodedFrame {
    Nv12 {
        width: u32,
        height: u32,
        y_plane: Vec<u8>,
        uv_plane: Vec<u8>,
    },
    Rgba(RgbaFrame),
}

impl DecodedFrame {
    pub fn width(&self) -> u32 {
        match self {
            DecodedFrame::Nv12 { width, .. } => *width,
            DecodedFrame::Rgba(f) => f.width,
        }
    }

    pub fn height(&self) -> u32 {
        match self {
            DecodedFrame::Nv12 { height, .. } => *height,
            DecodedFrame::Rgba(f) => f.height,
        }
    }

    pub fn byte_len(&self) -> usize {
        match self {
            DecodedFrame::Nv12 {
                y_plane, uv_plane, ..
            } => y_plane.len() + uv_plane.len(),
            DecodedFrame::Rgba(f) => f.data.len(),
        }
    }

    /// CPU BT.709 NV12 -> RGBA conversion (used only for CPU compositor fallback / legacy callers).
    pub fn to_rgba(&self) -> RgbaFrame {
        match self {
            DecodedFrame::Rgba(f) => f.clone(),
            DecodedFrame::Nv12 {
                width,
                height,
                y_plane,
                uv_plane,
            } => {
                let w = *width as usize;
                let h = *height as usize;
                let mut out = vec![255u8; w * h * 4];
                for py in 0..h {
                    let y_row = py * w;
                    let uv_row = (py / 2) * w;
                    let dst_row = py * w * 4;
                    for px in 0..w {
                        let y_val = (y_plane[y_row + px] as f32 - 16.0).max(0.0) * 1.164383;
                        let uv_idx = uv_row + (px & !1);
                        let u_val = uv_plane[uv_idx] as f32 - 128.0;
                        let v_val = uv_plane[uv_idx + 1] as f32 - 128.0;
                        let r = (y_val + 1.792741 * v_val).clamp(0.0, 255.0) as u8;
                        let g =
                            (y_val - 0.213249 * u_val - 0.532909 * v_val).clamp(0.0, 255.0) as u8;
                        let b = (y_val + 2.112402 * u_val).clamp(0.0, 255.0) as u8;
                        let d = dst_row + px * 4;
                        out[d] = r;
                        out[d + 1] = g;
                        out[d + 2] = b;
                    }
                }
                RgbaFrame {
                    width: *width,
                    height: *height,
                    data: out,
                }
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HwAccelMode {
    /// Fast multi-threaded CPU decode for NV12 pipe output with automatic HW selection option.
    #[default]
    Auto,
    Software,
    Cuda,
    Vaapi,
    Vulkan,
    VideoToolbox,
    D3d11va,
}

impl HwAccelMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            HwAccelMode::Auto => "auto",
            HwAccelMode::Software => "software",
            HwAccelMode::Cuda => "cuda",
            HwAccelMode::Vaapi => "vaapi",
            HwAccelMode::Vulkan => "vulkan",
            HwAccelMode::VideoToolbox => "videotoolbox",
            HwAccelMode::D3d11va => "d3d11va",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "software" | "cpu" => HwAccelMode::Software,
            "cuda" | "nvdec" => HwAccelMode::Cuda,
            "vaapi" => HwAccelMode::Vaapi,
            "vulkan" => HwAccelMode::Vulkan,
            "videotoolbox" => HwAccelMode::VideoToolbox,
            "d3d11va" => HwAccelMode::D3d11va,
            _ => HwAccelMode::Auto,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecoderMetricsSnapshot {
    pub cache_hits: u64,
    pub sequential_hits: u64,
    pub seeks: u64,
    pub cache_bytes: usize,
    pub cache_budget_bytes: usize,
    pub cache_entries: usize,
    pub active_workers: usize,
    pub avg_decode_us: u64,
}

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
struct FrameKey {
    path: String,
    frame_idx: i64,
    width: u32,
    height: u32,
}

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
struct WorkerKey {
    path: String,
    width: u32,
    height: u32,
    fps_milli: u32,
}

struct ReadAheadQueue {
    frames: VecDeque<(i64, Arc<DecodedFrame>)>,
    eof: bool,
    closed: bool,
}

struct StreamWorker {
    next_expected_idx: i64,
    queue: Arc<(Mutex<ReadAheadQueue>, Condvar)>,
    stop: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    handle: Option<JoinHandle<()>>,
}

const READ_AHEAD_CAPACITY: usize = 18;
const MAX_SEQUENTIAL_SKIP: i64 = 30;
const MAX_ACTIVE_WORKERS: usize = 8;
/// Playing backwards decodes a short run ahead of the playhead at once, since
/// video can only be decoded forwards.
const BACKWARD_RUN: i64 = 16;

impl StreamWorker {
    fn spawn(
        path: &str,
        start_frame_idx: i64,
        fps: f64,
        dec_w: u32,
        dec_h: u32,
        needs_scale: bool,
        hwaccel: HwAccelMode,
    ) -> anyhow::Result<Self> {
        let start_secs = (start_frame_idx.max(0) as f64) / fps.max(1.0);
        let tc = toolchain();
        let mut cmd = tc.ffmpeg_command();
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-analyzeduration",
            "100000",
            "-probesize",
            "262144",
        ]);

        match hwaccel {
            HwAccelMode::Cuda => {
                cmd.args(["-hwaccel", "cuda"]);
            }
            HwAccelMode::Vaapi => {
                cmd.args(["-hwaccel", "vaapi", "-vaapi_device", "/dev/dri/renderD128"]);
            }
            HwAccelMode::Vulkan => {
                cmd.args(["-hwaccel", "vulkan"]);
            }
            HwAccelMode::VideoToolbox => {
                cmd.args(["-hwaccel", "videotoolbox"]);
            }
            HwAccelMode::D3d11va => {
                cmd.args(["-hwaccel", "d3d11va"]);
            }
            HwAccelMode::Auto | HwAccelMode::Software => {}
        }

        if start_secs > 0.001 {
            cmd.args(["-ss", &format!("{start_secs:.6}")]);
        }

        cmd.args(["-i", path]);

        if needs_scale {
            cmd.args(["-vf", &format!("scale={dec_w}:{dec_h}:flags=fast_bilinear")]);
        }

        cmd.args(tc.passthrough_fps_args());
        cmd.args(["-f", "rawvideo", "-pix_fmt", "nv12", "pipe:1"]);

        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let mut child = cmd.spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow::anyhow!("failed to capture ffmpeg stdout"))?;

        let queue = Arc::new((
            Mutex::new(ReadAheadQueue {
                frames: VecDeque::with_capacity(READ_AHEAD_CAPACITY),
                eof: false,
                closed: false,
            }),
            Condvar::new(),
        ));
        let stop = Arc::new(AtomicBool::new(false));
        let child_arc = Arc::new(Mutex::new(Some(child)));

        let q_clone = Arc::clone(&queue);
        let stop_clone = Arc::clone(&stop);
        let y_len = (dec_w * dec_h) as usize;
        let uv_len = y_len / 2;

        let handle = thread::Builder::new()
            .name("refilm-decode-ra".into())
            .spawn(move || {
                let mut reader = BufReader::with_capacity(512 * 1024, stdout);
                let mut cur_idx = start_frame_idx.max(0);

                loop {
                    if stop_clone.load(Ordering::Relaxed) {
                        break;
                    }

                    // Backpressure: wait if read-ahead buffer is full.
                    {
                        let (lock, cvar) = &*q_clone;
                        let mut guard = lock.lock().unwrap();
                        while guard.frames.len() >= READ_AHEAD_CAPACITY && !guard.closed {
                            guard = cvar.wait(guard).unwrap();
                        }
                        if guard.closed {
                            break;
                        }
                    }

                    let mut y_plane = vec![0u8; y_len];
                    let mut uv_plane = vec![0u8; uv_len];

                    if reader.read_exact(&mut y_plane).is_err()
                        || reader.read_exact(&mut uv_plane).is_err()
                    {
                        let (lock, cvar) = &*q_clone;
                        let mut guard = lock.lock().unwrap();
                        guard.eof = true;
                        cvar.notify_all();
                        break;
                    }

                    let frame = Arc::new(DecodedFrame::Nv12 {
                        width: dec_w,
                        height: dec_h,
                        y_plane,
                        uv_plane,
                    });

                    let (lock, cvar) = &*q_clone;
                    let mut guard = lock.lock().unwrap();
                    if guard.closed {
                        break;
                    }
                    guard.frames.push_back((cur_idx, frame));
                    cur_idx += 1;
                    cvar.notify_all();
                }
            })?;

        Ok(Self {
            next_expected_idx: start_frame_idx.max(0),
            queue,
            stop,
            child: child_arc,
            handle: Some(handle),
        })
    }

    fn pop_next(&mut self) -> Option<(i64, Arc<DecodedFrame>)> {
        let (lock, cvar) = &*self.queue;
        let mut guard = lock.lock().unwrap();
        loop {
            if let Some(item) = guard.frames.pop_front() {
                self.next_expected_idx = item.0 + 1;
                cvar.notify_all();
                return Some(item);
            }
            if guard.eof || guard.closed {
                return None;
            }
            guard = cvar.wait(guard).unwrap();
        }
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        {
            let (lock, cvar) = &*self.queue;
            let mut guard = lock.lock().unwrap();
            guard.closed = true;
            guard.frames.clear();
            cvar.notify_all();
        }
        if let Ok(mut c) = self.child.lock() {
            if let Some(mut child) = c.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for StreamWorker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

struct ByteBudgetCache {
    lru: LruCache<FrameKey, Arc<DecodedFrame>>,
    current_bytes: usize,
    budget_bytes: usize,
}

impl ByteBudgetCache {
    fn new(max_entries: usize, budget_bytes: usize) -> Self {
        let cap = NonZeroUsize::new(max_entries.max(32)).unwrap();
        Self {
            lru: LruCache::new(cap),
            current_bytes: 0,
            budget_bytes: budget_bytes.max(32 * 1024 * 1024),
        }
    }

    fn get(&mut self, key: &FrameKey) -> Option<Arc<DecodedFrame>> {
        self.lru.get(key).cloned()
    }

    fn put(&mut self, key: FrameKey, frame: Arc<DecodedFrame>) {
        let sz = frame.byte_len();
        if let Some(prev) = self.lru.pop(&key) {
            self.current_bytes = self.current_bytes.saturating_sub(prev.byte_len());
        }
        while self.current_bytes + sz > self.budget_bytes {
            if let Some((_, evicted)) = self.lru.pop_lru() {
                self.current_bytes = self.current_bytes.saturating_sub(evicted.byte_len());
            } else {
                break;
            }
        }
        self.current_bytes += sz;
        self.lru.put(key, frame);
    }

    fn clear(&mut self) {
        self.lru.clear();
        self.current_bytes = 0;
    }

    fn cached_frame_indices(&self, path: &str) -> Vec<i64> {
        let mut out = Vec::new();
        for (k, _) in self.lru.iter() {
            if k.path == path {
                out.push(k.frame_idx);
            }
        }
        out.sort_unstable();
        out.dedup();
        out
    }
}

/// High-performance persistent NV12 streaming decoder with background read-ahead,
/// per-clip worker pooling, in-process image loading, and byte-budgeted LRU cache.
pub struct FrameDecoder {
    cache: Mutex<ByteBudgetCache>,
    workers: Mutex<LruCache<WorkerKey, Arc<Mutex<StreamWorker>>>>,
    image_cache: Mutex<HashMap<String, Arc<DecodedFrame>>>,
    hwaccel: Mutex<HwAccelMode>,
    cache_hits: AtomicU64,
    sequential_hits: AtomicU64,
    seeks: AtomicU64,
    total_decode_us: AtomicU64,
    decode_calls: AtomicU64,
}

fn align_even(v: u32) -> u32 {
    (v & !1).max(2)
}

/// Compute decode dimensions that fit inside (max_w, max_h) while keeping aspect ratio and even parity.
pub fn compute_decode_dims(src_w: u32, src_h: u32, max_w: u32, max_h: u32) -> (u32, u32, bool) {
    if src_w == 0 || src_h == 0 {
        return (align_even(max_w), align_even(max_h), true);
    }
    if src_w <= max_w && src_h <= max_h && (src_w % 2 == 0) && (src_h % 2 == 0) {
        return (src_w, src_h, false);
    }
    let scale_x = max_w as f64 / src_w as f64;
    let scale_y = max_h as f64 / src_h as f64;
    let s = scale_x.min(scale_y).min(1.0);
    let w = align_even((src_w as f64 * s).round() as u32);
    let h = align_even((src_h as f64 * s).round() as u32);
    let needs_scale = w != src_w || h != src_h;
    (w, h, needs_scale)
}

impl FrameDecoder {
    /// Create a decoder with an entry limit and a default 512 MB RAM frame cache budget.
    pub fn new(capacity: usize) -> Self {
        Self::with_budget_mb(capacity, 512)
    }

    pub fn with_budget_mb(capacity: usize, budget_mb: usize) -> Self {
        Self {
            cache: Mutex::new(ByteBudgetCache::new(
                capacity.max(64),
                budget_mb.max(32) * 1024 * 1024,
            )),
            workers: Mutex::new(LruCache::new(
                NonZeroUsize::new(MAX_ACTIVE_WORKERS).unwrap(),
            )),
            image_cache: Mutex::new(HashMap::new()),
            hwaccel: Mutex::new(HwAccelMode::Auto),
            cache_hits: AtomicU64::new(0),
            sequential_hits: AtomicU64::new(0),
            seeks: AtomicU64::new(0),
            total_decode_us: AtomicU64::new(0),
            decode_calls: AtomicU64::new(0),
        }
    }

    pub fn set_hwaccel(&self, mode: HwAccelMode) {
        if let Ok(mut g) = self.hwaccel.lock() {
            *g = mode;
        }
        // Reset workers so the new hardware decode mode takes effect immediately.
        if let Ok(mut w) = self.workers.lock() {
            w.clear();
        }
    }

    pub fn hwaccel_mode(&self) -> HwAccelMode {
        self.hwaccel.lock().map(|g| *g).unwrap_or(HwAccelMode::Auto)
    }

    pub fn metrics(&self) -> DecoderMetricsSnapshot {
        let (cache_bytes, cache_budget_bytes, cache_entries) = self
            .cache
            .lock()
            .map(|c| (c.current_bytes, c.budget_bytes, c.lru.len()))
            .unwrap_or((0, 0, 0));
        let active_workers = self.workers.lock().map(|w| w.len()).unwrap_or(0);
        let calls = self.decode_calls.load(Ordering::Relaxed);
        let total = self.total_decode_us.load(Ordering::Relaxed);
        DecoderMetricsSnapshot {
            cache_hits: self.cache_hits.load(Ordering::Relaxed),
            sequential_hits: self.sequential_hits.load(Ordering::Relaxed),
            seeks: self.seeks.load(Ordering::Relaxed),
            cache_bytes,
            cache_budget_bytes,
            cache_entries,
            active_workers,
            avg_decode_us: if calls > 0 { total / calls } else { 0 },
        }
    }

    pub fn cached_frame_indices(&self, path: &str) -> Vec<i64> {
        self.cache
            .lock()
            .map(|c| c.cached_frame_indices(path))
            .unwrap_or_default()
    }

    /// Decode a native NV12 (video) or RGBA (image) frame using persistent streaming workers
    /// with background read-ahead and byte-budgeted LRU caching.
    pub fn decode_native_frame(
        &self,
        path: &str,
        source_us: TimeUs,
        src_w: u32,
        src_h: u32,
        fps: f64,
        max_w: u32,
        max_h: u32,
        is_image: bool,
    ) -> anyhow::Result<Arc<DecodedFrame>> {
        let t0 = Instant::now();

        if is_image {
            if let Ok(g) = self.image_cache.lock() {
                if let Some(hit) = g.get(path) {
                    self.cache_hits.fetch_add(1, Ordering::Relaxed);
                    return Ok(Arc::clone(hit));
                }
            }
            let img = image::open(path)?.to_rgba8();
            let (w, h) = img.dimensions();
            let frame = Arc::new(DecodedFrame::Rgba(RgbaFrame {
                width: w,
                height: h,
                data: img.into_raw(),
            }));
            if let Ok(mut g) = self.image_cache.lock() {
                g.insert(path.to_string(), Arc::clone(&frame));
            }
            return Ok(frame);
        }

        let safe_fps = if fps.is_finite() && fps > 0.5 && fps <= 240.0 {
            fps
        } else {
            30.0
        };
        let (dec_w, dec_h, needs_scale) = compute_decode_dims(src_w, src_h, max_w, max_h);
        let frame_idx = ((source_us.max(0) as f64 / 1_000_000.0) * safe_fps + 0.01).floor() as i64;

        let key = FrameKey {
            path: path.to_string(),
            frame_idx,
            width: dec_w,
            height: dec_h,
        };

        if let Ok(mut cache) = self.cache.lock() {
            if let Some(hit) = cache.get(&key) {
                self.cache_hits.fetch_add(1, Ordering::Relaxed);
                return Ok(hit);
            }
        }

        let worker_key = WorkerKey {
            path: path.to_string(),
            width: dec_w,
            height: dec_h,
            fps_milli: (safe_fps * 1000.0).round() as u32,
        };

        let hwaccel = self.hwaccel.lock().map(|g| *g).unwrap_or(HwAccelMode::Auto);

        // Grab or create the persistent worker for this clip stream.
        let worker_arc = {
            let mut pool = self.workers.lock().unwrap();
            if let Some(existing) = pool.get(&worker_key) {
                Arc::clone(existing)
            } else {
                let w = StreamWorker::spawn(
                    path,
                    frame_idx,
                    safe_fps,
                    dec_w,
                    dec_h,
                    needs_scale,
                    hwaccel,
                )?;
                self.seeks.fetch_add(1, Ordering::Relaxed);
                let arc = Arc::new(Mutex::new(w));
                pool.put(worker_key.clone(), Arc::clone(&arc));
                arc
            }
        };

        let mut worker = worker_arc.lock().unwrap();

        // Check whether the worker can serve `frame_idx` sequentially or needs to seek.
        let can_stream = frame_idx >= worker.next_expected_idx
            && frame_idx <= worker.next_expected_idx + MAX_SEQUENTIAL_SKIP;

        if !can_stream {
            let back = worker.next_expected_idx - frame_idx;
            let first = if (1..=BACKWARD_RUN * 2).contains(&back) {
                (frame_idx + 1 - BACKWARD_RUN).max(0)
            } else {
                frame_idx
            };
            worker.shutdown();
            *worker =
                StreamWorker::spawn(path, first, safe_fps, dec_w, dec_h, needs_scale, hwaccel)?;
            self.seeks.fetch_add(1, Ordering::Relaxed);
        } else {
            self.sequential_hits.fetch_add(1, Ordering::Relaxed);
        }

        let mut result_frame: Option<Arc<DecodedFrame>> = None;
        while let Some((idx, frame)) = worker.pop_next() {
            if let Ok(mut cache) = self.cache.lock() {
                cache.put(
                    FrameKey {
                        path: path.to_string(),
                        frame_idx: idx,
                        width: dec_w,
                        height: dec_h,
                    },
                    Arc::clone(&frame),
                );
            }
            if idx >= frame_idx {
                result_frame = Some(frame);
                break;
            }
            // Keep last decoded frame in case the clip reaches EOF just before `frame_idx`.
            result_frame = Some(frame);
        }

        // If hardware decode immediately hit EOF on an unsupported codec/pixel format,
        // transparently retry with software decode so we never display a black frame.
        if result_frame.is_none() && !matches!(hwaccel, HwAccelMode::Auto | HwAccelMode::Software) {
            worker.shutdown();
            if let Ok(sw) = StreamWorker::spawn(
                path,
                frame_idx,
                safe_fps,
                dec_w,
                dec_h,
                needs_scale,
                HwAccelMode::Software,
            ) {
                *worker = sw;
                while let Some((idx, frame)) = worker.pop_next() {
                    if let Ok(mut cache) = self.cache.lock() {
                        cache.put(
                            FrameKey {
                                path: path.to_string(),
                                frame_idx: idx,
                                width: dec_w,
                                height: dec_h,
                            },
                            Arc::clone(&frame),
                        );
                    }
                    if idx >= frame_idx {
                        result_frame = Some(frame);
                        break;
                    }
                    result_frame = Some(frame);
                }
            }
        }

        let elapsed = t0.elapsed().as_micros() as u64;
        self.total_decode_us.fetch_add(elapsed, Ordering::Relaxed);
        self.decode_calls.fetch_add(1, Ordering::Relaxed);

        Ok(result_frame
            .unwrap_or_else(|| Arc::new(DecodedFrame::Rgba(RgbaFrame::black(dec_w, dec_h)))))
    }

    /// Legacy RGBA decode API preserved for backward compatibility with CLI / tests.
    pub fn decode_frame(
        &self,
        path: &str,
        source_us: TimeUs,
        width: u32,
        height: u32,
    ) -> anyhow::Result<Arc<RgbaFrame>> {
        let ext = std::path::Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let is_image = matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp");
        let native = self.decode_native_frame(
            path, source_us, width, height, 30.0, width, height, is_image,
        )?;
        Ok(Arc::new(native.to_rgba()))
    }

    /// Baseline per-frame ffmpeg RGBA decode (kept solely for before/after benchmarking).
    pub fn decode_frame_legacy_subprocess(
        path: &str,
        source_us: TimeUs,
        width: u32,
        height: u32,
    ) -> anyhow::Result<RgbaFrame> {
        let secs = us_to_secs(source_us.max(0));
        let scale_filter = format!(
            "scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=black@0"
        );
        let output = toolchain()
            .ffmpeg_command()
            .args([
                "-v",
                "error",
                "-ss",
                &format!("{secs:.4}"),
                "-i",
                path,
                "-frames:v",
                "1",
                "-vf",
                &scale_filter,
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgba",
                "pipe:1",
            ])
            .output()?;
        let expected_len = (width * height * 4) as usize;
        if output.status.success() && output.stdout.len() == expected_len {
            Ok(RgbaFrame {
                width,
                height,
                data: output.stdout,
            })
        } else {
            Ok(RgbaFrame::black(width, height))
        }
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.cache.lock() {
            guard.clear();
        }
        if let Ok(mut workers) = self.workers.lock() {
            workers.clear();
        }
        if let Ok(mut imgs) = self.image_cache.lock() {
            imgs.clear();
        }
    }
}
