import React, { useState } from "react";
import { ChevronDown, ChevronRight, Diamond, SlidersHorizontal, Sparkles } from "lucide-react";
import { findSelectedClip, useStudioStore } from "../../store/useStudioStore";
import { DEFAULT_COLOR, DEFAULT_TRANSFORM } from "../../engine/demoProject";
import { formatSmpteTimecode, gainToDb } from "../../types";
import { ScrubInput, Slider } from "../ui/ScrubInput";
import { Button } from "../ui/Button";

type InspectorTab = "video" | "audio" | "color" | "text" | "speed" | "effects" | "keyframes";

const Section: React.FC<{ title: string; defaultOpen?: boolean; children: React.ReactNode }> = ({
  title,
  defaultOpen = true,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rf-insp-section">
      <button type="button" className="rf-insp-section-head" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span>{title}</span>
      </button>
      {open && <div className="rf-insp-section-body">{children}</div>}
    </div>
  );
};

export const InspectorPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const dispatch = useStudioStore((s) => s.dispatch);
  const [tab, setTab] = useState<InspectorTab>("video");

  const clip = findSelectedClip(project);
  const fps = project?.settings.fps ?? 30;

  if (!clip) {
    return (
      <div className="rf-panel rf-insp-empty">
        <SlidersHorizontal size={20} strokeWidth={1.5} className="rf-muted-icon" />
        <div className="rf-empty-title">No clip selected</div>
        <div className="rf-muted-text">Select a clip on the timeline to inspect Video, Audio, Color, Speed, or Keyframes.</div>
      </div>
    );
  }

  const localTimeUs = Math.max(0, playheadUs - clip.timeline_start_us);
  const updateTransform = (patch: Partial<typeof clip.transform>) =>
    dispatch({ type: "update_transform", clip_id: clip.id, transform: patch }, { silent: true });
  const updateColor = (patch: Partial<typeof clip.color>) =>
    dispatch({ type: "update_color", clip_id: clip.id, color: patch }, { silent: true });
  const updateAudio = (patch: Partial<typeof clip.audio>) =>
    dispatch({ type: "update_audio", clip_id: clip.id, audio: patch }, { silent: true });
  const toggleKf = (prop: string, value: number) =>
    dispatch({ type: "set_keyframe", clip_id: clip.id, property: prop, time_us: localTimeUs, value });

  return (
    <div className="rf-panel rf-insp-panel">
      {/* Selected Clip Header */}
      <div className="rf-insp-header">
        <div className="rf-insp-clip-name" title={clip.name}>
          {clip.name}
        </div>
        <span className="rf-mono-val">{formatSmpteTimecode(clip.duration_us, fps)}</span>
      </div>

      {/* Contextual Tabs */}
      <div className="rf-insp-tabs" role="tablist" aria-label="Inspector Domains">
        {(
          [
            ["video", "Video"],
            ["audio", "Audio"],
            ["color", "Color"],
            ["text", "Text"],
            ["speed", "Speed"],
            ["effects", "FX"],
            ["keyframes", "KF"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`rf-insp-tab ${tab === id ? "is-active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="rf-insp-scroll">
        {tab === "video" && (
          <>
            <Section title="Transform">
              <ScrubInput
                label="Position X"
                value={clip.transform.x}
                min={-1920}
                max={1920}
                step={2}
                precision={0}
                suffix=" px"
                defaultValue={DEFAULT_TRANSFORM.x}
                hasKeyframe={Boolean(clip.keyframes.x?.length)}
                onToggleKeyframe={() => toggleKf("x", clip.transform.x)}
                onChange={(x) => updateTransform({ x })}
              />
              <ScrubInput
                label="Position Y"
                value={clip.transform.y}
                min={-1080}
                max={1080}
                step={2}
                precision={0}
                suffix=" px"
                defaultValue={DEFAULT_TRANSFORM.y}
                hasKeyframe={Boolean(clip.keyframes.y?.length)}
                onToggleKeyframe={() => toggleKf("y", clip.transform.y)}
                onChange={(y) => updateTransform({ y })}
              />
              <ScrubInput
                label="Scale"
                value={clip.transform.scale_x * 100}
                min={10}
                max={400}
                step={1}
                precision={1}
                suffix="%"
                defaultValue={100}
                hasKeyframe={Boolean(clip.keyframes.scale?.length)}
                onToggleKeyframe={() => toggleKf("scale", clip.transform.scale_x)}
                onChange={(pct) => updateTransform({ scale_x: pct / 100, scale_y: pct / 100 })}
              />
              <ScrubInput
                label="Rotation"
                value={clip.transform.rotation_deg}
                min={-360}
                max={360}
                step={1}
                precision={1}
                suffix="°"
                defaultValue={0}
                hasKeyframe={Boolean(clip.keyframes.rotation?.length)}
                onToggleKeyframe={() => toggleKf("rotation", clip.transform.rotation_deg)}
                onChange={(rotation_deg) => updateTransform({ rotation_deg })}
              />
            </Section>
            <Section title="Compositing">
              <ScrubInput
                label="Opacity"
                value={clip.transform.opacity * 100}
                min={0}
                max={100}
                step={1}
                precision={0}
                suffix="%"
                defaultValue={100}
                hasKeyframe={Boolean(clip.keyframes.opacity?.length)}
                onToggleKeyframe={() => toggleKf("opacity", clip.transform.opacity)}
                onChange={(pct) => updateTransform({ opacity: pct / 100 })}
              />
            </Section>
          </>
        )}

        {tab === "audio" && (
          <Section title="Volume & Fades">
            <div className="rf-prop-row">
              <span className="rf-prop-label">Gain Readout</span>
              <span className="rf-mono-val">{gainToDb(clip.audio.gain)}</span>
            </div>
            <Slider
              label="Level"
              value={clip.audio.gain}
              min={0}
              max={2}
              step={0.02}
              precision={2}
              defaultValue={1}
              onChange={(gain) => updateAudio({ gain })}
            />
            <Slider
              label="Pan"
              value={clip.audio.pan}
              min={-1}
              max={1}
              step={0.05}
              precision={2}
              defaultValue={0}
              onChange={(pan) => updateAudio({ pan })}
            />
            <ScrubInput
              label="Fade In"
              value={clip.audio.fade_in_us / 1e6}
              min={0}
              max={5}
              step={0.1}
              precision={2}
              suffix=" s"
              defaultValue={0}
              onChange={(s) => updateAudio({ fade_in_us: Math.round(s * 1e6) })}
            />
            <ScrubInput
              label="Fade Out"
              value={clip.audio.fade_out_us / 1e6}
              min={0}
              max={5}
              step={0.1}
              precision={2}
              suffix=" s"
              defaultValue={0}
              onChange={(s) => updateAudio({ fade_out_us: Math.round(s * 1e6) })}
            />
          </Section>
        )}

        {tab === "color" && (
          <>
            <Section title="Basic Correction">
              <Slider label="Exposure" value={clip.color.exposure} min={-2} max={2} step={0.05} defaultValue={DEFAULT_COLOR.exposure} onChange={(exposure) => updateColor({ exposure })} />
              <Slider label="Contrast" value={clip.color.contrast} min={-1} max={1} step={0.05} defaultValue={DEFAULT_COLOR.contrast} onChange={(contrast) => updateColor({ contrast })} />
              <Slider label="Saturation" value={clip.color.saturation} min={0} max={2} step={0.05} defaultValue={DEFAULT_COLOR.saturation} onChange={(saturation) => updateColor({ saturation })} />
              <Slider label="Temperature" value={clip.color.temperature} min={-1} max={1} step={0.05} defaultValue={DEFAULT_COLOR.temperature} onChange={(temperature) => updateColor({ temperature })} />
              <Slider label="Vignette" value={clip.color.vignette} min={0} max={1} step={0.05} defaultValue={DEFAULT_COLOR.vignette} onChange={(vignette) => updateColor({ vignette })} />
            </Section>
            <Section title="Tone" defaultOpen={false}>
              <Slider label="Highlights" value={clip.color.highlights} min={-1} max={1} step={0.05} defaultValue={0} onChange={(highlights) => updateColor({ highlights })} />
              <Slider label="Shadows" value={clip.color.shadows} min={-1} max={1} step={0.05} defaultValue={0} onChange={(shadows) => updateColor({ shadows })} />
              <Slider label="Sharpen" value={clip.color.sharpen} min={0} max={1} step={0.05} defaultValue={0} onChange={(sharpen) => updateColor({ sharpen })} />
            </Section>
          </>
        )}

        {tab === "text" && (
          <Section title="Title / Caption Copy">
            <textarea
              className="rf-textarea"
              rows={4}
              placeholder="Enter on-screen title or caption text..."
              value={clip.text ?? ""}
              onChange={(e) => dispatch({ type: "set_clip_text", clip_id: clip.id, text: e.target.value }, { silent: true })}
            />
            <div className="rf-muted-text">Edits render live on the Program Monitor.</div>
          </Section>
        )}

        {tab === "speed" && (
          <Section title="Time Remapping">
            <ScrubInput
              label="Playback Speed"
              value={clip.speed * 100}
              min={10}
              max={400}
              step={5}
              precision={0}
              suffix="%"
              defaultValue={100}
              onChange={(pct) => dispatch({ type: "set_clip_speed", clip_id: clip.id, speed: pct / 100 })}
            />
            <div className="rf-speed-presets">
              {[0.5, 0.8, 1, 1.5, 2].map((sp) => (
                <Button
                  key={sp}
                  variant={Math.abs(clip.speed - sp) < 0.02 ? "primary" : "secondary"}
                  size="xs"
                  onClick={() => dispatch({ type: "set_clip_speed", clip_id: clip.id, speed: sp })}
                >
                  {sp}x
                </Button>
              ))}
            </div>
          </Section>
        )}

        {tab === "effects" && (
          <Section title={`Applied Effects (${clip.effects.length})`}>
            {clip.effects.length === 0 ? (
              <div className="rf-muted-text">No effects applied. Choose one from the Effects tab in the Media Bin.</div>
            ) : (
              clip.effects.map((fx) => (
                <div key={fx.id} className="rf-fx-chip-row">
                  <Sparkles size={12} className="rf-muted-icon" />
                  <span>{fx.kind}</span>
                  <span className="rf-status-pill is-ok">Active</span>
                </div>
              ))
            )}
          </Section>
        )}

        {tab === "keyframes" && (
          <Section title="Clip Keyframes">
            {Object.keys(clip.keyframes).length === 0 ? (
              <div className="rf-muted-text">Click any diamond icon next to a Video property to add a keyframe at the playhead.</div>
            ) : (
              Object.entries(clip.keyframes).map(([prop, list]) => (
                <div key={prop} className="rf-kf-group">
                  <div className="rf-kf-group-title">{prop}</div>
                  {list.map((kf, idx) => (
                    <div key={idx} className="rf-kf-row">
                      <Diamond size={10} fill="currentColor" className="rf-accent-icon" />
                      <span className="rf-mono-val">{formatSmpteTimecode(kf.time_us, fps)}</span>
                      <span className="rf-mono-val">{kf.value.toFixed(2)}</span>
                      <span className="rf-muted-text">{kf.easing}</span>
                    </div>
                  ))}
                </div>
              ))
            )}
          </Section>
        )}
      </div>
    </div>
  );
};
