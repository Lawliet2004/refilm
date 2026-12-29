import { studio, type Edit } from "../store/useStudioStore";
import type { Angle, Clip, MediaAsset, Project } from "../types";
import { duration, endOf, SECOND } from "./demoProject";
import { soundEnvelope } from "./samples";
import { findOffset } from "./sync";
import { sourceAt } from "./timing";

/** Line cameras up. The first one keeps time for the others. */
export async function lineUp(assets: MediaAsset[], bySound: boolean): Promise<Angle[]> {
  const angles = assets.map((a) => ({ asset_id: a.id, name: a.name.replace(/\.[^.]+$/, ""), offset_us: 0 }));
  if (!bySound) return angles;
  const silent = assets.find((a) => !a.has_audio);
  if (silent) throw new Error(silent.name + " has no sound. Line up by the start of each file instead.");
  const reference = await soundEnvelope(assets[0]);
  for (let i = 1; i < assets.length; i++) {
    const offset = findOffset(reference, await soundEnvelope(assets[i]));
    if (offset == null)
      throw new Error(
        `${assets[i].name} does not share a clear sound with ${assets[0].name}. Line up by the start of each file instead.`,
      );
    angles[i].offset_us = offset;
  }
  return angles;
}
export function multicamEdit(
  p: Project,
  name: string,
  angles: Angle[],
  soundId: string | null,
  at: number,
): Edit {
  const video = p.tracks.find((t) => t.kind === "video" && !t.locked),
    audio = p.tracks.find((t) => t.kind === "audio" && !t.locked);
  if (!video) throw new Error("Unlock or add a video track first.");
  if (soundId && !audio) throw new Error("Unlock or add an audio track first.");
  const length = (id: string) => p.assets.find((a) => a.id === id)!.duration_us;
  const from = Math.max(...angles.map((a) => -a.offset_us)),
    to = Math.min(...angles.map((a) => length(a.asset_id) - a.offset_us));
  // Never cover an existing edit: use the playhead when there is room, or go last.
  const taken = [video, ...(soundId ? [audio!] : [])].some((t) =>
    t.clips.some((c) => c.timeline_start_us < at + to - from && endOf(c) > at),
  );
  return {
    type: "create_multicam",
    name,
    angles,
    track_id: video.id,
    audio_track_id: soundId ? audio!.id : null,
    audio_asset_id: soundId,
    timeline_start_us: taken ? duration(p) : at,
  };
}
/** The topmost multicam clip under a moment, with its cameras. */
export function camerasAt(p: Project | null | undefined, at: number) {
  if (!p?.multicams?.length) return;
  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i];
    if (track.kind !== "video" || !track.visible) continue;
    const clip = track.clips.find((c) => c.enabled && c.timeline_start_us <= at && endOf(c) > at);
    const group = clip?.multicam_id && p.multicams.find((m) => m.id === clip.multicam_id);
    if (clip && group) return { clip, group, track };
  }
}
/** Where another camera's recording is at the same moment. */
export function angleTime(clip: Clip, group: { angles: Angle[] }, angle: Angle, at: number) {
  const now = group.angles.find((a) => a.asset_id === clip.asset_id);
  return sourceAt(clip, at - clip.timeline_start_us) + angle.offset_us - (now?.offset_us ?? 0);
}
/** Cut to a camera at the playhead. */
export function cutTo(index: number) {
  const s = studio(),
    p = s.project;
  const found = !s.inspectingPreview && !s.sourceAssetId && camerasAt(p, s.playheadUs);
  if (!p || !found) return false;
  const angle = found.group.angles[index];
  if (!angle) return false;
  if (found.track.locked) s.error("Track is locked", "Unlock " + found.track.name + " to switch cameras.");
  else if (angle.asset_id !== found.clip.asset_id) {
    const { fps } = p.settings;
    const at = Math.round((Math.round((s.playheadUs * fps) / SECOND) * SECOND) / fps);
    void s.dispatch(
      { type: "switch_angle", clip_id: found.clip.id, asset_id: angle.asset_id, at_timeline_us: at },
      { label: "Cut to " + angle.name },
    );
  }
  return true;
}
