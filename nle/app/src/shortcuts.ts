import { findSelectedClip, useStudioStore } from "./store/useStudioStore";

export function attachStudioShortcuts(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target?.isContentEditable;

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const st = useStudioStore.getState();

    // Command Palette (Cmd/Ctrl+P) works everywhere
    if (mod && key === "p") {
      e.preventDefault();
      st.setCommandPaletteOpen(!st.commandPaletteOpen);
      return;
    }

    // Toggle Agent Dock (Cmd/Ctrl+.)
    if (mod && e.key === ".") {
      e.preventDefault();
      st.setAgentDockOpen(!st.agentDockOpen);
      return;
    }

    if (isTyping) return;

    // Undo / Redo
    if (mod && key === "z") {
      e.preventDefault();
      if (e.shiftKey) st.redo();
      else st.undo();
      return;
    }

    // Split clip at playhead (Cmd/Ctrl+K)
    if (mod && key === "k") {
      e.preventDefault();
      const clip = findSelectedClip(st.project);
      if (clip) {
        st.dispatch({ type: "split_clip", clip_id: clip.id, split_time_us: st.playheadUs });
      }
      return;
    }

    // Import (Cmd/Ctrl+I) / Save (Cmd/Ctrl+S)
    if (mod && key === "i") {
      e.preventDefault();
      st.importMedia();
      return;
    }
    if (mod && key === "s") {
      e.preventDefault();
      st.saveProject();
      return;
    }

    // Transport: Space, J/K/L, Arrows, Home/End
    if (e.code === "Space") {
      e.preventDefault();
      st.togglePlay();
      return;
    }
    if (key === "j") {
      e.preventDefault();
      st.shuttle(st.rate < 0 ? Math.max(-4, st.rate * 2) : -1);
      return;
    }
    if (key === "k") {
      e.preventDefault();
      st.pause();
      return;
    }
    if (key === "l") {
      e.preventDefault();
      st.shuttle(st.rate > 0 ? Math.min(4, st.rate * 2) : 1);
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      st.stepFrames(e.shiftKey ? -5 : -1);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      st.stepFrames(e.shiftKey ? 5 : 1);
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      st.seek(0);
      return;
    }

    // Marks & Markers
    if (key === "i") {
      st.dispatch({ type: "set_in_out", in_point_us: st.playheadUs });
      return;
    }
    if (key === "o") {
      st.dispatch({ type: "set_in_out", out_point_us: st.playheadUs });
      return;
    }
    if (key === "m") {
      st.dispatch({ type: "add_marker", time_us: st.playheadUs, label: "Marker" });
      return;
    }
    if (key === "s") {
      st.setSnapping(!st.snapping);
      return;
    }

    // Fit Timeline (\)
    if (e.key === "\\") {
      e.preventDefault();
      const proj = st.project;
      if (!proj) return;
      const durS = Math.max(
        4,
        proj.tracks.reduce(
          (m, t) => Math.max(m, ...t.clips.map((c) => (c.timeline_start_us + c.duration_us) / 1e6), 0),
          0
        )
      );
      st.setPxPerSec(Math.max(12, Math.min(300, 820 / durS)));
      st.setScrollX(0);
      return;
    }

    // Delete / Ripple Delete
    if (e.key === "Backspace" || e.key === "Delete") {
      const clip = findSelectedClip(st.project);
      if (clip) {
        e.preventDefault();
        st.dispatch({ type: "remove_clip", clip_id: clip.id, ripple: e.shiftKey });
      }
      return;
    }

    // Tool Shortcuts: V C B N Y U H Z T
    const toolMap: Record<string, Parameters<typeof st.setTool>[0]> = {
      v: "select",
      c: "razor",
      b: "ripple",
      n: "roll",
      y: "slip",
      u: "slide",
      h: "hand",
      z: "zoom",
      t: "text",
    };
    if (!mod && toolMap[key]) {
      st.setTool(toolMap[key]);
    }
  };

  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}
