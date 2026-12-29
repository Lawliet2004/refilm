mod agent;
mod assistant;
mod tools;
pub use agent::{
    describe_edits, AgentCall, PlaybackAction, PlaybackState, PropertyPatch, SheetMode,
    SheetRequest, StudioHost, ViewRequest, Workspace,
};
use anyhow::Context;
pub use assistant::{compact_state, LastRequest, StateQuery};
use base64::Engine;
use refilm_core::{
    ActivityEntry, CheckpointInfo, Command, CommandOrigin, CommandResult, Project, ProjectStore,
    TimeUs,
};
use refilm_engine::{export_project, probe_media, Compositor, ExportOptions};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
pub use tools::{tool_definitions, INSTRUCTIONS};

pub fn default_socket_path() -> PathBuf {
    if let Ok(p) = std::env::var("REFILM_IPC_SOCKET") {
        return PathBuf::from(p);
    }
    PathBuf::from("/tmp/refilm.sock")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum IpcRequest {
    Ping,
    GetProject,
    AgentState {
        client: String,
        query: StateQuery,
    },
    AgentEdit {
        client: String,
        project_id: Option<String>,
        command: Command,
        revision: Option<u64>,
    },
    AgentImport {
        client: String,
        project_id: Option<String>,
        path: String,
        track_id: Option<String>,
        start_us: Option<TimeUs>,
        revision: Option<u64>,
    },
    AgentExport {
        output_path: String,
        options: ExportOptions,
    },
    /// A tool call from a connected agent. Wrapping keeps one activity log for
    /// every tool without repeating the caller in each request.
    Agent {
        client: String,
        tool: String,
        request: Box<IpcRequest>,
    },
    AgentProperties {
        client: String,
        project_id: Option<String>,
        revision: Option<u64>,
        patch: PropertyPatch,
    },
    AgentWait {
        id: Option<String>,
        timeout_ms: u64,
    },
    AgentHistory {
        limit: usize,
    },
    ExportStatus {
        job_id: Option<String>,
        cancel: bool,
    },
    ContactSheet(SheetRequest),
    MeasureFrame {
        time_us: Option<TimeUs>,
    },
    Playback(PlaybackAction),
    View(ViewRequest),
    GetActivity,
    Dispatch {
        command: Command,
        origin: CommandOrigin,
    },
    ImportFile {
        path: String,
        origin: CommandOrigin,
    },
    Undo {
        origin: CommandOrigin,
    },
    Redo {
        origin: CommandOrigin,
    },
    CreateCheckpoint {
        name: String,
    },
    RestoreCheckpoint {
        name: String,
        origin: CommandOrigin,
    },
    ListCheckpoints,
    SaveProject {
        path: String,
    },
    LoadProject {
        path: String,
    },
    RenderFrame {
        time_us: Option<TimeUs>,
        width: u32,
        height: u32,
    },
    Export {
        output_path: String,
        options: ExportOptions,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum IpcResponse {
    Ok { data: serde_json::Value },
    Error { message: String },
}

pub struct LiveSession {
    pub store: Mutex<ProjectStore>,
    pub compositor: Arc<Compositor>,
    pub listening: std::sync::atomic::AtomicBool,
    pub last_request: Mutex<LastRequest>,
    calls: Mutex<VecDeque<AgentCall>>,
    agent_jobs: Mutex<Vec<String>>,
    host: OnceLock<Arc<dyn StudioHost>>,
    review_signal: (Mutex<()>, Condvar),
    on_call: Option<Arc<dyn Fn(&AgentCall) + Send + Sync>>,
    on_review: Option<Arc<dyn Fn() + Send + Sync>>,
    pub on_change: Option<Arc<dyn Fn(&Project) + Send + Sync>>,
}

impl LiveSession {
    pub fn new(
        store: ProjectStore,
        compositor: Arc<Compositor>,
        on_change: Option<Arc<dyn Fn(&Project) + Send + Sync>>,
    ) -> Self {
        Self {
            last_request: Mutex::default(),
            listening: std::sync::atomic::AtomicBool::new(false),
            calls: Mutex::default(),
            agent_jobs: Mutex::default(),
            host: OnceLock::new(),
            review_signal: Default::default(),
            on_call: None,
            on_review: None,
            store: Mutex::new(store),
            compositor,
            on_change,
        }
    }

    pub fn handle(&self, req: IpcRequest) -> IpcResponse {
        match self.handle_inner(req) {
            Ok(data) => IpcResponse::Ok { data },
            Err(e) => IpcResponse::Error {
                message: e.to_string(),
            },
        }
    }

    fn notify(&self, project: &Project) {
        if let Some(cb) = &self.on_change {
            cb(project);
        }
    }

    fn handle_inner(&self, req: IpcRequest) -> anyhow::Result<serde_json::Value> {
        match req {
            IpcRequest::Ping => Ok(serde_json::json!({
                "pong": true,
                "gpu": self.compositor.is_gpu_accelerated(),
            })),
            IpcRequest::Agent {
                client,
                tool,
                request,
            } => {
                anyhow::ensure!(
                    !matches!(*request, IpcRequest::Agent { .. }),
                    "Nested agent request"
                );
                self.record_request(client.clone());
                let start = Instant::now();
                let result = self.handle_inner(*request);
                self.log_call(AgentCall {
                    client,
                    tool,
                    time_ms: self.last_request.lock().unwrap().time_ms,
                    took_ms: start.elapsed().as_millis() as u64,
                    ok: result.is_ok(),
                });
                result
            }
            IpcRequest::AgentProperties {
                client,
                project_id,
                revision,
                patch,
            } => self.set_properties(patch, client, revision, project_id.as_deref()),
            IpcRequest::AgentWait { id, timeout_ms } => {
                self.wait_for_review(id, Duration::from_millis(timeout_ms))
            }
            IpcRequest::AgentHistory { limit } => self.agent_history(limit),
            IpcRequest::ExportStatus { job_id, cancel } => self.export_status(job_id, cancel),
            IpcRequest::ContactSheet(sheet) => self.contact_sheet(sheet),
            IpcRequest::MeasureFrame { time_us } => self.measure_frame(time_us),
            IpcRequest::Playback(action) => self.control_playback(action),
            IpcRequest::View(view) => self.show(view),
            IpcRequest::AgentState { client, query } => {
                self.record_request(client);
                compact_state(&self.store.lock().unwrap(), query)
            }
            IpcRequest::AgentEdit {
                client,
                command,
                revision,
                project_id,
            } => {
                self.record_request(client.clone());
                self.submit_for_project(command, client, revision, project_id.as_deref())
            }
            IpcRequest::AgentImport {
                client,
                path,
                track_id,
                start_us,
                revision,
                project_id,
            } => {
                self.record_request(client.clone());
                self.submit_media(
                    &path,
                    client,
                    track_id,
                    start_us,
                    revision,
                    project_id.as_deref(),
                )
            }
            IpcRequest::AgentExport {
                output_path,
                options,
            } => {
                let job = self.agent_export(output_path, options)?;
                if let Some(id) = job["id"].as_str() {
                    self.agent_jobs.lock().unwrap().push(id.to_owned());
                }
                Ok(job)
            }
            IpcRequest::Dispatch {
                command,
                origin: CommandOrigin::AiAgent,
            } => self.submit_edit(command, "MCP".into(), None),
            IpcRequest::ImportFile {
                path,
                origin: CommandOrigin::AiAgent,
            } => self.submit_media(&path, "MCP".into(), None, None, None, None),
            IpcRequest::GetProject => {
                let guard = self.store.lock().unwrap();
                Ok(serde_json::to_value(guard.project())?)
            }
            IpcRequest::GetActivity => {
                let guard = self.store.lock().unwrap();
                let list: Vec<ActivityEntry> = guard.activity().to_vec();
                Ok(serde_json::to_value(list)?)
            }
            IpcRequest::Dispatch { command, origin } => {
                let mut guard = self.store.lock().unwrap();
                let res: CommandResult = guard.dispatch(command, origin)?;
                let snap = guard.project().clone();
                drop(guard);
                self.notify(&snap);
                Ok(serde_json::to_value(res)?)
            }
            IpcRequest::ImportFile { path, origin } => {
                let asset = probe_media(&path)?;
                let mut guard = self.store.lock().unwrap();
                let res = guard.dispatch(
                    Command::ImportMedia {
                        asset: asset.clone(),
                    },
                    origin,
                )?;
                let snap = guard.project().clone();
                drop(guard);
                self.notify(&snap);
                Ok(serde_json::json!({
                    "result": res,
                    "asset": asset,
                }))
            }
            IpcRequest::Undo { origin } => {
                let mut guard = self.store.lock().unwrap();
                anyhow::ensure!(
                    origin != CommandOrigin::AiAgent || guard.review.automatic,
                    "Use the studio history controls or enable automatic mode first"
                );
                let rev = guard.undo(origin)?;
                let snap = guard.project().clone();
                drop(guard);
                self.notify(&snap);
                Ok(serde_json::json!({ "revision": rev }))
            }
            IpcRequest::Redo { origin } => {
                let mut guard = self.store.lock().unwrap();
                anyhow::ensure!(
                    origin != CommandOrigin::AiAgent || guard.review.automatic,
                    "Use the studio history controls or enable automatic mode first"
                );
                let rev = guard.redo(origin)?;
                let snap = guard.project().clone();
                drop(guard);
                self.notify(&snap);
                Ok(serde_json::json!({ "revision": rev }))
            }
            IpcRequest::CreateCheckpoint { name } => {
                let mut guard = self.store.lock().unwrap();
                let info: CheckpointInfo = guard.create_checkpoint(name);
                Ok(serde_json::to_value(info)?)
            }
            IpcRequest::RestoreCheckpoint { name, origin } => {
                let mut guard = self.store.lock().unwrap();
                anyhow::ensure!(
                    origin != CommandOrigin::AiAgent || guard.review.automatic,
                    "Use the studio history controls or enable automatic mode first"
                );
                let rev = guard.restore_checkpoint(&name, origin)?;
                let snap = guard.project().clone();
                drop(guard);
                self.notify(&snap);
                Ok(serde_json::json!({ "revision": rev }))
            }
            IpcRequest::ListCheckpoints => {
                let guard = self.store.lock().unwrap();
                Ok(serde_json::to_value(guard.list_checkpoints())?)
            }
            IpcRequest::SaveProject { path } => {
                let guard = self.store.lock().unwrap();
                guard.save_to_file(&path)?;
                Ok(serde_json::json!({ "saved": path }))
            }
            IpcRequest::LoadProject { path } => {
                let loaded = ProjectStore::load_from_file(&path)?;
                let mut guard = self.store.lock().unwrap();
                *guard = loaded;
                let snap = guard.project().clone();
                drop(guard);
                self.notify(&snap);
                Ok(serde_json::to_value(snap)?)
            }
            IpcRequest::RenderFrame {
                time_us,
                width,
                height,
            } => {
                let project = { self.store.lock().unwrap().project().clone() };
                anyhow::ensure!(
                    (1..=3840).contains(&width) && (1..=3840).contains(&height),
                    "Invalid frame size"
                );
                let t = time_us.unwrap_or(project.playhead_us);
                let frame = self.compositor.render_frame(&project, t, width, height)?;
                let png = Compositor::encode_png(&frame)?;
                let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
                Ok(serde_json::json!({
                    "time_us": t,
                    "width": width,
                    "height": height,
                    "mime": "image/png",
                    "png_base64": b64,
                }))
            }
            IpcRequest::Export {
                output_path,
                options,
            } => {
                let project = { self.store.lock().unwrap().project().clone() };
                export_project(&project, &output_path, &options)?;
                Ok(serde_json::json!({ "exported": output_path }))
            }
        }
    }
}

pub async fn serve_unix(session: Arc<LiveSession>, socket_path: PathBuf) -> anyhow::Result<()> {
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    if let Ok(meta) = std::fs::symlink_metadata(&socket_path) {
        anyhow::ensure!(meta.file_type().is_socket(), "IPC path is not a socket");
        match UnixStream::connect(&socket_path).await {
            Ok(_) => anyhow::bail!("A ReFilm session is already using this socket"),
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                std::fs::remove_file(&socket_path)?
            }
            Err(e) => return Err(e.into()),
        }
    }
    let listener = UnixListener::bind(&socket_path)
        .with_context(|| format!("failed to bind IPC socket {}", socket_path.display()))?;
    std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600))?;
    struct Listening<'a>(&'a LiveSession);
    impl Drop for Listening<'_> {
        fn drop(&mut self) {
            self.0
                .listening
                .store(false, std::sync::atomic::Ordering::Release);
            self.0.signal_review();
        }
    }
    session
        .listening
        .store(true, std::sync::atomic::Ordering::Release);
    session.signal_review();
    let _listening = Listening(&session);
    tracing::info!("ReFilm IPC listening on {}", socket_path.display());

    loop {
        let (stream, _) = listener.accept().await?;
        let sess = Arc::clone(&session);
        tokio::spawn(async move {
            let (reader, mut writer) = stream.into_split();
            let mut lines = BufReader::new(reader).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                let resp = match serde_json::from_str::<IpcRequest>(&line) {
                    Ok(req) => {
                        let s = Arc::clone(&sess);
                        tokio::task::spawn_blocking(move || s.handle(req))
                            .await
                            .unwrap_or_else(|e| IpcResponse::Error {
                                message: format!("worker join error: {e}"),
                            })
                    }
                    Err(e) => IpcResponse::Error {
                        message: format!("invalid request JSON: {e}"),
                    },
                };
                if let Ok(mut out) = serde_json::to_string(&resp) {
                    out.push('\n');
                    if writer.write_all(out.as_bytes()).await.is_err() {
                        break;
                    }
                }
            }
        });
    }
}

pub async fn send_request(
    socket_path: &Path,
    req: &IpcRequest,
) -> anyhow::Result<serde_json::Value> {
    let mut stream = UnixStream::connect(socket_path).await.with_context(|| {
        format!(
            "cannot connect to live ReFilm app at {}",
            socket_path.display()
        )
    })?;
    let mut payload = serde_json::to_string(req)?;
    payload.push('\n');
    stream.write_all(payload.as_bytes()).await?;

    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).await?;
    let resp: IpcResponse = serde_json::from_str(&line)?;
    match resp {
        IpcResponse::Ok { data } => Ok(data),
        IpcResponse::Error { message } => anyhow::bail!(message),
    }
}
