use crate::compositor::Compositor;
use crate::decoder::FrameDecoder;
use crate::export::{
    export_project_with_compositor, resolve_encoder, ExportOptions, ExportProgress,
};
use refilm_core::{new_id, Project};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenderJobSnapshot {
    pub id: String,
    pub label: String,
    pub preset: String,
    pub output_path: String,
    pub encoder: String,
    /// "queued" | "rendering" | "done" | "cancelled" | "error"
    pub status: String,
    pub percent: f32,
    pub fps: f32,
    pub eta_secs: f32,
    pub error: Option<String>,
}

struct QueuedJob {
    id: String,
    project: Project,
    output_path: String,
    options: ExportOptions,
    cancel: Arc<AtomicBool>,
}

pub type ExportProgressCallback = Arc<dyn Fn(&ExportProgress) + Send + Sync>;

/// Multi-job background export render queue with live progress streaming and cancellation.
pub struct RenderQueue {
    jobs: Arc<Mutex<HashMap<String, RenderJobSnapshot>>>,
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    pending: Arc<(Mutex<VecDeque<QueuedJob>>, Condvar)>,
}

impl RenderQueue {
    pub fn new(on_progress: Option<ExportProgressCallback>) -> Self {
        let jobs = Arc::new(Mutex::new(HashMap::<String, RenderJobSnapshot>::new()));
        let cancels = Arc::new(Mutex::new(HashMap::<String, Arc<AtomicBool>>::new()));
        let pending = Arc::new((Mutex::new(VecDeque::<QueuedJob>::new()), Condvar::new()));

        let jobs_bg = Arc::clone(&jobs);
        let pending_bg = Arc::clone(&pending);
        let cancels_bg = Arc::clone(&cancels);

        let _ = thread::Builder::new()
            .name("refilm-render-queue".into())
            .spawn(move || {
                // Dedicated background compositor for exports so timeline playback never stalls
                let decoder = Arc::new(FrameDecoder::with_budget_mb(128, 384));
                let compositor = Compositor::new(decoder);

                loop {
                    let job = {
                        let (lock, cvar) = &*pending_bg;
                        let mut q = lock.lock().unwrap();
                        while q.is_empty() {
                            q = cvar.wait(q).unwrap();
                        }
                        q.pop_front().unwrap()
                    };

                    if job.cancel.load(Ordering::Relaxed) {
                        if let Ok(mut map) = jobs_bg.lock() {
                            if let Some(s) = map.get_mut(&job.id) {
                                s.status = "cancelled".into();
                            }
                        }
                        if let Ok(mut flags) = cancels_bg.lock() {
                            flags.remove(&job.id);
                        }
                        continue;
                    }

                    let job_id = job.id.clone();
                    let jobs_cb = Arc::clone(&jobs_bg);
                    let cb_ref = on_progress.clone();

                    let res = export_project_with_compositor(
                        &job.project,
                        &compositor,
                        &job.output_path,
                        &job.options,
                        &job_id,
                        &job.cancel,
                        move |prog| {
                            if let Ok(mut map) = jobs_cb.lock() {
                                if let Some(s) = map.get_mut(&prog.job_id) {
                                    s.status = prog.status.clone();
                                    s.percent = prog.percent;
                                    s.fps = prog.fps;
                                    s.eta_secs = prog.eta_secs;
                                    s.encoder = prog.encoder.clone();
                                    s.error = prog.error.clone();
                                }
                            }
                            if let Some(ref cb) = cb_ref {
                                cb(&prog);
                            }
                        },
                    );

                    if let Ok(mut flags) = cancels_bg.lock() {
                        flags.remove(&job.id);
                    }
                    if let Err(e) = res {
                        let cancelled = job.cancel.load(Ordering::Relaxed);
                        let failed = if let Ok(mut map) = jobs_bg.lock() {
                            map.get_mut(&job.id)
                                .filter(|job| !matches!(job.status.as_str(), "error" | "cancelled"))
                                .map(|s| {
                                    s.status = if cancelled {
                                        "cancelled".into()
                                    } else {
                                        "error".into()
                                    };
                                    if !cancelled {
                                        s.error = Some(e.to_string());
                                    }
                                    ExportProgress {
                                        job_id: s.id.clone(),
                                        encoder: s.encoder.clone(),
                                        output_path: s.output_path.clone(),
                                        status: s.status.clone(),
                                        error: s.error.clone(),
                                        percent: s.percent,
                                        frame: 0,
                                        total_frames: 0,
                                        fps: 0.,
                                        eta_secs: 0.,
                                    }
                                })
                        } else {
                            None
                        };
                        if let (Some(event), Some(cb)) = (failed, &on_progress) {
                            cb(&event);
                        }
                    }
                }
            });

        Self {
            jobs,
            cancels,
            pending,
        }
    }

    pub fn enqueue(
        &self,
        project: Project,
        label: String,
        preset: String,
        output_path: String,
        options: ExportOptions,
    ) -> RenderJobSnapshot {
        let id = new_id("exp");
        let encoder = resolve_encoder(&options.encoder);
        let cancel = Arc::new(AtomicBool::new(false));
        let snap = RenderJobSnapshot {
            id: id.clone(),
            label,
            preset,
            output_path: output_path.clone(),
            encoder,
            status: "queued".into(),
            percent: 0.0,
            fps: 0.0,
            eta_secs: 0.0,
            error: None,
        };
        if let Ok(mut map) = self.jobs.lock() {
            map.insert(id.clone(), snap.clone());
        }
        if let Ok(mut cmap) = self.cancels.lock() {
            cmap.insert(id.clone(), Arc::clone(&cancel));
        }
        let (lock, cvar) = &*self.pending;
        if let Ok(mut q) = lock.lock() {
            q.push_back(QueuedJob {
                id,
                project,
                output_path,
                options,
                cancel,
            });
            cvar.notify_one();
        }
        snap
    }

    pub fn cancel(&self, job_id: &str) -> bool {
        if let Ok(cmap) = self.cancels.lock() {
            if let Some(flag) = cmap.get(job_id) {
                flag.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }

    pub fn list_jobs(&self) -> Vec<RenderJobSnapshot> {
        self.jobs
            .lock()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default()
    }
}
