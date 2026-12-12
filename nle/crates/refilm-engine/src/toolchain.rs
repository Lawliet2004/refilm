use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolchainInfo {
    pub shotcut_root: Option<String>,
    pub ffmpeg_path: String,
    pub ffprobe_path: String,
    pub melt_path: Option<String>,
    pub whisper_cli_path: Option<String>,
    pub whisper_vad_path: Option<String>,
    pub whisper_models: Vec<String>,
    pub ffmpeg_version: String,
    pub ffmpeg_major: u32,
    pub melt_version: Option<String>,
    pub uses_shotcut_bundle: bool,
}

#[derive(Debug, Clone)]
pub struct Toolchain {
    pub info: ToolchainInfo,
    shotcut_dir: Option<PathBuf>,
}

static TOOLCHAIN: OnceLock<Toolchain> = OnceLock::new();

pub fn toolchain() -> &'static Toolchain {
    TOOLCHAIN.get_or_init(Toolchain::detect)
}

fn candidate_shotcut_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(env_dir) = std::env::var("SHOTCUT_DIR") {
        dirs.push(PathBuf::from(env_dir));
    }
    if let Ok(home) = std::env::var("HOME") {
        let h = PathBuf::from(home);
        dirs.push(h.join(".local/opt/Shotcut.app"));
        dirs.push(h.join("Applications/Shotcut.app"));
        dirs.push(h.join("Shotcut/Shotcut.app"));
    }
    dirs.push(PathBuf::from("/opt/Shotcut.app"));
    dirs.push(PathBuf::from("/usr/local/opt/Shotcut.app"));
    dirs.push(PathBuf::from("/Applications/Shotcut.app/Contents/MacOS"));
    dirs
}

fn find_shotcut_root() -> Option<PathBuf> {
    // Also check if `shotcut` symlink exists in ~/.local/bin/shotcut
    if let Ok(home) = std::env::var("HOME") {
        let link = PathBuf::from(&home).join(".local/bin/shotcut");
        if let Ok(target) = std::fs::canonicalize(&link) {
            if let Some(parent) = target.parent() {
                if parent.join("bin/ffmpeg").exists() {
                    return Some(parent.to_path_buf());
                }
            }
        }
    }
    for dir in candidate_shotcut_dirs() {
        if dir.join("bin/ffmpeg").exists() && dir.join("lib").exists() {
            return Some(dir);
        }
    }
    None
}

fn discover_whisper_models() -> Vec<String> {
    let mut models = Vec::new();
    let mut search_dirs = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        let h = PathBuf::from(home);
        search_dirs.push(h.join(".local/share/Meltytech/Shotcut/whisper_models"));
        search_dirs.push(h.join(".local/share/Meltytech/Shotcut"));
        search_dirs.push(h.join(".cache/refilm/whisper"));
        search_dirs.push(h.join(".local/share/refilm/whisper"));
    }
    for dir in search_dirs {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    if name.ends_with(".bin") && name.contains("ggml") {
                        models.push(path.display().to_string());
                    }
                }
            }
        }
    }
    models.sort();
    models.dedup();
    models
}

fn parse_ffmpeg_major(version_line: &str) -> u32 {
    // Handles "ffmpeg version n9.0.2-..." or "ffmpeg version 6.1.1-..."
    for token in version_line.split_whitespace() {
        let trimmed = token.trim_start_matches('n');
        if let Some(first) = trimmed.split('.').next() {
            if let Ok(major) = first.parse::<u32>() {
                if (3..=30).contains(&major) {
                    return major;
                }
            }
        }
    }
    6
}

impl Toolchain {
    pub fn detect() -> Self {
        let shotcut_dir = find_shotcut_root();
        let (ffmpeg_path, ffprobe_path, melt_path, whisper_cli_path, whisper_vad_path, uses_bundle) =
            if let Some(ref root) = shotcut_dir {
                let ff = root.join("bin/ffmpeg");
                let fp = root.join("bin/ffprobe");
                let melt = root.join("bin/melt");
                let wh = root.join("bin/whisper-cli");
                let vad = root.join("bin/whisper-vad-speech-segments");
                (
                    ff.display().to_string(),
                    fp.display().to_string(),
                    melt.exists().then(|| melt.display().to_string()),
                    wh.exists().then(|| wh.display().to_string()),
                    vad.exists().then(|| vad.display().to_string()),
                    true,
                )
            } else {
                ("ffmpeg".into(), "ffprobe".into(), None, None, None, false)
            };

        let mut tc = Self {
            info: ToolchainInfo {
                shotcut_root: shotcut_dir.as_ref().map(|p| p.display().to_string()),
                ffmpeg_path,
                ffprobe_path,
                melt_path,
                whisper_cli_path,
                whisper_vad_path,
                whisper_models: discover_whisper_models(),
                ffmpeg_version: "unknown".into(),
                ffmpeg_major: 6,
                melt_version: None,
                uses_shotcut_bundle: uses_bundle,
            },
            shotcut_dir,
        };

        // Probe FFmpeg version
        if let Ok(out) = tc.ffmpeg_command().arg("-version").output() {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Some(first_line) = text.lines().next() {
                    tc.info.ffmpeg_version = first_line.trim().to_string();
                    tc.info.ffmpeg_major = parse_ffmpeg_major(first_line);
                }
            }
        }

        // Probe melt version
        if let Some(mut cmd) = tc.melt_command() {
            if let Ok(out) = cmd.arg("-version").output() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Some(first_line) = text.lines().next() {
                    tc.info.melt_version = Some(first_line.trim().to_string());
                }
            }
        }

        tracing::info!(
            "ReFilm toolchain resolved: shotcut_bundle={}, ffmpeg={} (major {}), melt={:?}",
            tc.info.uses_shotcut_bundle,
            tc.info.ffmpeg_path,
            tc.info.ffmpeg_major,
            tc.info.melt_version
        );
        tc
    }

    fn apply_shotcut_env(&self, cmd: &mut Command) {
        if let Some(ref root) = self.shotcut_dir {
            let lib_dir = root.join("lib");
            let existing_ld = std::env::var("LD_LIBRARY_PATH").unwrap_or_default();
            let new_ld = if existing_ld.is_empty() {
                lib_dir.display().to_string()
            } else {
                format!("{}:{existing_ld}", lib_dir.display())
            };
            cmd.env("LD_LIBRARY_PATH", new_ld);
            cmd.env("MLT_REPOSITORY", root.join("lib/mlt-7"));
            cmd.env("MLT_DATA", root.join("share/mlt-7"));
            cmd.env("MLT_PROFILES_PATH", root.join("share/mlt-7/profiles"));
            cmd.env("MLT_MOVIT_PATH", root.join("share/movit"));
            cmd.env("FREI0R_PATH", root.join("lib/frei0r-1"));
            cmd.env("LADSPA_PATH", root.join("lib/ladspa"));
        }
    }

    pub fn ffmpeg_command(&self) -> Command {
        let mut cmd = Command::new(&self.info.ffmpeg_path);
        self.apply_shotcut_env(&mut cmd);
        cmd
    }

    pub fn ffprobe_command(&self) -> Command {
        let mut cmd = Command::new(&self.info.ffprobe_path);
        self.apply_shotcut_env(&mut cmd);
        cmd
    }

    pub fn melt_command(&self) -> Option<Command> {
        let path = self.info.melt_path.as_ref()?;
        let mut cmd = Command::new(path);
        self.apply_shotcut_env(&mut cmd);
        Some(cmd)
    }

    pub fn whisper_command(&self) -> Option<Command> {
        let path = self.info.whisper_cli_path.as_ref()?;
        let mut cmd = Command::new(path);
        self.apply_shotcut_env(&mut cmd);
        Some(cmd)
    }

    /// FFmpeg 6+ (including Shotcut's FFmpeg 9.0) replaced `-vsync 0` with `-fps_mode passthrough`.
    pub fn passthrough_fps_args(&self) -> [&'static str; 2] {
        if self.info.ffmpeg_major >= 6 {
            ["-fps_mode", "passthrough"]
        } else {
            ["-vsync", "0"]
        }
    }

    pub fn first_whisper_model(&self) -> Option<PathBuf> {
        self.info
            .whisper_models
            .first()
            .map(PathBuf::from)
            .filter(|p| p.exists())
            .or_else(|| {
                discover_whisper_models()
                    .into_iter()
                    .map(PathBuf::from)
                    .find(|p| p.exists())
            })
    }

    pub fn cache_root() -> PathBuf {
        let base = std::env::var("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .ok()
            .or_else(|| {
                std::env::var("HOME")
                    .ok()
                    .map(|h| PathBuf::from(h).join(".cache"))
            })
            .unwrap_or_else(std::env::temp_dir);
        let dir = base.join("refilm-studio");
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    pub fn proxy_dir() -> PathBuf {
        let dir = Self::cache_root().join("proxies");
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    pub fn media_cache_dir() -> PathBuf {
        let dir = Self::cache_root().join("media-cache");
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    pub fn is_path_in_shotcut(&self, p: &Path) -> bool {
        self.shotcut_dir
            .as_ref()
            .map(|r| p.starts_with(r))
            .unwrap_or(false)
    }
}
