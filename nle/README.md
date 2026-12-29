# ReFilm Studio (`nle/`)

Native Rust + WebGPU + Tauri v2 desktop Non-Linear Video Editor (NLE) engineered for real-time playback, deterministic Command Bus editing, and live AI agent control over Unix socket IPC and MCP.

## Workspace Crates

| Crate | Path | Responsibility |
| :--- | :--- | :--- |
| **`refilm-core`** | [`crates/refilm-core/`](crates/refilm-core/) | Microsecond timeline data model (`TimeUs`), multi-track video/audio/subtitle structures, transforms, color grading, keyframes, markers, atomic Command Bus (`dispatch`, `undo`, `redo`), actor attribution (`Gui`, `Cli`, `AiAgent`), activity log, and named checkpoints. |
| **`refilm-engine`** | [`crates/refilm-engine/`](crates/refilm-engine/) | `wgpu` NV12 WGSL shader compositor (`composite.wgsl`), hardware-accelerated FFmpeg frame decoder with LRU cache (`FrameDecoder`), live `cpal` audio playback (`AudioEngine`), luma/RGB video scopes (`VideoScopes`), media probing & proxy generation, waveform peak / thumbnail strip cache (`MediaCache`), playback controller, and MP4 export. |
| **`refilm-ipc`** | [`crates/refilm-ipc/`](crates/refilm-ipc/) | Async Unix domain socket JSON-RPC server (`LiveSession`, default `/tmp/refilm.sock`, override with `REFILM_IPC_SOCKET`) bridging the Tauri GUI, `refilm-cli`, and `refilm-mcp` to one live `ProjectStore` + `Compositor`. |
| **`refilm-cli`** | [`crates/refilm-cli/`](crates/refilm-cli/) | Terminal controller (`refilm`) supporting both live GUI IPC and headless `.refilm` project files (`ping`, `project`, `media`, `track`, `clip`, `playhead`, `undo`, `redo`, `checkpoint`, `inspect`, `render`) with `--json` output. |
| **`refilm-mcp`** | [`crates/refilm-mcp/`](crates/refilm-mcp/) | Native stdio MCP server with 18 tools to look at the cut, control playback and panels, edit clips, wait for approval and export. Run `refilm-mcp --tools` for the list or see the [tool reference](../README.md#mcp-tool-reference). |
| **`refilm-bench`** | [`crates/refilm-bench/`](crates/refilm-bench/) | 3-layer compositing and frame decode benchmark harness. |

## Desktop Frontend (`app/`)

The React 19 and Tauri editor opens with an editable sample reel. Source and Program monitors sit above the project panel, tool strip and a multitrack timeline with filmstrips, waveforms and titles. Editing, Color, Effects, Audio and Captions workspaces arrange the panels for each task. **Agent control** connects other agents over MCP. **AI Assist** offers local quick edits, a shot list and video generation.

See the [editor guide](app/README.md) for the first cut, shortcuts, approval workflow, account use and tests.

## Building & Running

### System Dependencies (Ubuntu / Debian / Kubuntu)

```bash
sudo apt-get install -y \
  build-essential pkg-config ffmpeg libssl-dev \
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

Install Node.js with npm and a current stable Rust toolchain. Run from the **repository root**.

```bash
./nle/studio           # Launch, building first if needed
./nle/studio --build   # Rebuild after source changes
./nle/studio --dev     # Desktop with hot reload
./nle/studio --web     # Local browser preview
```

The launcher builds the native CLI, MCP bridge and desktop editor. Keep the adjacent `reel/` media directory with the desktop binary. Use **Window → Agent control (MCP)** to copy the absolute bridge command and check the listener. The local `REFILM_IPC_SOCKET` setting must match for both processes.

### Run Benchmarks

```bash
cd nle
cargo run --release -p refilm-bench
```

## AI Agent Integration (`antigravity/`)

- [`antigravity/SKILL.md`](antigravity/SKILL.md): Compact queries, revision checks, approval and automatic editing.
- [`antigravity/mcp.json`](antigravity/mcp.json): MCP server entry pointing to `./nle/target/release/refilm-mcp`.
