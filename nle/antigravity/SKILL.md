---
name: refilm-studio
description: Inspect a running ReFilm desktop project over MCP and propose a reversible edit, including generated footage.
---

# Edit a ReFilm project

1. Call `get_timeline_state`. Keep the returned `id` and `revision`. Times are in microseconds. Follow `next_offset` for more rows. Use `clip_id` for one clip or `transcript_asset_id` for transcript rows. Only request `full: true` when needed because it includes local paths.
2. Inspect a critical frame with `capture_viewport` at a `timecode` such as `4.5s`. Request a small image and limit frame checks to what the edit needs.
3. To bring in a local file, use `import_media` with an absolute `path`, `project_id` equal to the returned `id` and `revision`. Include `track_id` to insert the file in the same change. Supply `start_us` for a specific position.
4. For related edits, send one `dispatch_edit` with the current `project_id`, `revision` and a labeled `command` containing 1–500 commands. Use actual IDs from the project. For example, split an unlocked clip that spans the four-second mark with the following command.

```json
{
  "type": "batch",
  "label": "Split at four seconds",
  "commands": [
    { "type": "split_clip", "clip_id": "<clip id>", "at_timeline_us": 4000000 }
  ]
}
```

5. If the result is `awaiting_review`, let the editor compare, approve or dismiss the proposed change. Do not resubmit a waiting edit. Check status with `get_timeline_state` using `project_id` and `if_revision`. If the cut changed, inspect the new state before planning another edit.
6. After approval, check affected shots or boundaries. Use `create_checkpoint` before several independent batches when a named recovery point would help.

Only the person at the editor can enable **Automatic edits**. In that mode accepted edits apply immediately, and `undo`, `redo`, `restore_checkpoint` and `export_video` are available over MCP. Export only on request to a new MP4 path chosen by the user. One applied batch can be undone in a single step.
