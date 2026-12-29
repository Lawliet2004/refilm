import { AddMarker, AudioWave, Grade, Insert, Letter, Snap, SplitCut } from "../ui/StudioIcons";
import {
  ArrowLeftRight,
  ArrowRightFromLine,
  ArrowRightToLine,
  ChevronDown,
  Copy,
  Ellipsis,
  Film,
  Gauge,
  Hand,
  Maximize,
  MousePointer2,
  MoveHorizontal,
  Plus,
  Snowflake,
  SplitSquareHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import {
  addAdjustment,
  changeRange,
  closeGaps,
  duplicate,
  freezeFrame,
  mark,
  remove,
  selectAfter,
  split,
  trimToPlayhead,
  zoom,
} from "../../engine/actions";
import { duration, SECOND } from "../../engine/demoProject";
import { patch, studio, toolProject, useStudioStore as useStudio } from "../../store/useStudioStore";
import type { ToolId, TrackKind } from "../../types";
import { TimelineCanvas } from "../TimelineCanvas";
import { IconButton } from "../ui/Button";
import { Menu, Range, type MenuItem } from "../ui/Controls";
import { Timecode } from "../ui/Transport";
import { addText } from "./CaptionsPanel";

export const tools: [ToolId, string, LucideIcon, string][] = [
  ["select", "Selection", MousePointer2, "V"],
  ["razor", "Razor", SplitCut, "C"],
  ["ripple", "Ripple trim", ArrowRightToLine, "B"],
  ["roll", "Rolling edit", SplitSquareHorizontal, "N"],
  ["slip", "Slip", MoveHorizontal, "Y"],
  ["slide", "Slide", ArrowLeftRight, "U"],
  ["stretch", "Rate stretch", Gauge, "R"],
  ["hand", "Pan", Hand, "H"],
  ["zoom", "Zoom", ZoomIn, "Z"],
  ["text", "Text", Letter, "T"],
];
export const toolHints: Record<ToolId, string> = {
  select: "Click to select. Drag to move, or drag an edge to trim. Shift adds to the selection.",
  razor: "Click a clip to cut it.",
  ripple: "Drag an edge to trim and close the gap.",
  roll: "Drag an edit point to move the cut between two clips.",
  slip: "Drag inside a clip to change which part of the source plays.",
  slide: "Drag a clip to move it between its neighbours.",
  stretch: "Drag a clip to the left to speed it up, or to the right to slow it down.",
  hand: "Drag to scroll the timeline.",
  zoom: "Click to zoom in. Alt-click to zoom out.",
  text: "Click the timeline to add a title.",
};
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
    disabled: studio().inspectingPreview,
    run: () => studio().dispatch({ type: "add_track", kind }),
  }));
function Toolbar() {
  const p = useStudio((s) => s.project!);
  const tool = useStudio((s) => s.tool),
    mode = useStudio((s) => s.editMode);
  const preview = useStudio((s) => s.inspectingPreview);
  const px = useStudio((s) => s.pxPerSec);
  const media = !!duration(p),
    has = !!p.selected_clip_ids.length;
  const Tool = tools.find((t) => t[0] === tool)![2];
  const zoomMin = Math.max(0.025, Math.min(8, 500 / Math.max(1, duration(p) / SECOND)));
  const limit = p.in_point_us == null || p.out_point_us == null;
  return (
    <div className="panel-tabs timeline-toolbar">
      <h2 title={p.name}>{p.name}</h2>
      <div className="tool-group">
        <Menu
          label="Editing tool"
          className="tool-picker selected"
          items={tools.map(([id, label, icon, hint]) => ({
            label,
            icon,
            hint,
            note: toolHints[id],
            active: tool === id,
            run: () => studio().setTool(id),
          }))}
        >
          <Tool size={15} fill={tool === "select" ? "currentColor" : "none"} />
          <ChevronDown size={12} />
        </Menu>
        <IconButton
          label="Split at playhead"
          about="Cuts the clip in two where the playhead is."
          className="labelled"
          shortcut="Ctrl K"
          disabled={preview || !media}
          onClick={() => split()}
        >
          <SplitCut size={15} />
          <span>Split</span>
        </IconButton>
        <IconButton
          label="Duplicate"
          className="labelled"
          shortcut="Ctrl D"
          disabled={preview || !has}
          disabledReason="Select a clip to duplicate"
          onClick={() => duplicate()}
        >
          <Copy size={14} />
          <span>Duplicate</span>
        </IconButton>
        <IconButton
          label="Delete selection"
          about="Shift Delete also closes the gap."
          className="labelled"
          shortcut="Del"
          disabled={preview || !has}
          disabledReason="Select a clip to delete"
          onClick={() => remove()}
        >
          <Trash2 size={14} />
          <span>Delete</span>
        </IconButton>
        <IconButton
          label="Add text"
          className="desktop-tool labelled"
          disabled={preview}
          onClick={() => addText("Your title")}
        >
          <Letter size={14} />
          <span>Text</span>
        </IconButton>
        <IconButton
          label="Freeze frame"
          about="Holds the picture at the playhead for two seconds."
          className="desktop-tool labelled"
          disabled={preview || !media}
          onClick={() => freezeFrame()}
        >
          <Snowflake size={14} />
          <span>Freeze</span>
        </IconButton>
        <Menu
          label="More edits"
          className="icon"
          items={[
            {
              label: "Ripple delete",
              note: "Delete and close the gap",
              hint: "Shift Del",
              icon: Trash2,
              disabled: !has || preview,
              run: () => remove(true),
            },
            {
              label: "Trim start to playhead",
              hint: "Q",
              disabled: preview || !media,
              run: () => trimToPlayhead("start"),
            },
            {
              label: "Trim end to playhead",
              hint: "W",
              disabled: preview || !media,
              run: () => trimToPlayhead("end"),
            },
            { label: "Close all gaps", disabled: preview || !media, run: closeGaps },
            { label: "Select clips after playhead", hint: "A", disabled: !media, run: selectAfter },
            {
              label: "Add adjustment layer",
              note: "Color and effects for every clip below it",
              icon: Grade,
              disabled: preview,
              run: addAdjustment,
            },
            null,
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
          <Ellipsis size={16} />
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
              ["insert", "Insert", "New clips push later clips along"],
              ["overwrite", "Overwrite", "New clips replace what is under them"],
              ["ripple", "Ripple", "Like Insert, and trims close the gap too"],
            ] as const
          ).map(([id, label, note]) => ({
            label,
            note,
            active: mode === id,
            run: () => patch({ editMode: id }),
          }))}
        >
          <Insert size={14} />
          {mode[0].toUpperCase() + mode.slice(1)}
          <ChevronDown size={13} />
        </Menu>
        <IconButton label="Zoom out" shortcut="−" onClick={() => zoom(1 / 1.35)}>
          <ZoomOut size={15} />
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
          <ZoomIn size={15} />
        </IconButton>
        <IconButton label="Fit timeline" shortcut="\\" onClick={() => patch({ fit: true, scrollX: 0 })}>
          <Maximize size={14} />
        </IconButton>
      </div>
    </div>
  );
}
const clock = (s: { playheadUs: number }) => s.playheadUs;
/** Sits over the track headers, level with the ruler. */
export function TimelineHead() {
  const p = useStudio(toolProject)!;
  const snap = useStudio((s) => s.snapping);
  const preview = useStudio((s) => s.inspectingPreview);
  return (
    <div className="timeline-head">
      <Timecode
        label="Sequence time"
        clock={clock}
        fps={p.settings.fps}
        total={duration(p)}
        onSeek={(us) => void studio().seek(us)}
      />
      <div>
        <IconButton
          label="Snapping"
          size="xs"
          active={snap}
          shortcut="S"
          onClick={() => patch({ snapping: !snap })}
        >
          <Snap size={14} />
        </IconButton>
        <IconButton label="Add marker" size="xs" shortcut="M" disabled={preview} onClick={mark}>
          <AddMarker size={14} />
        </IconButton>
        <Menu className="icon add-track" label="Add track" items={trackActions()}>
          <Plus size={14} />
        </Menu>
      </div>
    </div>
  );
}
export function ToolStrip() {
  const tool = useStudio((s) => s.tool);
  return (
    <div className="tool-strip panel" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {tools.map(([id, label, Icon, shortcut]) => (
        <IconButton
          key={id}
          label={label + " tool"}
          about={toolHints[id]}
          shortcut={shortcut}
          side="right"
          active={tool === id}
          onClick={() => studio().setTool(id)}
        >
          <Icon size={16} />
        </IconButton>
      ))}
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
