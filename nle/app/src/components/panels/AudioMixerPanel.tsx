import { ChevronDown, ChevronRight, Headphones, RotateCcw, Settings2 } from "lucide-react";
import { useState } from "react";
import { toggleTrack } from "../../engine/actions";
import { isTauriRuntime } from "../../engine/commandBus";
import { clamp } from "../../engine/demoProject";
import { eqBands } from "../../engine/mixer";
import { studio, toolProject, useStudioStore as useStudio } from "../../store/useStudioStore";
import { gainToDb, type Track } from "../../types";
import { IconButton } from "../ui/Button";
import { Range } from "../ui/Controls";

function Meter({ value }: { value: number }) {
  return (
    <div className="meter" title={value <= -60 ? "Silent" : value.toFixed(1) + " dB"}>
      <i style={{ transform: "scaleX(" + clamp((value + 60) / 60, 0, 1) + ")" }} />
    </div>
  );
}
function Fader({
  label,
  aria,
  value,
  min,
  max,
  format,
  save,
}: {
  label: string;
  aria: string;
  value: number;
  min: number;
  max: number;
  format: (v: number) => string;
  save: (n: number) => void;
}) {
  const [temp, set] = useState<number | null>(null);
  return (
    <div className="mix-fader">
      <span>{label}</span>
      <Range
        min={min}
        max={max}
        step={max === 12 ? 0.5 : 0.01}
        label={aria}
        value={temp ?? value}
        onChange={set}
        onCommit={(n) => {
          set(null);
          save(n);
        }}
      />
      <span>{format(temp ?? value)}</span>
    </div>
  );
}
function Strip({ track: t }: { track: Track }) {
  const [show, setShow] = useState(false);
  const value = useStudio((s) => s.levels.track_peaks_db[t.id] ?? -60);
  const eq = t.eq ?? { low_db: 0, mid_db: 0, high_db: 0 };
  const send = (data: Record<string, number>) =>
    studio().dispatch({ type: "set_track_audio", track_id: t.id, ...data });
  return (
    <section className="mix-channel">
      <div className="mix-head">
        <h3>{t.name}</h3>
        <Meter value={value} />
        <IconButton
          label={t.muted ? "Unmute " + t.name : "Mute " + t.name}
          size="xs"
          active={t.muted}
          onClick={() => toggleTrack(t, "muted")}
        >
          M
        </IconButton>
        <IconButton label={"Solo " + t.name} size="xs" active={t.solo} onClick={() => toggleTrack(t, "solo")}>
          S
        </IconButton>
        <button
          className={"eq-switch" + (show ? " selected" : "")}
          aria-expanded={show}
          onClick={() => setShow(!show)}
        >
          EQ{show ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      </div>
      <Fader
        label="Gain"
        aria={t.name + " gain"}
        value={t.gain}
        min={0}
        max={2}
        format={gainToDb}
        save={(gain) => send({ gain })}
      />
      <Fader
        label="Pan"
        aria={t.name + " pan"}
        value={t.pan}
        min={-1}
        max={1}
        format={(n) => (n === 0 ? "Center" : Math.round(Math.abs(n) * 100) + (n < 0 ? " L" : " R"))}
        save={(pan) => send({ pan })}
      />
      {show && (
        <>
          {eqBands.map(([key, , hz], i) => (
            <Fader
              key={key}
              aria={t.name + " " + hz + " Hz"}
              label={["Low", "Mid", "High"][i]}
              min={-12}
              max={12}
              value={eq[key]}
              format={(v) => v.toFixed(1) + " dB"}
              save={(v) =>
                studio().dispatch({ type: "set_track_eq", track_id: t.id, eq: { ...eq, [key]: v } })
              }
            />
          ))}
          <button
            className="ghost-button"
            onClick={() =>
              studio().dispatch({
                type: "set_track_eq",
                track_id: t.id,
                eq: { low_db: 0, mid_db: 0, high_db: 0 },
              })
            }
          >
            <RotateCcw size={13} />
            Reset EQ
          </button>
        </>
      )}
    </section>
  );
}
export function AudioMixerPanel() {
  const p = useStudio(toolProject)!;
  const levels = useStudio((s) => s.levels);
  const volume = useStudio((s) => s.masterGain);
  const preview = useStudio((s) => s.inspectingPreview);
  return (
    <fieldset className="mixer" disabled={preview}>
      <section className="mix-channel mix-master">
        <div className="mix-head">
          <Headphones size={15} />
          <h3>Monitor</h3>
          <div className="spacer" />
          {isTauriRuntime() && (
            <IconButton size="xs" label="Audio device" onClick={() => studio().setHardwareModalOpen(true)}>
              <Settings2 size={15} />
            </IconButton>
          )}
        </div>
        <div className="stereo">
          <Meter value={levels.master_left_db} />
          <Meter value={levels.master_right_db} />
        </div>
        <Fader
          label="Level"
          aria="Monitor level"
          value={volume}
          min={0}
          max={1}
          format={(n) => Math.round(n * 100) + "%"}
          save={studio().setMasterGain}
        />
      </section>
      {p.tracks
        .filter((t) => t.kind !== "subtitle")
        .map((t) => (
          <Strip key={t.id} track={t} />
        ))}
    </fieldset>
  );
}
