# ReFilm Studio

From the repository root, run `./nle/studio` to launch the desktop editor. It builds on first use. Use `./nle/studio --build` after changing the source, `--dev` for hot reload, or `--web` for a local browser preview. See the [Linux prerequisites](../README.md#building--running).

## Make a first cut

1. Try the editable [Alpine Escape project](DEMO.md) or start a blank project with **Ctrl N**.
2. Choose **Import** or drag media into the library.
3. Preview a source. Use **I** and **O** to select the part to insert.
4. Drag clips onto the timeline. Drag an edge to trim or press **Ctrl K** to split at the playhead.
5. Select a clip to change framing, speed, sound or color in the inspector.
6. Save the project with **Ctrl S**. Keep the original media available. A `.refilm` file stores edits and references to media.
7. Open **Export** with **Ctrl E**. Check the range, format and resolution before rendering.

Press **Space** to play or pause. Use **J**, **K**, **L** to shuttle, **←** or **→** to step one frame and **Shift** with either arrow to move ten. **M** adds a marker. **S** toggles snapping. **Shift Delete** closes a gap after deleting. **Ctrl Z** undoes an edit and **Ctrl Shift Z** redoes it. **?** shows shortcuts and **Ctrl P** finds commands.

Desktop uses the local media engine. Local transcription needs a detected Shotcut bundle with `whisper-cli` and a GGML model, for example under `~/.cache/refilm/whisper`. Browser projects use local browser storage. The browser offers MP4 or WebM according to encoder support.

## AI Assist

Open **AI Assist** with **Ctrl .**. Keep **Automatic edits** off to inspect a summary, compare versions, and apply or dismiss the whole edit. A change to the underlying cut invalidates a stale proposal. An applied batch is one undo step.

- **Quick edits** builds a rough cut, closes gaps or adds short audio fades locally. No model or credits are involved. Select a soundtrack with a detailed waveform to enable **Cut to music**.
- **Ask AI** builds a compact prompt from the brief and up to 160 available visual sources. The table contains names and durations. Check filenames for private information. Copy and paste works in both versions. On desktop, installed and signed-in T3 Code or Codex clients can return a shot list directly. These requests use the selected account. The client may add its own context. T3 requires an explicit [provider and model](src-tauri/planners.json) and ReFilm never retries with another account.
- **Generate video** uses a separate Google API account for [Gemini Omni](https://aistudio.google.com/docs/omni). Desktop reads `GEMINI_API_KEY` at launch. Sending a prompt can incur charges. A T3 subscription does not enable this API. You can also import a finished clip from any video generator.
- **Connect apps** gives the local bridge status and copyable configuration for [Antigravity](https://antigravity.google/docs/mcp/), [Codex](https://developers.openai.com/codex/mcp/) or [Claude Code](https://code.claude.com/docs/en/mcp). Register the displayed command in the chosen app and keep ReFilm desktop open. See the [MCP workflow](../antigravity/SKILL.md).

Only enable automatic edits for a trusted connected app. It can change the timeline, undo, redo, restore checkpoints and export a new file directly. Turning this on does not start a model request.

## Development

Run these checks from `nle/app` with dependencies installed. Use `REFILM_CHROME=chrome npm run test:e2e` for an installed Chrome or install Playwright Chromium.

```sh
npm run check
npm test
npm run test:e2e
npm run build
(cd src-tauri && cargo test --locked)
(cd .. && cargo test --workspace --locked)
```

The canvas timeline and the surrounding controls share [theme tokens](src/tokens.css) in both light and dark modes. Inter and JetBrains Mono ship locally. [Studio design guidance](../../DESIGN.md) covers spacing, typography, controls and track colors.
