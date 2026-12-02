import React, { useState } from "react";
import { ChevronDown, ChevronRight, Diamond, RotateCcw, Timer } from "lucide-react";
import { findSelectedClip, useStudioStore } from "../../store/useStudioStore";
import { BlendMode, gainToDb } from "../../types";
import { ScrubNumber } from "../ScrubNumber";

const BLEND_MODES: { value: BlendMode; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "multiply", label: "Multiply" },
  { value: "screen", label: "Screen" },
  { value: "overlay", label: "Overlay" },
  { value: "add", label: "Linear Dodge (Add)" },
];

export const EffectControlsPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const dispatch = useStudioStore((s) => s.dispatch);

  const [uniformScale, setUniformScale] = useState(true);
  const [openSec, setOpenSec] = useState({
    motion: true,
    opacity: true,
    time: true,
    audio: true,
  });

  const clip = findSelectedClip(project);
  if (!clip) {
    return (
      <div className="pr-panel">
        <div className="pr-empty-state">Select a clip on the timeline to inspect Effect Controls.</div>
      </div>
    );
  }

  const localUs = Math.max(0, Math.min(clip.duration_us, playheadUs - clip.timeline_start_us));

  const toggleKeyframe = (prop: string, currentVal: number) => {
    const kfs = clip.keyframes?.[prop] ?? [];
    const existing = kfs.find((k) => Math.abs(k.time_us - localUs) <= 16_667);
    if (existing) {
      dispatch({
        type: "remove_keyframe",
        clip_id: clip.id,
        property: prop,
        local_time_us: existing.time_us,
      });
    } else {
      dispatch({
        type: "set_keyframe",
        clip_id: clip.id,
        property: prop,
        local_time_us: localUs,
        value: currentVal,
        easing: "ease_in_out",
      });
    }
  };

  const renderKfButton = (prop: string, val: number) => {
    const kfs = clip.keyframes?.[prop] ?? [];
    const hasAny = kfs.length > 0;
    const atNow = kfs.some((k) => Math.abs(k.time_us - localUs) <= 16_667);
    return (
      <div className="kf-controls">
        <button
          className={`pr-icon-btn tiny ${hasAny ? "kf-active" : ""}`}
          title={hasAny ? `Keyframed (${kfs.length}) — click to add/remove at playhead` : "Toggle Animation (Add Keyframe)"}
          onClick={() => toggleKeyframe(prop, val)}
        >
          <Timer size={11} />
        </button>
        <button
          className={`pr-icon-btn tiny ${atNow ? "kf-on" : ""}`}
          title="Add/Remove Keyframe at Current Time"
          onClick={() => toggleKeyframe(prop, val)}
        >
          <Diamond size={9} fill={atNow ? "currentColor" : "none"} />
        </button>
      </div>
    );
  };

  const updateTransform = (patch: Partial<typeof clip.transform>) => {
    dispatch({
      type: "update_transform",
      clip_id: clip.id,
      transform: { ...clip.transform, ...patch },
    });
  };

  const updateAudio = (patch: Partial<typeof clip.audio>) => {
    dispatch({
      type: "update_audio",
      clip_id: clip.id,
      audio: { ...clip.audio, ...patch },
    });
  };

  return (
    <div className="pr-panel">
      <div className="pr-panel-toolbar">
        <span className="truncate" style={{ fontWeight: 600 }}>
          {clip.name}
        </span>
        <span className="dim mono">{(clip.duration_us / 1_000_000).toFixed(2)}s</span>
      </div>

      <div className="pr-panel-body ec-body">
        {/* MOTION */}
        <div className="ec-section">
          <div
            className="ec-sec-hdr"
            onClick={() => setOpenSec((s) => ({ ...s, motion: !s.motion }))}
          >
            {openSec.motion ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Video · Motion</span>
            <button
              className="pr-icon-btn tiny"
              title="Reset Motion"
              onClick={(e) => {
                e.stopPropagation();
                updateTransform({
                  x: 0,
                  y: 0,
                  scale_x: 1,
                  scale_y: 1,
                  rotation_deg: 0,
                  anchor_x: 0,
                  anchor_y: 0,
                });
              }}
            >
              <RotateCcw size={10} />
            </button>
          </div>

          {openSec.motion && (
            <div className="ec-rows">
              <div className="ec-row">
                {renderKfButton("transform.x", clip.transform.x)}
                <span className="ec-label">Position</span>
                <div className="ec-pair">
                  <ScrubNumber
                    value={clip.transform.x * 100}
                    min={-200}
                    max={200}
                    step={0.5}
                    decimals={1}
                    suffix="%"
                    onChange={(v) => updateTransform({ x: v / 100 })}
                  />
                  <ScrubNumber
                    value={clip.transform.y * 100}
                    min={-200}
                    max={200}
                    step={0.5}
                    decimals={1}
                    suffix="%"
                    onChange={(v) => updateTransform({ y: v / 100 })}
                  />
                </div>
              </div>

              <div className="ec-row">
                {renderKfButton("transform.scale_x", clip.transform.scale_x)}
                <span className="ec-label">Scale</span>
                <div className="ec-pair">
                  <ScrubNumber
                    value={clip.transform.scale_x * 100}
                    min={5}
                    max={500}
                    step={0.5}
                    decimals={1}
                    suffix="%"
                    onChange={(v) =>
                      updateTransform(
                        uniformScale
                          ? { scale_x: v / 100, scale_y: v / 100 }
                          : { scale_x: v / 100 }
                      )
                    }
                  />
                  {!uniformScale && (
                    <ScrubNumber
                      value={clip.transform.scale_y * 100}
                      min={5}
                      max={500}
                      step={0.5}
                      decimals={1}
                      suffix="%"
                      onChange={(v) => updateTransform({ scale_y: v / 100 })}
                    />
                  )}
                </div>
              </div>

              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label dim">Uniform Scale</span>
                <input
                  type="checkbox"
                  checked={uniformScale}
                  onChange={(e) => setUniformScale(e.target.checked)}
                />
              </div>

              <div className="ec-row">
                {renderKfButton("transform.rotation_deg", clip.transform.rotation_deg)}
                <span className="ec-label">Rotation</span>
                <ScrubNumber
                  value={clip.transform.rotation_deg}
                  min={-360}
                  max={360}
                  step={0.5}
                  decimals={1}
                  suffix="°"
                  onChange={(v) => updateTransform({ rotation_deg: v })}
                />
              </div>

              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label">Anchor Point</span>
                <div className="ec-pair">
                  <ScrubNumber
                    value={(clip.transform.anchor_x ?? 0) * 100}
                    min={-100}
                    max={100}
                    step={0.5}
                    decimals={1}
                    suffix="%"
                    onChange={(v) => updateTransform({ anchor_x: v / 100 })}
                  />
                  <ScrubNumber
                    value={(clip.transform.anchor_y ?? 0) * 100}
                    min={-100}
                    max={100}
                    step={0.5}
                    decimals={1}
                    suffix="%"
                    onChange={(v) => updateTransform({ anchor_y: v / 100 })}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* OPACITY & BLEND */}
        <div className="ec-section">
          <div
            className="ec-sec-hdr"
            onClick={() => setOpenSec((s) => ({ ...s, opacity: !s.opacity }))}
          >
            {openSec.opacity ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Opacity</span>
          </div>
          {openSec.opacity && (
            <div className="ec-rows">
              <div className="ec-row">
                {renderKfButton("transform.opacity", clip.transform.opacity)}
                <span className="ec-label">Opacity</span>
                <ScrubNumber
                  value={clip.transform.opacity * 100}
                  min={0}
                  max={100}
                  step={0.5}
                  decimals={1}
                  suffix="%"
                  onChange={(v) => updateTransform({ opacity: v / 100 })}
                />
              </div>
              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label">Blend Mode</span>
                <select
                  className="pr-select"
                  value={clip.blend_mode ?? "normal"}
                  onChange={(e) =>
                    dispatch({
                      type: "set_clip_blend_mode",
                      clip_id: clip.id,
                      blend_mode: e.target.value,
                    })
                  }
                >
                  {BLEND_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* TIME REMAPPING */}
        <div className="ec-section">
          <div
            className="ec-sec-hdr"
            onClick={() => setOpenSec((s) => ({ ...s, time: !s.time }))}
          >
            {openSec.time ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Time Remapping</span>
          </div>
          {openSec.time && (
            <div className="ec-rows">
              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label">Speed</span>
                <ScrubNumber
                  value={clip.speed * 100}
                  min={10}
                  max={1600}
                  step={1}
                  decimals={0}
                  suffix="%"
                  onChange={(v) =>
                    dispatch({
                      type: "set_clip_speed",
                      clip_id: clip.id,
                      speed: Math.max(0.1, v / 100),
                    })
                  }
                />
              </div>
            </div>
          )}
        </div>

        {/* AUDIO */}
        <div className="ec-section">
          <div
            className="ec-sec-hdr"
            onClick={() => setOpenSec((s) => ({ ...s, audio: !s.audio }))}
          >
            {openSec.audio ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span>Audio · Volume</span>
          </div>
          {openSec.audio && (
            <div className="ec-rows">
              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label">Level</span>
                <div className="ec-pair">
                  <ScrubNumber
                    value={clip.audio.gain * 100}
                    min={0}
                    max={250}
                    step={1}
                    decimals={0}
                    suffix="%"
                    onChange={(v) => updateAudio({ gain: v / 100 })}
                  />
                  <span className="dim mono">{gainToDb(clip.audio.gain)}</span>
                </div>
              </div>
              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label">Pan</span>
                <ScrubNumber
                  value={clip.audio.pan * 100}
                  min={-100}
                  max={100}
                  step={1}
                  decimals={0}
                  onChange={(v) => updateAudio({ pan: v / 100 })}
                />
              </div>
              <div className="ec-row">
                <div className="kf-controls" />
                <span className="ec-label">Fade In / Out</span>
                <div className="ec-pair">
                  <ScrubNumber
                    value={clip.audio.fade_in_us / 1_000_000}
                    min={0}
                    max={10}
                    step={0.05}
                    decimals={2}
                    suffix="s"
                    onChange={(v) => updateAudio({ fade_in_us: Math.round(v * 1_000_000) })}
                  />
                  <ScrubNumber
                    value={clip.audio.fade_out_us / 1_000_000}
                    min={0}
                    max={10}
                    step={0.05}
                    decimals={2}
                    suffix="s"
                    onChange={(v) => updateAudio({ fade_out_us: Math.round(v * 1_000_000) })}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
