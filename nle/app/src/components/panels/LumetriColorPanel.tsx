import React, { useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { findSelectedClip, useStudioStore } from "../../store/useStudioStore";
import { ColorGrade } from "../../types";
import { ScrubNumber } from "../ScrubNumber";

const DEFAULT_COLOR: ColorGrade = {
  exposure: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  vibrance: 0,
  vignette: 0,
  sharpen: 0,
  lut_path: null,
  lut_strength: 1,
};

export const LumetriColorPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const dispatch = useStudioStore((s) => s.dispatch);
  const [sec, setSec] = useState({ basic: true, creative: true, vignette: true });

  const clip = findSelectedClip(project);
  if (!clip) {
    return (
      <div className="pr-panel">
        <div className="pr-empty-state">Select a clip on the timeline to grade with Lumetri Color.</div>
      </div>
    );
  }

  const color: ColorGrade = { ...DEFAULT_COLOR, ...clip.color };

  const setField = <K extends keyof ColorGrade>(key: K, value: ColorGrade[K]) => {
    dispatch({
      type: "update_color",
      clip_id: clip.id,
      color: { ...color, [key]: value },
    });
  };

  const resetAll = () => {
    dispatch({
      type: "update_color",
      clip_id: clip.id,
      color: { ...DEFAULT_COLOR },
    });
  };

  const sliderRow = (
    label: string,
    key: keyof ColorGrade,
    min: number,
    max: number,
    step: number,
    defaultVal: number
  ) => {
    const val = (color[key] as number) ?? defaultVal;
    return (
      <div className="lumetri-row" key={key}>
        <span
          className="lumetri-label"
          title="Double-click to reset"
          onDoubleClick={() => setField(key, defaultVal as never)}
        >
          {label}
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={val}
          onChange={(e) => setField(key, parseFloat(e.target.value) as never)}
        />
        <ScrubNumber
          value={val}
          min={min}
          max={max}
          step={step}
          decimals={2}
          onChange={(v) => setField(key, v as never)}
        />
      </div>
    );
  };

  return (
    <div className="pr-panel">
      <div className="pr-panel-toolbar">
        <span className="truncate" style={{ fontWeight: 600 }}>
          Lumetri · {clip.name}
        </span>
        <button className="pr-btn compact" onClick={resetAll} title="Reset Lumetri Color">
          <RotateCcw size={10} /> Reset
        </button>
      </div>

      <div className="pr-panel-body ec-body">
        <div className="ec-section">
          <div className="ec-sec-hdr" onClick={() => setSec((s) => ({ ...s, basic: !s.basic }))}>
            {sec.basic ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Basic Correction</span>
          </div>
          {sec.basic && (
            <div className="lumetri-group">
              {sliderRow("Temperature", "temperature", -1, 1, 0.02, 0)}
              {sliderRow("Tint", "tint", -1, 1, 0.02, 0)}
              {sliderRow("Exposure", "exposure", -2, 2, 0.05, 0)}
              {sliderRow("Contrast", "contrast", 0, 2, 0.02, 1)}
              {sliderRow("Highlights", "highlights", -1, 1, 0.02, 0)}
              {sliderRow("Shadows", "shadows", -1, 1, 0.02, 0)}
              {sliderRow("Whites", "whites", -1, 1, 0.02, 0)}
              {sliderRow("Blacks", "blacks", -1, 1, 0.02, 0)}
              {sliderRow("Saturation", "saturation", 0, 2, 0.02, 1)}
            </div>
          )}
        </div>

        <div className="ec-section">
          <div
            className="ec-sec-hdr"
            onClick={() => setSec((s) => ({ ...s, creative: !s.creative }))}
          >
            {sec.creative ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Creative</span>
          </div>
          {sec.creative && (
            <div className="lumetri-group">
              {sliderRow("Vibrance", "vibrance", -1, 1, 0.02, 0)}
              {sliderRow("Sharpen", "sharpen", 0, 1, 0.02, 0)}
            </div>
          )}
        </div>

        <div className="ec-section">
          <div
            className="ec-sec-hdr"
            onClick={() => setSec((s) => ({ ...s, vignette: !s.vignette }))}
          >
            {sec.vignette ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Vignette</span>
          </div>
          {sec.vignette && (
            <div className="lumetri-group">
              {sliderRow("Amount", "vignette", -1, 1, 0.02, 0)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
