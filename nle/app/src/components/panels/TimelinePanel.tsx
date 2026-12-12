import { AddMarker, AudioWave, Insert, Letter, Snap, SplitCut } from "../ui/StudioIcons";
import {
  ArrowLeftRight,
  ArrowRightFromLine,
  ArrowRightToLine,
  ChevronDown,
  Copy,
  Ellipsis,
  Film,
  Hand,
  Maximize,
  MousePointer2,
  MoveHorizontal,
  SplitSquareHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { changeRange, duplicate, mark, remove, split, zoom } from "../../engine/actions";
import { duration, SECOND } from "../../engine/demoProject";
import { patch, studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import type { ToolId, TrackKind } from "../../types";
import { TimelineCanvas } from "../TimelineCanvas";
import { IconButton } from "../ui/Button";
import { Menu, Range, type MenuItem } from "../ui/Controls";
import { addText } from "./CaptionsPanel";

export const tools: [ToolId, string, LucideIcon, string][] = [
  ["select", "Select", MousePointer2, "V"],
  ["razor", "Razor", SplitCut, "C"],
  ["ripple", "Ripple trim", ArrowRightToLine, "B"],
  ["roll", "Rolling edit", SplitSquareHorizontal, "N"],
  ["slip", "Slip", MoveHorizontal, "Y"],
  ["slide", "Slide", ArrowLeftRight, "U"],
  ["hand", "Pan", Hand, "H"],
  ["zoom", "Zoom", ZoomIn, "Z"],
  ["text", "Text", Letter, "T"],
];
export const trackActions = (): MenuItem[] =>
  (
    [
      ["video", "Video", Film],
      ["audio", "Audio", AudioWave],
      ["subtitle", "Text", Letter],
    ] as [TrackKind, string, LucideIcon][]
  ).map(([kind, label, icon]) => ({
    label: "Add " + label.toLowerCase() + " track",
    icon,
    run: () => studio().dispatch({ type: "add_track", kind }),
  }));
function Toolbar() {
  const p = useStudio((s) => s.project!);
  const tool = useStudio((s) => s.tool),
    snap = useStudio((s) => s.snapping),
    mode = useStudio((s) => s.editMode);
  const preview = useStudio((s) => s.inspectingPreview);
  const px = useStudio((s) => s.pxPerSec);
  const media = !!duration(p),
    has = !!p.selected_clip_ids.length;
  const Tool = tools.find((t) => t[0] === tool)![2];
  const zoomMin = Math.max(0.025, Math.min(8, 500 / Math.max(1, duration(p) / SECOND)));
  const limit = p.in_point_us == null || p.out_point_us == null;
  return (
    <div className="timeline-toolbar">
      <div className="tool-group">
        <Menu
          label="Editing tool"
          className="tool-picker selected"
          items={tools.map(([id, label, icon, hint]) => ({
            label,
            icon,
            hint,
            active: tool === id,
            run: () => studio().setTool(id),
          }))}
        >
          <Tool size={17} fill={tool === "select" ? "currentColor" : "none"} />
          <ChevronDown size={12} />
        </Menu>
        <i className="divider" />
        <IconButton
          label="Split at playhead"
          shortcut="Ctrl K"
          disabled={preview || !media}
          onClick={() => split()}
        >
          <SplitCut size={17} />
        </IconButton>
        <IconButton
          label="Duplicate"
          shortcut="Ctrl D"
          disabled={preview || !has}
          onClick={() => duplicate()}
        >
          <Copy size={16} />
        </IconButton>
        <IconButton
          label="Delete selection"
          shortcut="Del"
          disabled={preview || !has}
          onClick={() => remove()}
        >
          <Trash2 size={17} />
        </IconButton>
        <i className="divider" />
        <IconButton label="Add marker" shortcut="M" disabled={preview} onClick={mark}>
          <AddMarker size={17} />
        </IconButton>
        <IconButton
          label="Add text"
          className="desktop-tool"
          disabled={preview}
          onClick={() => addText("Your title")}
        >
          <Letter size={17} />
        </IconButton>
        <Menu
          label="More edits"
          className="icon"
          items={[
            {
              label: "Ripple delete",
              hint: "Shift Del",
              icon: Trash2,
              disabled: !has || preview,
              run: () => remove(true),
            },
            {
              label: "Mark in",
              hint: "I",
              icon: ArrowRightFromLine,
              run: () => studio().dispatch({ type: "set_in_out", in_point_us: studio().playheadUs }),
            },
            {
              label: "Mark out",
              hint: "O",
              icon: ArrowRightToLine,
              run: () => studio().dispatch({ type: "set_in_out", out_point_us: studio().playheadUs }),
            },
            { label: "Lift range", disabled: limit, run: () => changeRange("lift_range") },
            { label: "Extract range", disabled: limit, run: () => changeRange("extract_range") },
            {
              label: "Clear in and out",
              run: () => studio().dispatch({ type: "set_in_out", in_point_us: null, out_point_us: null }),
            },
            null,
            ...trackActions(),
          ]}
        >
          <Ellipsis size={18} />
        </Menu>
      </div>
      <div className="spacer" />
      <div className="tool-group right-tools">
        <Menu
          className="mode-picker"
          label="Edit mode"
          align="end"
          items={(
            [
              ["insert", "Insert"],
              ["overwrite", "Overwrite"],
              ["ripple", "Ripple"],
            ] as const
          ).map(([id, label]) => ({
            label,
            active: mode === id,
            run: () => patch({ editMode: id }),
          }))}
        >
          <Insert size={16} />
          {mode[0].toUpperCase() + mode.slice(1)}
          <ChevronDown size={13} />
        </Menu>
        <IconButton label="Snapping" active={snap} shortcut="S" onClick={() => patch({ snapping: !snap })}>
          <Snap size={17} />
        </IconButton>
        <i className="divider" />
        <IconButton label="Zoom out" shortcut="−" onClick={() => zoom(1 / 1.35)}>
          <ZoomOut size={17} />
        </IconButton>
        <Range
          label="Timeline zoom"
          min={Math.log(zoomMin)}
          max={Math.log(1800)}
          step={0.01}
          value={Math.log(px)}
          onChange={(n) => zoom(Math.exp(n) / px)}
        />
        <IconButton label="Zoom in" shortcut="+" onClick={() => zoom(1.35)}>
          <ZoomIn size={17} />
        </IconButton>
        <IconButton label="Fit timeline" shortcut="\\" onClick={() => patch({ fit: true, scrollX: 0 })}>
          <Maximize size={16} />
        </IconButton>
      </div>
    </div>
  );
}
export function TimelinePanel() {
  return (
    <section className="timeline panel" aria-label="Timeline">
      <Toolbar />
      <TimelineCanvas />
    </section>
  );
}
