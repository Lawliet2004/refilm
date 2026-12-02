import React from "react";
import {
  ArrowLeftRight,
  Bookmark,
  Columns2,
  Hand,
  Magnet,
  Maximize2,
  MousePointer2,
  MoveHorizontal,
  Plus,
  Scissors,
  Search,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { findSelectedClip, useStudioStore } from "../../store/useStudioStore";
import { ToolId, formatSmpteTimecode } from "../../types";
import { TimelineCanvas } from "../TimelineCanvas";
import { Button, IconButton } from "../ui/Button";
import { ReviewBar } from "../ui/ReviewBar";

const TOOLS: { id: ToolId; key: string; label: string; icon: React.ReactNode }[] = [
  { id: "select", key: "V", label: "Select Tool", icon: <MousePointer2 size={15} strokeWidth={1.5} /> },
  { id: "razor", key: "C", label: "Razor Tool", icon: <Scissors size={15} strokeWidth={1.5} /> },
  { id: "ripple", key: "B", label: "Ripple Edit Tool", icon: <SplitSquareHorizontal size={15} strokeWidth={1.5} /> },
  { id: "roll", key: "N", label: "Roll Edit Tool", icon: <Columns2 size={15} strokeWidth={1.5} /> },
  { id: "slip", key: "Y", label: "Slip Tool", icon: <ArrowLeftRight size={15} strokeWidth={1.5} /> },
  { id: "slide", key: "U", label: "Slide Tool", icon: <MoveHorizontal size={15} strokeWidth={1.5} /> },
  { id: "hand", key: "H", label: "Hand Tool", icon: <Hand size={15} strokeWidth={1.5} /> },
  { id: "zoom", key: "Z", label: "Zoom Tool", icon: <Search size={15} strokeWidth={1.5} /> },
  { id: "text", key: "T", label: "Text / Title Tool", icon: <Type size={15} strokeWidth={1.5} /> },
];

export const TimelinePanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const tool = useStudioStore((s) => s.tool);
  const snapping = useStudioStore((s) => s.snapping);
  const editMode = useStudioStore((s) => s.editMode);
  const pxPerSec = useStudioStore((s) => s.pxPerSec);
  const ariaAnnouncement = useStudioStore((s) => s.ariaAnnouncement);

  const setTool = useStudioStore((s) => s.setTool);
  const setSnapping = useStudioStore((s) => s.setSnapping);
  const setEditMode = useStudioStore((s) => s.setEditMode);
  const setPxPerSec = useStudioStore((s) => s.setPxPerSec);
  const setScrollX = useStudioStore((s) => s.setScrollX);
  const dispatch = useStudioStore((s) => s.dispatch);
  const addPromptChip = useStudioStore((s) => s.addPromptChip);

  if (!project) return null;
  const selectedClip = findSelectedClip(project);
  const fps = project.settings.fps ?? 30;

  const zoomToFit = () => {
    const durS = Math.max(
      4,
      project.tracks.reduce(
        (m, t) => Math.max(m, ...t.clips.map((c) => (c.timeline_start_us + c.duration_us) / 1e6), 0),
        0
      )
    );
    setPxPerSec(Math.max(12, Math.min(300, 820 / durS)));
    setScrollX(0);
  };

  return (
    <div className="rf-panel rf-timeline-shell">
      {/* Floating Vertical Tool Rail at Timeline Left */}
      <aside className="rf-tool-rail" aria-label="Timeline Tools">
        {TOOLS.map((t) => (
          <IconButton
            key={t.id}
            label={t.label}
            shortcut={t.key}
            side="right"
            size="sm"
            active={tool === t.id}
            onClick={() => setTool(t.id)}
          >
            {t.icon}
          </IconButton>
        ))}
      </aside>

      {/* Main Timeline Column */}
      <div className="rf-tl-main">
        <div className="rf-tl-toolbar">
          <div className="rf-toolbar-group">
            <IconButton
              label="Magnetic Snapping"
              shortcut="S"
              active={snapping}
              onClick={() => setSnapping(!snapping)}
            >
              <Magnet size={15} strokeWidth={1.5} />
            </IconButton>

            <div className="rf-seg-group" role="group" aria-label="Edit Mode">
              {(["overwrite", "ripple", "insert"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`rf-seg-btn ${editMode === m ? "is-active" : ""}`}
                  onClick={() => setEditMode(m)}
                >
                  {m[0].toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>

            <span className="rf-v-sep" />

            <Button
              variant="ghost"
              size="xs"
              onClick={() => dispatch({ type: "add_track", kind: "video" })}
              tooltip="Add Video Track"
            >
              <Plus size={12} /> V
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => dispatch({ type: "add_track", kind: "audio" })}
              tooltip="Add Audio Track"
            >
              <Plus size={12} /> A
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => dispatch({ type: "add_marker", time_us: playheadUs, label: "Marker" })}
              tooltip="Add Marker at Playhead"
              shortcut="M"
            >
              <Bookmark size={12} />
            </Button>

            {selectedClip && (
              <>
                <span className="rf-v-sep" />
                <Button
                  variant="ghost"
                  size="xs"
                  tooltip="Split Selected Clip at Playhead"
                  shortcut="Cmd+K"
                  onClick={() => dispatch({ type: "split_clip", clip_id: selectedClip.id, split_time_us: playheadUs })}
                >
                  <Scissors size={12} /> Split
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  tooltip="Mention Selected Clip in Agent Prompt"
                  onClick={() =>
                    addPromptChip({
                      id: `chip-${selectedClip.id}`,
                      kind: "clip",
                      label: selectedClip.name,
                      timecode: formatSmpteTimecode(selectedClip.timeline_start_us, fps),
                      clip_id: selectedClip.id,
                    })
                  }
                >
                  <Sparkles size={12} className="rf-agent-icon" /> Ask Agent
                </Button>
                <IconButton
                  label="Ripple Delete Selected Clip"
                  shortcut="Shift+Del"
                  variant="danger"
                  size="xs"
                  onClick={() => dispatch({ type: "remove_clip", clip_id: selectedClip.id, ripple: true })}
                >
                  <Trash2 size={13} />
                </IconButton>
              </>
            )}
          </div>

          <div className="rf-toolbar-group">
            <IconButton label="Zoom Out" size="xs" onClick={() => setPxPerSec(pxPerSec * 0.78)}>
              <ZoomOut size={14} />
            </IconButton>
            <input
              type="range"
              className="rf-zoom-range"
              min={12}
              max={320}
              value={pxPerSec}
              aria-label="Timeline Zoom"
              onChange={(e) => setPxPerSec(Number(e.target.value))}
            />
            <IconButton label="Zoom In" size="xs" onClick={() => setPxPerSec(pxPerSec * 1.28)}>
              <ZoomIn size={14} />
            </IconButton>
            <IconButton label="Fit Timeline to Window" shortcut="\\" size="xs" onClick={zoomToFit}>
              <Maximize2 size={13} />
            </IconButton>
          </div>
        </div>

        <TimelineCanvas />
        <ReviewBar />

        {/* Canvas Accessibility Layer */}
        <div className="rf-sr-only" aria-live="polite" aria-atomic="true">
          {ariaAnnouncement}
        </div>
      </div>
    </div>
  );
};
