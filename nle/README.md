# ReFilm Studio (`nle/`)

Native Rust + WebGPU + Tauri v2 desktop Non-Linear Video Editor (NLE) engineered for real-time playback, deterministic Command Bus editing, and live AI agent control over Unix socket IPC and MCP.

## Workspace Crates

| Crate | Path | Responsibility |
| :--- | :--- | :--- |
| **`refilm-core`** | [`crates/refilm-core/`](crates/refilm-core/) | Microsecond timeline data model (`TimeUs`), multi-track video/audio/subtitle structures, transforms, color grading, keyframes, markers, atomic Command Bus (`dispatch`, `undo`, `redo`), actor attribution (`Gui`, `Cli`, `AiAgent`), activity log, and named checkpoints. |
| **`refilm-engine`** | [`crates/refilm-engine/`](crates/refilm-engine/) | `wgpu` NV12 WGSL shader compositor (`composite.wgsl`), hardware-accelerated FFmpeg frame decoder with LRU cache (`FrameDecoder`), live `cpal` audio playback (`AudioEngine`), luma/RGB video scopes (`VideoScopes`), media probing & proxy generation, waveform peak / thumbnail strip cache (`MediaCache`), playback controller, and MP4 export. |
| **`refilm-ipc`** | [`crates/refilm-ipc/`](crates/refilm-ipc/) | Async Unix domain socket JSON-RPC server (`LiveSession`, default `/tmp/refilm.sock`, override with `REFILM_IPC_SOCKET`) bridging the Tauri GUI, `refilm-cli`, and `refilm-mcp` to one live `ProjectStore` + `Compositor`. |
| **`refilm-cli`** | [`crates/refilm-cli/`](crates/refilm-cli/) | Terminal controller (`refilm`) supporting both live GUI IPC and headless `.refilm` project files (`ping`, `project`, `media`, `track`, `clip`, `playhead`, `undo`, `redo`, `checkpoint`, `inspect`, `render`) with `--json` output. |
| **`refilm-mcp`** | [`crates/refilm-mcp/`](crates/refilm-mcp/) | Native stdio MCP server exposing `get_timeline_state`, `capture_viewport` (PNG frame inspection), `import_media`, `dispatch_edit`, `create_checkpoint`, `restore_checkpoint`, `undo`, `redo`, and `export_video`. |
| **`refilm-bench`** | [`crates/refilm-bench/`](crates/refilm-bench/) | 3-layer compositing and frame decode benchmark harness. |

## Desktop Frontend (`app/`)

`nle/app/` is a Tauri v2 + React 19 + TypeScript studio workspace featuring:
- Virtualized 60fps HTML5 Canvas timeline (`TimelineCanvas`)
- WebGL Program Monitor (`WebGLMonitorCanvas`)
- Dockable studio panels (`dockview`, Radix UI, Framer Motion, Zustand): Project Bin, Source/Program Monitors, Inspector, Effect Controls, Effects Browser, Lumetri Color & Scopes, Audio Mixer, Captions, History/Activity, and Proposal-First Agent Dock.

See [app/README.md](app/README.md) for the UI design tokens, layout wireframe, and keyboard shortcut map.

## Building & Running

### System Dependencies (Ubuntu / Debian / Kubuntu)

```bash
sudo apt-get install -y \
  build-essential pkg-config ffmpeg \
  libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libasound2-dev
```

### Build & Test Rust Crates

```bash
cd nle
cargo test --workspace
cargo build --release --workspace
```

Compiled binaries are placed in `nle/target/release/`:
- `refilm` (`refilm-cli`)
- `refilm-mcp` (`refilm-mcp`)
- `refilm-bench` (`refilm-bench`)

### Launch Desktop App

```bash
cd nle/app
npm install
npm run tauri dev     # Full native Tauri + Rust GPU engine
# or:
npm run dev           # Frontend-only Vite preview (with in-memory command bus reducer)
```

### Run Benchmarks

```bash
cd nle
cargo run --release -p refilm-bench
```

## AI Agent Integration (`antigravity/`)

- [`antigravity/SKILL.md`](antigravity/SKILL.md): Recommended inspect -> checkpoint -> viewport-verify -> dispatch -> export editing workflow.
- [`antigravity/mcp.json`](antigravity/mcp.json): MCP server entry pointing to `./nle/target/release/refilm-mcp`.
