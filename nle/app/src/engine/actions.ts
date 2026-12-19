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
export function toggleTrack(
  t: Track,
  prop: "visible" | "locked" | "solo" | "muted" | "targeted" | "sync_lock",
) {
  if (!studio().inspectingPreview)
    void studio().dispatch({ type: "update_track", track_id: t.id, [prop]: !t[prop] });
}
export function removeTrack(t: Track) {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview) return;
  if (p.tracks.length <= 1) {
    s.error("Cannot delete track", "A timeline needs at least one track.");
    return;
  }
  if (t.locked) {
    s.error("Track is locked", `Unlock ${t.name} before deleting it.`);
    return;
  }
  void s.dispatch({ type: "remove_track", track_id: t.id }, { label: "Delete track " + t.name });
}
export function renameTrack(t: Track) {
  const s = studio();
  if (!s.project || s.inspectingPreview) return;
  const next = window.prompt("Rename track", t.name)?.trim();
  if (!next || next === t.name) return;
  void s.dispatch({ type: "rename_track", track_id: t.id, name: next });
}
export function moveTrack(t: Track, direction: -1 | 1) {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview) return;
  const sameKind = p.tracks
    .map((track, index) => ({ track, index }))
    .filter((entry) => entry.track.kind === t.kind);
  const pos = sameKind.findIndex((entry) => entry.track.id === t.id);
  if (pos === -1) return;
  // Video/subtitle tracks render reversed (top-to-bottom), audio renders top-to-bottom.
  const step = t.kind === "audio" ? direction : -direction;
  const target = sameKind[pos + step];
  if (!target) return;
  void s.dispatch({ type: "reorder_track", track_id: t.id, new_index: target.index });
}
export function renameClip(c: Clip) {
  const s = studio();
  if (!s.project || s.inspectingPreview) return;
  const next = window.prompt("Rename clip", c.name)?.trim();
  if (!next || next === c.name) return;
  void s.dispatch({ type: "rename_clip", clip_id: c.id, name: next });
}
export function copySelection(ids = studio().project?.selected_clip_ids ?? []) {
  const s = studio(),
    p = s.project;
  if (!p || !ids.length) return false;
  const items: { clip: Clip; trackId: string; trackKind: Track["kind"] }[] = [];
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (ids.includes(c.id)) items.push({ clip: structuredClone(c), trackId: t.id, trackKind: t.kind });
    }
  }
  if (!items.length) return false;
  patch({ clipboard: items });
  s.pushToast({
    kind: "info",
    title: `Copied ${items.length} ${items.length === 1 ? "clip" : "clips"}`,
  });
  return true;
}
export async function cutSelection(ids = studio().project?.selected_clip_ids ?? []) {
  if (!copySelection(ids)) return;
  await remove(false, ids);
}
export async function pasteClips() {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview || !s.clipboard.length) return;
  const baseStart = Math.min(...s.clipboard.map((item) => item.clip.timeline_start_us));
  const at = s.playheadUs;
  const commands: Edit[] = [];
  for (const item of s.clipboard) {
    const targetTrack =
      p.tracks.find((t) => t.id === item.trackId && !t.locked) ??
      p.tracks.find((t) => t.kind === item.trackKind && !t.locked);
    if (!targetTrack) continue;
    const start = Math.max(0, at + (item.clip.timeline_start_us - baseStart));
    const existsInProject = p.tracks.some((t) => t.clips.some((c) => c.id === item.clip.id));
    if (existsInProject) {
      commands.push({
        type: "duplicate_clip",
        clip_id: item.clip.id,
        target_track_id: targetTrack.id,
        new_timeline_start_us: start,
      });
    } else {
      commands.push({
        type: "add_clip",
        track_id: targetTrack.id,
        asset_id: item.clip.asset_id,
        name: item.clip.name,
        timeline_start_us: start,
        source_in_us: item.clip.source_in_us,
        duration_us: item.clip.duration_us,
        text: item.clip.text ?? null,
        text_style: item.clip.text_style ?? null,
        audio: item.clip.audio,
      });
    }
  }
  if (!commands.length) {
    s.error("Cannot paste", "Unlock a matching track to paste clips.");
    return;
  }
  await s.dispatch({
    type: "batch",
    label: `Paste ${commands.length} ${commands.length === 1 ? "clip" : "clips"}`,
    commands,
  });
}
export async function pasteAttributes(targetIds = studio().project?.selected_clip_ids ?? []) {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview || !s.clipboard.length || !targetIds.length) return;
  const src = s.clipboard[0].clip;
  const commands: Edit[] = [];
  for (const clip_id of targetIds) {
    if (clip_id === src.id && targetIds.length === 1) continue;
    commands.push(
      { type: "update_transform", clip_id, transform: src.transform },
      { type: "update_color", clip_id, color: src.color },
      { type: "update_audio", clip_id, audio: src.audio },
      { type: "set_clip_blend_mode", clip_id, blend_mode: src.blend_mode },
    );
    if (src.crop) commands.push({ type: "update_clip_crop", clip_id, crop: src.crop });
  }
  if (!commands.length) return;
  await s.dispatch({
    type: "batch",
    label: "Paste attributes",
    commands,
  });
  s.pushToast({ kind: "success", title: "Pasted attributes" });
}
export async function detachAudio(clip = findSelectedClip(studio().project)) {
  const s = studio(),
    p = s.project;
  if (!clip || !p || s.inspectingPreview) return;
  const asset = p.assets.find((a) => a.id === clip.asset_id);
  if (!asset?.has_audio) {
    s.error("No audio stream", "This clip does not contain audio to detach.");
    return;
  }
  let audioTrack = p.tracks.find((t) => t.kind === "audio" && !t.locked);
  const commands: Edit[] = [];
  if (!audioTrack) {
    s.error("No unlocked audio track", "Add or unlock an audio track first.");
    return;
  }
  commands.push(
    {
      type: "add_clip",
      track_id: audioTrack.id,
      asset_id: clip.asset_id,
      name: clip.name + " (Audio)",
      timeline_start_us: clip.timeline_start_us,
      source_in_us: clip.source_in_us,
      duration_us: clip.duration_us,
      audio: { ...clip.audio, muted: false },
    },
    {
      type: "update_audio",
      clip_id: clip.id,
      audio: { ...clip.audio, muted: true },
    },
  );
  await s.dispatch({ type: "batch", label: "Detach audio", commands });
}
export async function linkSelection(ids = studio().project?.selected_clip_ids ?? []) {
  const s = studio();
  if (ids.length !== 2 || s.inspectingPreview) return;
  await s.dispatch({ type: "link_clips", clip_a_id: ids[0], clip_b_id: ids[1] });
}
export async function unlinkClip(clip = findSelectedClip(studio().project)) {
  const s = studio();
  if (!clip?.linked_clip_id || s.inspectingPreview) return;
  await s.dispatch({ type: "unlink_clip", clip_id: clip.id });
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
