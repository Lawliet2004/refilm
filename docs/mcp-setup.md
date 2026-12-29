# ReFilm MCP & Desktop Setup

ReFilm exposes two MCP servers depending on which runtime you are driving:

1. **ReFilm Agentic Pipeline (`refilm-mcp` / Streamable HTTP `/mcp`)** — Python + FFmpeg + Remotion backend with 25 compact high-level tools + progressive discovery (`list_operations`, `describe_operation`).
2. **ReFilm Studio (`nle/crates/refilm-mcp`)** — Native Rust stdio MCP server connected over Unix socket IPC (`/tmp/refilm.sock`) to the live Tauri + WebGPU desktop NLE.

---

## 1. Python Agentic Pipeline & Web Editor

### Quick Start (Linux)

1. Create the Python environment once, from the repository root. Both `refilm-*` entries below need it:
   ```bash
   python3 -m venv .venv && .venv/bin/pip install -e .
   ```

2. Verify environment dependencies (Python, Node 22+, FFmpeg codecs/filters, GPU encoders, DeepFilterNet3, React UI):
   ```bash
   .venv/bin/refilm doctor --json
   ```

3. Launch the local timeline web UI + Streamable HTTP `/mcp` server on the same live SQLite store:
   ```bash
   .venv/bin/refilm serve --host 127.0.0.1 --port 8787
   ```
   - Web UI: `http://127.0.0.1:8787`
   - Streamable HTTP MCP: `http://127.0.0.1:8787/mcp`

4. Optional Bearer token protection for `/mcp`:
   ```bash
   export REFILM_MCP_TOKEN="your-local-secret"
   .venv/bin/refilm serve --host 127.0.0.1 --port 8787
   ```

### Registering with Claude Code, Cursor, Codex & Antigravity

The repository root includes `.mcp.json` preconfigured with both transports:

- **stdio** (`refilm-stdio`): launches `.venv/bin/refilm-mcp --worker` with `REFILM_MCP_COMPACT=1` (25 compact high-level tools: 24 ReFilm tools + `media_import`, plus `list_operations` / `describe_operation`).
- **Streamable HTTP** (`refilm-http`): connects to `http://127.0.0.1:8787/mcp` so external agents edit the live timeline while you watch and collaborate in the browser UI. This entry can only connect while `refilm serve` from step 3 is running. Otherwise your client reports a refused connection, which is harmless.

> **Path note:** If your MCP client loads configuration globally outside the repository working directory, replace `.venv/bin/refilm-mcp` with the absolute path to your virtual environment binary.

---

## 2. Native ReFilm Studio Desktop NLE (`nle/`)

1. Start the desktop editor from the repository root. The first launch builds the editor and its MCP server:
   ```bash
   ./nle/studio
   ```
2. Register the server with your agent. **Window → Agent control (MCP)** in the editor shows these with the absolute path filled in:
   ```bash
   claude mcp add --scope user --transport stdio refilm-studio -- "$PWD/nle/target/release/refilm-mcp"
   codex mcp add refilm-studio -- "$PWD/nle/target/release/refilm-mcp"
   ```
   Agents started in this repository can use the `refilm-studio` entry in `.mcp.json`. For other clients, add the `nle/antigravity/mcp.json` entry with an absolute path.
3. Ask the agent to read the timeline. The editor's status bar shows its name.

The server and the editor meet at `/tmp/refilm.sock`. Set `REFILM_IPC_SOCKET` for both to use another socket. The socket accepts only your user account.

Edits from agents wait for approval until you turn on **Automatic edits** in Agent control. Agents cannot turn it on. See the [tool reference](../README.md#native-refilm-studio-nlecratesrefilm-mcp).

---

## Optional Accelerators

- **DeepFilterNet3** (48 kHz delay-compensated denoising): install `deep-filter` onto `PATH` (`cargo install deep-filter-cli` or release binary). Without it, `audio_clean` falls back cleanly to 48 kHz FFmpeg `afftdn`.
- **Remotion CLI** (React motion graphics renderer):
  ```bash
  cd remotion && npm install
  ```
  Without `remotion/node_modules`, `remotion_render_overlay` falls back to deterministic RGBA ProRes 4444 (`yuva444p10le`) / VP9 alpha (`yuva420p`) overlay rendering.
