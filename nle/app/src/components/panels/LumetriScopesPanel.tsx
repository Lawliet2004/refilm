import React, { useEffect, useRef, useState } from "react";
import { watchScopes } from "../../engine/scopes";
import { VideoScopes } from "../../types";

type ScopeMode = "parade" | "waveform" | "vectorscope" | "histogram";

export const LumetriScopesPanel: React.FC = () => {
  const [mode, setMode] = useState<ScopeMode>("parade");
  const [scopes, setScopes] = useState<VideoScopes | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [dims, setDims] = useState({ w: 280, h: 240 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 40 && r.height > 40) {
        setDims({ w: Math.floor(r.width - 16), h: Math.floor(r.height - 16) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => watchScopes(setScopes), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(dims.w * dpr));
    canvas.height = Math.max(1, Math.floor(dims.h * dpr));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    const w = dims.w;
    const h = dims.h;
    const css = getComputedStyle(document.documentElement);
    const tok = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
    const bg = tok("--background", "#0E0F11");
    const textDim = tok("--muted", "#7E8590");

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // IRE graticule lines (0, 25, 50, 75, 100)
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    ctx.font = '500 10px "JetBrains Mono Variable", "JetBrains Mono", monospace';
    ctx.fillStyle = textDim;
    for (let ire = 0; ire <= 100; ire += 25) {
      const y = h - 14 - ((h - 28) * ire) / 100;
      ctx.beginPath();
      ctx.moveTo(24, y + 0.5);
      ctx.lineTo(w - 6, y + 0.5);
      ctx.stroke();
      ctx.fillText(String(ire), 3, y + 3);
    }

    if (!scopes) {
      ctx.fillStyle = textDim;
      ctx.font = '500 12px "Inter Variable", Inter, sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("Waiting for a video frame", w / 2, h / 2);
      ctx.restore();
      return;
    }

    const plotX = 26;
    const plotW = w - 34;
    const plotY = 12;
    const plotH = h - 24;

    if (mode === "parade") {
      const channels: { data: number[]; color: [number, number, number] }[] = [
        { data: scopes.parade_r, color: [229, 96, 90] },
        { data: scopes.parade_g, color: [76, 175, 122] },
        { data: scopes.parade_b, color: [108, 124, 255] },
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
            const alpha = Math.min(1, v / 190);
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
          const alpha = Math.min(1, v / 170);
          ctx.fillStyle = `rgba(108, 124, 255, ${alpha.toFixed(2)})`;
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
      drawCurve(scopes.hist_r, "rgba(229, 96, 90, 0.38)");
      drawCurve(scopes.hist_g, "rgba(76, 175, 122, 0.38)");
      drawCurve(scopes.hist_b, "rgba(108, 124, 255, 0.38)");
      drawCurve(scopes.hist_luma, "rgba(230, 232, 235, 0.22)");
    } else if (mode === "vectorscope") {
      const cx = w / 2;
      const cy = h / 2;
      const rad = Math.min(w, h) * 0.42;
      ctx.strokeStyle = "rgba(255,255,255,0.12)";
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(232, 169, 74, 0.45)";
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
          const alpha = Math.min(1, v / 155);
          ctx.fillStyle = `rgba(76, 175, 122, ${alpha.toFixed(2)})`;
          ctx.fillRect(px, py, step + 0.6, step + 0.6);
        }
      }
    }
    ctx.restore();
  }, [scopes, mode, dims]);

  return (
    <div className="rf-panel rf-scopes-panel">
      <div className="segments">
        {(
          [
            ["parade", "Parade"],
            ["waveform", "Wave"],
            ["vectorscope", "Vector"],
            ["histogram", "Hist"],
          ] as const
        ).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            aria-label={id}
            aria-pressed={mode === id}
            className={mode === id ? "selected" : ""}
            onClick={() => setMode(id)}
          >
            {lbl}
          </button>
        ))}
      </div>
      <div className="rf-scopes-stage" ref={stageRef}>
        <canvas ref={canvasRef} style={{ width: dims.w, height: dims.h }} className="rf-scopes-canvas" />
      </div>
    </div>
  );
};
