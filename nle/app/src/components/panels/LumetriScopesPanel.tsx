import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useStudioStore } from "../../store/useStudioStore";
import { VideoScopes } from "../../types";

type ScopeMode = "parade" | "waveform" | "vectorscope" | "histogram";

export const LumetriScopesPanel: React.FC = () => {
  const frameSeq = useStudioStore((s) => s.frameSeq);
  const revision = useStudioStore((s) => s.project?.revision ?? 0);
  const [mode, setMode] = useState<ScopeMode>("parade");
  const [scopes, setScopes] = useState<VideoScopes | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let alive = true;
    invoke<VideoScopes>("get_video_scopes")
      .then((s) => {
        if (alive) setScopes(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [frameSeq, revision]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !scopes) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = "#0a0a0c";
    ctx.fillRect(0, 0, w, h);

    // IRE graticule lines (0, 25, 50, 75, 100)
    ctx.strokeStyle = "#22252e";
    ctx.lineWidth = 1;
    ctx.font = "9px ui-monospace, monospace";
    ctx.fillStyle = "#5c6473";
    for (let ire = 0; ire <= 100; ire += 25) {
      const y = h - 10 - ((h - 20) * ire) / 100;
      ctx.beginPath();
      ctx.moveTo(22, y);
      ctx.lineTo(w - 6, y);
      ctx.stroke();
      ctx.fillText(String(ire), 3, y + 3);
    }

    const plotX = 24;
    const plotW = w - 30;
    const plotY = 10;
    const plotH = h - 20;

    if (mode === "parade") {
      const channels: { data: number[]; color: [number, number, number] }[] = [
        { data: scopes.parade_r, color: [248, 88, 88] },
        { data: scopes.parade_g, color: [72, 224, 120] },
        { data: scopes.parade_b, color: [88, 152, 255] },
      ];
      const segW = plotW / 3;
      const cellW = Math.max(1, segW / scopes.cols);
      const cellH = Math.max(1, plotH / scopes.rows);

      channels.forEach((ch, ci) => {
        const ox = plotX + ci * segW;
        for (let r = 0; r < scopes.rows; r++) {
          const y = plotY + plotH - ((r + 1) / scopes.rows) * plotH;
          for (let c = 0; c < scopes.cols; c++) {
            const v = ch.data[r * scopes.cols + c];
            if (v < 8) continue;
            const alpha = Math.min(1, v / 200);
            ctx.fillStyle = `rgba(${ch.color[0]},${ch.color[1]},${ch.color[2]},${alpha.toFixed(2)})`;
            ctx.fillRect(ox + (c / scopes.cols) * segW, y, cellW + 0.5, cellH + 0.5);
          }
        }
      });
    } else if (mode === "waveform") {
      const cellW = Math.max(1, plotW / scopes.cols);
      const cellH = Math.max(1, plotH / scopes.rows);
      for (let r = 0; r < scopes.rows; r++) {
        const y = plotY + plotH - ((r + 1) / scopes.rows) * plotH;
        for (let c = 0; c < scopes.cols; c++) {
          const v = scopes.luma_wave[r * scopes.cols + c];
          if (v < 8) continue;
          const alpha = Math.min(1, v / 180);
          ctx.fillStyle = `rgba(96, 210, 255, ${alpha.toFixed(2)})`;
          ctx.fillRect(plotX + (c / scopes.cols) * plotW, y, cellW + 0.5, cellH + 0.5);
        }
      }
    } else if (mode === "histogram") {
      const drawCurve = (arr: number[], fill: string) => {
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.moveTo(plotX, plotY + plotH);
        for (let i = 0; i < scopes.bins; i++) {
          const x = plotX + (i / (scopes.bins - 1)) * plotW;
          const y = plotY + plotH - (arr[i] / 255) * plotH;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(plotX + plotW, plotY + plotH);
        ctx.closePath();
        ctx.fill();
      };
      drawCurve(scopes.hist_r, "rgba(239, 68, 68, 0.35)");
      drawCurve(scopes.hist_g, "rgba(34, 197, 94, 0.35)");
      drawCurve(scopes.hist_b, "rgba(59, 130, 246, 0.35)");
      drawCurve(scopes.hist_luma, "rgba(255, 255, 255, 0.25)");
    } else if (mode === "vectorscope") {
      const cx = w / 2;
      const cy = h / 2;
      const rad = Math.min(w, h) * 0.42;
      ctx.strokeStyle = "#2e3545";
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.5, 0, Math.PI * 2);
      ctx.stroke();
      // Skin tone line
      ctx.strokeStyle = "rgba(245, 158, 11, 0.35)";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx - rad * 0.46, cy - rad * 0.88);
      ctx.stroke();

      const sz = scopes.vec_size;
      const step = (rad * 2) / sz;
      for (let vy = 0; vy < sz; vy++) {
        for (let vx = 0; vx < sz; vx++) {
          const v = scopes.vectorscope[vy * sz + vx];
          if (v < 8) continue;
          const px = cx - rad + vx * step;
          const py = cy - rad + vy * step;
          const alpha = Math.min(1, v / 160);
          ctx.fillStyle = `rgba(94, 234, 212, ${alpha.toFixed(2)})`;
          ctx.fillRect(px, py, step + 0.6, step + 0.6);
        }
      }
    }
  }, [scopes, mode]);

  return (
    <div className="pr-panel">
      <div className="pr-panel-toolbar">
        {(["parade", "waveform", "vectorscope", "histogram"] as ScopeMode[]).map((m) => (
          <button
            key={m}
            className={`pr-btn compact ${mode === m ? "active" : ""}`}
            onClick={() => setMode(m)}
          >
            {m === "parade"
              ? "RGB Parade"
              : m === "waveform"
              ? "Waveform"
              : m === "vectorscope"
              ? "Vectorscope"
              : "Histogram"}
          </button>
        ))}
      </div>
      <div className="pr-panel-body scopes-wrap">
        <canvas ref={canvasRef} width={380} height={220} className="scopes-canvas" />
      </div>
    </div>
  );
};
