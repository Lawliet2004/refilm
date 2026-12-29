# ReFilm Studio

From the repository root, run `./nle/studio` to launch the desktop editor. It builds on first use. Use `./nle/studio --build` after changing the source, `--dev` for hot reload, or `--web` for a local browser preview. See the [Linux prerequisites](../README.md#building--running).

## Make a first cut

**Getting started** at the lower right walks through the same steps inside the editor.

1. Try the editable [Alpine Escape project](DEMO.md) or start a blank project with **Ctrl N**.
2. Choose **Import** or drag media into the library.
3. Click a source to open it in the Source monitor. Use **I** and **O** to select the part to insert.
4. Drag clips onto the timeline. Drag an edge to trim or press **Ctrl K** to split at the playhead.
5. Select a clip to change framing, speed, sound or color in **Effect Controls**. Drag a blue value sideways or click it to type.
6. Drag a transition or color look from **Effects** onto a clip. It lands on the clip edge nearest the pointer.
7. Save the project with **Ctrl S**. Keep the original media available. A `.refilm` file stores edits and references to media.
8. Open **Export** with **Ctrl E**. Check the range, format and resolution before rendering.

Workspaces at the top arrange the panels for editing, color, effects, audio or captions. Drag the gaps between panels to resize them. **Window → Reset layout** restores the sizes.

Press **Space** to play or pause. Use **J**, **K**, **L** to shuttle, **←** or **→** to step one frame and **Shift** with either arrow to move ten. **M** adds a marker. **S** toggles snapping. **Shift Delete** closes a gap after deleting. **Ctrl Z** undoes an edit and **Ctrl Shift Z** redoes it. **?** shows shortcuts and **Ctrl P** finds commands.

Desktop uses the local media engine. Local transcription needs a detected Shotcut bundle with `whisper-cli` and a GGML model, for example under `~/.cache/refilm/whisper`. Browser projects use local browser storage. The browser offers MP4 or WebM according to encoder support.

## Effects, titles and timing

- **Effects.** Select one or more clips and click a picture effect. Effects stack. Change, animate, switch off or remove them under **Applied effects** in Effect Controls.
- **Adjustment layer.** **Sequence → Add adjustment layer** puts color and effects over every video track below it.
- **Transitions.** At a cut, both shots play through the transition. Next to a gap, the clip fades from or to black.
- **Titles.** The **Text** tab has ready-made titles. Font, outline, shadow and entrance animation are in Effect Controls.
- **Layouts.** The small frames at the top of **Transform** fill the picture, split the screen or place a clip in a corner.
- **Timing.** **Shift F** holds the current frame. **Q** and **W** trim the start or end of a clip to the playhead. With **Rate stretch** (**R**), drag a clip to change its speed.
- **Backwards and ramps.** The **Speed** tab plays a clip backwards or varies its speed along the way. Pick a ramp, then drag its points up to go faster or down to go slower. Linked sound follows.
- **Masks.** **Mask** in Effect Controls shows only a circle, box or side of the picture, or limits color and effects to that area. Move, turn and resize it on the picture. **Follow what's inside** moves the mask with its subject from the playhead on, and **Add a title that follows** attaches a label.
- **Multicam.** **Sequence → Create multicam** lines up two to nine recordings of one moment by their sound or their start. Play, then click a camera under the picture or press **1** to **9** to cut to it. **Camera** in Effect Controls changes a whole shot.
- **LUTs.** The **Color** tab applies a 3D `.cube` file. In the browser the file is kept in this browser's storage, so choose it again on another computer.
- **Plugins.** **Effects → Plugins → Add plugin** installs a picture effect. See [Plugins](#plugins).
- **Sound.** **Audio** in Effect Controls evens out the volume, or lowers music while other sound plays.
- **Save a frame.** **Ctrl Shift E** saves the current picture as a PNG.

Tracks with sync lock on move together when an insert or ripple edit shifts time.

Browsers cannot play video backwards, so a reversed clip steps from frame to frame without sound in the browser preview. The export is smooth and has its sound. The desktop app plays both. Without graphics acceleration every built-in effect still works, more slowly, but plugins do nothing.

## Plugins

A plugin is one `.glsl` text file with a function that returns the new color for each point of the picture. Comment lines at the top name it and describe up to eight settings, which appear as sliders and can be animated. **Get an example** saves a commented one to start from.

```glsl
// name: Dim
// about: Darkens the picture.
// setting: level "Level" 0 1 0.5
vec4 effect(vec2 uv) {
  vec4 color = pick(uv);
  return vec4(color.rgb * u_level, color.a);
}
```

`uv` runs from 0,0 at the top left to 1,1 at the bottom right. `pick(uv)` reads the picture, `u_time` is the clip's time in seconds and `u_size` the picture size in pixels. Write numbers as `1.0` rather than `1`, because the desktop and the browser translate the code separately. A plugin runs before the built-in effects and only ever sees the picture. The project keeps a copy of the plugins it uses, so it looks the same on another computer. Adobe and VST plugins are native programs for other editors and cannot be loaded.

## AI Assist

Open **AI Assist** with **Ctrl .** or from the **Window** menu. Keep **Automatic edits** off to inspect a summary, compare versions, and apply or dismiss the whole edit. A change to the underlying cut invalidates a stale proposal. An applied batch is one undo step.

- **Quick edits** builds a rough cut, closes gaps or adds short audio fades locally. No model or credits are involved. Select a soundtrack with a detailed waveform to enable **Cut to music**.
- **Ask AI** builds a compact prompt from the brief and up to 160 available visual sources. The table contains names and durations. Check filenames for private information. Copy and paste works in both versions. On desktop, installed and signed-in T3 Code or Codex clients can return a shot list directly. These requests use the selected account. The client may add its own context. T3 requires an explicit [provider and model](src-tauri/planners.json) and ReFilm never retries with another account.
- **Generate video** uses a separate Google API account for [Gemini Omni](https://aistudio.google.com/docs/omni). Desktop reads `GEMINI_API_KEY` at launch. Sending a prompt can incur charges. A T3 subscription does not enable this API. You can also import a finished clip from any video generator.

## Agent control (MCP)

Claude Code, Codex and any other MCP client can operate the open editor. Choose **Window → Agent control (MCP)**, or click the agent status at the lower right, and copy the command for your app. Keep ReFilm desktop open while the agent works.

A connected agent can look at frames, contact sheets and scope readings, drive playback, switch workspaces, select and edit clips, and export. Its actions appear in the same window and history as yours. The status bar names the agent and Agent control lists its recent requests. See the [tool reference](../../README.md#mcp-tool-reference) and [workflow](../antigravity/SKILL.md).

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
