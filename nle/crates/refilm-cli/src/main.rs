use anyhow::Context;
use base64::Engine;
use clap::{Parser, Subcommand, ValueEnum};
use refilm_core::{
    format_timecode, parse_timecode, ColorGrade, Command, CommandOrigin, Project, ProjectStore,
    TrackKind,
};
use refilm_engine::{
    export_project, generate_proxy, probe_media, Compositor, ExportOptions, FrameDecoder,
};
use refilm_ipc::{default_socket_path, send_request, IpcRequest};
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(
    name = "refilm",
    about = "ReFilm NLE terminal controller (live GUI IPC or headless project file)"
)]
struct Cli {
    /// Operate headlessly on a .refilm project file instead of the live running GUI.
    #[arg(short, long, global = true)]
    project: Option<PathBuf>,

    /// Custom IPC socket path (default: /tmp/refilm.sock).
    #[arg(long, global = true)]
    socket: Option<PathBuf>,

    /// Output compact JSON for scripting and AI tools.
    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: TopCmd,
}

#[derive(Subcommand)]
enum TopCmd {
    /// Check connection and GPU status of the live ReFilm app.
    Ping,
    /// Manage projects.
    Project {
        #[command(subcommand)]
        cmd: ProjectCmd,
    },
    /// Import and manage media assets.
    Media {
        #[command(subcommand)]
        cmd: MediaCmd,
    },
    /// Manage timeline tracks.
    Track {
        #[command(subcommand)]
        cmd: TrackCmd,
    },
    /// Edit clips on the timeline.
    Clip {
        #[command(subcommand)]
        cmd: ClipCmd,
    },
    /// Move the timeline playhead.
    Playhead {
        /// Timecode (e.g. 12.5s, 00:00:12.500, 500ms).
        time: String,
    },
    /// Undo the last edit.
    Undo,
    /// Redo the last undone edit.
    Redo,
    /// Save or restore named checkpoints.
    Checkpoint {
        #[command(subcommand)]
        cmd: CheckpointCmd,
    },
    /// Render and inspect a frame from the timeline.
    Inspect {
        #[command(subcommand)]
        cmd: InspectCmd,
    },
    /// Export the timeline to MP4.
    Render {
        #[arg(short, long)]
        out: PathBuf,
        #[arg(long, default_value_t = 18)]
        crf: u8,
        #[arg(long, default_value = "fast")]
        preset: String,
    },
}

#[derive(Subcommand)]
enum ProjectCmd {
    New {
        file: PathBuf,
        #[arg(long, default_value = "Untitled Edit")]
        name: String,
    },
    Info,
}

#[derive(Subcommand)]
enum MediaCmd {
    Import {
        path: PathBuf,
        #[arg(long)]
        proxy: bool,
    },
    List,
}

#[derive(Clone, ValueEnum)]
enum TrackKindArg {
    Video,
    Audio,
    Subtitle,
}

impl From<TrackKindArg> for TrackKind {
    fn from(v: TrackKindArg) -> Self {
        match v {
            TrackKindArg::Video => TrackKind::Video,
            TrackKindArg::Audio => TrackKind::Audio,
            TrackKindArg::Subtitle => TrackKind::Subtitle,
        }
    }
}

#[derive(Subcommand)]
enum TrackCmd {
    Add {
        name: String,
        #[arg(long, value_enum, default_value_t = TrackKindArg::Video)]
        kind: TrackKindArg,
    },
    List,
}

#[derive(Subcommand)]
enum ClipCmd {
    Add {
        #[arg(long)]
        track: String,
        #[arg(long)]
        asset: String,
        #[arg(long, default_value = "0s")]
        at: String,
        #[arg(long = "in")]
        source_in: Option<String>,
        #[arg(long)]
        duration: Option<String>,
    },
    Split {
        clip_id: String,
        #[arg(long)]
        at: String,
    },
    Move {
        clip_id: String,
        #[arg(long)]
        at: String,
        #[arg(long)]
        track: Option<String>,
    },
    Trim {
        clip_id: String,
        #[arg(long)]
        delta_in: Option<String>,
        #[arg(long)]
        duration: Option<String>,
        #[arg(long)]
        ripple: bool,
    },
    Delete {
        clip_id: String,
        #[arg(long)]
        ripple: bool,
    },
    Speed {
        clip_id: String,
        speed: f64,
    },
    Color {
        clip_id: String,
        #[arg(long)]
        exposure: Option<f32>,
        #[arg(long)]
        contrast: Option<f32>,
        #[arg(long)]
        saturation: Option<f32>,
        #[arg(long)]
        temperature: Option<f32>,
    },
}

#[derive(Subcommand)]
enum CheckpointCmd {
    Create { name: String },
    Restore { name: String },
    List,
}

#[derive(Subcommand)]
enum InspectCmd {
    Frame {
        #[arg(long)]
        at: Option<String>,
        #[arg(long, default_value_t = 960)]
        width: u32,
        #[arg(long, default_value_t = 540)]
        height: u32,
        #[arg(short, long)]
        out: PathBuf,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let sock = cli.socket.clone().unwrap_or_else(default_socket_path);

    // Handle `project new` immediately
    if let TopCmd::Project {
        cmd: ProjectCmd::New { file, name },
    } = &cli.command
    {
        let store = ProjectStore::new(Project::new(name));
        store.save_to_file(file)?;
        print_out(
            cli.json,
            &serde_json::json!({ "created": file.display().to_string(), "name": name }),
            &format!("Created project '{}' at {}", name, file.display()),
        );
        return Ok(());
    }

    // Headless file mode vs Live IPC mode
    if let Some(proj_path) = &cli.project {
        run_headless(&cli, proj_path).await
    } else {
        run_live(&cli, &sock).await
    }
}

async fn run_live(cli: &Cli, sock: &PathBuf) -> anyhow::Result<()> {
    match &cli.command {
        TopCmd::Ping => {
            let v = send_request(sock, &IpcRequest::Ping).await?;
            print_out(cli.json, &v, &format!("Live ReFilm OK: {v}"));
        }
        TopCmd::Project {
            cmd: ProjectCmd::Info,
        } => {
            let v = send_request(sock, &IpcRequest::GetProject).await?;
            let proj: Project = serde_json::from_value(v.clone())?;
            print_out(
                cli.json,
                &v,
                &format!(
                    "Project '{}' | {}x{} @ {}fps | duration {} | {} tracks | {} assets | rev {}",
                    proj.name,
                    proj.settings.width,
                    proj.settings.height,
                    proj.settings.fps,
                    format_timecode(proj.duration_us()),
                    proj.tracks.len(),
                    proj.assets.len(),
                    proj.revision
                ),
            );
        }
        TopCmd::Project { .. } => unreachable!(),
        TopCmd::Media {
            cmd: MediaCmd::Import { path, proxy },
        } => {
            let mut asset = probe_media(path)?;
            if *proxy {
                let pdir = std::env::temp_dir().join("refilm-proxies");
                asset.proxy_path = Some(generate_proxy(&asset, pdir)?);
            }
            let v = send_request(
                sock,
                &IpcRequest::Dispatch {
                    command: Command::ImportMedia {
                        asset: asset.clone(),
                    },
                    origin: CommandOrigin::Cli,
                },
            )
            .await?;
            print_out(
                cli.json,
                &serde_json::json!({ "result": v, "asset": asset }),
                &format!("Imported {} ({})", asset.name, asset.id),
            );
        }
        TopCmd::Media {
            cmd: MediaCmd::List,
        } => {
            let v = send_request(sock, &IpcRequest::GetProject).await?;
            let proj: Project = serde_json::from_value(v)?;
            let lines: Vec<String> = proj
                .assets
                .iter()
                .map(|a| {
                    format!(
                        "{}  {}  {}x{}  {}",
                        a.id,
                        a.name,
                        a.width,
                        a.height,
                        format_timecode(a.duration_us)
                    )
                })
                .collect();
            print_out(
                cli.json,
                &serde_json::to_value(&proj.assets)?,
                &lines.join("\n"),
            );
        }
        TopCmd::Track {
            cmd: TrackCmd::Add { name, kind },
        } => {
            let v = send_request(
                sock,
                &IpcRequest::Dispatch {
                    command: Command::AddTrack {
                        name: name.clone(),
                        kind: kind.clone().into(),
                    },
                    origin: CommandOrigin::Cli,
                },
            )
            .await?;
            print_out(cli.json, &v, &format!("Added track '{name}': {v}"));
        }
        TopCmd::Track {
            cmd: TrackCmd::List,
        } => {
            let v = send_request(sock, &IpcRequest::GetProject).await?;
            let proj: Project = serde_json::from_value(v)?;
            let lines: Vec<String> = proj
                .tracks
                .iter()
                .map(|t| {
                    format!(
                        "{}  {:6}  {:?}  ({} clips)",
                        t.id,
                        t.name,
                        t.kind,
                        t.clips.len()
                    )
                })
                .collect();
            print_out(
                cli.json,
                &serde_json::to_value(&proj.tracks)?,
                &lines.join("\n"),
            );
        }
        TopCmd::Clip { cmd } => {
            let core_cmd = build_clip_command(cmd, Some(sock)).await?;
            let v = send_request(
                sock,
                &IpcRequest::Dispatch {
                    command: core_cmd,
                    origin: CommandOrigin::Cli,
                },
            )
            .await?;
            print_out(cli.json, &v, &format!("Applied clip edit: {v}"));
        }
        TopCmd::Playhead { time } => {
            let us = parse_timecode(time)?;
            let v = send_request(
                sock,
                &IpcRequest::Dispatch {
                    command: Command::SetPlayhead { time_us: us },
                    origin: CommandOrigin::Cli,
                },
            )
            .await?;
            print_out(
                cli.json,
                &v,
                &format!("Playhead set to {}", format_timecode(us)),
            );
        }
        TopCmd::Undo => {
            let v = send_request(
                sock,
                &IpcRequest::Undo {
                    origin: CommandOrigin::Cli,
                },
            )
            .await?;
            print_out(cli.json, &v, "Undone.");
        }
        TopCmd::Redo => {
            let v = send_request(
                sock,
                &IpcRequest::Redo {
                    origin: CommandOrigin::Cli,
                },
            )
            .await?;
            print_out(cli.json, &v, "Redone.");
        }
        TopCmd::Checkpoint { cmd } => match cmd {
            CheckpointCmd::Create { name } => {
                let v = send_request(sock, &IpcRequest::CreateCheckpoint { name: name.clone() })
                    .await?;
                print_out(cli.json, &v, &format!("Checkpoint '{name}' created."));
            }
            CheckpointCmd::Restore { name } => {
                let v = send_request(
                    sock,
                    &IpcRequest::RestoreCheckpoint {
                        name: name.clone(),
                        origin: CommandOrigin::Cli,
                    },
                )
                .await?;
                print_out(cli.json, &v, &format!("Restored checkpoint '{name}'."));
            }
            CheckpointCmd::List => {
                let v = send_request(sock, &IpcRequest::ListCheckpoints).await?;
                print_out(cli.json, &v, &serde_json::to_string_pretty(&v)?);
            }
        },
        TopCmd::Inspect {
            cmd:
                InspectCmd::Frame {
                    at,
                    width,
                    height,
                    out,
                },
        } => {
            let time_us = match at {
                Some(s) => Some(parse_timecode(s)?),
                None => None,
            };
            let v = send_request(
                sock,
                &IpcRequest::RenderFrame {
                    time_us,
                    width: *width,
                    height: *height,
                },
            )
            .await?;
            let b64 = v["png_base64"]
                .as_str()
                .context("missing png_base64 in IPC response")?;
            let bytes = base64::engine::general_purpose::STANDARD.decode(b64)?;
            std::fs::write(out, bytes)?;
            print_out(
                cli.json,
                &serde_json::json!({ "saved": out.display().to_string(), "width": width, "height": height }),
                &format!("Saved inspected frame to {}", out.display()),
            );
        }
        TopCmd::Render { out, crf, preset } => {
            let v = send_request(
                sock,
                &IpcRequest::Export {
                    output_path: out.display().to_string(),
                    options: ExportOptions {
                        crf: *crf,
                        preset: preset.clone(),
                        ..Default::default()
                    },
                },
            )
            .await?;
            print_out(cli.json, &v, &format!("Exported to {}", out.display()));
        }
    }
    Ok(())
}

async fn run_headless(cli: &Cli, proj_path: &PathBuf) -> anyhow::Result<()> {
    let mut store = ProjectStore::load_from_file(proj_path)?;
    match &cli.command {
        TopCmd::Ping => {
            print_out(
                cli.json,
                &serde_json::json!({ "mode": "headless" }),
                "Headless mode OK",
            );
        }
        TopCmd::Project {
            cmd: ProjectCmd::Info,
        } => {
            let p = store.project();
            print_out(
                cli.json,
                &serde_json::to_value(p)?,
                &format!(
                    "Project '{}' | duration {} | {} tracks | {} assets",
                    p.name,
                    format_timecode(p.duration_us()),
                    p.tracks.len(),
                    p.assets.len()
                ),
            );
        }
        TopCmd::Project { .. } => unreachable!(),
        TopCmd::Media {
            cmd: MediaCmd::Import { path, proxy },
        } => {
            let mut asset = probe_media(path)?;
            if *proxy {
                let pdir = std::env::temp_dir().join("refilm-proxies");
                asset.proxy_path = Some(generate_proxy(&asset, pdir)?);
            }
            let res = store.dispatch(
                Command::ImportMedia {
                    asset: asset.clone(),
                },
                CommandOrigin::Cli,
            )?;
            store.save_to_file(proj_path)?;
            print_out(
                cli.json,
                &serde_json::json!({ "result": res, "asset": asset }),
                &format!("Imported {} ({})", asset.name, asset.id),
            );
        }
        TopCmd::Media {
            cmd: MediaCmd::List,
        } => {
            print_out(
                cli.json,
                &serde_json::to_value(&store.project().assets)?,
                &serde_json::to_string_pretty(&store.project().assets)?,
            );
        }
        TopCmd::Track {
            cmd: TrackCmd::Add { name, kind },
        } => {
            let res = store.dispatch(
                Command::AddTrack {
                    name: name.clone(),
                    kind: kind.clone().into(),
                },
                CommandOrigin::Cli,
            )?;
            store.save_to_file(proj_path)?;
            print_out(cli.json, &serde_json::to_value(&res)?, &res.summary);
        }
        TopCmd::Track {
            cmd: TrackCmd::List,
        } => {
            print_out(
                cli.json,
                &serde_json::to_value(&store.project().tracks)?,
                &serde_json::to_string_pretty(&store.project().tracks)?,
            );
        }
        TopCmd::Clip { cmd } => {
            let core_cmd = build_clip_command_headless(cmd, store.project())?;
            let res = store.dispatch(core_cmd, CommandOrigin::Cli)?;
            store.save_to_file(proj_path)?;
            print_out(cli.json, &serde_json::to_value(&res)?, &res.summary);
        }
        TopCmd::Playhead { time } => {
            let us = parse_timecode(time)?;
            let res = store.dispatch(Command::SetPlayhead { time_us: us }, CommandOrigin::Cli)?;
            store.save_to_file(proj_path)?;
            print_out(cli.json, &serde_json::to_value(&res)?, &format_timecode(us));
        }
        TopCmd::Inspect {
            cmd:
                InspectCmd::Frame {
                    at,
                    width,
                    height,
                    out,
                },
        } => {
            let t = match at {
                Some(s) => parse_timecode(s)?,
                None => store.project().playhead_us,
            };
            let comp = Compositor::new(Arc::new(FrameDecoder::new(32)));
            let frame = comp.render_frame(store.project(), t, *width, *height)?;
            let png = Compositor::encode_png(&frame)?;
            std::fs::write(out, png)?;
            print_out(
                cli.json,
                &serde_json::json!({ "saved": out.display().to_string(), "gpu": comp.is_gpu_accelerated() }),
                &format!(
                    "Rendered frame at {} -> {}",
                    format_timecode(t),
                    out.display()
                ),
            );
        }
        TopCmd::Render { out, crf, preset } => {
            export_project(
                store.project(),
                out,
                &ExportOptions {
                    crf: *crf,
                    preset: preset.clone(),
                    ..Default::default()
                },
            )?;
            print_out(
                cli.json,
                &serde_json::json!({ "exported": out.display().to_string() }),
                &format!("Exported to {}", out.display()),
            );
        }
        TopCmd::Undo | TopCmd::Redo | TopCmd::Checkpoint { .. } => {
            anyhow::bail!("undo/redo/checkpoints are stateful and require live GUI mode");
        }
    }
    Ok(())
}

async fn build_clip_command(cmd: &ClipCmd, sock: Option<&PathBuf>) -> anyhow::Result<Command> {
    if let ClipCmd::Color {
        clip_id,
        exposure,
        contrast,
        saturation,
        temperature,
    } = cmd
    {
        let mut color = if let Some(s) = sock {
            let v = send_request(s, &IpcRequest::GetProject).await?;
            let proj: Project = serde_json::from_value(v)?;
            proj.find_clip(clip_id)
                .map(|(_, c)| c.color.clone())
                .unwrap_or_default()
        } else {
            ColorGrade::default()
        };
        if let Some(e) = exposure {
            color.exposure = *e;
        }
        if let Some(c) = contrast {
            color.contrast = *c;
        }
        if let Some(s) = saturation {
            color.saturation = *s;
        }
        if let Some(t) = temperature {
            color.temperature = *t;
        }
        return Ok(Command::UpdateColor {
            clip_id: clip_id.clone(),
            color,
        });
    }
    build_clip_command_common(cmd)
}

fn build_clip_command_headless(cmd: &ClipCmd, proj: &Project) -> anyhow::Result<Command> {
    if let ClipCmd::Color {
        clip_id,
        exposure,
        contrast,
        saturation,
        temperature,
    } = cmd
    {
        let mut color = proj
            .find_clip(clip_id)
            .map(|(_, c)| c.color.clone())
            .unwrap_or_default();
        if let Some(e) = exposure {
            color.exposure = *e;
        }
        if let Some(c) = contrast {
            color.contrast = *c;
        }
        if let Some(s) = saturation {
            color.saturation = *s;
        }
        if let Some(t) = temperature {
            color.temperature = *t;
        }
        return Ok(Command::UpdateColor {
            clip_id: clip_id.clone(),
            color,
        });
    }
    build_clip_command_common(cmd)
}

fn build_clip_command_common(cmd: &ClipCmd) -> anyhow::Result<Command> {
    Ok(match cmd {
        ClipCmd::Add {
            track,
            asset,
            at,
            source_in,
            duration,
        } => Command::AddClip {
            track_id: track.clone(),
            asset_id: asset.clone(),
            name: None,
            timeline_start_us: parse_timecode(at)?,
            source_in_us: source_in.as_deref().map(parse_timecode).transpose()?,
            duration_us: duration.as_deref().map(parse_timecode).transpose()?,
            text: None,
            text_style: None,
            audio: None,
        },
        ClipCmd::Split { clip_id, at } => Command::SplitClip {
            clip_id: clip_id.clone(),
            at_timeline_us: parse_timecode(at)?,
        },
        ClipCmd::Move { clip_id, at, track } => Command::MoveClip {
            clip_id: clip_id.clone(),
            target_track_id: track.clone(),
            new_timeline_start_us: parse_timecode(at)?,
        },
        ClipCmd::Trim {
            clip_id,
            delta_in,
            duration,
            ripple,
        } => Command::TrimClip {
            clip_id: clip_id.clone(),
            delta_in_us: delta_in.as_deref().map(parse_timecode).transpose()?,
            new_duration_us: duration.as_deref().map(parse_timecode).transpose()?,
            ripple: *ripple,
        },
        ClipCmd::Delete { clip_id, ripple } => Command::RemoveClip {
            clip_id: clip_id.clone(),
            ripple: *ripple,
        },
        ClipCmd::Speed { clip_id, speed } => Command::SetClipSpeed {
            clip_id: clip_id.clone(),
            speed: *speed,
        },
        ClipCmd::Color { .. } => unreachable!(),
    })
}

fn print_out(as_json: bool, val: &serde_json::Value, human: &str) {
    if as_json {
        println!("{}", serde_json::to_string(val).unwrap_or_default());
    } else {
        println!("{human}");
    }
}
