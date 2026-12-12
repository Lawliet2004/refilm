import type { MediaAsset, Project } from "../types";
import { footage, type Plan, type Shot } from "./assistant";
import { SECOND } from "./demoProject";

// Positive changes in a waveform's peak envelope indicate percussion and other
// attacks. Comparing with the preceding 80 ms filters out sustained loud notes.
function accents(peaks: number[], span: number) {
  const rate = peaks.length / span;
  if (!Number.isFinite(rate) || rate < 12) return [];
  const lookback = Math.max(1, Math.round(rate * 0.08));
  const strengths = peaks.map((v, i) => {
    if (i < lookback) return 0;
    let mean = 0;
    for (let j = i - lookback; j < i; j++) mean += Math.abs(peaks[j]);
    return Math.max(0, Math.abs(v) - mean / lookback);
  });
  let max = 0;
  for (const s of strengths) max = Math.max(max, s);
  if (max < 0.02) return [];
  return strengths.flatMap((s, i) =>
    s > max * 0.21 && s >= strengths[i - 1] && s > (strengths[i + 1] ?? 0)
      ? [{ time: i / rate, strength: s / max }]
      : [],
  );
}

// Move each internal boundary at most a quarter second, preserve the final
// duration, and never shift a cut beyond either source's available handles.
export function alignToMusic(p: Project, plan: Plan, music: MediaAsset, peaks: number[]): Plan {
  const points = accents(peaks, music.duration_us / SECOND);
  if (!points.length) return plan;
  const media = footage(p),
    fps = p.settings.fps;
  const shots = plan.shots.map((shot) => [...shot] as Shot);
  let start = 0;
  for (let i = 0; i + 1 < shots.length; i++) {
    const a = shots[i],
      b = shots[i + 1],
      boundary = start + a[2];
    const limit = media[a[0]]?.duration_us / SECOND;
    let best = 0,
      shift = 0;
    for (const point of points) {
      if (point.time < boundary - 0.25) continue;
      if (point.time > boundary + 0.25) break;
      const move = Math.round(point.time * fps) / fps - boundary;
      if (
        Math.abs(move) > 0.25 ||
        a[1] + a[2] + move > limit ||
        b[1] + move < 0 ||
        a[2] + move < 0.35 ||
        b[2] - move < 0.35
      )
        continue;
      const score = point.strength * (1 - Math.abs(move) * 2.4);
      if (score > best) {
        shift = move;
        best = score;
      }
    }
    a[2] += shift;
    b[1] += shift;
    b[2] -= shift;
    start = boundary + shift;
  }
  return { ...plan, shots };
}
