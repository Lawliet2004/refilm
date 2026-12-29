import type {
  Angle,
  Clip,
  ClipTransition,
  Keyframe,
  Mask,
  Plugin,
  Project,
  TextStyle,
  Track,
} from "../types";
import { clamp, createDefaultClip, endOf, id, SECOND } from "./demoProject";
import { property } from "./frame";
import { localFor, MAX_RAMP, MIN_RAMP, RAMP, rampOf, sourceAt, sourceOffset, sourceRange } from "./timing";

// The browser half of refilm-core/src/engine.rs. Both follow the same rules, and
// tests/unit/edits.test.ts mirrors crates/refilm-core/tests/editing.rs.

export type EditCode = "LOCKED_TARGET" | "NOT_FOUND" | "INVALID_RANGE";
export class EditError extends Error {
  constructor(
    message: string,
    readonly code: EditCode = "INVALID_RANGE",
  ) {
    super(message);
  }
}
type Command = Record<string, unknown>;
type Place = { track: Track; clip: Clip; index: number };
export const SHORTEST = 16_666;
/** Clips this close share a cut. */
const TOUCHING = 50_000;
const UNLIMITED = Number.MAX_SAFE_INTEGER / 4;

function shiftKeys(c: Clip, by: number) {
  for (const keys of Object.values(c.keyframes)) for (const k of keys) k.time_us -= by;
}
function cutHead(c: Clip, by: number) {
  c.source_in_us = sourceAt(c, by);
  c.timeline_start_us += by;
  c.duration_us = Math.max(SHORTEST, c.duration_us - by);
  shiftKeys(c, by);
  c.transition_in = null;
  c.transition_in_us = 0;
  c.audio.fade_in_us = 0;
}
function cutTail(c: Clip, duration: number) {
  c.duration_us = Math.max(SHORTEST, duration);
  c.transition_out = null;
  c.transition_out_us = 0;
  c.audio.fade_out_us = 0;
}
function rightHalf(c: Clip, at: number) {
  const right = structuredClone(c);
  right.id = id("clp");
  cutHead(right, at);
  return right;
}
const sort = (t: Track) => t.clips.sort((a, b) => a.timeline_start_us - b.timeline_start_us);
const find = (p: Project, clipId: unknown) => {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === clipId);
    if (index >= 0) return { track, clip: track.clips[index], index };
  }
};
export function locate(p: Project, clipId: unknown): Place {
  const at = find(p, clipId);
  if (!at) throw new EditError("Clip not found", "NOT_FOUND");
  if (at.track.locked)
    throw new EditError("Unlock " + at.track.name + " to edit this track.", "LOCKED_TARGET");
  return at;
}
const trackOf = (p: Project, trackId: unknown) => {
  const t = p.tracks.find((t) => t.id === trackId);
  if (!t) throw new EditError("Track not found", "NOT_FOUND");
  if (t.locked) throw new EditError("Unlock " + t.name + " to edit this track.", "LOCKED_TARGET");
  return t;
};
/** How long a clip can be before its media runs out. */
type Timed = Pick<Clip, "asset_id" | "source_in_us" | "speed"> &
  Partial<Pick<Clip, "freeze" | "reverse" | "keyframes">>;
/** Length of the media behind a clip, or nothing when it has no end. */
const mediaLength = (p: Project, c: Timed) => {
  const a = p.assets.find((a) => a.id === c.asset_id);
  return a && a.kind !== "image" && a.duration_us > 0 && !c.freeze ? a.duration_us : undefined;
};
export function longest(p: Project, c: Timed) {
  const length = mediaLength(p, c);
  if (length == null) return UNLIMITED;
  const room = c.reverse ? -c.source_in_us : length - c.source_in_us;
  return Math.max(SHORTEST, Math.floor(localFor(c, room)));
}
/** How far the start can move left before the media runs out. */
export function headRoom(p: Project, c: Clip) {
  if (c.freeze) return UNLIMITED;
  const length = mediaLength(p, c);
  if (c.reverse && length == null) return UNLIMITED;
  return Math.floor(-localFor(c, c.reverse ? Math.max(0, length! - c.source_in_us) : -c.source_in_us));
}
const sameRamp = (a: Clip, b: Clip) => JSON.stringify(rampOf(a)) === JSON.stringify(rampOf(b));

/** The linked partner, while both halves still cover the same stretch of time. */
function paired(p: Project, { track, clip }: Place) {
  const other = clip.linked_clip_id ? find(p, clip.linked_clip_id) : undefined;
  return other &&
    other.track !== track &&
    !other.track.locked &&
    other.clip.timeline_start_us === clip.timeline_start_us &&
    other.clip.duration_us === clip.duration_us &&
    other.clip.speed === clip.speed &&
    !!other.clip.reverse === !!clip.reverse &&
    sameRamp(other.clip, clip)
    ? other
    : undefined;
}

export function accepts(to: Track, from: Track, c: Clip) {
  return (
    to.kind === from.kind ||
    ((c.text != null || c.asset_id === "adjustment") && to.kind !== "audio" && from.kind !== "audio")
  );
}
function checkAccepts(to: Track, from: Track, c: Clip) {
  if (!accepts(to, from, c)) throw new EditError(to.name + " cannot hold this kind of clip");
}
function shiftFrom(t: Track, from: number, delta: number, except?: string) {
  for (const c of t.clips)
    if (c.timeline_start_us >= from && c.id !== except)
      c.timeline_start_us = Math.max(0, c.timeline_start_us + delta);
}
/** The main video track carries sync-locked tracks along, as far as their gaps allow. */
function rippleSynced(p: Project, source: Track, from: number, delta: number, skip?: string | null) {
  if (!delta || p.tracks.find((t) => t.kind === "video") !== source) return;
  for (const t of p.tracks) {
    if (t === source || t.locked || !t.sync_lock || (skip && t.clips.some((c) => c.id === skip))) continue;
    const later = t.clips.filter((c) => c.timeline_start_us >= from);
    if (!later.length) continue;
    const first = Math.min(...later.map((c) => c.timeline_start_us));
    const before = Math.max(0, ...t.clips.filter((c) => c.timeline_start_us < from).map(endOf));
    shiftFrom(t, from, Math.max(delta, Math.min(0, before - first)));
  }
}
function pushOverlap(t: Track, c: Clip, oldEnd: number) {
  const next = Math.min(
    ...t.clips.filter((o) => o !== c && o.timeline_start_us >= oldEnd).map((o) => o.timeline_start_us),
  );
  if (next < endOf(c)) shiftFrom(t, oldEnd, endOf(c) - next, c.id);
}
function retime(c: Clip, speed: number) {
  const ratio = c.speed / speed;
  c.speed = speed;
  c.duration_us = Math.max(SHORTEST, Math.round(c.duration_us * ratio));
  for (const keys of Object.values(c.keyframes))
    for (const k of keys) k.time_us = Math.round(k.time_us * ratio);
}
/** A link is a pair. Anything one-sided is left over from a cut or a deletion. */
export function repairLinks(p: Project) {
  const links = new Map(p.tracks.flatMap((t) => t.clips.map((c) => [c.id, c.linked_clip_id] as const)));
  for (const t of p.tracks)
    for (const c of t.clips)
      if (c.linked_clip_id && links.get(c.linked_clip_id) !== c.id) c.linked_clip_id = null;
}
function clearRange(t: Track, start: number, end: number) {
  t.clips = t.clips.flatMap((c) => {
    const cs = c.timeline_start_us,
      ce = endOf(c);
    if (ce <= start || cs >= end) return [c];
    const kept: Clip[] = [];
    if (ce > end) {
      const right = rightHalf(c, end - cs);
      if (cs >= start) right.id = c.id;
      kept.push(right);
    }
    if (cs < start) {
      cutTail(c, start - cs);
      kept.push(c);
    }
    return kept;
  });
  sort(t);
}

export function split(p: Project, clipId: unknown, at: number) {
  const { track, clip } = locate(p, clipId);
  if (!(at > clip.timeline_start_us + SHORTEST && at < endOf(clip) - SHORTEST))
    throw new EditError("Split time must be inside clip bounds");
  const local = at - clip.timeline_start_us;
  const right = rightHalf(clip, local);
  // When both halves of a pair are cut together, the new right halves pair up.
  const twin =
    right.linked_clip_id &&
    p.tracks
      .flatMap((t) => t.clips)
      .find(
        (c) => c.timeline_start_us === at && c.id !== right.linked_clip_id && c.linked_clip_id === clip.id,
      );
  if (twin) {
    right.linked_clip_id = twin.id;
    twin.linked_clip_id = right.id;
  }
  cutTail(clip, local);
  track.clips.push(right);
  sort(track);
  return { left: clip, right };
}

export function add(p: Project, command: Command): { clip: Clip; track: Track } {
  const insert = command.type === "insert_clip";
  const track = trackOf(p, command.track_id);
  const asset = p.assets.find((a) => a.id === command.asset_id);
  const generated = ["title", "subtitle", "adjustment"].includes(String(command.asset_id));
  if (!asset && !generated) throw new EditError("Source media not found", "NOT_FOUND");
  const source_in_us = Math.max(0, Math.round(Number(command.source_in_us ?? 0)));
  const wanted = Number(command.duration_us ?? (asset?.duration_us || 3 * SECOND) - source_in_us);
  const duration_us = Math.min(
    Math.max(SHORTEST, Math.round(wanted)),
    longest(p, { asset_id: String(command.asset_id), source_in_us, speed: 1 }),
  );
  const start = Math.max(0, Math.round(Number(command.timeline_start_us ?? 0)));
  if (insert && asset) {
    const fits =
      track.kind === "audio" ? asset.has_audio : track.kind === "video" ? asset.kind !== "audio" : false;
    if (!fits) throw new EditError(track.name + " cannot hold " + asset.name);
  }
  const category = (command.category ??
    (command.asset_id === "adjustment"
      ? "adjustment"
      : generated || track.kind === "subtitle"
        ? "title"
        : track.kind === "audio"
          ? "audio"
          : "video")) as Clip["category"];
  const clip = createDefaultClip({
    id: String(command.clip_id ?? id("clp")),
    asset_id: String(command.asset_id),
    name: String(command.name ?? asset?.name ?? (category === "adjustment" ? "Adjustment" : "Title")),
    timeline_start_us: start,
    source_in_us,
    duration_us,
    category,
    text: typeof command.text === "string" ? command.text : null,
    text_style: command.text_style as TextStyle | undefined,
    ...(command.audio ? { audio: { ...(command.audio as Clip["audio"]) } } : {}),
  });
  if (insert) {
    const moves = !!command.ripple && track.clips.some((c) => endOf(c) > start);
    if (command.ripple) {
      for (const c of [...track.clips]) {
        const at = start - c.timeline_start_us;
        if (at <= 0 || endOf(c) <= start) continue;
        track.clips.push(rightHalf(c, at));
        cutTail(c, at);
      }
      shiftFrom(track, start, duration_us);
    } else clearRange(track, start, start + duration_us);
    if (moves) rippleSynced(p, track, start, duration_us);
  }
  track.clips.push(clip);
  sort(track);
  return { clip, track };
}

/** Place a copied clip with everything that was set on it. */
export function paste(p: Project, command: Command) {
  const track = trackOf(p, command.track_id);
  const clip = structuredClone(command.clip) as Clip;
  const a = p.assets.find((a) => a.id === clip.asset_id);
  const generated = clip.text != null || clip.asset_id === "adjustment";
  if (!a && !generated)
    throw new EditError("The media for " + clip.name + " is no longer in this project", "NOT_FOUND");
  const fits =
    track.kind === "audio" ? a?.has_audio : track.kind === "video" ? a?.kind !== "audio" : generated;
  if (!fits) throw new EditError(track.name + " cannot hold this kind of clip");
  clip.id = id("clp");
  clip.linked_clip_id = null;
  clip.timeline_start_us = Math.max(0, Math.round(Number(command.timeline_start_us ?? 0)));
  clip.duration_us = Math.max(SHORTEST, Math.min(clip.duration_us, longest(p, clip)));
  track.clips.push(clip);
  sort(track);
  return clip;
}

export function removeClip(p: Project, clipId: unknown, ripple: boolean) {
  const { track, clip, index } = locate(p, clipId);
  track.clips.splice(index, 1);
  if (ripple) {
    shiftFrom(track, endOf(clip), -clip.duration_us);
    // Deleting a linked pair sends both halves. Each closes its own track, and
    // the first one carries everything else.
    const partner = clip.linked_clip_id;
    if (!partner || find(p, partner)) rippleSynced(p, track, endOf(clip), -clip.duration_us, partner);
  }
  return clip;
}

export function move(p: Project, command: Command) {
  const { track, clip, index } = locate(p, command.clip_id);
  const to = command.target_track_id ? trackOf(p, command.target_track_id) : track;
  checkAccepts(to, track, clip);
  const start = Math.max(
    0,
    Math.round(Number(command.new_timeline_start_us ?? command.new_start_us ?? clip.timeline_start_us)),
  );
  const delta = start - clip.timeline_start_us;
  clip.timeline_start_us = start;
  track.clips.splice(index, 1);
  to.clips.push(clip);
  sort(to);
  const partner = delta && clip.linked_clip_id ? find(p, clip.linked_clip_id) : undefined;
  if (partner && !partner.track.locked) {
    partner.clip.timeline_start_us = Math.max(0, partner.clip.timeline_start_us + delta);
    sort(partner.track);
    return [clip, partner.clip];
  }
  return [clip];
}

export function trim(p: Project, command: Command) {
  const place = locate(p, command.clip_id);
  const both = [place, paired(p, place)].filter((x) => !!x);
  const { clip } = place;
  const start = clip.timeline_start_us,
    end = endOf(clip);
  const wanted =
    command.new_start_us != null ? Number(command.new_start_us) - start : Number(command.delta_in_us ?? 0);
  const delta = Math.min(
    clip.duration_us - SHORTEST,
    Math.max(
      Math.round(wanted),
      ...both.map((b) => -headRoom(p, b.clip)),
      // A ripple trim closes the gap, so the start may pass zero here.
      command.ripple ? -UNLIMITED : -start,
    ),
  );
  const duration = Math.max(
    SHORTEST,
    Math.min(
      command.new_duration_us != null
        ? Math.round(Number(command.new_duration_us))
        : clip.duration_us - delta,
      ...both.map((b) => {
        const cut = structuredClone(b.clip);
        cut.source_in_us = sourceAt(cut, delta);
        shiftKeys(cut, delta);
        return longest(p, cut);
      }),
    ),
  );
  const at = command.ripple ? start : start + delta;
  const shift = at + duration - end;
  for (const { clip: c } of both) {
    c.source_in_us = sourceAt(c, delta);
    c.timeline_start_us = at;
    c.duration_us = duration;
    if (delta) shiftKeys(c, delta);
  }
  both.forEach(({ track, clip: c }, i) => {
    if (command.ripple && shift) {
      shiftFrom(track, end, shift, c.id);
      rippleSynced(p, track, end, shift, both[1 - i]?.clip.id);
    }
    sort(track);
  });
  return clip;
}

export function slip(p: Project, clipId: unknown, wanted: number) {
  const place = locate(p, clipId);
  const both = [place, paired(p, place)].filter((x) => !!x);
  let delta = Math.round(wanted);
  for (const { clip: c } of both) {
    const [low, high] = sourceRange(c),
      length = mediaLength(p, c);
    delta = clamp(delta, -low, length == null ? UNLIMITED : Math.max(0, length - high));
  }
  for (const { clip: c } of both) c.source_in_us += delta;
  return place.clip;
}

export function slide(p: Project, clipId: unknown, wanted: number) {
  const { track, clip, index } = locate(p, clipId);
  const start = clip.timeline_start_us,
    end = endOf(clip);
  const prev = track.clips[index - 1] as Clip | undefined,
    next = track.clips[index + 1] as Clip | undefined;
  const joinsPrev = !!prev && Math.abs(endOf(prev) - start) <= TOUCHING,
    joinsNext = !!next && Math.abs(next.timeline_start_us - end) <= TOUCHING;
  let delta = Math.max(Math.round(wanted), -start);
  if (prev)
    delta = joinsPrev
      ? Math.min(Math.max(delta, SHORTEST - prev.duration_us), longest(p, prev) - prev.duration_us)
      : Math.max(delta, endOf(prev) - start);
  if (next)
    delta = joinsNext
      ? Math.max(Math.min(delta, next.duration_us - SHORTEST), -headRoom(p, next))
      : Math.min(delta, next.timeline_start_us - end);
  clip.timeline_start_us += delta;
  if (prev && joinsPrev) prev.duration_us += delta;
  if (next && joinsNext) {
    next.source_in_us = sourceAt(next, delta);
    next.timeline_start_us += delta;
    next.duration_us -= delta;
    shiftKeys(next, delta);
  }
  sort(track);
  return clip;
}

export function roll(p: Project, leftId: unknown, rightId: unknown, wanted: number) {
  const a = locate(p, leftId),
    b = locate(p, rightId);
  if (a.track !== b.track) throw new EditError("Adjacent clips not found", "NOT_FOUND");
  const left = a.clip,
    right = b.clip;
  const delta = Math.min(
    Math.max(Math.round(wanted), SHORTEST - left.duration_us, -headRoom(p, right)),
    right.duration_us - SHORTEST,
    longest(p, left) - left.duration_us,
  );
  left.duration_us += delta;
  right.source_in_us = sourceAt(right, delta);
  right.timeline_start_us += delta;
  right.duration_us -= delta;
  shiftKeys(right, delta);
  return [left, right];
}

export function duplicate(p: Project, command: Command) {
  const { track, clip } = locate(p, command.clip_id);
  const to = command.target_track_id ? trackOf(p, command.target_track_id) : track;
  checkAccepts(to, track, clip);
  const copy = structuredClone(clip);
  copy.id = id("clp");
  copy.linked_clip_id = null;
  copy.timeline_start_us = Math.max(0, Math.round(Number(command.new_timeline_start_us ?? endOf(clip))));
  to.clips.push(copy);
  sort(to);
  return copy;
}

export function setSpeed(p: Project, clipId: unknown, speed: number) {
  if (!(speed >= 0.05 && speed <= 16)) throw new EditError("Speed must be between 0.05 and 16");
  const place = locate(p, clipId);
  for (const { track, clip } of [place, paired(p, place)].filter((x) => !!x)) {
    const end = endOf(clip);
    retime(clip, speed);
    pushOverlap(track, clip, end);
    sort(track);
  }
  return place.clip;
}
export function rateStretch(p: Project, clipId: unknown, duration: number) {
  const { clip } = locate(p, clipId);
  if (clip.freeze || clip.text != null) throw new EditError("Only video and audio can be stretched");
  return setSpeed(
    p,
    clipId,
    clamp((clip.duration_us * clip.speed) / Math.max(SHORTEST, Math.round(duration)), 0.05, 16),
  );
}

const canRetime = (c: Clip) => !c.freeze && c.text == null && c.asset_id !== "adjustment";
export function setReverse(p: Project, clipId: unknown, reverse: boolean) {
  const place = locate(p, clipId);
  if (!canRetime(place.clip)) throw new EditError("Only video and audio can play backwards");
  for (const { clip: c } of [place, paired(p, place)].filter((x) => !!x)) {
    if (!!c.reverse === reverse) continue;
    // The same media plays from its other end, with the ramp mirrored.
    c.source_in_us = sourceAt(c, c.duration_us);
    c.reverse = reverse;
    // A mask belongs to what it covers, so it turns around too.
    for (const [name, keys] of Object.entries(c.keyframes)) {
      if (!keys.length || (name !== RAMP && !name.startsWith("mask."))) continue;
      const easings = keys.map((k) => k.easing);
      const flip = { ease_in: "ease_out", ease_out: "ease_in" } as Record<string, Keyframe["easing"]>;
      c.keyframes[name] = [...keys].reverse().map((k, i) => {
        const easing = easings[Math.max(0, easings.length - 2 - i)];
        return { ...k, time_us: c.duration_us - k.time_us, easing: flip[easing] ?? easing };
      });
    }
  }
  return place.clip;
}
export type RampPoint = { at: number; speed: number };
function fitRamp(c: Clip, points: RampPoint[]) {
  const before = structuredClone(c);
  const span = Math.abs(sourceOffset(c, c.duration_us)),
    old = c.duration_us;
  delete c.keyframes[RAMP];
  const keys = (length: number): Keyframe[] =>
    points
      .map((p) => ({
        time_us: Math.round(p.at * length),
        value: Math.fround(p.speed),
        easing: "ease_in_out" as const,
      }))
      .sort((a, b) => a.time_us - b.time_us)
      .filter((k, i, all) => !i || k.time_us !== all[i - 1].time_us);
  // Measure the curve over a unit clip, then fit it to the media it must play.
  const unit = 1e9;
  let length = span / c.speed;
  if (points.length) {
    c.keyframes[RAMP] = keys(unit);
    length = (span * unit) / Math.abs(sourceOffset(c, unit));
    c.keyframes[RAMP] = keys(length);
  }
  c.duration_us = Math.max(SHORTEST, Math.round(length));
  // Other animation keeps its place along the clip.
  for (const [name, list] of Object.entries(c.keyframes))
    if (name.startsWith("mask."))
      // A mask belongs to what it covers, so it stays with that moment.
      for (const k of list) k.time_us = Math.round(localFor(c, sourceOffset(before, k.time_us)));
    else if (name !== RAMP) for (const k of list) k.time_us = Math.round((k.time_us * c.duration_us) / old);
}
export function setRamp(p: Project, clipId: unknown, points: RampPoint[]) {
  if (
    points.length > 32 ||
    !points.every((p) => p.at >= 0 && p.at <= 1 && p.speed >= MIN_RAMP && p.speed <= MAX_RAMP)
  )
    throw new EditError("A speed ramp takes up to 32 points, each between 0.05 and 16 times");
  const place = locate(p, clipId);
  if (!canRetime(place.clip)) throw new EditError("Only video and audio can change speed");
  for (const { track, clip } of [place, paired(p, place)].filter((x) => !!x)) {
    const end = endOf(clip);
    fitRamp(clip, points);
    pushOverlap(track, clip, end);
    sort(track);
  }
  return place.clip;
}
/** The speed curve decides the duration, so it has its own command. */
export function checkAnimatable(property: unknown) {
  if (property === RAMP) throw new EditError("Use set_speed_ramp to vary the speed");
}
export function setKeys(p: Project, clipId: unknown, property: string, keys: Keyframe[]) {
  checkAnimatable(property);
  if (keys.length > 5000 || keys.some((k) => !Number.isFinite(k.value)))
    throw new EditError("Invalid keyframes");
  const { clip } = locate(p, clipId);
  const sorted = [...keys]
    .sort((a, b) => a.time_us - b.time_us)
    .filter((k, i, all) => !i || k.time_us !== all[i - 1].time_us);
  if (sorted.length) clip.keyframes[property] = sorted;
  else delete clip.keyframes[property];
  return clip;
}
export const DEFAULT_MASK: Mask = {
  shape: "ellipse",
  mode: "cut",
  x: 0,
  y: 0,
  width: 0.4,
  height: 0.5,
  rotation_deg: 0,
  feather: 0.03,
  invert: false,
};
export function setMask(p: Project, clipId: unknown, mask: Partial<Mask> | null) {
  const { clip } = locate(p, clipId);
  clip.mask = mask && { ...DEFAULT_MASK, ...mask };
  if (!mask)
    for (const name of Object.keys(clip.keyframes)) if (name.startsWith("mask.")) delete clip.keyframes[name];
  return clip;
}

export function createMulticam(p: Project, command: Command) {
  const angles = (command.angles ?? []) as Angle[],
    name = String(command.name ?? "Multicam");
  if (angles.length < 2 || angles.length > 9) throw new EditError("Choose between two and nine cameras");
  const asset = (id: string) => {
    const a = p.assets.find((a) => a.id === id);
    if (!a) throw new EditError("Source media not found", "NOT_FOUND");
    return a;
  };
  if (angles.some((a) => asset(a.asset_id).kind !== "video"))
    throw new EditError("Every camera must be a video");
  if (new Set(angles.map((a) => a.asset_id)).size < angles.length)
    throw new EditError("Each camera can be used once");
  // Only the stretch every camera recorded can be switched freely.
  const from = Math.max(...angles.map((a) => -a.offset_us)),
    to = Math.min(...angles.map((a) => asset(a.asset_id).duration_us - a.offset_us));
  if (to - from < SECOND / 2) throw new EditError("These recordings do not overlap");
  const start = Math.max(0, Math.round(Number(command.timeline_start_us ?? 0))),
    group = id("cam");
  const place = (trackId: unknown, angle: Angle, sound: boolean) => {
    const track = trackOf(p, trackId);
    if (sound ? track.kind !== "audio" || !asset(angle.asset_id).has_audio : track.kind !== "video")
      throw new EditError(track.name + " cannot hold this kind of clip");
    clearRange(track, start, start + to - from);
    const clip = createDefaultClip({
      id: id("clp"),
      asset_id: angle.asset_id,
      name: sound ? angle.name : name,
      timeline_start_us: start,
      source_in_us: from + angle.offset_us,
      duration_us: to - from,
      category: sound ? "audio" : "video",
    });
    if (!sound) clip.multicam_id = group;
    track.clips.push(clip);
    sort(track);
    return clip;
  };
  const picture = place(command.track_id, angles[0], false);
  if (command.audio_track_id && command.audio_asset_id) {
    const angle = angles.find((a) => a.asset_id === command.audio_asset_id);
    if (!angle) throw new EditError("Source media not found", "NOT_FOUND");
    const sound = place(command.audio_track_id, angle, true);
    // One recording carries the sound all the way through.
    picture.audio.muted = true;
    picture.linked_clip_id = sound.id;
    sound.linked_clip_id = picture.id;
  }
  p.multicams = [...(p.multicams ?? []), { id: group, name, angles }];
  return picture;
}
export function switchAngle(p: Project, clipId: unknown, assetId: unknown, at?: number | null) {
  const { clip } = locate(p, clipId);
  if (clip.asset_id === assetId) return clip;
  const group = p.multicams?.find((m) => m.id === clip.multicam_id);
  if (!group) throw new EditError("This is not a multicam clip");
  const old = group.angles.find((a) => a.asset_id === clip.asset_id),
    next = group.angles.find((a) => a.asset_id === assetId);
  if (!old || !next) throw new EditError("Source media not found", "NOT_FOUND");
  const shift = next.offset_us - old.offset_us;
  const inside = at != null && at > clip.timeline_start_us + SHORTEST && at < endOf(clip) - SHORTEST;
  const part = structuredClone(clip);
  if (inside) cutHead(part, at - clip.timeline_start_us);
  const [low, high] = sourceRange(part);
  const length = p.assets.find((a) => a.id === assetId)?.duration_us ?? 0;
  // A frame of tolerance, since cameras start at slightly different moments.
  if (low + shift < -50_000 || high + shift > length + 50_000)
    throw new EditError(next.name + " was not recording here");
  let target = clip;
  if (inside) {
    target = split(p, clipId, at).right;
    // The sound stays in one piece, so it no longer pairs with one part.
    for (const c of p.tracks.flatMap((t) => t.clips))
      if (c.id === clipId || c.linked_clip_id === clipId) c.linked_clip_id = null;
  }
  target.asset_id = next.asset_id;
  target.source_in_us = clamp(target.source_in_us + shift, 0, length);
  return target;
}

export const PLUGIN_PARAMS = 8;
export function checkPlugin(value: unknown): Plugin {
  const v = value as Plugin,
    plain = (s: unknown) => typeof s === "string" && /^[\w.-]{1,64}$/.test(s);
  if (!v || !plain(v.id) || typeof v.name !== "string" || !v.name.trim() || v.name.length > 60)
    throw new EditError("A plugin needs a short name and an id made of letters, digits, dots and dashes");
  if (typeof v.code !== "string" || !v.code.trim() || v.code.length > 65_536)
    throw new EditError("The plugin code must be between 1 byte and 64 KB");
  const params = v.params ?? [];
  if (!Array.isArray(params) || params.length > PLUGIN_PARAMS)
    throw new EditError("A plugin can have up to eight settings");
  const list = params.map((s) => ({
    id: s.id,
    name: String(s.name ?? s.id),
    min: s.min ?? 0,
    max: s.max ?? 100,
    default: s.default,
  }));
  if (
    list.some(
      (s) =>
        !/^(?!time$|size$)[A-Za-z]\w{0,31}$/.test(s.id) ||
        !(s.min < s.max) ||
        !(s.default >= s.min && s.default <= s.max),
    )
  )
    throw new EditError("A plugin setting needs an id, a range and a default inside it");
  return {
    id: v.id,
    name: v.name.trim(),
    about: String(v.about ?? ""),
    author: String(v.author ?? ""),
    params: list,
    code: v.code,
  };
}
export function installPlugin(p: Project, value: unknown) {
  const plugin = checkPlugin(value);
  p.plugins = [...(p.plugins ?? []).filter((x) => x.id !== plugin.id), plugin];
  return plugin;
}
export function removePlugin(p: Project, pluginId: unknown) {
  if (!p.plugins?.some((x) => x.id === pluginId)) throw new EditError("Plugin not found", "NOT_FOUND");
  p.plugins = p.plugins.filter((x) => x.id !== pluginId);
  for (const c of p.tracks.flatMap((t) => t.clips))
    c.effects = c.effects.filter((e) => e.kind !== "plugin:" + pluginId);
}

const HELD = {
  transform: ["x", "y", "scale_x", "scale_y", "rotation_deg", "opacity"],
  color: ["exposure", "contrast", "saturation", "temperature"],
} as const;
export function freeze(p: Project, clipId: unknown, at: number, duration: number) {
  const { track, clip } = locate(p, clipId);
  if (
    p.assets.find((a) => a.id === clip.asset_id)?.kind !== "video" ||
    at < clip.timeline_start_us ||
    at >= endOf(clip)
  )
    throw new EditError("Choose a moment inside a video clip");
  const hold = clamp(Math.round(duration), SHORTEST, 600 * SECOND);
  const local = at - clip.timeline_start_us;
  const still = rightHalf(clip, local);
  still.linked_clip_id = null;
  cutTail(still, hold);
  still.speed = 1;
  still.reverse = false;
  still.freeze = true;
  still.audio.muted = true;
  still.keyframes = {};
  // Hold the look of the moment, not the rest of the animation.
  for (const section of ["transform", "color"] as const) {
    const values = still[section] as unknown as Record<string, number>;
    for (const key of HELD[section]) values[key] = property(clip, section + "." + key, local, values[key]);
  }
  const partner = paired(p, { track, clip, index: 0 });
  let start = at;
  if (local <= SHORTEST) start = clip.timeline_start_us;
  else if (local >= clip.duration_us - SHORTEST) start = endOf(clip);
  else split(p, clipId, at);
  still.timeline_start_us = start;
  shiftFrom(track, start, hold);
  if (partner) {
    // Linked sound pauses with the picture.
    if (start > partner.clip.timeline_start_us && start < endOf(partner.clip))
      split(p, partner.clip.id, start);
    shiftFrom(partner.track, start, hold);
  }
  rippleSynced(p, track, start, hold, partner?.clip.id);
  track.clips.push(still);
  sort(track);
  return still;
}

export function link(p: Project, a: unknown, b: unknown) {
  if (a === b) throw new EditError("Choose two clips to link");
  const x = locate(p, a).clip,
    y = locate(p, b).clip;
  x.linked_clip_id = y.id;
  y.linked_clip_id = x.id;
}

export function cutRange(p: Project, command: Command) {
  const start = Math.max(0, Math.round(Number(command.start_us ?? 0))),
    end = Math.round(Number(command.end_us ?? start));
  if (end <= start) throw new EditError("Invalid In/Out range");
  const only = command.track_ids as string[] | null | undefined;
  for (const t of p.tracks) {
    if (t.locked || (only?.length && !only.includes(t.id))) continue;
    clearRange(t, start, end);
    if (command.type === "extract_range") shiftFrom(t, end, start - end);
    sort(t);
  }
}

export function setTransition(c: Clip, out: boolean, tr: ClipTransition | null) {
  if (out) {
    c.transition_out = tr;
    c.transition_out_us = tr?.duration_us ?? 0;
  } else {
    c.transition_in = tr;
    c.transition_in_us = tr?.duration_us ?? 0;
  }
}
