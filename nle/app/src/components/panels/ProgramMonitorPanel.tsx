import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bookmark,
  ChevronFirst,
  ChevronLast,
  Frame,
  Layers,
  Move,
  Pause,
  Play,
  Repeat,
  StepBack,
  StepForward,
} from "lucide-react";
import { findSelectedClip, useStudioStore } from "../../store/useStudioStore";
import { isTauriRuntime } from "../../engine/commandBus";
import { formatSmpteTimecode } from "../../types";
import { WebGLMonitorCanvas } from "../WebGLMonitorCanvas";
import { IconButton } from "../ui/Button";
import { Timecode } from "../ui/Timecode";

export const ProgramMonitorPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const playing = useStudioStore((s) => s.playing);
  const rate = useStudioStore((s) => s.rate);
  const qualityDivisor = useStudioStore((s) => s.qualityDivisor);
  const loopEnabled = useStudioStore((s) => s.loopEnabled);
  const fps = useStudioStore((s) => s.fps);
  const droppedFrames = useStudioStore((s) => s.droppedFrames);
  const renderMs = useStudioStore((s) => s.renderMs);
  const frameSeq = useStudioStore((s) => s.frameSeq);
  const proposals = useStudioStore((s) => s.proposals);
  const compareMode = useStudioStore((s) => s.compareMode);

  const togglePlay = useStudioStore((s) => s.togglePlay);
  const seek = useStudioStore((s) => s.seek);
  const stepFrames = useStudioStore((s) => s.stepFrames);
  const setQuality = useStudioStore((s) => s.setQuality);
  const setLoop = useStudioStore((s) => s.setLoop);
  const dispatch = useStudioStore((s) => s.dispatch);

  const [frameBuf, setFrameBuf] = useState<ArrayBuffer | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | "50" | "100" | "200">("fit");
  const [safeMargins, setSafeMargins] = useState(false);
  const [transformOverlay, setTransformOverlay] = useState(true);
  const inflightRef = useRef(false);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const isTauri = isTauriRuntime();

  // Live Rust WebGL raw frame pull in Tauri mode
  useEffect(() => {
    if (!isTauri || !project) return;
    let alive = true;
    const pull = async () => {
      if (inflightRef.current) return;
      inflightRef.current = true;
      try {
        const bytes = await invoke<ArrayBuffer>("get_latest_viewport_raw");
        if (alive && bytes && bytes.byteLength >= 24) setFrameBuf(bytes);
      } catch {
        // ignore transient fetch errors
      } finally {
        inflightRef.current = false;
      }
    };
    pull();
    return () => {
      alive = false;
    };
  }, [isTauri, frameSeq, project?.revision]);

  const seqFps = project?.settings.fps ?? 30;
  const selectedClip = findSelectedClip(project);

  // Active top video clip & caption clip at playhead
  const activeVideoClip = project?.tracks
    .filter((t) => t.kind === "video" && t.visible)
    .flatMap((t) => t.clips)
    .find((c) => c.enabled && playheadUs >= c.timeline_start_us && playheadUs < c.timeline_start_us + c.duration_us);

  const activeCaptionClip = project?.tracks
    .filter((t) => t.kind === "subtitle" && t.visible)
    .flatMap((t) => t.clips)
    .find((c) => c.enabled && playheadUs >= c.timeline_start_us && playheadUs < c.timeline_start_us + c.duration_us);

  const pendingProposalCaption =
    compareMode === "after"
      ? proposals
          .flatMap((p) => p.hunks)
          .find(
            (h) =>
              h.status === "pending" &&
              h.kind === "add_caption" &&
              playheadUs >= h.start_us &&
              playheadUs < h.start_us + h.duration_us
          )
      : undefined;

  // Browser-mode high-craft canvas preview compositor
  useEffect(() => {
    if (isTauri || !previewCanvasRef.current || !project) return;
    const canvas = previewCanvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Matte backdrop
    ctx.fillStyle = "#0B0C0E";
    ctx.fillRect(0, 0, w, h);

    if (activeVideoClip) {
      const { transform, color } = activeVideoClip;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, transform.opacity));
      ctx.translate(w / 2 + transform.x * 0.4, h / 2 + transform.y * 0.4);
      ctx.rotate((transform.rotation_deg * Math.PI) / 180);
      ctx.scale(transform.scale_x, transform.scale_y);

      const tSec = playheadUs / 1_000_000;
      const exp = Math.max(-0.5, Math.min(0.5, color.exposure * 0.15));
      const baseL = Math.round(24 + exp * 40);
      const warm = Math.round(color.temperature * 20);

      // Neutral studio frame representation with subtle motion parallax
      const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
      grad.addColorStop(0, `rgb(${Math.max(10, baseL + 8 + warm)}, ${Math.max(12, baseL + 14)}, ${Math.max(18, baseL + 28 - warm)})`);
      grad.addColorStop(0.55, `rgb(${Math.max(12, baseL + 18 + warm)}, ${Math.max(16, baseL + 24)}, ${Math.max(22, baseL + 34 - warm)})`);
      grad.addColorStop(1, `rgb(${Math.max(8, baseL + 4)}, ${Math.max(10, baseL + 8)}, ${Math.max(14, baseL + 14)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(-w / 2, -h / 2, w, h);

      // Subtle animated geometric studio reference grid & framing element
      const panX = Math.sin(tSec * 0.7) * 28;
      ctx.strokeStyle = "rgba(230, 232, 235, 0.08)";
      ctx.lineWidth = 1;
      for (let gx = -w / 2; gx < w / 2; gx += 64) {
        ctx.beginPath();
        ctx.moveTo(gx + panX, -h / 2);
        ctx.lineTo(gx + panX, h / 2);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(230, 232, 235, 0.06)";
      ctx.beginPath();
      ctx.roundRect(-220 + panX * 0.5, -110, 440, 220, 8);
      ctx.fill();

      // Clip slate readout in frame corner
      ctx.fillStyle = "rgba(230, 232, 235, 0.85)";
      ctx.font = '600 18px "Inter", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText(activeVideoClip.name, panX * 0.25, -8);
      ctx.fillStyle = "rgba(154, 160, 169, 0.85)";
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText(
        `${project.settings.width}×${project.settings.height} · ${formatSmpteTimecode(playheadUs, seqFps)} · ${activeVideoClip.speed.toFixed(1)}x`,
        panX * 0.25,
        18
      );

      // Vignette
      if (color.vignette > 0.01) {
        const vg = ctx.createRadialGradient(0, 0, w * 0.22, 0, 0, w * 0.62);
        vg.addColorStop(0, "rgba(0,0,0,0)");
        vg.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, color.vignette * 0.85)})`);
        ctx.fillStyle = vg;
        ctx.fillRect(-w / 2, -h / 2, w, h);
      }

      ctx.restore();
    } else {
      ctx.fillStyle = "#6B717B";
      ctx.font = '500 13px "Inter", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("No active clip at playhead", w / 2, h / 2);
    }

    // Active Title / Caption or Proposed Amber Caption
    const captionText = pendingProposalCaption?.text ?? activeCaptionClip?.text;
    if (captionText) {
      const isProposed = Boolean(pendingProposalCaption);
      ctx.save();
      ctx.font = '600 16px "Inter", sans-serif';
      const tw = ctx.measureText(captionText).width;
      const bw = tw + 28;
      const bh = 34;
      const bx = (w - bw) / 2;
      const by = h - 58;
      ctx.fillStyle = isProposed ? "rgba(229, 160, 75, 0.22)" : "rgba(14, 15, 17, 0.78)";
      ctx.strokeStyle = isProposed ? "#E5A04B" : "rgba(255, 255, 255, 0.14)";
      if (isProposed) ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 6);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = isProposed ? "#F5C27A" : "#E6E8EB";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(captionText, w / 2, by + bh / 2);
      ctx.restore();
    }

    // Safe-Area Action/Title Guides
    if (safeMargins) {
      ctx.save();
      ctx.strokeStyle = "rgba(230, 232, 235, 0.28)";
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
      ctx.strokeRect(w * 0.1, h * 0.1, w * 0.8, h * 0.8);
      ctx.beginPath();
      ctx.moveTo(w / 2 - 12, h / 2);
      ctx.lineTo(w / 2 + 12, h / 2);
      ctx.moveTo(w / 2, h / 2 - 12);
      ctx.lineTo(w / 2, h / 2 + 12);
      ctx.stroke();
      ctx.restore();
    }
  }, [isTauri, project, playheadUs, activeVideoClip, activeCaptionClip, pendingProposalCaption, safeMargins, seqFps]);

  const totalDurUs =
    project?.tracks.reduce(
      (max, t) => Math.max(max, t.clips.reduce((m, c) => Math.max(m, c.timeline_start_us + c.duration_us), 0)),
      0
    ) ?? 0;

  const dfColor = droppedFrames > 5 ? "var(--status-error)" : droppedFrames > 0 ? "var(--status-warn)" : "var(--status-success)";

  return (
    <div className="rf-panel rf-monitor-panel">
      {/* Monitor Viewport */}
      <div className="rf-monitor-stage">
        {isTauri ? (
          <WebGLMonitorCanvas
            frameBuffer={frameBuf}
            zoomMode={zoomMode}
            showSafeMargins={safeMargins}
            emptyLabel="Program Monitor — Add clips to Timeline"
          />
        ) : (
          <div className={`rf-monitor-canvas-box zoom-${zoomMode}`}>
            <canvas ref={previewCanvasRef} width={960} height={540} className="rf-monitor-canvas" />

            {/* On-Canvas Direct Transform Handle Overlay */}
            {transformOverlay && selectedClip && activeVideoClip?.id === selectedClip.id && (
              <div
                className="rf-transform-box"
                style={{
                  transform: `translate(${selectedClip.transform.x * 0.25}px, ${selectedClip.transform.y * 0.25}px) scale(${selectedClip.transform.scale_x}) rotate(${selectedClip.transform.rotation_deg}deg)`,
                }}
                title="Drag to reposition clip directly on canvas"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragRef.current = {
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: selectedClip.transform.x,
                    origY: selectedClip.transform.y,
                  };
                }}
                onPointerMove={(e) => {
                  if (!dragRef.current) return;
                  const dx = (e.clientX - dragRef.current.startX) * 2;
                  const dy = (e.clientY - dragRef.current.startY) * 2;
                  dispatch(
                    {
                      type: "update_transform",
                      clip_id: selectedClip.id,
                      transform: { x: Math.round(dragRef.current.origX + dx), y: Math.round(dragRef.current.origY + dy) },
                    },
                    { silent: true }
                  );
                }}
                onPointerUp={() => {
                  dragRef.current = null;
                }}
              >
                <span className="rf-tf-handle tl" />
                <span className="rf-tf-handle tr" />
                <span className="rf-tf-handle bl" />
                <span className="rf-tf-handle br" />
              </div>
            )}
          </div>
        )}

        {/* Proposal A/B Compare Pill */}
        {proposals.length > 0 && (
          <div className="rf-monitor-compare-badge">
            {compareMode === "after" ? "B · Proposed Cut" : "A · Original Cut"}
          </div>
        )}
      </div>

      {/* Scrub Bar */}
      <div className="rf-monitor-scrubber">
        <input
          type="range"
          className="rf-range"
          min={0}
          max={Math.max(totalDurUs, 1_000_000)}
          step={Math.round(1_000_000 / Math.max(1, seqFps))}
          value={Math.min(playheadUs, Math.max(totalDurUs, 1_000_000))}
          aria-label="Program Monitor Scrubber"
          onChange={(e) => seek(Number(e.target.value))}
        />
      </div>

      {/* Transport & Controls Footer */}
      <div className="rf-monitor-footer">
        <div className="rf-toolbar-group">
          <Timecode timeUs={playheadUs} fps={seqFps} onCommit={(us) => seek(us)} />
          <span
            className="rf-df-dot"
            style={{ background: dfColor }}
            title={`Dropped: ${droppedFrames} · Render: ${renderMs.toFixed(1)}ms · ${fps.toFixed(0)}fps`}
          />
          {playing && (
            <span className="rf-rate-pill">{rate.toFixed(1)}x</span>
          )}
        </div>

        <div className="rf-toolbar-group">
          <IconButton label="Mark In" shortcut="I" size="xs" onClick={() => dispatch({ type: "set_in_out", in_point_us: playheadUs })}>
            <span className="rf-mono-glyph">[</span>
          </IconButton>
          <IconButton label="Mark Out" shortcut="O" size="xs" onClick={() => dispatch({ type: "set_in_out", out_point_us: playheadUs })}>
            <span className="rf-mono-glyph">]</span>
          </IconButton>
          <span className="rf-v-sep" />
          <IconButton label="Jump to Start" shortcut="Home" size="xs" onClick={() => seek(0)}>
            <ChevronFirst size={15} strokeWidth={1.5} />
          </IconButton>
          <IconButton label="Step Back 1 Frame" shortcut="Left" size="xs" onClick={() => stepFrames(-1)}>
            <StepBack size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label={playing ? "Pause" : "Play"}
            shortcut="Space"
            size="sm"
            variant="accent"
            active={playing}
            onClick={() => togglePlay()}
          >
            {playing ? <Pause size={14} strokeWidth={1.75} /> : <Play size={14} strokeWidth={1.75} />}
          </IconButton>
          <IconButton label="Step Forward 1 Frame" shortcut="Right" size="xs" onClick={() => stepFrames(1)}>
            <StepForward size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton label="Jump to End" shortcut="End" size="xs" onClick={() => seek(totalDurUs)}>
            <ChevronLast size={15} strokeWidth={1.5} />
          </IconButton>
          <span className="rf-v-sep" />
          <IconButton label="Loop Playback" size="xs" active={loopEnabled} onClick={() => setLoop(!loopEnabled)}>
            <Repeat size={13} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label="Add Marker"
            shortcut="M"
            size="xs"
            onClick={() => dispatch({ type: "add_marker", time_us: playheadUs, label: "Marker" })}
          >
            <Bookmark size={13} strokeWidth={1.5} />
          </IconButton>
        </div>

        <div className="rf-toolbar-group">
          <IconButton
            label="On-Canvas Transform Handles"
            size="xs"
            active={transformOverlay}
            onClick={() => setTransformOverlay(!transformOverlay)}
          >
            <Move size={13} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label="Safe-Area Guides"
            size="xs"
            active={safeMargins}
            onClick={() => setSafeMargins(!safeMargins)}
          >
            <Frame size={13} strokeWidth={1.5} />
          </IconButton>
          <IconButton
            label="Toggle Proxies"
            size="xs"
            active={Boolean(project?.use_proxies)}
            onClick={() => dispatch({ type: "set_use_proxies", enabled: !project?.use_proxies })}
          >
            <Layers size={13} strokeWidth={1.5} />
          </IconButton>
          <select
            className="rf-select compact"
            aria-label="Monitor Zoom"
            value={zoomMode}
            onChange={(e) => setZoomMode(e.target.value as "fit" | "50" | "100" | "200")}
          >
            <option value="fit">Fit</option>
            <option value="50">50%</option>
            <option value="100">100%</option>
            <option value="200">200%</option>
          </select>
          <select
            className="rf-select compact"
            aria-label="Playback Resolution"
            value={qualityDivisor}
            onChange={(e) => setQuality(Number(e.target.value))}
          >
            <option value={1}>Full</option>
            <option value={2}>1/2</option>
            <option value={4}>1/4</option>
          </select>
        </div>
      </div>
    </div>
  );
};
