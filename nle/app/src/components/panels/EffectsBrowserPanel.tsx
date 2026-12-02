import React, { useState } from "react";
import { Search, Sparkles } from "lucide-react";
import { findSelectedClip, useStudioStore } from "../../store/useStudioStore";
import { ColorGrade } from "../../types";

interface EffectPreset {
  id: string;
  category: "Color Looks" | "Motion" | "Audio";
  name: string;
  desc: string;
  apply: (
    clipId: string,
    dispatch: (cmd: Record<string, unknown>) => Promise<unknown>,
    currentColor: ColorGrade
  ) => void;
}

const PRESETS: EffectPreset[] = [
  {
    id: "teal-orange",
    category: "Color Looks",
    name: "Teal & Orange Blockbuster",
    desc: "Warm highlights, crisp contrast, subtle vignette",
    apply: (id, dispatch, base) =>
      dispatch({
        type: "update_color",
        clip_id: id,
        color: {
          ...base,
          exposure: 0.05,
          contrast: 1.18,
          saturation: 1.15,
          temperature: 0.22,
          tint: -0.08,
          shadows: -0.15,
          highlights: 0.12,
          vibrance: 0.25,
          vignette: 0.35,
        },
      }),
  },
  {
    id: "noir-bw",
    category: "Color Looks",
    name: "Film Noir B&W",
    desc: "High-contrast monochrome with deep blacks",
    apply: (id, dispatch, base) =>
      dispatch({
        type: "update_color",
        clip_id: id,
        color: {
          ...base,
          exposure: 0.0,
          contrast: 1.38,
          saturation: 0.0,
          temperature: 0,
          blacks: -0.2,
          whites: 0.15,
          vignette: 0.45,
        },
      }),
  },
  {
    id: "golden-hour",
    category: "Color Looks",
    name: "Golden Hour Warm",
    desc: "Sunlit warmth with lifted shadows",
    apply: (id, dispatch, base) =>
      dispatch({
        type: "update_color",
        clip_id: id,
        color: {
          ...base,
          exposure: 0.15,
          contrast: 1.08,
          saturation: 1.18,
          temperature: 0.4,
          shadows: 0.18,
          vibrance: 0.2,
          vignette: 0.18,
        },
      }),
  },
  {
    id: "cool-cinema",
    category: "Color Looks",
    name: "Cool Sci-Fi Grade",
    desc: "Steel-blue shadows and punchy midtones",
    apply: (id, dispatch, base) =>
      dispatch({
        type: "update_color",
        clip_id: id,
        color: {
          ...base,
          exposure: -0.05,
          contrast: 1.22,
          saturation: 0.92,
          temperature: -0.35,
          tint: 0.08,
          vignette: 0.3,
        },
      }),
  },
  {
    id: "pip-corner",
    category: "Motion",
    name: "Picture-in-Picture (Bottom Right)",
    desc: "Scale 35% positioned in lower-right corner",
    apply: (id, dispatch) =>
      dispatch({
        type: "update_transform",
        clip_id: id,
        transform: {
          x: 0.29,
          y: 0.28,
          scale_x: 0.35,
          scale_y: 0.35,
          rotation_deg: 0,
          opacity: 1,
          anchor_x: 0,
          anchor_y: 0,
        },
      }),
  },
  {
    id: "ken-burns",
    category: "Motion",
    name: "Ken Burns Slow Push-In",
    desc: "Keyframed 100% -> 115% smooth zoom",
    apply: (id, dispatch) =>
      dispatch({
        type: "batch",
        label: "Apply Ken Burns Push-In",
        commands: [
          {
            type: "set_keyframe",
            clip_id: id,
            property: "transform.scale_x",
            local_time_us: 0,
            value: 1.0,
            easing: "ease_in_out",
          },
          {
            type: "set_keyframe",
            clip_id: id,
            property: "transform.scale_y",
            local_time_us: 0,
            value: 1.0,
            easing: "ease_in_out",
          },
          {
            type: "set_keyframe",
            clip_id: id,
            property: "transform.scale_x",
            local_time_us: 4_000_000,
            value: 1.15,
            easing: "ease_in_out",
          },
          {
            type: "set_keyframe",
            clip_id: id,
            property: "transform.scale_y",
            local_time_us: 4_000_000,
            value: 1.15,
            easing: "ease_in_out",
          },
        ],
      }),
  },
  {
    id: "audio-fade",
    category: "Audio",
    name: "Smooth Constant Fade In / Out",
    desc: "0.5s fade in & 0.5s fade out",
    apply: (id, dispatch) =>
      dispatch({
        type: "update_audio",
        clip_id: id,
        audio: {
          gain: 1.0,
          pan: 0.0,
          muted: false,
          fade_in_us: 500_000,
          fade_out_us: 500_000,
        },
      }),
  },
];

export const EffectsBrowserPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const dispatch = useStudioStore((s) => s.dispatch);
  const setStatusMsg = useStudioStore((s) => s.setStatusMsg);
  const [q, setQ] = useState("");

  const clip = findSelectedClip(project);
  const filtered = PRESETS.filter(
    (p) =>
      p.name.toLowerCase().includes(q.toLowerCase()) ||
      p.category.toLowerCase().includes(q.toLowerCase())
  );

  return (
    <div className="pr-panel">
      <div className="pr-panel-toolbar">
        <div className="pr-search">
          <Search size={11} />
          <input placeholder="Search effects & presets..." value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <div className="pr-panel-body">
        {!clip && (
          <div className="pr-hint" style={{ marginBottom: 8 }}>
            Select a clip on the timeline to apply presets.
          </div>
        )}
        {(["Color Looks", "Motion", "Audio"] as const).map((cat) => {
          const items = filtered.filter((p) => p.category === cat);
          if (items.length === 0) return null;
          return (
            <div key={cat} className="fx-cat">
              <div className="fx-cat-title">{cat}</div>
              {items.map((p) => (
                <button
                  key={p.id}
                  className="fx-item"
                  disabled={!clip}
                  onClick={() => {
                    if (!clip) return;
                    p.apply(clip.id, dispatch, clip.color);
                    setStatusMsg(`Applied "${p.name}" to ${clip.name}`);
                  }}
                >
                  <Sparkles size={11} className="fx-icon" />
                  <div className="fx-text">
                    <div className="fx-name">{p.name}</div>
                    <div className="fx-desc">{p.desc}</div>
                  </div>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
};
