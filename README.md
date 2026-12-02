# ReFilm

**Local-First, AI-Agent-Native Non-Linear Video Editor (NLE)**

ReFilm combines a native **Rust + WebGPU + Tauri desktop NLE** (**ReFilm Studio**) with an **agentic Python + FFmpeg + Remotion MCP editing pipeline** (built on [CutVoke](https://github.com/frankShan001/CutVoke)) so humans and external AI agents (Claude Code, Cursor, Codex, Antigravity, or any MCP client) collaborate on the exact same non-destructive, undoable timeline.

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Rust 2021](https://img.shields.io/badge/Rust-Workspace-orange?logo=rust&logoColor=white)](nle/Cargo.toml)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](pyproject.toml)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](nle/app/package.json)
[![MCP Ready](https://img.shields.io/badge/MCP-stdio%20%26%20Streamable%20HTTP-8A2BE2)](docs/mcp-setup.md)
[![FFmpeg](https://img.shields.io/badge/Engine-FFmpeg%20%2B%20wgpu-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org/)

---

## Table of Contents

- [Why ReFilm?](#why-refilm)
- [Architecture Overview](#architecture-overview)
- [Core Capabilities](#core-capabilities)
- [Repository Structure](#repository-structure)
- [Quick Start](#quick-start)
  - [1. ReFilm Agentic Pipeline & Web Workspace (Python + FFmpeg)](#1-refilm-agentic-pipeline--web-workspace-python--ffmpeg)
  - [2. ReFilm Studio Desktop NLE (Rust + Tauri + React 19)](#2-refilm-studio-desktop-nle-rust--tauri--react-19)
  - [3. Remotion Motion Graphic Overlays](#3-remotion-motion-graphic-overlays)
- [Connecting AI Agents (MCP)](#connecting-ai-agents-mcp)
- [MCP Tool Reference](#mcp-tool-reference)
- [ReFilm Studio CLI Reference](#refilm-studio-cli-reference)
- [Bundled LUT Presets & Interchange Formats](#bundled-lut-presets--interchange-formats)
- [Testing & Verification](#testing--verification)
- [License & Attribution](#license--attribution)

---

## Why ReFilm?

Traditional video editors require manual scrubbing, rough cutting, loudness leveling, and caption timing. Black-box cloud AI video generators return flat MP4 files that cannot be fine-tuned without re-generating from scratch.

ReFilm keeps every edit **local, declarative, auditable, and reversible**:

- **Shared Non-Destructive Timeline**: Agents and human editors mutate the same timeline through an atomic Command Bus with explicit leases, draft edit sessions, checkpoints, and unified undo/redo.
- **Visual Feedback Loop**: Agents inspect GPU-rendered viewport frames (`capture_viewport`) or 4×4 contact sheets with 9:16 safe zones (`render_preview_grid`) before committing or exporting.
- **Production Audio & Transcript Pipeline**: Built-in 48 kHz denoising (DeepFilterNet3 / FFmpeg `afftdn`), two-pass EBU R128 loudness normalization, sidechain music ducking, Silero VAD + verbatim ASR, and auditable smart-cut planning with click-free audio crossfades.
- **Zero Cloud Lock-In**: Runs completely locally on your hardware with Linux NVENC / VA-API GPU encoding detection and `libx264` fallback.

---

## Architecture Overview

ReFilm provides two tightly aligned layers in one repository:

```text
                ┌───────────────────────────────────────────────────────┐
                │   External AI Agents (Claude Code, Cursor, Codex,     │
                │   Antigravity, or any MCP Client)                     │
                └──────────────┬─────────────────────────┬──────────────┘
                               │ MCP (stdio)             │ MCP (stdio / Streamable HTTP /mcp)
                               ▼                         ▼
┌─────────────────────────────────────────┐   ┌──────────────────────────────────────────┐
│  ReFilm Studio  (nle/)                  │   │  ReFilm Agentic Pipeline & Web Workspace │
│  Native Rust + wgpu + Tauri v2 NLE      │   │  (src/cutvoke/refilm/ + apps/editor/)    │
│                                         │   │                                          │
│  ┌─────────────┐   ┌─────────────────┐  │   │  ┌────────────────────────────────────┐  │
│  │ refilm-mcp  │   │   refilm-cli    │  │   │  │ Compact 25-Tool MCP Router +       │  │
│  └──────┬──────┘   └────────┬────────┘  │   │  │ Streamable HTTP (/mcp) + SessionLog│  │
│         └─────────┬─────────┘           │   │  └──────────────────┬─────────────────┘  │
│                   ▼ Unix Socket IPC     │   │                     ▼                    │
│        ┌─────────────────────┐          │   │  ┌────────────────────────────────────┐  │
│        │  refilm-ipc         │          │   │  │ Audio Cleanup · Loudnorm · Ducking │  │
│        │  LiveSession        │          │   │  │ Silero VAD · ASR · Smart Cut Plan  │  │
│        └──────────┬──────────┘          │   │  │ 3D LUT Color · Preview Grid QA     │  │
│       ┌───────────┴───────────┐         │   │  │ Remotion Overlays · OTIO / FCPXML  │  │
│       ▼                       ▼         │   │  └──────────────────┬─────────────────┘  │
│ ┌────────────┐        ┌──────────────┐  │   │                     ▼                    │
│ │refilm-core │        │refilm-engine │  │   │  ┌────────────────────────────────────┐  │
│ │Command Bus │        │wgpu NV12 GPU │  │   │  │ CutVoke EditService + SQLite Store │  │
│ │Undo/Ckpts  │        │FFmpeg / cpal │  │   │  │ + React Web Editor (apps/editor/)  │  │
│ └─────┬──────┘        └──────┬───────┘  │   │  └────────────────────────────────────┘  │
│       └──────────┬───────────┘          │   └──────────────────────────────────────────┘
│                  ▼                      │
│   Tauri v2 + React 19 Desktop UI        │
│   (60fps Canvas Timeline, WebGL Monitor,│
│    Lumetri Scopes, Proposal Agent Dock) │
└─────────────────────────────────────────┘
```

---

## Core Capabilities

### ReFilm Studio (`nle/`)
- **Microsecond Timeline & Command Bus (`refilm-core`)**: Rational/microsecond time model (`TimeUs`), multi-track video/audio/subtitle timelines, atomic commands (`add_clip`, `split_clip`, `move_clip`, `trim_clip`, `remove_clip` with ripple, `set_clip_speed`, `update_transform`, `update_color`, `update_audio`, `set_keyframe`, `batch`), actor attribution (`Gui`, `Cli`, `AiAgent`), undo/redo stack, and named safety checkpoints.
- **GPU Compositor & Media Engine (`refilm-engine`)**: `wgpu` NV12 WGSL shader compositor (`composite.wgsl`), hardware-accelerated FFmpeg decoder with LRU frame cache, real-time `cpal` audio playback, luma/RGB video scopes, waveform peak & thumbnail strip caching, proxy generation, and MP4 export.
- **Live IPC, CLI & Native MCP (`refilm-ipc`, `refilm-cli`, `refilm-mcp`)**: Connect terminal scripts and AI agents directly to the running desktop GUI over `/tmp/refilm.sock` (or run `refilm` headlessly on `.refilm` project files).
- **Pro-Grade NLE Desktop Frontend (`nle/app/`)**: Neutral dark color-accurate UI (`dockview`, Radix UI, Framer Motion, Zustand), virtualized 60fps HTML5 Canvas timeline, WebGL Program Monitor, Lumetri Color & Scopes panels, Audio Mixer, Captions, and Proposal-First Agent Dock distinguishing human focus (`#6C7CFF`) from AI agent proposals (`#E5A04B`).

### ReFilm Agentic Pipeline (`src/cutvoke/refilm/`, `remotion/`, `resources/luts/`)
- **Compact 25-Tool MCP Surface + Progressive Discovery**: Reduces token overhead with 24 high-level ReFilm tools + `media_import`, plus `list_operations` and `describe_operation` to inspect every underlying timeline command on demand.
- **Collaboration Safety**: Explicit edit leases (`acquire_lease`, `release_lease`), draft edit sessions (`propose_edit_session`), append-only `session.json` op-log, and automatic rollback snapshots.
- **Streamable HTTP `/mcp` Transport**: Runs inside `refilm serve` on the same live SQLite store as the web editor UI, protected by localhost Host/Origin validation and optional Bearer token authentication (`REFILM_MCP_TOKEN`).
- **Automated 48 kHz Audio Pipeline**: Delay-compensated denoising via DeepFilterNet3 (`deep-filter -D --pf`), ClearerVoice mode, or FFmpeg `afftdn` fallback; two-pass linear EBU R128 loudness normalization (`-14` / `-16` LUFS) with optional `sidechaincompress` music ducking.
- **Verbatim ASR & Smart Cut Planner**: Silero VAD speech pre-segmentation, independent chunk transcription with word timestamps and ASR confidence metrics, auditable `cut_plan.json` (flagging silences, fillers, gibberish, and repeated takes), and non-destructive cut application with 20–40 ms audio crossfades.
- **Color Grading & Visual QA**: Typed FFmpeg color grading (`lut3d` tetrahedral, `eq`, `curves`, `colorbalance`), 4 bundled MIT-licensed `.cube` LUTs, validated `xfade` chains, 4×4 PNG preview contact sheets (MCP `ImageContent`) with 9:16 safe zones, and post-render `verify_export` QC gating (`ffprobe`, full decode, loudness audit, black/freeze-frame detection).
- **Transparent Remotion Overlays & Interchange**: Render 9:16 and 16:9 ProRes 4444 (`yuva444p10le`) and VP9 alpha (`yuva420p`) motion graphics (`ShortsCaptions`, `LowerThird`, `CalloutCard`), reading-speed-constrained multilingual caption translation, and timeline export to `.otio`, `.fcpxml` (1.10), and `.srt`.

---

## Repository Structure

```text
refilm/
├── nle/                            # Native Rust + Tauri desktop NLE (ReFilm Studio)
│   ├── Cargo.toml                  # Rust workspace definition
│   ├── README.md                   # ReFilm Studio architecture & crate guide
│   ├── crates/
│   │   ├── refilm-core/            # Timeline model, Command Bus, undo/redo, checkpoints
│   │   ├── refilm-engine/          # wgpu NV12 compositor, FFmpeg decode/export, cpal audio, scopes
│   │   ├── refilm-ipc/             # Unix socket JSON-RPC LiveSession bridge
│   │   ├── refilm-cli/             # Terminal controller (`refilm`) for live IPC or headless files
│   │   ├── refilm-mcp/             # Native Rust MCP stdio server for ReFilm Studio
│   │   └── refilm-bench/           # 3-layer compositing & decode benchmark harness
│   ├── app/                        # Tauri v2 + React 19 + TypeScript studio frontend
│   └── antigravity/                # Agent workflow skill (SKILL.md) & Studio MCP config
├── src/cutvoke/
│   ├── refilm/                     # ReFilm Python MCP harness & media pipeline
│   │   ├── mcp_tools.py            # Compact 24-tool ReFilm router + progressive discovery
│   │   ├── http_mcp.py             # Streamable HTTP (/mcp) JSON-RPC 2.0 transport
│   │   ├── session_log.py          # Append-only session.json op-log, snapshots & draft sessions
│   │   ├── media_probe.py          # Typed ffprobe, waveform extraction & Linux HW encoder probe
│   │   ├── audio_pipeline.py       # 48 kHz denoise, two-pass EBU R128 loudnorm & ducking
│   │   ├── transcript_engine.py    # Silero VAD, verbatim ASR & smart cut planner
│   │   ├── color_and_transitions.py# Typed FFmpeg color grading, .cube LUTs & xfade validation
│   │   ├── visual_qa.py            # 4x4 preview contact sheets, export & verify_export QC gate
│   │   └── remotion_and_captions.py# ProRes 4444 / VP9 alpha overlays, translation & OTIO/FCPXML
│   ├── domain/                     # Core timeline model, rational timing & command protocol
│   ├── editing/                    # EditService, captions, keyframes & effect modules
│   ├── rendering/                  # FFmpeg render graph, preview cache & export workers
│   ├── storage/                    # SQLite project store & signed resource packs
│   └── interfaces/                 # CLI (`refilm`), HTTP API (`refilm serve`) & MCP (`refilm-mcp`)
├── apps/
│   ├── editor/                     # React 19 browser timeline workspace (redesigned studio layout)
│   └── desktop/                    # Electron desktop packaging shell
├── remotion/                       # React 19 + Remotion 4 transparent overlay templates
├── resources/luts/                 # Bundled MIT-licensed 3D .cube LUTs + manifest.json
├── effects/                        # Parameterized community transition & VFX packs
├── tests/
│   └── refilm/                     # End-to-end Phase 1–4 ReFilm acceptance & unit tests
├── docs/                           # MCP setup, integration guides & design documentation
├── .mcp.json                       # Preconfigured stdio + Streamable HTTP MCP config
└── pyproject.toml                  # Python package definition (`refilm`, `refilm-mcp` entrypoints)
```

---

## Quick Start

### Prerequisites

- **FFmpeg & FFprobe** (6.1+ recommended with `libx264`, `aac`, `xfade`, `lut3d`, `loudnorm`, `sidechaincompress`; optional `h264_nvenc`, `h264_vaapi`, `prores_ks`, `libvpx-vp9`)
- **Python 3.10+** (for the ReFilm agentic pipeline & web editor backend)
- **Node.js 22+** & npm (for `nle/app`, `apps/editor`, and `remotion`)
- **Rust toolchain (cargo / rustc)** + Tauri v2 OS dependencies (for building ReFilm Studio in `nle/`)

---

### 1. ReFilm Agentic Pipeline & Web Workspace (Python + FFmpeg)

```bash
# Create virtual environment and install ReFilm with dev tools
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -e ".[dev]"

# Verify FFmpeg filters, GPU encoders, Node 22+, and optional accelerators
.venv/bin/refilm doctor --json

# Start the local web editor UI + Streamable HTTP /mcp server
.venv/bin/refilm serve --host 127.0.0.1 --port 8787
```

- **Web Editor UI**: `http://127.0.0.1:8787`
- **Streamable HTTP MCP**: `http://127.0.0.1:8787/mcp`

Optional extras can be installed as needed:

```bash
.venv/bin/pip install -e ".[asr]"         # faster-whisper + OpenCC
.venv/bin/pip install -e ".[separation]"  # Demucs audio stem separation
.venv/bin/pip install -e ".[person]"      # MediaPipe person segmentation
.venv/bin/pip install -e ".[graphics]"    # ModernGL shader effects
```

Optional Bearer token authentication for `/mcp`:

```bash
export REFILM_MCP_TOKEN="your-local-secret"
.venv/bin/refilm serve --host 127.0.0.1 --port 8787
```

To develop or rebuild the browser editor frontend (`apps/editor/`):

```bash
cd apps/editor
npm install
npm run dev      # Vite dev server
npm run build    # Production bundle
```

---

### 2. ReFilm Studio Desktop NLE (Rust + Tauri + React 19)

```bash
# Build all Rust workspace crates (core, engine, ipc, cli, mcp, bench)
cd nle
cargo build --release --workspace

# Run the desktop frontend in browser preview mode
cd app
npm install
npm run dev

# Or launch the full native Tauri v2 desktop app (connects to Rust GPU engine)
npm run tauri dev
```

See [nle/README.md](nle/README.md) and [nle/app/README.md](nle/app/README.md) for Linux system library dependencies, architecture details, and keyboard shortcuts.

---

### 3. Remotion Motion Graphic Overlays

```bash
cd remotion
npm install

# Preview templates interactively in Remotion Studio
npm run studio

# Render transparent overlays directly
npm run render:prores   # ProRes 4444 alpha (yuva444p10le)
npm run render:vp9      # VP9 alpha WebM (yuva420p)
```

Without `remotion/node_modules`, the Python tool `remotion_render_overlay` automatically falls back to deterministic RGBA ProRes 4444 / VP9 alpha rendering via FFmpeg/Pillow. See [remotion/README.md](remotion/README.md).

---

## Connecting AI Agents (MCP)

ReFilm ships with ready-to-use MCP configuration files for both backends (full setup instructions in [docs/mcp-setup.md](docs/mcp-setup.md)):

### Python Agentic Pipeline (`.mcp.json`)

```json
{
  "mcpServers": {
    "refilm-stdio": {
      "command": ".venv/bin/refilm-mcp",
      "args": ["--worker"],
      "env": {
        "REFILM_MCP_COMPACT": "1"
      }
    },
    "refilm-http": {
      "type": "http",
      "url": "http://127.0.0.1:8787/mcp"
    }
  }
}
```

> **Note:** If registering `.mcp.json` globally outside the repository root, replace `.venv/bin/refilm-mcp` with the absolute path to your virtual environment's `refilm-mcp` binary.

### Native ReFilm Studio Desktop App (`nle/antigravity/mcp.json`)

```json
{
  "mcpServers": {
    "refilm-studio": {
      "command": "./nle/target/release/refilm-mcp"
    }
  }
}
```

The native `refilm-mcp` binary connects over Unix socket IPC (`/tmp/refilm.sock`, configurable via `REFILM_IPC_SOCKET`) to the running Tauri desktop app so edits appear live in the GUI and remain undoable with `Ctrl+Z`.

---

## MCP Tool Reference

### Python Agentic Pipeline (25 Compact Tools when `REFILM_MCP_COMPACT=1`)

| Category | Tools |
| :--- | :--- |
| **Project & Collaboration** | `project_open`, `project_state`, `project_undo`, `project_redo`, `acquire_lease`, `release_lease`, `propose_edit_session` |
| **Media & Timeline** | `media_import`, `probe_media`, `extract_waveform`, `timeline_edit` |
| **Audio Engineering** | `audio_clean`, `audio_normalize_and_duck` |
| **Transcript & Smart Cuts** | `transcribe_verbatim`, `plan_smart_cuts`, `apply_cut_plan` |
| **Color, QA & Export** | `color_grade`, `render_preview_grid`, `export_video`, `verify_export` |
| **Motion Graphics & Delivery** | `remotion_render_overlay`, `translate_captions`, `export_interchange` |
| **Progressive Discovery** | `list_operations`, `describe_operation` |

### Native ReFilm Studio (`nle/crates/refilm-mcp`)

| Tool | Purpose |
| :--- | :--- |
| `get_timeline_state` | Inspect project settings, media bin, tracks, clips, keyframes, markers, playhead, and selection |
| `capture_viewport` | Render and return the GPU-composited PNG frame at a target timecode (or current playhead) |
| `import_media` | Probe and import local video, audio, or image assets into the live Media Bin |
| `dispatch_edit` | Execute any atomic Command Bus edit (`add_clip`, `split_clip`, `move_clip`, `trim_clip`, `remove_clip`, `set_clip_speed`, `update_transform`, `update_color`, `update_audio`, `set_keyframe`, `add_marker`, `set_playhead`, `set_selection`, `batch`) |
| `create_checkpoint` / `restore_checkpoint` | Save and restore named timeline snapshots around multi-step AI edits |
| `undo` / `redo` | Step backward or forward on the shared human + agent undo stack |
| `export_video` | Export the live timeline to MP4 with configurable CRF and preset |

---

## ReFilm Studio CLI Reference

The Rust CLI (`nle/target/release/refilm`) controls either the live GUI over IPC (`/tmp/refilm.sock`) or a headless `.refilm` file via `--project <path>`, with `--json` output for scripting:

```bash
refilm ping
refilm project new edit.refilm --name "Launch Cut"
refilm --project edit.refilm media import clip.mp4 --proxy
refilm --project edit.refilm clip add ...
refilm --project edit.refilm playhead 00:00:12.500
refilm --project edit.refilm checkpoint save before_ai_grade
refilm --project edit.refilm inspect frame --time 4.5s --out preview.png
refilm --project edit.refilm render --out final.mp4 --crf 18 --preset fast
```

---

## Bundled LUT Presets & Interchange Formats

### Bundled `.cube` 3D LUTs (`resources/luts/`)
All four bundled LUTs are MIT-licensed and registered in [resources/luts/manifest.json](resources/luts/manifest.json):

| ID | Name | Category |
| :--- | :--- | :--- |
| `kodak_warm_2383` | Kodak Warm 2383 | `film` |
| `teal_orange_cinema` | Teal & Orange Cinema | `cinema` |
| `neutral_log_rec709` | Neutral Log to Rec.709 | `technical` |
| `clean_editorial_bw` | Clean Editorial B&W | `monochrome` |

### Timeline Interchange
`export_interchange` exports timelines to:
- **OpenTimelineIO** (`.otio`)
- **Final Cut Pro XML 1.10** (`.fcpxml`)
- **SubRip Subtitles** (`.srt`)

---

## Testing & Verification

Run each verification suite from the repository root:

```bash
# 1. ReFilm Python end-to-end tests (Phases 1–4)
.venv/bin/pytest tests/refilm/ -v

# 2. Native Rust NLE workspace tests (core timeline + GPU NV12 compositor/scopes/waveforms)
cd nle && cargo test --workspace && cd ..

# 3. Frontend TypeScript checks (ReFilm Studio & Web Editor)
cd nle/app && npx tsc --noEmit && cd ../..
cd apps/editor && npm run typecheck && npm run i18n:check && cd ../..

# 4. Repository layering & hygiene checks
PYTHONPATH=src .venv/bin/python tools/verify/check_layering.py
PYTHONPATH=src .venv/bin/python tools/verify/check_repository_layout.py
```

---

## License & Attribution

ReFilm is released under the [MIT License](LICENSE).

The Python timeline engine, effect catalog, and web editor base in `src/cutvoke/` and `apps/` build upon the MIT-licensed [CutVoke](https://github.com/frankShan001/CutVoke) project (`Copyright (c) 2026 frankShan001`). See [LICENSE](LICENSE) for full terms.
