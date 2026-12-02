import React, { useEffect, useMemo, useRef, useState } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  Eye,
  EyeOff,
  Lock,
  MessageSquarePlus,
  Scissors,
  ShieldAlert,
  Sparkles,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useStudioStore } from "../store/useStudioStore";
import { Clip, Track, formatSmpteTimecode } from "../types";

const HEADER_W = 196;
const RULER_H = 30;
const TRACK_GAP = 2;

function getTrackHeight(t: Track): number {
  if (t.collapsed) return 26;
  if (t.height_preset === "compact") return 34;
  if (t.height_preset === "tall") return 76;
  return t.kind === "subtitle" ? 34 : 54;
}

const CLIP_STYLE: Record<string, { bg: string; top: string }> = {
  video: { bg: "rgba(74, 105, 148, 0.72)", top: "#799BC9" },
  audio: { bg: "rgba(58, 122, 106, 0.72)", top: "#6CB09E" },
  title: { bg: "rgba(126, 92, 142, 0.72)", top: "#AA84BD" },
  effect: { bg: "rgba(138, 106, 68, 0.72)", top: "#BD9464" },
  adjustment: { bg: "rgba(102, 108, 120, 0.72)", top: "#8F96A3" },
};

type DragState =
  | { kind: "scrub" }
  | { kind: "pan"; startClientX: number; startScrollX: number }
  | { kind: "marquee"; startX: number; startY: number; curX: number; curY: number }
  | {
      kind: "move";
      clip: Clip;
      trackId: string;
      offsetUs: number;
      previewStartUs: number;
      previewTrackId: string;
      unlink: boolean;
    }
  | {
      kind: "trim_left" | "trim_right";
      clip: Clip;
      trackId: string;
      origStartUs: number;
      origDurUs: number;
      previewStartUs: number;
      previewDurUs: number;
      ripple: boolean;
    };

export const TimelineCanvas: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const tool = useStudioStore((s) => s.tool);
  const snapping = useStudioStore((s) => s.snapping);
  const editMode = useStudioStore((s) => s.editMode);
  const pxPerSec = useStudioStore((s) => s.pxPerSec);
  const scrollX = useStudioStore((s) => s.scrollX);
  const cachedRanges = useStudioStore((s) => s.cachedRanges);
  const waveforms = useStudioStore((s) => s.waveforms);
  const collaborators = useStudioStore((s) => s.collaborators);
  const proposals = useStudioStore((s) => s.proposals);
  const locks = useStudioStore((s) => s.locks);
  const comments = useStudioStore((s) => s.comments);
  const recentlyAgentTouched = useStudioStore((s) => s.recentlyAgentTouched);
  const theme = useStudioStore((s) => s.theme);

  const seek = useStudioStore((s) => s.seek);
  const dispatch = useStudioStore((s) => s.dispatch);
  const setPxPerSec = useStudioStore((s) => s.setPxPerSec);
  const setScrollX = useStudioStore((s) => s.setScrollX);
  const addLock = useStudioStore((s) => s.addLock);
  const removeLock = useStudioStore((s) => s.removeLock);
  const addPromptChip = useStudioStore((s) => s.addPromptChip);
  const addComment = useStudioStore((s) => s.addComment);
  const sendAgentPrompt = useStudioStore((s) => s.sendAgentPrompt);
  const setAgentDockOpen = useStudioStore((s) => s.setAgentDockOpen);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 900, h: 280 });
  const [drag, setDrag] = useState<DragState | null>(null);
  const [snapGuideUs, setSnapGuideUs] = useState<number | null>(null);
  const [ctxTarget, setCtxTarget] = useState<{ clip?: Clip; track?: Track; timeUs: number }>({ timeUs: 0 });
  const [dropHighlightTrackId, setDropHighlightTrackId] = useState<string | null>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) {
        setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tracks = project?.tracks ?? [];
  const fps = project?.settings.fps ?? 30;
  const totalClips = tracks.reduce((sum, t) => sum + t.clips.length, 0);

  const trackLayout = useMemo(() => {
    let y = RULER_H + 4;
    return tracks.map((t) => {
      const h = getTrackHeight(t);
      const item = { track: t, y, h };
      y += h + TRACK_GAP;
      return item;
    });
  }, [tracks]);

  const usToX = (us: number) => (us / 1_000_000) * pxPerSec - scrollX;
  const xToUs = (x: number) => Math.max(0, Math.round(((x + scrollX) / pxPerSec) * 1_000_000));

  const snapUs = (rawUs: number, ignoreClipId?: string): { us: number; snapped: number | null } => {
    if (!snapping || !project) return { us: Math.max(0, rawUs), snapped: null };
    const threshUs = (9 / pxPerSec) * 1_000_000;
    let best = rawUs;
    let bestDist = threshUs;
    let snapped: number | null = null;
    const candidates: number[] = [0, playheadUs];
    if (project.in_point_us != null) candidates.push(project.in_point_us);
    if (project.out_point_us != null) candidates.push(project.out_point_us);
    for (const m of project.markers) candidates.push(m.time_us);
    for (const t of project.tracks) {
      for (const c of t.clips) {
        if (c.id === ignoreClipId) continue;
        candidates.push(c.timeline_start_us, c.timeline_start_us + c.duration_us);
      }
    }
    for (const cand of candidates) {
      const d = Math.abs(rawUs - cand);
      if (d < bestDist) {
        bestDist = d;
        best = cand;
        snapped = cand;
      }
    }
    return { us: Math.max(0, Math.round(best)), snapped };
  };

  const hitTest = (canvasX: number, canvasY: number) => {
    for (const row of trackLayout) {
      if (canvasY >= row.y && canvasY <= row.y + row.h) {
        for (const c of row.track.clips) {
          const cx = usToX(c.timeline_start_us);
          const cw = Math.max(8, (c.duration_us / 1_000_000) * pxPerSec);
          if (canvasX >= cx && canvasX <= cx + cw) {
            const edge = canvasX - cx < 7 ? "left" : cx + cw - canvasX < 7 ? "right" : "body";
            return { track: row.track, clip: c, edge };
          }
        }
        return { track: row.track, clip: undefined, edge: "none" as const };
      }
    }
    return { track: undefined, clip: undefined, edge: "none" as const };
  };

  // Virtualized 60fps Canvas Render
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !project) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, size.w - HEADER_W);
    const ch = Math.max(1, size.h);
    if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
      canvas.width = Math.floor(cw * dpr);
      canvas.height = Math.floor(ch * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);

    const isLight = theme === "light";
    const bg0 = isLight ? "#E5E7EC" : "#0E0F11";
    const bg1 = isLight ? "#EEF0F4" : "#141619";
    const bg2 = isLight ? "#F5F6F9" : "#1A1D22";
    const borderCol = isLight ? "rgba(15,20,30,0.09)" : "rgba(255,255,255,0.06)";
    const textDim = isLight ? "#656C7A" : "#6B717B";
    const textSec = isLight ? "#3F4552" : "#9AA0A9";
    const textPri = isLight ? "#181B20" : "#E6E8EB";

    // Backdrop
    ctx.fillStyle = bg0;
    ctx.fillRect(0, 0, cw, ch);

    // Ruler background
    ctx.fillStyle = bg2;
    ctx.fillRect(0, 0, cw, RULER_H);
    ctx.strokeStyle = borderCol;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(cw, RULER_H - 0.5);
    ctx.stroke();

    // Cached Render Bar (2px top strip on ruler)
    ctx.fillStyle = "rgba(52, 199, 123, 0.7)";
    for (const [rs, re] of cachedRanges) {
      const rx1 = Math.max(0, usToX(rs));
      const rx2 = Math.min(cw, usToX(re));
      if (rx2 > rx1) ctx.fillRect(rx1, 0, rx2 - rx1, 2);
    }

    // In / Out work area tint
    if (project.in_point_us != null && project.out_point_us != null && project.out_point_us > project.in_point_us) {
      const ix = usToX(project.in_point_us);
      const ox = usToX(project.out_point_us);
      ctx.fillStyle = "rgba(108, 124, 255, 0.14)";
      ctx.fillRect(ix, 2, ox - ix, RULER_H - 2);
      ctx.fillStyle = "rgba(108, 124, 255, 0.04)";
      ctx.fillRect(ix, RULER_H, ox - ix, ch - RULER_H);
    }

    // Adaptive Ruler Ticks
    const majorStepSec =
      pxPerSec >= 180 ? 0.5 : pxPerSec >= 90 ? 1 : pxPerSec >= 40 ? 2 : pxPerSec >= 18 ? 5 : 10;
    const startSec = Math.max(0, Math.floor(scrollX / pxPerSec / majorStepSec) * majorStepSec);
    const endSec = (scrollX + cw) / pxPerSec + majorStepSec;

    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.textBaseline = "top";
    for (let s = startSec; s <= endSec; s += majorStepSec) {
      const x = Math.round(s * pxPerSec - scrollX) + 0.5;
      if (x < -40 || x > cw + 40) continue;
      // Major tick
      ctx.strokeStyle = isLight ? "rgba(15,20,30,0.22)" : "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - 11);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();

      // Subtle vertical grid line
      ctx.strokeStyle = isLight ? "rgba(15,20,30,0.04)" : "rgba(255,255,255,0.03)";
      ctx.beginPath();
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, ch);
      ctx.stroke();

      ctx.fillStyle = textSec;
      ctx.fillText(formatSmpteTimecode(s * 1_000_000, fps), x + 4, 6);

      // Minor ticks
      const subs = 4;
      for (let i = 1; i < subs; i++) {
        const mx = Math.round((s + (majorStepSec * i) / subs) * pxPerSec - scrollX) + 0.5;
        ctx.strokeStyle = isLight ? "rgba(15,20,30,0.12)" : "rgba(255,255,255,0.08)";
        ctx.beginPath();
        ctx.moveTo(mx, RULER_H - 5);
        ctx.lineTo(mx, RULER_H);
        ctx.stroke();
      }
    }

    // Track Lanes & Virtualized Clips
    const now = Date.now();
    const visibleStartUs = xToUs(0) - 500_000;
    const visibleEndUs = xToUs(cw) + 500_000;

    for (const row of trackLayout) {
      const { track, y, h } = row;
      ctx.fillStyle = dropHighlightTrackId === track.id ? "rgba(108, 124, 255, 0.1)" : bg1;
      ctx.fillRect(0, y, cw, h);
      ctx.strokeStyle = borderCol;
      ctx.beginPath();
      ctx.moveTo(0, y + h + 0.5);
      ctx.lineTo(cw, y + h + 0.5);
      ctx.stroke();

      // Clips (virtualized)
      for (const clip of track.clips) {
        let cStart = clip.timeline_start_us;
        let cDur = clip.duration_us;
        let isDraggingThis = false;

        if (drag && drag.kind === "move" && drag.clip.id === clip.id) {
          cStart = drag.previewStartUs;
          isDraggingThis = true;
        } else if (drag && (drag.kind === "trim_left" || drag.kind === "trim_right") && drag.clip.id === clip.id) {
          cStart = drag.previewStartUs;
          cDur = drag.previewDurUs;
          isDraggingThis = true;
        }

        if (cStart + cDur < visibleStartUs || cStart > visibleEndUs) continue;

        const cx = Math.round(usToX(cStart));
        const clipW = Math.max(6, Math.round((cDur / 1_000_000) * pxPerSec));
        const cy = y + 3;
        const clipH = Math.max(16, h - 6);
        const cat = clip.category ?? (track.kind === "audio" ? "audio" : track.kind === "subtitle" ? "title" : "video");
        const style = CLIP_STYLE[cat] ?? CLIP_STYLE.video;
        const selected = project.selected_clip_ids.includes(clip.id);

        ctx.save();
        // Rounded 4px clip rect
        ctx.beginPath();
        ctx.roundRect(cx, cy, clipW, clipH, 4);
        ctx.clip();

        // Fill
        ctx.fillStyle = !clip.enabled ? "rgba(60, 64, 72, 0.45)" : style.bg;
        if (isDraggingThis) ctx.globalAlpha = 0.82;
        ctx.fillRect(cx, cy, clipW, clipH);

        // 1px lighter top edge
        ctx.fillStyle = style.top;
        ctx.fillRect(cx, cy, clipW, 1.5);

        // Video filmstrip notches or Audio waveform
        if (track.kind === "audio") {
          const peaks = waveforms[clip.asset_id];
          if (peaks && peaks.length > 0 && clipH > 22) {
            ctx.fillStyle = "rgba(230, 238, 236, 0.32)";
            const midY = cy + clipH * 0.62;
            const maxAmp = clipH * 0.34;
            const barStep = 3;
            for (let bx = 2; bx < clipW - 2; bx += barStep) {
              const frac = bx / Math.max(1, clipW);
              const pIdx = Math.min(peaks.length - 1, Math.floor(frac * peaks.length));
              const amp = Math.max(1.5, peaks[pIdx] * maxAmp);
              ctx.fillRect(cx + bx, midY - amp, 2, amp * 2);
            }
          }
          // Audio fade handles
          if (clip.audio.fade_in_us > 0) {
            const fw = Math.min(clipW * 0.4, (clip.audio.fade_in_us / 1_000_000) * pxPerSec);
            ctx.fillStyle = "rgba(14,15,17,0.38)";
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + fw, cy);
            ctx.lineTo(cx, cy + clipH);
            ctx.closePath();
            ctx.fill();
          }
          if (clip.audio.fade_out_us > 0) {
            const fw = Math.min(clipW * 0.4, (clip.audio.fade_out_us / 1_000_000) * pxPerSec);
            ctx.fillStyle = "rgba(14,15,17,0.38)";
            ctx.beginPath();
            ctx.moveTo(cx + clipW, cy);
            ctx.lineTo(cx + clipW - fw, cy);
            ctx.lineTo(cx + clipW, cy + clipH);
            ctx.closePath();
            ctx.fill();
          }
        } else if (track.kind === "video" && clipH > 32) {
          // Subtle filmstrip dividers
          ctx.fillStyle = "rgba(0,0,0,0.16)";
          ctx.fillRect(cx, cy + 18, clipW, clipH - 18);
          ctx.strokeStyle = "rgba(255,255,255,0.06)";
          const thumbW = 48;
          for (let tx = thumbW; tx < clipW; tx += thumbW) {
            ctx.beginPath();
            ctx.moveTo(cx + tx + 0.5, cy + 18);
            ctx.lineTo(cx + tx + 0.5, cy + clipH);
            ctx.stroke();
          }
          // Opacity rubber-band line
          const opY = cy + clipH - Math.max(4, Math.min(clipH - 20, clip.transform.opacity * (clipH - 22)));
          ctx.strokeStyle = "rgba(230, 232, 235, 0.45)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx, opY);
          ctx.lineTo(cx + clipW, opY);
          ctx.stroke();
        }

        // Transition handles
        if (clip.transition_in_us && clip.transition_in_us > 0) {
          ctx.fillStyle = "rgba(230, 232, 235, 0.25)";
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + 12, cy);
          ctx.lineTo(cx, cy + 12);
          ctx.closePath();
          ctx.fill();
        }

        // Keyframe diamonds
        const kfList = Object.values(clip.keyframes).flat();
        if (kfList.length > 0 && clipW > 24) {
          ctx.fillStyle = "#E6E8EB";
          for (const kf of kfList) {
            const kx = cx + (kf.time_us / 1_000_000) * pxPerSec;
            const ky = cy + clipH - 8;
            ctx.beginPath();
            ctx.moveTo(kx, ky - 3.5);
            ctx.lineTo(kx + 3.5, ky);
            ctx.lineTo(kx, ky + 3.5);
            ctx.lineTo(kx - 3.5, ky);
            ctx.closePath();
            ctx.fill();
          }
        }

        // Clip Name & Badges
        if (clipW > 26) {
          ctx.font = '500 11px "Inter", sans-serif';
          ctx.fillStyle = "#F0F2F5";
          const label = clip.text ? clip.text : clip.name;
          ctx.fillText(label, cx + 6, cy + 4, clipW - 14);
        }

        // Speed / FX micro-badges on right
        let badgeRight = cx + clipW - 5;
        if (clip.effects.length > 0 && clipW > 70) {
          const bw = 20;
          ctx.fillStyle = "rgba(14, 15, 17, 0.55)";
          ctx.fillRect(badgeRight - bw, cy + 3, bw, 13);
          ctx.fillStyle = "#E6E8EB";
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.fillText("FX", badgeRight - bw + 4, cy + 5);
          badgeRight -= bw + 3;
        }
        if (Math.abs(clip.speed - 1) > 0.01 && clipW > 95) {
          const txt = `${clip.speed.toFixed(1)}x`;
          const bw = 28;
          ctx.fillStyle = "rgba(14, 15, 17, 0.55)";
          ctx.fillRect(badgeRight - bw, cy + 3, bw, 13);
          ctx.fillStyle = "#E5A04B";
          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.fillText(txt, badgeRight - bw + 3, cy + 5);
        }

        // Recent agent attribution amber corner tick
        if (recentlyAgentTouched[clip.id] && recentlyAgentTouched[clip.id] > now) {
          ctx.fillStyle = "#E5A04B";
          ctx.beginPath();
          ctx.moveTo(cx + clipW, cy);
          ctx.lineTo(cx + clipW - 10, cy);
          ctx.lineTo(cx + clipW, cy + 10);
          ctx.closePath();
          ctx.fill();
        }

        ctx.restore();

        // Selection 2px electric blue-violet outline
        if (selected) {
          ctx.strokeStyle = "#6C7CFF";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.roundRect(cx + 0.5, cy + 0.5, clipW - 1, clipH - 1, 4);
          ctx.stroke();
          ctx.lineWidth = 1;
        }
      }
    }

    // Agent Proposal Ghosts (Dashed Amber Outline + Translucent Fill)
    for (const prop of proposals) {
      for (const hunk of prop.hunks) {
        if (hunk.status !== "pending") continue;
        const row = trackLayout.find((r) => r.track.id === hunk.track_id) ?? trackLayout[0];
        if (!row) continue;
        const gx = Math.round(usToX(hunk.start_us));
        const gw = Math.max(18, Math.round((hunk.duration_us / 1_000_000) * pxPerSec));
        const gy = row.y + 3;
        const gh = Math.max(16, row.h - 6);

        ctx.save();
        ctx.fillStyle = "rgba(229, 160, 75, 0.16)";
        ctx.strokeStyle = "#E5A04B";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.roundRect(gx, gy, gw, gh, 4);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '600 10px "Inter", sans-serif';
        ctx.fillStyle = "#F5C27A";
        ctx.fillText(`PROPOSED · ${hunk.label ?? hunk.title}`, gx + 6, gy + 5, gw - 12);
        ctx.restore();
      }
    }

    // Agent Locks Overlay (range or track locks)
    for (const lock of locks) {
      if (lock.scope === "range" && lock.start_us != null && lock.end_us != null) {
        const lx1 = usToX(lock.start_us);
        const lx2 = usToX(lock.end_us);
        const lw = lx2 - lx1;
        if (lw > 2) {
          ctx.save();
          ctx.fillStyle = "rgba(229, 160, 75, 0.06)";
          ctx.fillRect(lx1, RULER_H, lw, ch - RULER_H);
          ctx.strokeStyle = "rgba(229, 160, 75, 0.45)";
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(lx1 + 0.5, RULER_H + 0.5, lw - 1, ch - RULER_H - 1);
          ctx.setLineDash([]);
          ctx.fillStyle = "rgba(229, 160, 75, 0.85)";
          ctx.font = '600 9px "Inter", sans-serif';
          ctx.fillText(`LOCKED: ${lock.reason}`, lx1 + 6, RULER_H + 5, lw - 10);
          ctx.restore();
        }
      }
    }

    // Markers & Pinned Comment Flags on Ruler
    for (const m of project.markers) {
      const mx = Math.round(usToX(m.time_us));
      if (mx < -10 || mx > cw + 10) continue;
      ctx.fillStyle = m.color || "#6C7CFF";
      ctx.beginPath();
      ctx.moveTo(mx - 4, RULER_H - 10);
      ctx.lineTo(mx + 4, RULER_H - 10);
      ctx.lineTo(mx + 4, RULER_H - 4);
      ctx.lineTo(mx, RULER_H);
      ctx.lineTo(mx - 4, RULER_H - 4);
      ctx.closePath();
      ctx.fill();
    }

    for (const cmt of comments) {
      if (cmt.resolved) continue;
      const mx = Math.round(usToX(cmt.time_us));
      if (mx < -10 || mx > cw + 10) continue;
      ctx.fillStyle = cmt.author_kind === "agent" ? "#E5A04B" : "#6C7CFF";
      ctx.beginPath();
      ctx.arc(mx, RULER_H - 6, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Collaborator Ghost Playheads (Agents + Other Humans)
    for (const col of collaborators) {
      if (col.id === "user-human-1" || !col.connected || col.playhead_us == null) continue;
      const gx = Math.round(usToX(col.playhead_us)) + 0.5;
      if (gx < -10 || gx > cw + 10) continue;
      ctx.save();
      ctx.strokeStyle = col.kind === "agent" ? "rgba(229, 160, 75, 0.55)" : "rgba(108, 124, 255, 0.55)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(gx, RULER_H);
      ctx.lineTo(gx, ch);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col.kind === "agent" ? "#E5A04B" : "#6C7CFF";
      ctx.beginPath();
      ctx.roundRect(gx - 12, 14, 24, 13, 3);
      ctx.fill();
      ctx.fillStyle = "#141619";
      ctx.font = '700 8px "Inter", sans-serif';
      ctx.fillText(col.initials, gx - 6, 16);
      ctx.restore();
    }

    // Magnetic Snap Guide Line
    if (snapGuideUs !== null) {
      const sx = Math.round(usToX(snapGuideUs)) + 0.5;
      ctx.strokeStyle = "#34C77B";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sx, RULER_H);
      ctx.lineTo(sx, ch);
      ctx.stroke();
    }

    // Marquee Selection Box
    if (drag && drag.kind === "marquee") {
      const rx = Math.min(drag.startX, drag.curX);
      const ry = Math.min(drag.startY, drag.curY);
      const rw = Math.abs(drag.curX - drag.startX);
      const rh = Math.abs(drag.curY - drag.startY);
      ctx.fillStyle = "rgba(108, 124, 255, 0.14)";
      ctx.strokeStyle = "#6C7CFF";
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
    }

    // Primary Human Playhead (1px electric blue-violet line + pill handle)
    const phX = Math.round(usToX(playheadUs)) + 0.5;
    if (phX >= -10 && phX <= cw + 10) {
      ctx.strokeStyle = "#6C7CFF";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(phX, RULER_H - 4);
      ctx.lineTo(phX, ch);
      ctx.stroke();

      ctx.fillStyle = "#6C7CFF";
      ctx.beginPath();
      ctx.roundRect(phX - 6, 4, 12, 18, 999);
      ctx.fill();
      ctx.fillStyle = textPri;
      ctx.fillRect(phX - 0.5, 8, 1, 10);
    }

    ctx.restore();
  }, [
    project,
    playheadUs,
    pxPerSec,
    scrollX,
    size,
    trackLayout,
    cachedRanges,
    waveforms,
    collaborators,
    proposals,
    locks,
    comments,
    drag,
    snapGuideUs,
    recentlyAgentTouched,
    dropHighlightTrackId,
    theme,
    fps,
  ]);

  const onCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!project || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // Ruler scrub
    if (y <= RULER_H) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ kind: "scrub" });
      seek(xToUs(x));
      return;
    }

    if (tool === "hand") {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ kind: "pan", startClientX: e.clientX, startScrollX: scrollX });
      return;
    }

    if (tool === "zoom") {
      const factor = e.altKey ? 0.72 : 1.38;
      setPxPerSec(pxPerSec * factor);
      return;
    }

    const hit = hitTest(x, y);

    if (tool === "text") {
      const sTrack = project.tracks.find((t) => t.kind === "subtitle") ?? hit.track ?? project.tracks[0];
      if (sTrack) {
        dispatch({
          type: "add_clip",
          track_id: sTrack.id,
          asset_id: "title-custom",
          name: "New Title",
          category: "title",
          timeline_start_us: xToUs(x),
          duration_us: 3_500_000,
          text: "Double-click Inspector to edit title",
        });
      }
      return;
    }

    if (tool === "razor" && hit.clip) {
      const { us } = snapUs(xToUs(x));
      dispatch({ type: "split_clip", clip_id: hit.clip.id, split_time_us: us });
      return;
    }

    if (hit.clip && hit.track) {
      const alreadySelected = project.selected_clip_ids.includes(hit.clip.id);
      if (e.shiftKey) {
        const nextIds = alreadySelected
          ? project.selected_clip_ids.filter((id) => id !== hit.clip!.id)
          : [...project.selected_clip_ids, hit.clip.id];
        dispatch({ type: "select_clips", clip_ids: nextIds }, { silent: true });
      } else if (!alreadySelected) {
        dispatch({ type: "select_clips", clip_ids: [hit.clip.id] }, { silent: true });
      }

      if (hit.track.locked) return;
      e.currentTarget.setPointerCapture(e.pointerId);

      if (hit.edge === "left" || hit.edge === "right") {
        setDrag({
          kind: hit.edge === "left" ? "trim_left" : "trim_right",
          clip: hit.clip,
          trackId: hit.track.id,
          origStartUs: hit.clip.timeline_start_us,
          origDurUs: hit.clip.duration_us,
          previewStartUs: hit.clip.timeline_start_us,
          previewDurUs: hit.clip.duration_us,
          ripple: tool === "ripple" || editMode === "ripple",
        });
      } else {
        setDrag({
          kind: "move",
          clip: hit.clip,
          trackId: hit.track.id,
          offsetUs: xToUs(x) - hit.clip.timeline_start_us,
          previewStartUs: hit.clip.timeline_start_us,
          previewTrackId: hit.track.id,
          unlink: e.altKey,
        });
      }
      return;
    }

    // Empty area -> Marquee select + seek
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ kind: "marquee", startX: x, startY: y, curX: x, curY: y });
  };

  const onCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag || !project) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (drag.kind === "scrub") {
      const { us, snapped } = snapUs(xToUs(x));
      setSnapGuideUs(snapped);
      seek(us);
      return;
    }

    if (drag.kind === "pan") {
      setScrollX(drag.startScrollX - (e.clientX - drag.startClientX));
      return;
    }

    if (drag.kind === "marquee") {
      setDrag({ ...drag, curX: x, curY: y });
      return;
    }

    if (drag.kind === "move") {
      const rawStart = Math.max(0, xToUs(x) - drag.offsetUs);
      const { us, snapped } = snapUs(rawStart, drag.clip.id);
      setSnapGuideUs(snapped);
      const hitRow = trackLayout.find((r) => y >= r.y && y <= r.y + r.h);
      const targetTrackId = hitRow && hitRow.track.kind === tracks.find((t) => t.id === drag.trackId)?.kind
        ? hitRow.track.id
        : drag.previewTrackId;
      setDrag({ ...drag, previewStartUs: us, previewTrackId: targetTrackId });
      return;
    }

    if (drag.kind === "trim_right") {
      const rawEnd = Math.max(drag.origStartUs + 150_000, xToUs(x));
      const { us, snapped } = snapUs(rawEnd, drag.clip.id);
      setSnapGuideUs(snapped);
      setDrag({ ...drag, previewDurUs: Math.max(150_000, us - drag.origStartUs) });
      return;
    }

    if (drag.kind === "trim_left") {
      const origEnd = drag.origStartUs + drag.origDurUs;
      const rawStart = Math.min(origEnd - 150_000, Math.max(0, xToUs(x)));
      const { us, snapped } = snapUs(rawStart, drag.clip.id);
      setSnapGuideUs(snapped);
      setDrag({ ...drag, previewStartUs: us, previewDurUs: Math.max(150_000, origEnd - us) });
    }
  };

  const onCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag || !project) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (drag.kind === "move") {
      if (drag.previewStartUs !== drag.clip.timeline_start_us || drag.previewTrackId !== drag.trackId) {
        dispatch({
          type: "move_clip",
          clip_id: drag.clip.id,
          new_start_us: drag.previewStartUs,
          target_track_id: drag.previewTrackId,
          unlink: drag.unlink,
        });
      }
    } else if (drag.kind === "trim_left" || drag.kind === "trim_right") {
      if (drag.previewStartUs !== drag.origStartUs || drag.previewDurUs !== drag.origDurUs) {
        dispatch({
          type: "trim_clip",
          clip_id: drag.clip.id,
          new_start_us: drag.previewStartUs,
          new_duration_us: drag.previewDurUs,
          ripple: drag.ripple,
        });
      }
    } else if (drag.kind === "marquee") {
      const rx1 = Math.min(drag.startX, drag.curX);
      const rx2 = Math.max(drag.startX, drag.curX);
      const ry1 = Math.min(drag.startY, drag.curY);
      const ry2 = Math.max(drag.startY, drag.curY);
      if (rx2 - rx1 > 6 || ry2 - ry1 > 6) {
        const hits: string[] = [];
        for (const row of trackLayout) {
          if (row.y + row.h < ry1 || row.y > ry2) continue;
          for (const c of row.track.clips) {
            const cx1 = usToX(c.timeline_start_us);
            const cx2 = cx1 + (c.duration_us / 1_000_000) * pxPerSec;
            if (cx2 >= rx1 && cx1 <= rx2) hits.push(c.id);
          }
        }
        dispatch({ type: "select_clips", clip_ids: hits }, { silent: true });
      } else {
        dispatch({ type: "select_clips", clip_ids: [] }, { silent: true });
        seek(xToUs(drag.startX));
      }
    }

    setDrag(null);
    setSnapGuideUs(null);
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      setPxPerSec(pxPerSec * factor);
    } else {
      setScrollX(scrollX + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY * 0.6));
    }
  };

  const onDropMedia = (e: React.DragEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    setDropHighlightTrackId(null);
    if (!project) return;
    const raw = e.dataTransfer.getData("application/x-refilm-asset");
    if (!raw) return;
    try {
      const asset = JSON.parse(raw) as { id: string; name: string; kind: string; duration_us: number };
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = hitTest(x, y);
      const startUs = snapUs(xToUs(x)).us;

      if (hit.track) {
        dispatch({
          type: "add_clip",
          track_id: hit.track.id,
          asset_id: asset.id,
          name: asset.name,
          timeline_start_us: startUs,
          duration_us: Math.min(asset.duration_us || 5_000_000, 12_000_000),
          ripple: editMode === "ripple",
        });
      } else {
        // Dragged into empty space -> auto-create track!
        const kind = asset.kind === "audio" ? "audio" : "video";
        dispatch({ type: "add_track", kind }).then((updated) => {
          const created = updated?.tracks.find((t) => t.kind === kind);
          if (created) {
            dispatch({
              type: "add_clip",
              track_id: created.id,
              asset_id: asset.id,
              name: asset.name,
              timeline_start_us: startUs,
              duration_us: Math.min(asset.duration_us || 5_000_000, 12_000_000),
            });
          }
        });
      }
    } catch {
      // ignore invalid drag payload
    }
  };

  if (!project) return null;

  return (
    <div className="rf-tl-body" ref={hostRef}>
      {/* Left Track Headers Column */}
      <div className="rf-tl-headers" style={{ width: HEADER_W }}>
        <div className="rf-tl-ruler-corner">
          <span className="rf-tl-seq-meta">
            {project.settings.width}×{project.settings.height} · {fps}fps
          </span>
        </div>

        <div className="rf-tl-header-list">
          {trackLayout.map(({ track, h }) => {
            const hasAgentLock = locks.some((l) => l.scope === "track" && l.target_id === track.id);
            return (
              <div
                key={track.id}
                className={`rf-track-hdr rf-track-hdr--${track.kind} ${track.targeted ? "is-targeted" : ""}`}
                style={{ height: h }}
              >
                <div className="rf-track-hdr-top">
                  <button
                    type="button"
                    className={`rf-track-badge ${track.targeted ? "is-active" : ""}`}
                    title="Target track for inserts"
                    onClick={() => dispatch({ type: "update_track", track_id: track.id, targeted: !track.targeted })}
                  >
                    {track.name}
                  </button>

                  <div className="rf-track-controls">
                    <button
                      type="button"
                      className={`rf-trk-btn ${track.muted ? "is-warn" : ""}`}
                      title="Mute track"
                      onClick={() => dispatch({ type: "update_track", track_id: track.id, muted: !track.muted })}
                    >
                      {track.muted ? <VolumeX size={11} /> : <Volume2 size={11} />}
                    </button>
                    <button
                      type="button"
                      className={`rf-trk-btn ${track.solo ? "is-accent" : ""}`}
                      title="Solo track"
                      onClick={() => dispatch({ type: "update_track", track_id: track.id, solo: !track.solo })}
                    >
                      S
                    </button>
                    {track.kind === "video" && (
                      <button
                        type="button"
                        className={`rf-trk-btn ${!track.visible ? "is-warn" : ""}`}
                        title="Toggle track visibility"
                        onClick={() => dispatch({ type: "update_track", track_id: track.id, visible: !track.visible })}
                      >
                        {track.visible ? <Eye size={11} /> : <EyeOff size={11} />}
                      </button>
                    )}
                    <button
                      type="button"
                      className={`rf-trk-btn ${track.locked ? "is-warn" : ""}`}
                      title="Lock track"
                      onClick={() => dispatch({ type: "update_track", track_id: track.id, locked: !track.locked })}
                    >
                      {track.locked ? <Lock size={11} /> : <Unlock size={11} />}
                    </button>
                    <button
                      type="button"
                      className={`rf-trk-btn ${hasAgentLock ? "is-agent" : ""}`}
                      title={hasAgentLock ? "Unlock track for AI agents" : "Lock track from AI agents"}
                      onClick={() => {
                        const existing = locks.find((l) => l.scope === "track" && l.target_id === track.id);
                        if (existing) removeLock(existing.id);
                        else addLock({ scope: "track", target_id: track.id, owner_name: "You", reason: `Protected ${track.name}` });
                      }}
                    >
                      <ShieldAlert size={11} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right Virtualized Canvas + Context Menu */}
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div className="rf-tl-canvas-wrap">
            <canvas
              ref={canvasRef}
              className={`rf-tl-canvas tool-${tool}`}
              style={{ width: Math.max(1, size.w - HEADER_W), height: size.h }}
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onCanvasPointerMove}
              onPointerUp={onCanvasPointerUp}
              onWheel={onWheel}
              onContextMenu={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
                setCtxTarget({ clip: hit.clip, track: hit.track, timeUs: xToUs(e.clientX - rect.left) });
              }}
              onDragOver={(e) => {
                e.preventDefault();
                const rect = e.currentTarget.getBoundingClientRect();
                const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
                setDropHighlightTrackId(hit.track?.id ?? null);
              }}
              onDragLeave={() => setDropHighlightTrackId(null)}
              onDrop={onDropMedia}
            />

            {totalClips === 0 && (
              <div className="rf-tl-empty-overlay">
                <div className="rf-tl-empty-card">
                  <div className="rf-tl-empty-title">Timeline is empty</div>
                  <div className="rf-muted-text">Drag media from the bin onto any track, or ask an agent to assemble a rough cut.</div>
                  <button
                    type="button"
                    className="rf-btn rf-btn--agent rf-btn--sm"
                    onClick={() => {
                      setAgentDockOpen(true);
                      sendAgentPrompt("Assemble a rough cut from the media bin");
                    }}
                  >
                    <Sparkles size={13} /> Rough cut with Agent
                  </button>
                </div>
              </div>
            )}
          </div>
        </ContextMenu.Trigger>

        <ContextMenu.Portal>
          <ContextMenu.Content className="rf-menu">
            {ctxTarget.clip ? (
              <>
                <ContextMenu.Item
                  className="rf-menu-item"
                  onSelect={() => dispatch({ type: "split_clip", clip_id: ctxTarget.clip!.id, split_time_us: ctxTarget.timeUs })}
                >
                  <Scissors size={13} />
                  <span>Split Clip Here</span>
                  <kbd className="rf-kbd">Cmd+K</kbd>
                </ContextMenu.Item>
                <ContextMenu.Item
                  className="rf-menu-item"
                  onSelect={() =>
                    addPromptChip({
                      id: `chip-${ctxTarget.clip!.id}`,
                      kind: "clip",
                      label: ctxTarget.clip!.name,
                      timecode: formatSmpteTimecode(ctxTarget.clip!.timeline_start_us, fps),
                      clip_id: ctxTarget.clip!.id,
                    })
                  }
                >
                  <Sparkles size={13} />
                  <span>Mention Clip in Agent Prompt</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  className="rf-menu-item"
                  onSelect={() =>
                    addLock({
                      scope: "clip",
                      target_id: ctxTarget.clip!.id,
                      owner_name: "You",
                      reason: `Protected "${ctxTarget.clip!.name}"`,
                    })
                  }
                >
                  <ShieldAlert size={13} />
                  <span>Lock Clip from Agents</span>
                </ContextMenu.Item>
                <ContextMenu.Separator className="rf-menu-sep" />
                <ContextMenu.Item
                  className="rf-menu-item is-danger"
                  onSelect={() => dispatch({ type: "remove_clip", clip_id: ctxTarget.clip!.id, ripple: true })}
                >
                  <Trash2 size={13} />
                  <span>Ripple Delete</span>
                  <kbd className="rf-kbd">Shift+Del</kbd>
                </ContextMenu.Item>
              </>
            ) : (
              <>
                <ContextMenu.Item
                  className="rf-menu-item"
                  onSelect={() => dispatch({ type: "add_marker", time_us: ctxTarget.timeUs, label: "Marker" })}
                >
                  <span>Add Marker Here</span>
                  <kbd className="rf-kbd">M</kbd>
                </ContextMenu.Item>
                <ContextMenu.Item
                  className="rf-menu-item"
                  onSelect={() => {
                    addComment(ctxTarget.timeUs, "Review pacing at this cut point.");
                    setAgentDockOpen(true);
                  }}
                >
                  <MessageSquarePlus size={13} />
                  <span>Pin Comment at Timecode</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  className="rf-menu-item"
                  onSelect={() =>
                    addLock({
                      scope: "range",
                      start_us: Math.max(0, ctxTarget.timeUs - 1_500_000),
                      end_us: ctxTarget.timeUs + 3_500_000,
                      owner_name: "You",
                      reason: "Locked range (5s)",
                    })
                  }
                >
                  <ShieldAlert size={13} />
                  <span>Lock 5s Range from Agents</span>
                </ContextMenu.Item>
              </>
            )}
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </div>
  );
};
