import React from "react";
import { useStudioStore } from "../../store/useStudioStore";
import { gainToDb } from "../../types";

function dbToPercent(db: number): number {
  return Math.max(0, Math.min(100, ((db + 60) / 66) * 100));
}

const MeterBar: React.FC<{ db: number }> = ({ db }) => {
  const pct = dbToPercent(db);
  return (
    <div className="vu-bar">
      <div className="vu-fill" style={{ height: `${pct}%` }} />
    </div>
  );
};

export const AudioMixerPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const levels = useStudioStore((s) => s.levels);
  const masterGain = useStudioStore((s) => s.masterGain);
  const setMasterGain = useStudioStore((s) => s.setMasterGain);
  const dispatch = useStudioStore((s) => s.dispatch);

  const tracks = project?.tracks ?? [];

  return (
    <div className="pr-panel">
      <div className="pr-panel-toolbar">
        <span style={{ fontWeight: 600 }}>Audio Track Mixer</span>
        <span className="dim mono">48 kHz · 32-bit float</span>
      </div>
      <div className="pr-panel-body mixer-strips">
        {tracks.map((t) => {
          const peakDb = levels.track_peaks_db[t.id] ?? -60;
          return (
            <div className="mixer-strip" key={t.id}>
              <div className="mixer-strip-title">{t.name}</div>
              <div className="mixer-pan">
                <span className="dim">Pan</span>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.05}
                  value={t.pan ?? 0}
                  onChange={(e) =>
                    dispatch({
                      type: "set_track_audio",
                      track_id: t.id,
                      pan: parseFloat(e.target.value),
                    })
                  }
                />
              </div>
              <div className="mixer-buttons">
                <button
                  className={`track-flag-btn ${t.muted ? "on-mute" : ""}`}
                  onClick={() =>
                    dispatch({ type: "set_track_flags", track_id: t.id, muted: !t.muted })
                  }
                >
                  M
                </button>
                <button
                  className={`track-flag-btn ${t.solo ? "on-solo" : ""}`}
                  onClick={() =>
                    dispatch({ type: "set_track_flags", track_id: t.id, solo: !t.solo })
                  }
                >
                  S
                </button>
              </div>
              <div className="mixer-fader-area">
                <input
                  className="vertical-fader"
                  type="range"
                  min={0}
                  max={2}
                  step={0.02}
                  value={t.gain ?? 1}
                  onChange={(e) =>
                    dispatch({
                      type: "set_track_audio",
                      track_id: t.id,
                      gain: parseFloat(e.target.value),
                    })
                  }
                />
                <div className="vu-pair">
                  <MeterBar db={peakDb} />
                  <MeterBar db={peakDb} />
                </div>
              </div>
              <div className="mixer-db mono">{gainToDb(t.gain ?? 1)}</div>
            </div>
          );
        })}

        {/* Master Bus */}
        <div className="mixer-strip master">
          <div className="mixer-strip-title">Master</div>
          <div className="mixer-pan">
            <span className="dim">L / R</span>
          </div>
          <div className="mixer-buttons">
            <span className="pr-pill">BUS</span>
          </div>
          <div className="mixer-fader-area">
            <input
              className="vertical-fader"
              type="range"
              min={0}
              max={2}
              step={0.02}
              value={masterGain}
              onChange={(e) => setMasterGain(parseFloat(e.target.value))}
            />
            <div className="vu-pair">
              <MeterBar db={levels.master_left_db} />
              <MeterBar db={levels.master_right_db} />
            </div>
          </div>
          <div className="mixer-db mono">{gainToDb(masterGain)}</div>
        </div>
      </div>
    </div>
  );
};
