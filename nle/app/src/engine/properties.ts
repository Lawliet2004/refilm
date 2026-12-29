import type { Edit } from "../store/useStudioStore";
import type { Clip, ColorGrade, Effect, Mask, Transform } from "../types";
import { clamp } from "./demoProject";

type Section = "transform" | "color" | "audio" | "mask";
type Values = Partial<Transform> | Partial<ColorGrade> | Partial<Clip["audio"]> | Partial<Mask>;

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
    commands.push({
      type: section === "mask" ? "set_clip_mask" : "update_" + section,
      clip_id: clip.id,
      [section]: patch,
    });
  const preview: Clip = { ...clip, [section]: { ...clip[section], ...patch }, keyframes: keys } as Clip;
  const command = commands.length === 1 ? commands[0] : { type: "batch", label: "Edit " + section, commands };
  return { preview, command };
}

/** Change one number of an effect, on its curve when it is animated. */
export function effectEdit(clip: Clip, fx: Effect, name: string, value: number, at: number) {
  const property = `effect.${fx.id}.${name}`;
  const points = clip.keyframes[property];
  if (points?.length) {
    const local = clamp(Math.round(at - clip.timeline_start_us), 0, clip.duration_us);
    const old = points.find((k) => Math.abs(k.time_us - local) <= 1000);
    const key = {
      value,
      time_us: old?.time_us ?? local,
      easing: old?.easing ?? ("ease_in_out" as const),
    };
    const keys = [...points.filter((k) => k !== old), key].sort((a, b) => a.time_us - b.time_us);
    return {
      preview: { ...clip, keyframes: { ...clip.keyframes, [property]: keys } },
      command: {
        type: "set_keyframe",
        clip_id: clip.id,
        property,
        value,
        local_time_us: key.time_us,
        easing: key.easing,
      } as Edit,
    };
  }
  const params = { ...fx.params, [name]: value };
  return {
    preview: { ...clip, effects: clip.effects.map((e) => (e.id === fx.id ? { ...e, params } : e)) },
    command: { type: "update_effect", clip_id: clip.id, effect_id: fx.id, params: { [name]: value } } as Edit,
  };
}
