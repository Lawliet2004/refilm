import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { findSelectedClip, patch, studio, type Edit } from "../store/useStudioStore";
import type { Clip, Project, Track } from "../types";
import { quickEdit } from "./assistant";
import { duckEdit, normalizeEdit } from "./audioEdits";
import { isTauriRuntime } from "./commandBus";
import { clamp, clipAt, duration, endOf, SECOND } from "./demoProject";
import { download } from "./media";
import { RAMP } from "./timing";

export function selectAt(p: Project, at: number) {
  const candidates = p.tracks
    .filter((t) => !t.locked)
    .map((t) => clipAt(t, at))
    .filter((c): c is Clip => !!c);
  const selected = candidates.filter((c) => p.selected_clip_ids.includes(c.id));
  return selected.length ? selected : candidates.slice(0, 1);
}
/** Linked clips are cut and deleted together. */
function withLinked(p: Project, ids: string[]) {
  const all = new Set(ids);
  for (const t of p.tracks)
    for (const c of t.clips)
      if (!t.locked && c.linked_clip_id && ids.includes(c.linked_clip_id)) all.add(c.id);
  return [...all];
}
const toFrame = (p: Project, us: number) =>
  Math.round((Math.round((us * p.settings.fps) / SECOND) * SECOND) / p.settings.fps);
export async function split(at = studio().playheadUs, ids?: string[]) {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview) return;
  const time = Math.round((Math.round((at * p.settings.fps) / SECOND) * SECOND) / p.settings.fps);
  const targets = withLinked(p, ids ?? selectAt(p, time).map((c) => c.id)).filter((id) =>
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
  const commands = withLinked(s.project!, ids).map((clip_id) => ({ type: "remove_clip", clip_id, ripple }));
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
export function markPoint(out: boolean) {
  const s = studio();
  if (s.sourceAssetId) {
    if (out)
      patch({
        sourceOutUs: s.sourceTimeUs,
        sourceInUs: (s.sourceInUs ?? 0) >= s.sourceTimeUs ? null : s.sourceInUs,
      });
    else
      patch({
        sourceInUs: s.sourceTimeUs,
        sourceOutUs: (s.sourceOutUs ?? Infinity) <= s.sourceTimeUs ? null : s.sourceOutUs,
      });
  } else void s.dispatch({ type: "set_in_out", [out ? "out_point_us" : "in_point_us"]: s.playheadUs });
}
export function nextMarker(direction: 1 | -1) {
  const s = studio();
  const times = (s.project?.markers ?? []).map((m) => m.time_us).sort((a, b) => a - b);
  const to =
    direction > 0
      ? times.find((t) => t > s.playheadUs + 1000)
      : times.filter((t) => t < s.playheadUs - 1000).pop();
  if (to != null) void s.seek(to);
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
let pendingZoom: { factor: number; point?: number } | null = null;
/** Wheels report faster than the display refreshes. Combine them into one change per frame. */
export function zoomSoon(factor: number, point: number) {
  if (pendingZoom) {
    pendingZoom = { factor: pendingZoom.factor * factor, point };
    return;
  }
  pendingZoom = { factor, point };
  requestAnimationFrame(() => {
    const next = pendingZoom;
    pendingZoom = null;
    if (next) zoom(next.factor, next.point);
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
    commands.push({
      type: "paste_clip",
      track_id: targetTrack.id,
      timeline_start_us: start,
      clip: item.clip,
    });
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
    if (src.mask) commands.push({ type: "set_clip_mask", clip_id, mask: src.mask });
    const target = p.tracks.flatMap((t) => t.clips).find((c) => c.id === clip_id);
    if (!target || clip_id === src.id) continue;
    for (const fx of target.effects) commands.push({ type: "remove_effect", clip_id, effect_id: fx.id });
    for (const fx of src.effects)
      if (fx.enabled) commands.push({ type: "add_effect", clip_id, kind: fx.kind, params: fx.params });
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
      // The copy keeps the speed, direction and volume animation, so it stays in sync.
      type: "paste_clip",
      track_id: audioTrack.id,
      timeline_start_us: clip.timeline_start_us,
      clip: {
        ...clip,
        name: clip.name + " (Audio)",
        audio: { ...clip.audio, muted: false },
        effects: [],
        mask: null,
        multicam_id: null,
        transition_in: null,
        transition_out: null,
        keyframes: Object.fromEntries(
          Object.entries(clip.keyframes).filter(([name]) => name === RAMP || name.startsWith("audio.")),
        ),
      },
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

/** Run an edit that may explain why it cannot be made. */
export function attempt(title: string, make: (p: Project) => Edit) {
  const s = studio();
  if (!s.project || s.inspectingPreview) return;
  try {
    return s.dispatch(make(s.project));
  } catch (e) {
    s.error(title, e);
  }
}
export const closeGaps = () => attempt("Nothing to close", (p) => quickEdit(p, "gaps"));
export const normalizeAudio = (clips: Clip[]) =>
  attempt("Could not even out the volume", (p) => normalizeEdit(p, clips, studio().waveforms));
export const duckMusic = (clip: Clip) =>
  attempt("Nothing to lower under", (p) => duckEdit(p, clip, studio().waveforms));

/** Remove everything in a clip before or after the playhead, and close the gap. */
export async function trimToPlayhead(side: "start" | "end") {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview) return;
  const time = toFrame(p, s.playheadUs);
  const c = selectAt(p, time).find((c) => time > c.timeline_start_us && time < endOf(c));
  if (!c) return s.error("Move the playhead inside a clip", "The part to remove is measured from there.");
  const done = await s.dispatch({
    type: "trim_clip",
    clip_id: c.id,
    ripple: true,
    ...(side === "start"
      ? { new_start_us: time, new_duration_us: endOf(c) - time }
      : { new_duration_us: time - c.timeline_start_us }),
  });
  if (done && side === "start") await s.seek(c.timeline_start_us);
}
export async function freezeFrame(clip?: Clip) {
  const s = studio(),
    p = s.project;
  if (!p || s.inspectingPreview) return;
  const time = toFrame(p, s.playheadUs);
  const video = (c?: Clip | null) =>
    !!c &&
    time >= c.timeline_start_us &&
    time < endOf(c) &&
    p.assets.find((a) => a.id === c.asset_id)?.kind === "video";
  const c = [
    clip,
    ...selectAt(p, time),
    ...p.tracks.filter((t) => t.kind === "video").map((t) => clipAt(t, time)),
  ].find(video);
  if (!c) return s.error("Move the playhead over a video", "The frame under the playhead is the one held.");
  const old = new Set(p.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const done = await s.dispatch({
    type: "freeze_frame",
    clip_id: c.id,
    at_timeline_us: time,
    duration_us: 2 * SECOND,
  });
  const still = done?.tracks.flatMap((t) => t.clips).find((c) => c.freeze && !old.has(c.id));
  if (still) await s.select([still.id]);
}
/** Play the selected clip from its end to its start, or forwards again. */
export function toggleReverse(clip = findSelectedClip(studio().project)) {
  const s = studio();
  if (s.inspectingPreview) return;
  const kind = s.project?.assets.find((a) => a.id === clip?.asset_id)?.kind;
  if (!clip || clip.freeze || (kind !== "video" && kind !== "audio"))
    return s.error("Select a video or sound clip", "Then choose Play backwards again.");
  return s.dispatch(
    { type: "set_clip_reverse", clip_id: clip.id, reverse: !clip.reverse },
    { label: clip.reverse ? "Play forwards" : "Play backwards" },
  );
}
export function selectAfter() {
  const s = studio();
  const later = s.project?.tracks
    .filter((t) => !t.locked)
    .flatMap((t) => t.clips.filter((c) => c.timeline_start_us >= s.playheadUs - 1));
  if (later?.length) void s.select(later.map((c) => c.id));
  else s.error("No clips after the playhead", "Move the playhead earlier and try again.");
}
/** A clear layer whose color and effects change every video track below it. */
export async function addAdjustment() {
  const s = studio();
  if (!s.project || s.inspectingPreview) return;
  const at = s.playheadUs,
    length = 5 * SECOND;
  const free = (p: Project) => {
    const video = p.tracks.filter((t) => t.kind === "video");
    const top = video[video.length - 1];
    return video.length > 1 &&
      !top.locked &&
      !top.clips.some((c) => c.timeline_start_us < at + length && endOf(c) > at)
      ? top
      : undefined;
  };
  let p: Project | null | undefined = s.project;
  if (!free(p)) p = await s.dispatch({ type: "add_track", kind: "video" });
  const track = p && free(p);
  if (!track) return;
  const done = await s.dispatch({
    type: "add_clip",
    track_id: track.id,
    asset_id: "adjustment",
    name: "Adjustment layer",
    timeline_start_us: at,
    duration_us: length,
  });
  const clip = done?.tracks
    .find((t) => t.id === track.id)
    ?.clips.find((c) => !track.clips.some((old) => old.id === c.id));
  if (!clip) return;
  await s.select([clip.id]);
  patch({ inspector: "Color", inspectorOpen: true });
}
export async function saveFrame() {
  const s = studio(),
    p = s.project;
  if (!p || !duration(p)) return;
  const time = Math.min(s.playheadUs, duration(p) - 1);
  const name = p.name + " frame.png";
  try {
    if (isTauriRuntime()) {
      const path = await save({ defaultPath: name, filters: [{ name: "PNG image", extensions: ["png"] }] });
      if (!path) return;
      await invoke("export_frame", { path, timeUs: time });
    } else {
      const { renderStill } = await import("./export");
      download(await renderStill(p, time), name);
    }
    s.pushToast({ kind: "success", title: "Frame saved", detail: name });
  } catch (e) {
    s.error("Could not save the frame", e);
  }
}
