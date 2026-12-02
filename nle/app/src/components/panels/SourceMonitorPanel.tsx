import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDownToLine, CornerDownRight, Play, Pause, StepBack, StepForward, X } from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";
import { formatSmpteTimecode } from "../../types";
import { WebGLMonitorCanvas } from "../WebGLMonitorCanvas";

export const SourceMonitorPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const sourceAssetId = useStudioStore((s) => s.sourceAssetId);
  const sourceTimeUs = useStudioStore((s) => s.sourceTimeUs);
  const sourceInUs = useStudioStore((s) => s.sourceInUs);
  const sourceOutUs = useStudioStore((s) => s.sourceOutUs);
  const setSourceTime = useStudioStore((s) => s.setSourceTime);
  const setSourceIn = useStudioStore((s) => s.setSourceIn);
  const setSourceOut = useStudioStore((s) => s.setSourceOut);
  const insertFromSource = useStudioStore((s) => s.insertFromSource);

  const [frameBuf, setFrameBuf] = useState<ArrayBuffer | null>(null);
  const [srcPlaying, setSrcPlaying] = useState(false);

  const asset = project?.assets.find((a) => a.id === sourceAssetId) ?? null;

  // Render Source Monitor frame via GPU binary endpoint
  useEffect(() => {
    if (!asset || asset.kind === "audio") {
      setFrameBuf(null);
      return;
    }
    let alive = true;
    invoke<ArrayBuffer>("render_source_frame_raw", {
      assetId: asset.id,
      sourceUs: sourceTimeUs,
      width: 640,
      height: 360,
    })
      .then((buf) => {
        if (alive && buf && buf.byteLength >= 24) setFrameBuf(buf);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [asset?.id, sourceTimeUs]);

  // Lightweight source preview playback
  useEffect(() => {
    if (!srcPlaying || !asset) return;
    const stepMs = Math.round(1000 / Math.min(30, Math.max(15, asset.fps || 30)));
    const id = window.setInterval(() => {
      const cur = useStudioStore.getState().sourceTimeUs;
      const next = cur + stepMs * 1000;
      if (next >= asset.duration_us) {
        setSrcPlaying(false);
        setSourceTime(0);
      } else {
        setSourceTime(next);
      }
    }, stepMs);
    return () => clearInterval(id);
  }, [srcPlaying, asset?.id]);

  const fps = asset?.fps || 30;
  const dur = asset?.duration_us || 1_000_000;
  const inPct = sourceInUs != null ? (sourceInUs / dur) * 100 : 0;
  const outPct = sourceOutUs != null ? (sourceOutUs / dur) * 100 : 100;

  return (
    <div className="pr-panel monitor-panel">
      <div className="monitor-subbar">
        <span className="truncate">
          {asset ? `${asset.name} (${asset.width}x${asset.height} · ${fps.toFixed(2)}fps)` : "Source: (Double-click a clip in Project Bin)"}
        </span>
      </div>

      <WebGLMonitorCanvas
        frameBuffer={frameBuf}
        zoomMode="fit"
        emptyLabel={asset?.kind === "audio" ? `Audio Asset: ${asset.name}` : "Double-click media in Project Bin to preview"}
      />

      <div className="monitor-scrubber">
        {asset && (sourceInUs != null || sourceOutUs != null) && (
          <div
            className="scrubber-io-band"
            style={{ left: `${inPct}%`, width: `${Math.max(1, outPct - inPct)}%` }}
          />
        )}
        <input
          type="range"
          disabled={!asset}
          min={0}
          max={dur}
          step={Math.round(1_000_000 / Math.max(1, fps))}
          value={Math.min(sourceTimeUs, dur)}
          onChange={(e) => setSourceTime(Number(e.target.value))}
        />
      </div>

      <div className="monitor-footer">
        <div className="monitor-footer-left">
          <span className="pr-timecode">{formatSmpteTimecode(sourceTimeUs, fps)}</span>
        </div>

        <div className="monitor-transport">
          <button
            className={`pr-icon-btn ${sourceInUs != null ? "active" : ""}`}
            disabled={!asset}
            title="Source Mark In"
            onClick={() => setSourceIn(sourceTimeUs)}
          >
            {"{"}
          </button>
          <button
            className={`pr-icon-btn ${sourceOutUs != null ? "active" : ""}`}
            disabled={!asset}
            title="Source Mark Out"
            onClick={() => setSourceOut(sourceTimeUs)}
          >
            {"}"}
          </button>
          {(sourceInUs != null || sourceOutUs != null) && (
            <button
              className="pr-icon-btn"
              title="Clear Source In/Out"
              onClick={() => {
                setSourceIn(null);
                setSourceOut(null);
              }}
            >
              <X size={11} />
            </button>
          )}
          <span className="pr-divider" />
          <button
            className="pr-icon-btn"
            disabled={!asset}
            title="Step Back 1 Frame"
            onClick={() => setSourceTime(Math.max(0, sourceTimeUs - Math.round(1_000_000 / fps)))}
          >
            <StepBack size={12} />
          </button>
          <button
            className={`pr-icon-btn ${srcPlaying ? "active" : ""}`}
            disabled={!asset}
            title="Play Source"
            onClick={() => setSrcPlaying((p) => !p)}
          >
            {srcPlaying ? <Pause size={12} /> : <Play size={12} />}
          </button>
          <button
            className="pr-icon-btn"
            disabled={!asset}
            title="Step Forward 1 Frame"
            onClick={() => setSourceTime(Math.min(dur, sourceTimeUs + Math.round(1_000_000 / fps)))}
          >
            <StepForward size={12} />
          </button>
          <span className="pr-divider" />
          <button
            className="pr-btn compact"
            disabled={!asset}
            title="Insert at Playhead (,) — ripples track right"
            onClick={() => insertFromSource(true)}
          >
            <CornerDownRight size={11} /> Insert (,)
          </button>
          <button
            className="pr-btn compact primary"
            disabled={!asset}
            title="Overwrite at Playhead (.)"
            onClick={() => insertFromSource(false)}
          >
            <ArrowDownToLine size={11} /> Overwrite (.)
          </button>
        </div>

        <div className="monitor-footer-right">
          <span className="pr-timecode dim">
            {asset ? formatSmpteTimecode((sourceOutUs ?? dur) - (sourceInUs ?? 0), fps) : "00:00:00:00"}
          </span>
        </div>
      </div>
    </div>
  );
};
