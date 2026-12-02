# ReFilm Studio — Collaborative Human + Agent NLE Frontend

## Design Rationale
ReFilm Studio is built around a single principle: **pro-grade NLE density without AI-dashboard gimmicks**.

- **5-Step Neutral Surface Ladder**: `#0E0F11` (app backdrop / matte) through `#2A2D33` (floating menus & modals) keeps color grading accurate and eliminates eye fatigue. Text stays off pure white (`#E6E8EB` primary, `#9AA0A9` secondary, `#6B717B` tertiary).
- **Strict Human vs. Agent Semantic Split**: Electric blue-violet (`#6C7CFF`) is reserved exclusively for human focus, selection outlines, playhead, and primary actions. Warm amber (`#E5A04B`) is reserved exclusively for AI agent activity, rounded-square agent avatars, dashed ghost proposals, and lock overlays. They are never mixed.
- **Unified Command Bus**: Both GUI interactions and MCP agent tools mutate the same OpenTimelineIO-like project document through `executeCommandBus`. Every edit carries actor attribution, respects human-placed track/clip/range locks, and shares one undo/redo stack.
- **Proposal-First Collaboration**: Agents default to Proposal mode—staging dashed amber ghost hunks directly on the Canvas timeline. Editors can A/B compare in the Program Monitor, accept hunk-by-hunk, or switch an agent to Direct mode where multi-step edits land as a single grouped undo step.
- **Canvas-First 60fps Timeline**: Tracks, waveforms, keyframes, locks, collaborator ghost playheads, and proposal diffs are rendered on a virtualized HTML5 Canvas—never DOM-per-clip—so 100+ clips and 20+ tracks stay responsive.

## Layout Wireframe
```text
+---------------------------------------------------------------------------------------------------+
| [Rf v] Launch_Film_v04_Cut  [Undo][Redo]   [Edit|Cut|Color|Audio|Captions|Agent]   (AR)[AG][CC] [Share] [Export] |  40px
+----------------------+-------------------------------------------+--------------------+-----------+
| Media|FX|Tr|Titles   |                                           | Inspector          | Agent Dock|
| [Search...] [Grid]   |             Program Monitor               | Video|Audio|Color  | [AG][Prop]|
| [All][A-Roll][B-Roll]|        +-------------------------+        | > Transform        | Chat|Hist |
| +-------+ +-------+  |        |  Active Video + Captions|        |   Pos X  [ 0 px]<> | > Plan    |
| | 00:14 | | 00:11 |  |        |  On-canvas Transform Box|        |   Pos Y  [ 0 px]<> |  [x] Read |
| +-------+ +-------+  |        +-------------------------+        |   Scale  [100 %]<> |  [x] Scan |
| [CC][Faces]     [+]  |  00:00:06:12  [ [ ] ]  |< < [>] > >|  Fit |   Rot    [ 0.0°]<> |  [x] Stage|
+---+------------------+-------------------------------------------+--------------------+           |
| V | [Mag][Ovr|Rip|Ins] [+V][+A][M] [Split][Ask Agent]   [- === +]                     | [Chips]   |
| C +-------------+---------------------------------------------------------------------+ [Prompt..] |
| B | V2 [M][S][L]|              [==== B003_Desk_Overhead (0.8x)(FX) ====]              |   [Send]  |
| N | V1 [M][S][L]| [== A001_Studio_Intro ==][== SCR_Walkthrough ==][== A002_Outro ==]  |           |
| Y | S1 [M][S][L]|    [Title]   [--- PROPOSED CAPTION (dashed amber) ---]              |           |
| U | A1 [M][S][L]| [~~~~~ A001 DX ~~~~~][~~~~~ SCR DX ~~~~~][~~~~~ A002 DX ~~~~~]      |           |
| H | A2 [M][S][L]| [~~~~~~~~~~~~~~~~~~ Ambient_Pulse_118bpm ~~~~~~~~~~~~~~~~~~~~]      |           |
| Z |             |             [ AG Proposal | 1/2 | Compare: B | Reject | Accept All ]|           |
+---+-------------+---------------------------------------------------------------------+-----------+
| CPU 1.8ms · Proxies ON · Cache Ready                         1920x1080 · 30fps · MCP: 2 live · Cmd+P |  24px
+---------------------------------------------------------------------------------------------------+
```

## Architecture
- `src/tokens.css` — 5-step dark + light-theme-ready CSS variables, 4px grid, typography, motion tokens.
- `src/components/ui/` — Accessible Radix UI + Framer Motion primitives (`Button`, `IconButton`, `Tooltip`, `ScrubInput`, `Slider`, `Timecode`, `CollaboratorAvatar`, `Chip`, `ToastStack`, `ReviewBar`, `CommandPalette`).
- `src/engine/commandBus.ts` — Typed Command Bus bridging Tauri Rust IPC (`dispatch_command`) and an in-memory OTIO-like reducer for instant browser preview/testing, with lock enforcement.
- `src/engine/mockAgent.ts` — Streaming mock agent producing live plan checklists, collapsible MCP tool transcripts, and reviewable timeline proposals.
- `src/mcp/mcpServerStub.ts` — MCP tool registry (`get_project`, `get_timeline`, `get_clip`, `get_transcript`, `search_media`, `add_clip`, `move_clip`, `trim_clip`, `split_clip`, `delete_clip`, `set_property`, `add_effect`, `add_marker`, `add_caption_track`, `create_proposal`, `apply_proposal`, `render_preview`, `export`, `get_frame`, `get_waveform`).

## Connecting AI Agents (MCP)
Open **MCP status** in the bottom status bar or click any agent avatar in the top bar to open **Connect Agent**.

### Claude Code
```json
{
  "mcpServers": {
    "refilm-studio": {
      "command": "refilm-mcp",
      "args": ["--endpoint", "ws://127.0.0.1:4891/mcp"]
    }
  }
}
```

### Codex
```toml
[mcp_servers.refilm_studio]
command = "refilm-mcp"
args = ["--endpoint", "ws://127.0.0.1:4891/mcp"]
```

### Antigravity
```json
{
  "mcpServers": {
    "refilm": {
      "command": "refilm-mcp",
      "args": ["--stdio", "--socket", "/tmp/refilm-studio.sock"]
    }
  }
}
```

## Shortcut Map (Rebindable via `Cmd/Ctrl+P` -> Shortcuts)
| Action | Shortcut | Action | Shortcut |
|---|---|---|---|
| Play / Pause | `Space` | Select Tool | `V` |
| Shuttle Reverse / Stop / Forward | `J` / `K` / `L` | Razor Tool | `C` |
| Step 1 Frame / 5 Frames | `Left`/`Right` (+`Shift`) | Ripple / Roll Tool | `B` / `N` |
| Mark In / Mark Out | `I` / `O` | Slip / Slide Tool | `Y` / `U` |
| Split Clip at Playhead | `Cmd/Ctrl+K` | Hand / Zoom / Text | `H` / `Z` / `T` |
| Undo / Redo | `Cmd/Ctrl+Z` / `Shift+Z` | Fit Timeline | `\` |
| Add Marker | `M` | Command Palette | `Cmd/Ctrl+P` |
| Ripple Delete | `Shift+Delete` | Toggle Agent Dock | `Cmd/Ctrl+.` |
