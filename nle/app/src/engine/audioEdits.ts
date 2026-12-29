import type { Edit } from "../store/useStudioStore";
import type { Clip, Project } from "../types";
import { clamp, endOf, SECOND } from "./demoProject";
import { localFor, sourceRange } from "./timing";

type Waves = Record<string, number[]>;
/** Peak levels of the part of the media a clip plays. */
function playedPeaks(p: Project, c: Clip, waves: Waves) {
  const a = p.assets.find((a) => a.id === c.asset_id),
    wave = waves[c.asset_id];
  if (!a?.has_audio || !wave?.length || !a.duration_us) return;
  const at = (us: number) => (us / a.duration_us) * wave.length;
  const [from, to] = sourceRange(c);
  return {
    wave: wave.slice(Math.floor(at(from)), Math.max(1, Math.ceil(at(to)))),
    first: Math.floor(at(from)),
    scale: a.duration_us / wave.length,
  };
}

/** Raise or lower each clip so its loudest moment sits just under full scale. */
export function normalizeEdit(p: Project, clips: Clip[], waves: Waves): Edit {
  const commands = clips.flatMap((c) => {
    const peak = Math.max(0, ...(playedPeaks(p, c, waves)?.wave ?? []));
    if (peak < 0.005) return [];
    const gain = +clamp(0.89 / peak, 0.05, 4).toFixed(3);
    // Keep an existing volume animation in proportion.
    const keys = (c.keyframes["audio.gain"] ?? []).map((k) => ({
      type: "set_keyframe",
      clip_id: c.id,
      property: "audio.gain",
      local_time_us: k.time_us,
      value: (k.value * gain) / Math.max(0.01, c.audio.gain),
      easing: k.easing,
    }));
    return [{ type: "update_audio", clip_id: c.id, audio: { gain } }, ...keys];
  });
  if (!commands.length) throw new Error("No sound to measure yet. Wait for the waveform to load.");
  return { type: "batch", label: "Even out volume", commands };
}

const LOUD = 0.08,
  JOIN = 0.8 * SECOND,
  RAMP = 0.3 * SECOND;
/** Lower a clip while anything else is audible, and bring it back in the gaps. */
export function duckEdit(p: Project, music: Clip, waves: Waves, amount = 0.3): Edit {
  const spans: [number, number][] = [];
  const own = p.tracks.find((t) => t.clips.some((c) => c.id === music.id));
  for (const t of p.tracks) {
    if (t === own || t.muted || !t.visible) continue;
    for (const c of t.clips) {
      if (!c.enabled || c.audio.muted || c.freeze) continue;
      if (endOf(c) <= music.timeline_start_us || c.timeline_start_us >= endOf(music)) continue;
      const peaks = playedPeaks(p, c, waves);
      if (!peaks) continue;
      const { wave, first, scale } = peaks;
      // When a moment of the media is heard, whichever way the clip runs.
      const heard = (i: number) =>
        c.timeline_start_us + localFor(c, (first + i) * scale - c.source_in_us) - music.timeline_start_us;
      wave.forEach((v, i) => {
        if (v * c.audio.gain * t.gain < LOUD) return;
        const a = heard(i),
          b = heard(i + 1);
        spans.push([Math.min(a, b), Math.max(a, b)]);
      });
    }
  }
  const joined: [number, number][] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = joined[joined.length - 1];
    if (last && from - last[1] < JOIN) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  const heard = joined
    .map(([a, b]) => [Math.max(0, a), Math.min(music.duration_us, b)] as const)
    .filter(([a, b]) => b > a);
  if (!heard.length) throw new Error("Nothing else is audible while this clip plays.");
  const full = music.audio.gain || 1;
  const points = new Map<number, number>();
  const put = (at: number, value: number) => points.set(Math.round(clamp(at, 0, music.duration_us)), value);
  for (const [from, to] of heard) {
    if (from > 0) put(from - RAMP, full);
    put(from, full * amount);
    put(to, full * amount);
    if (to < music.duration_us) put(to + RAMP, full);
  }
  return {
    type: "batch",
    label: "Lower music under other sound",
    commands: [
      ...(music.keyframes["audio.gain"] ?? []).map((k) => ({
        type: "remove_keyframe",
        clip_id: music.id,
        property: "audio.gain",
        local_time_us: k.time_us,
      })),
      ...[...points]
        .sort((a, b) => a[0] - b[0])
        .map(([local_time_us, value]) => ({
          type: "set_keyframe",
          clip_id: music.id,
          property: "audio.gain",
          local_time_us,
          value: +value.toFixed(4),
          easing: "ease_in_out",
        })),
    ],
  };
}
