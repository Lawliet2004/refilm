---
name: refilm-studio
description: Control the live ReFilm Studio NLE desktop app over MCP and CLI with visual viewport inspection, atomic undoable timeline edits, and checkpoint safety.
---

# ReFilm Studio AI Editing Workflow

When editing video in ReFilm Studio:

1. **Inspect before editing**: Call `get_timeline_state` to see tracks, clips, assets, and playhead position.
2. **Create a safety checkpoint**: Call `create_checkpoint` (e.g., `before_ai_edit`) before multi-step changes so the user can revert in one click.
3. **See what you are doing**: Call `capture_viewport` at key timecodes before and after cuts, color grades, or transforms to visually verify framing, exposure, and alignment.
4. **Edit via the shared Command Bus**: Use `dispatch_edit` (`add_clip`, `split_clip`, `move_clip`, `trim_clip`, `remove_clip` with `ripple: true`, `update_transform`, `update_color`, `update_audio`, `set_keyframe`, `batch`). Every change appears live in the desktop GUI and is undoable with `Ctrl+Z`.
5. **Verify before export**: Inspect frames at cut boundaries with `capture_viewport`, then call `export_video` only when visual checks pass.
