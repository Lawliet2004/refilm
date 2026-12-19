import type { Edit } from "../store/useStudioStore";
import type { Clip, ColorGrade, Transform } from "../types";
import { clamp } from "./demoProject";

type Section = "transform" | "color" | "audio";
type Values = Partial<Transform> | Partial<ColorGrade> | Partial<Clip["audio"]>;

// An animated parameter must be edited on its curve. Editing only its fallback
// value would leave the preview unchanged as soon as the first keyframe exists.
export function propertyEdit(clip: Clip, section: Section, values: Values, at: number) {
  const local = clamp(Math.round(at - clip.timeline_start_us), 0, clip.duration_us);
  const keys = { ...clip.keyframes };
  const patch: Record<string, unknown> = {};
  const commands: Edit[] = [];
  for (const [attr, value] of Object.entries(values)) {
    const name = section + "." + attr,
      points = keys[name];
    if (!points?.length || typeof value !== "number") {
      patch[attr] = value;
      continue;
    }
    const existing = points.find((k) => Math.abs(k.time_us - local) <= 1000);
    const key = {
      value,
      time_us: existing?.time_us ?? local,
      easing: existing?.easing ?? ("ease_in_out" as const),
    };
    keys[name] = [...points.filter((k) => k !== existing), key].sort((a, b) => a.time_us - b.time_us);
    commands.push({
      type: "set_keyframe",
      clip_id: clip.id,
      property: name,
      value,
      local_time_us: key.time_us,
      easing: key.easing,
    });
  }
  if (Object.keys(patch).length)
    commands.push({ type: "update_" + section, clip_id: clip.id, [section]: patch });
  const preview: Clip = { ...clip, [section]: { ...clip[section], ...patch }, keyframes: keys };
  const command = commands.length === 1 ? commands[0] : { type: "batch", label: "Edit " + section, commands };
  return { preview, command };
}
