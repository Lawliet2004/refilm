import { findSelectedClip, patch, studio, type Edit } from "../store/useStudioStore";
import type { Clip, Project, Track } from "../types";
import { clamp, clipAt, duration, endOf, SECOND } from "./demoProject";

export function selectAt(p: Project, at: number) {
  const candidates = p.tracks
    .filter((t) => !t.locked)
    .map((t) => clipAt(t, at))
    .filter((c): c is Clip => !!c);
  const selected = candidates.filter((c) => p.selected_clip_ids.includes(c.id));
  return selected.length ? selected : candidates.slice(0, 1);
}
export async function split(at = studio().playheadUs, ids?: string[]) {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview) return;
  const time = Math.round((Math.round((at * p.settings.fps) / SECOND) * SECOND) / p.settings.fps);
  const targets = (ids ?? selectAt(p, time).map((c) => c.id)).filter((id) =>
    p.tracks.some((t) =>
      t.clips.some((c) => c.id === id && time >= c.timeline_start_us + 16666 && time <= endOf(c) - 16666),
    ),
  );
  if (!targets.length) {
    s.error("Move the playhead inside a clip", "Choose where to make the cut.");
    return;
  }
  const commands = targets.map((clip_id) => ({ type: "split_clip", clip_id, at_timeline_us: time }));
  const result = await s.dispatch(
    commands.length === 1 ? commands[0] : { type: "batch", label: "Split clips", commands },
  );
  if (result) {
    const added = result.tracks
      .flatMap((t) => t.clips)
      .filter(
        (c) => c.timeline_start_us === time && !p.tracks.some((t) => t.clips.some((o) => o.id === c.id)),
      );
    if (added.length) await s.select(added.map((c) => c.id));
  }
}
export function remove(ripple = false, ids = studio().project?.selected_clip_ids ?? []) {
  const s = studio();
  if (!ids.length || s.inspectingPreview) return;
  const commands = ids.map((clip_id) => ({ type: "remove_clip", clip_id, ripple }));
  return s.dispatch({ type: "batch", label: (ripple ? "Ripple delete" : "Delete") + " selection", commands });
}
export function duplicate(clip = findSelectedClip(studio().project), at?: number) {
  const s = studio(),
    p = s.project;
  if (!clip || !p || s.inspectingPreview) return;
  const t = p.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  if (!t) return;
  const start = at ?? endOf(clip);
  const commands: Edit[] = t.clips
    .filter((c) => c.timeline_start_us >= start)
    .map((c) => ({
      type: "move_clip",
      clip_id: c.id,
      new_timeline_start_us: c.timeline_start_us + clip.duration_us,
    }));
  commands.push({ type: "duplicate_clip", clip_id: clip.id, new_timeline_start_us: start });
  return s.dispatch({ type: "batch", label: "Duplicate " + clip.name, commands }).then(async (result) => {
    const added = result?.tracks
      .find((a) => a.id === t.id)
      ?.clips.find((a) => a.timeline_start_us === start && !t.clips.some((c) => c.id === a.id));
    if (added) {
      await s.select([added.id]);
      await s.seek(start);
    }
  });
}
export function mark() {
  const s = studio();
  const time = s.playheadUs;
  if (!s.project || s.inspectingPreview) return;
  void s.dispatch({
    type: "add_marker",
    label: "Marker " + (s.project.markers.length + 1),
    time_us: time,
    color: "#ffc179",
  });
}
export function zoom(factor: number, point?: number) {
  const s = studio(),
    p = s.project;
  if (!p) return;
  const w = document.querySelector(".lanes")?.clientWidth ?? 850;
  const x = point ?? clamp((s.playheadUs / SECOND) * s.pxPerSec - s.scrollX, 0, w);
  const pxPerSec = clamp(s.pxPerSec * factor, 0.025, 1800);
  const scrollX = clamp(
    ((s.scrollX + x) * pxPerSec) / s.pxPerSec - x,
    0,
    Math.max(0, (duration(p) / SECOND) * pxPerSec - w * 0.6),
  );
  patch({ pxPerSec, scrollX, fit: false });
}
export function toggleTrack(t: Track, prop: "visible" | "locked" | "solo" | "muted") {
  if (!studio().inspectingPreview)
    void studio().dispatch({ type: "update_track", track_id: t.id, [prop]: !t[prop] });
}
export function changeRange(action: "lift_range" | "extract_range") {
  const s = studio(),
    p = s.project;
  if (p?.in_point_us == null || p.out_point_us == null || s.inspectingPreview) return;
  void s.dispatch({
    type: "batch",
    label: action === "lift_range" ? "Lift range" : "Extract range",
    commands: [
      {
        type: action,
        start_us: p.in_point_us,
        end_us: p.out_point_us,
        track_ids: p.tracks.filter((t) => !t.locked).map((t) => t.id),
      },
      { type: "set_in_out", in_point_us: null, out_point_us: null },
    ],
  });
}
