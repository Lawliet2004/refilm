---
name: refilm-studio
description: Operate a running ReFilm Studio editor over MCP. Look at the cut, control playback and panels, propose reversible edits and export.
---

# Edit a ReFilm project

1. Call `get_timeline_state`. Keep the returned `id` and `revision`. Times are in microseconds. Follow `next_offset` for more rows. Use `clip_id` for one clip or `transcript_asset_id` for transcript rows. Only request `full: true` when needed because it includes local paths.
2. See the whole cut with one `capture_contact_sheet`. Use `capture_viewport` at a `timecode` such as `4.5s` for a critical frame, and `measure_frame` for exposure or color balance. Limit image checks to what the edit needs.
3. To bring in a local file, use `import_media` with an absolute `path`, `project_id` equal to the returned `id` and `revision`. Include `track_id` to insert the file in the same change. Supply `start_us` for a specific position.
4. To change framing, color, audio or speed, use `set_clip_properties` with only the values that change. For other edits, such as effects, transitions, adjustment layers, `freeze_frame`, masks, speed ramps, `set_clip_reverse` and multicam `switch_angle`, look up the command with `describe_edits`. For related edits, send one `dispatch_edit` with the current `project_id`, `revision` and a labeled `command` containing 1–500 commands. Use actual IDs from the project. For example, split an unlocked clip that spans the four-second mark with the following command.

```json
{
  "type": "batch",
  "label": "Split at four seconds",
  "commands": [
    { "type": "split_clip", "clip_id": "<clip id>", "at_timeline_us": 4000000 }
  ]
}
```

5. If the result is `awaiting_review`, let the editor compare, approve or dismiss the proposed change. Do not resubmit a waiting edit. Call `wait_for_review` to learn the decision. If the cut changed, inspect the new state before planning another edit.
6. After approval, check affected shots or boundaries. Use `create_checkpoint` before several independent batches when a named recovery point would help.

Only the person at the editor can enable **Automatic edits**. In that mode accepted edits apply immediately, and `undo`, `redo`, `restore_checkpoint` and `export_video` are available over MCP. Export only on request to a new MP4 path chosen by the user. One applied batch can be undone in a single step.

To show the person something, use `set_view` to select clips or switch workspace, and `playback` to seek or play. Both act at once because they do not change the project. `export_video` returns while the file renders. Follow it with `export_status`.
