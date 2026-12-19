import { tools } from "./components/panels/TimelinePanel";
import {
  copySelection,
  cutSelection,
  duplicate,
  mark,
  pasteAttributes,
  pasteClips,
  remove,
  split,
  zoom,
} from "./engine/actions";
import { duration, SECOND } from "./engine/demoProject";
import { patch, studio, toolProject } from "./store/useStudioStore";

export type Shortcut = { label: string; keys: string; run: () => unknown };
const cmd = (keys: string, label: string, run: Shortcut["run"]) => ({ keys, label, run });
function step(delta: number) {
  const s = studio();
  if (!s.sourceAssetId) return s.stepFrames(delta);
  const a = toolProject(s)?.assets.find((a) => a.id === s.sourceAssetId);
  if (a) s.sourceControl(s.sourceTimeUs + Math.round((delta * SECOND) / (a.fps || 24)), false);
}
function point(out: boolean) {
  const s = studio();
  if (s.sourceAssetId) {
    if (out)
      patch({
        sourceOutUs: s.sourceTimeUs,
        sourceInUs: (s.sourceInUs ?? 0) >= s.sourceTimeUs ? null : s.sourceInUs,
      });
    else
      patch({
        sourceInUs: s.sourceTimeUs,
        sourceOutUs: (s.sourceOutUs ?? Infinity) <= s.sourceTimeUs ? null : s.sourceOutUs,
      });
  } else void s.dispatch({ type: "set_in_out", [out ? "out_point_us" : "in_point_us"]: s.playheadUs });
}
function toggle() {
  const s = studio();
  const a = toolProject(s)?.assets.find((a) => a.id === s.sourceAssetId);
  if (a) s.sourceControl(s.sourceTimeUs >= a.duration_us ? 0 : s.sourceTimeUs, !s.sourcePlaying);
  else void s.togglePlay();
}
function shuttle(dir: number) {
  const s = studio();
  if (s.sourceAssetId) {
    s.sourceControl(s.sourceTimeUs, dir > 0);
    return;
  }
  if (!dir) return s.pause();
  return s.shuttle(s.playing && Math.sign(s.rate) === dir ? dir * Math.min(8, Math.abs(s.rate) * 2) : dir);
}
function edge(end: boolean) {
  const s = studio(),
    source = toolProject(s)?.assets.find((a) => a.id === s.sourceAssetId);
  if (source) s.sourceControl(end ? source.duration_us : 0, false);
  else
    void s.seek(
      end
        ? duration(s.inspectingPreview && s.compare === "after" ? s.assistant.pending?.preview : s.project)
        : 0,
    );
}
export const commands: Shortcut[] = [
  cmd("Space", "Play or pause", toggle),
  cmd("J", "Shuttle backward", () => shuttle(-1)),
  cmd("K", "Pause", () => shuttle(0)),
  cmd("L", "Shuttle forward", () => shuttle(1)),
  cmd("←", "Previous frame", () => step(-1)),
  cmd("→", "Next frame", () => step(1)),
  cmd("Shift ←", "Back ten frames", () => step(-10)),
  cmd("Shift →", "Forward ten frames", () => step(10)),
  cmd("Home", "Go to start", () => edge(false)),
  cmd("End", "Go to end", () => edge(true)),
  cmd("I", "Mark in", () => point(false)),
  cmd("O", "Mark out", () => point(true)),
  cmd("M", "Add marker", mark),
  cmd("F", "Full screen", () => window.dispatchEvent(new Event("refilm-fullscreen"))),
  cmd("Ctrl K", "Split at playhead", () => split()),
  cmd("Ctrl C", "Copy selection", () => copySelection()),
  cmd("Ctrl X", "Cut selection", () => cutSelection()),
  cmd("Ctrl V", "Paste at playhead", () => pasteClips()),
  cmd("Ctrl Shift V", "Paste attributes", () => pasteAttributes()),
  cmd("Ctrl D", "Duplicate clip", () => duplicate()),
  cmd("Delete", "Delete selection", () => remove()),
  cmd("Shift Delete", "Ripple delete", () => remove(true)),
  cmd("Ctrl Z", "Undo", () => studio().undo()),
  cmd("Ctrl Shift Z", "Redo", () => studio().redo()),
  cmd("Ctrl A", "Select all clips", () =>
    studio().select(
      studio()
        .project!.tracks.filter((t) => !t.locked)
        .flatMap((t) => t.clips.map((c) => c.id)),
    ),
  ),
  cmd("S", "Toggle snapping", () => patch({ snapping: !studio().snapping })),
  cmd("+", "Zoom in", () => zoom(1.35)),
  cmd("-", "Zoom out", () => zoom(1 / 1.35)),
  cmd("\\", "Fit timeline", () => patch({ fit: true, scrollX: 0 })),
  cmd("Ctrl N", "New project", () => studio().setDialog("new")),
  cmd("Ctrl O", "Open project", () => studio().openProject()),
  cmd("Ctrl S", "Save project", () => studio().saveProject()),
  cmd("Ctrl I", "Import media", () => studio().importMedia()),
  cmd("Ctrl E", "Export video", () => studio().setDialog("export")),
  cmd("Ctrl P", "Find a command", () => studio().setDialog("commands")),
  cmd("Ctrl .", "AI Assist", () => studio().setDialog(studio().assistant.pending ? "review" : "assistant")),
  cmd("?", "Keyboard shortcuts", () => studio().setDialog("shortcuts")),
  ...tools.map(([id, label, , shortcut]) => cmd(shortcut, label + " tool", () => studio().setTool(id))),
];
const aliases: Record<string, string> = {
  " ": "Space",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backspace: "Delete",
  "=": "+",
  Escape: "Esc",
};
export function attachStudioShortcuts() {
  function keydown(e: KeyboardEvent) {
    const s = studio();
    if (!s.project || s.dialog || s.hardwareModalOpen || e.defaultPrevented || e.isComposing || e.altKey)
      return;
    const el = e.target as HTMLElement;
    const range = el.matches('input[type="range"]');
    if (range && !e.ctrlKey && !e.metaKey && /^(Arrow|Home|End|Page)/.test(e.key)) return;
    if (!range && el.closest("input,textarea,select,[contenteditable=true],[role=menu],[role=dialog]"))
      return;
    const key = aliases[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
    if (key === "Esc") {
      if (s.sourceAssetId) s.openInSource(null);
      else if (s.focusedPanel) patch({ focusedPanel: null });
      else if (s.tool !== "select") s.setTool("select");
      else if (s.inspectingPreview) s.setDialog("review");
      else void s.select([]);
      return;
    }
    let keys =
      (e.ctrlKey || e.metaKey ? "Ctrl " : "") +
      (e.shiftKey && !["?", "+"].includes(key) ? "Shift " : "") +
      key;
    if (keys === "Ctrl Y") keys = "Ctrl Shift Z";
    const item = commands.find((i) => i.keys === keys);
    if (!item) return;
    e.preventDefault();
    if (e.repeat && !["←", "→", "-", "+"].includes(key)) return;
    void item.run();
  }
  window.addEventListener("keydown", keydown);
  return () => window.removeEventListener("keydown", keydown);
}
