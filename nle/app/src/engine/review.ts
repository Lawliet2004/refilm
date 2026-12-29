import type { Clip, Project, Track } from "../types";

export interface ReviewRow {
  label: string;
  detail: string;
}
// Rust serializes a draft through a sorted JSON map and the open cut as a
// struct. Field order and harmless f32 rounding must not appear as edits.
function difference(prev: unknown, next: unknown): boolean {
  if (prev === next) return false;
  if (typeof prev === "number" && typeof next === "number") return Math.abs(prev - next) > 1e-6;
  if (!prev || !next || typeof prev !== "object" || typeof next !== "object") return true;
  if (Array.isArray(prev))
    return (
      !Array.isArray(next) || prev.length !== next.length || prev.some((item, i) => difference(item, next[i]))
    );
  if (Array.isArray(next)) return true;
  const keys = Object.keys(prev);
  if (keys.length !== Object.keys(next).length) return true;
  const a = prev as Record<string, unknown>,
    b = next as Record<string, unknown>;
  return keys.some((k) => !Object.prototype.hasOwnProperty.call(b, k) || difference(a[k], b[k]));
}

function describeChange(a: Clip, b: Clip) {
  const items = [
    a.asset_id !== b.asset_id && "source",
    a.timeline_start_us !== b.timeline_start_us && "position",
    (a.source_in_us !== b.source_in_us || a.duration_us !== b.duration_us) && "trim",
    (a.speed !== b.speed || difference(a.keyframes.speed, b.keyframes.speed)) && "speed",
    !!a.reverse !== !!b.reverse && "direction",
    difference(a.mask, b.mask) && "mask",
    a.enabled !== b.enabled && "visibility",
    (a.text !== b.text || difference(a.text_style, b.text_style)) && "text",
    (difference(a.transform, b.transform) || difference(a.crop, b.crop)) && "transform",
    (difference(a.effects, b.effects) || a.blend_mode !== b.blend_mode) && "effects",
    difference(a.color, b.color) && "color",
    difference(a.audio, b.audio) && "audio",
    difference(a.keyframes, b.keyframes) && "keyframes",
  ].filter(Boolean);
  return items.join(", ") || "clip settings";
}

function trackChanges(prev: Track, next: Track) {
  const { clips: a, ...before } = prev,
    { clips: b, ...after } = next;
  const original = new Map(a.map((c) => [c.id, c]));
  const edits: string[] = [];
  const additions: Clip[] = [];
  const changed: Clip[] = [];
  for (const clip of b) {
    const old = original.get(clip.id);
    if (!old) additions.push(clip);
    else if (difference(clip, old)) changed.push(clip);
  }
  const removed = a.length - b.length + additions.length;
  if (additions.length > 0) edits.push(additions.length + " added");
  if (removed > 0) edits.push(removed + " removed");
  if (changed.length === 1 && !edits.length) {
    const clip = changed[0];
    edits.push(clip.name + " · " + describeChange(original.get(clip.id)!, clip));
  } else if (changed.length) edits.push(changed.length + " changed");
  if (difference(before, after)) {
    if (before.muted !== after.muted) edits.push(after.muted ? "muted" : "unmuted");
    if (before.solo !== after.solo) edits.push(after.solo ? "solo on" : "solo off");
    if (before.visible !== after.visible) edits.push(after.visible ? "shown" : "hidden");
    if (before.gain !== after.gain || before.pan !== after.pan || difference(before.eq, after.eq))
      edits.push("mix adjusted");
    if (!edits.length) edits.push("track settings");
  }
  return edits.join(" · ");
}

// Describe the result, including secondary changes from ripple edits. Command
// descriptions alone often contain opaque IDs and miss edits to adjacent clips.
export function reviewRows(p: Project, draft: Project): ReviewRow[] {
  const rows: ReviewRow[] = [];
  const push = (label: string, detail: string) => {
    if (detail) rows.push({ label, detail });
  };
  if (p.name !== draft.name) push("Project name", draft.name);
  if (difference(p.settings, draft.settings)) {
    const { width, height, fps } = draft.settings;
    push("Sequence", width + " × " + height + " · " + fps + " fps");
  }
  for (const track of p.tracks) {
    const next = draft.tracks.find((t) => t.id === track.id);
    push(track.name, next ? trackChanges(track, next) : "Track removed");
  }
  for (const track of draft.tracks) {
    if (!p.tracks.some((t) => t.id === track.id))
      push(track.name, "New track · " + track.clips.length + " clips");
  }
  const files = new Map(p.assets.map((a) => [a.id, a]));
  for (const a of draft.assets) {
    const old = files.get(a.id);
    if (!old) push("Import", a.name);
    else if (difference(a, old)) push("Update media", a.name);
    files.delete(a.id);
  }
  for (const a of files.values()) push("Remove media", a.name);
  if (difference(p.markers, draft.markers)) push("Markers", p.markers.length + " → " + draft.markers.length);
  if (difference(p.transcripts, draft.transcripts)) push("Transcript", "Transcript updated");
  if (p.in_point_us !== draft.in_point_us || p.out_point_us !== draft.out_point_us)
    push("In and out", "Range updated");
  return rows;
}
