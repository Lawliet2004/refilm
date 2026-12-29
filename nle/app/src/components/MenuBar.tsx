import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Menu as MenuIcon } from "lucide-react";
import { useState } from "react";
import {
  addAdjustment,
  changeRange,
  closeGaps,
  copySelection,
  cutSelection,
  detachAudio,
  duplicate,
  freezeFrame,
  linkSelection,
  mark,
  markPoint,
  nextMarker,
  pasteAttributes,
  pasteClips,
  remove,
  renameClip,
  saveFrame,
  selectAfter,
  split,
  toggleReverse,
  trimToPlayhead,
  unlinkClip,
  zoom,
} from "../engine/actions";
import { isTauriRuntime } from "../engine/commandBus";
import { duration } from "../engine/demoProject";
import {
  findSelectedClip,
  patch,
  studio,
  type StudioState,
  type UpperPanel,
  type Workspace,
} from "../store/useStudioStore";
import { DropdownItems, Menu, type MenuItem } from "./ui/Controls";
import { qualities } from "./panels/ProgramMonitorPanel";
import { trackActions } from "./panels/TimelinePanel";

const desktop = isTauriRuntime();
export const workspaceNames: [Workspace, string][] = [
  ["editing", "Editing"],
  ["color", "Color"],
  ["effects", "Effects"],
  ["audio", "Audio"],
  ["captions", "Captions"],
];
const panelNames: [UpperPanel, string][] = [
  ["source", "Source monitor"],
  ["controls", "Effect controls"],
  ["mixer", "Audio mixer"],
  ["scopes", "Scopes"],
];
export function resetLayout() {
  studio().setWorkspace(studio().workspace);
  patch({ fit: true, scrollX: 0 });
  window.dispatchEvent(new Event("reset-layout"));
}

const file = (s: StudioState): MenuItem[] => [
  { label: "New project", hint: "Ctrl N", run: () => s.setDialog("new") },
  { label: "Open project", hint: "Ctrl O", run: s.openProject },
  { label: "Recent projects", run: () => s.setDialog("open") },
  { label: "Open sample project", run: () => s.setDialog("confirm") },
  null,
  { label: "Save project", hint: "Ctrl S", run: () => s.saveProject() },
  ...(desktop ? [{ label: "Save as…", run: () => s.saveProject(true) }] : []),
  null,
  { label: "Import media", hint: "Ctrl I", run: s.importMedia },
  { label: "Import folder", run: s.importFolder },
  null,
  { label: "Export video", hint: "Ctrl E", run: () => s.setDialog("export") },
  { label: "Save frame as image", hint: "Ctrl Shift E", disabled: !duration(s.project), run: saveFrame },
  ...(desktop ? [{ label: "Export to Shotcut", run: s.exportShotcutMlt }] : []),
];
const edit = (s: StudioState): MenuItem[] => {
  const has = !!s.project?.selected_clip_ids.length && !s.inspectingPreview;
  return [
    {
      label: "Undo",
      hint: "Ctrl Z",
      disabled: s.undoIndex <= 0 || s.inspectingPreview,
      run: () => void s.undo(),
    },
    {
      label: "Redo",
      hint: "Ctrl Shift Z",
      disabled: s.undoIndex >= s.history.length - 1 || s.inspectingPreview,
      run: () => void s.redo(),
    },
    { label: "Edit history", run: () => s.setDialog("history") },
    null,
    { label: "Cut", hint: "Ctrl X", disabled: !has, run: () => cutSelection() },
    { label: "Copy", hint: "Ctrl C", disabled: !has, run: () => copySelection() },
    { label: "Paste", hint: "Ctrl V", disabled: !s.clipboard.length, run: () => pasteClips() },
    {
      label: "Paste attributes",
      hint: "Ctrl Shift V",
      disabled: !has || !s.clipboard.length,
      run: () => pasteAttributes(),
    },
    { label: "Delete", hint: "Del", disabled: !has, run: () => remove() },
    { label: "Ripple delete", hint: "Shift Del", disabled: !has, run: () => remove(true) },
    null,
    {
      label: "Select all",
      hint: "Ctrl A",
      run: () =>
        s.select(s.project!.tracks.filter((t) => !t.locked).flatMap((t) => t.clips.map((c) => c.id))),
    },
    { label: "Select clips after playhead", hint: "A", run: selectAfter },
    { label: "Deselect all", disabled: !has, run: () => s.select([]) },
    null,
    { label: "Find a command", hint: "Ctrl P", run: () => s.setDialog("commands") },
    { label: "Preferences", run: () => s.setDialog("settings") },
  ];
};
const clip = (s: StudioState): MenuItem[] => {
  const c = findSelectedClip(s.project);
  const none = !c || s.inspectingPreview;
  const count = s.project?.selected_clip_ids.length ?? 0;
  return [
    { label: "Split at playhead", hint: "Ctrl K", disabled: s.inspectingPreview, run: () => split() },
    {
      label: "Trim start to playhead",
      hint: "Q",
      disabled: s.inspectingPreview,
      run: () => trimToPlayhead("start"),
    },
    {
      label: "Trim end to playhead",
      hint: "W",
      disabled: s.inspectingPreview,
      run: () => trimToPlayhead("end"),
    },
    { label: "Freeze frame", hint: "Shift F", disabled: s.inspectingPreview, run: () => freezeFrame() },
    { label: "Play backwards", active: !!c?.reverse, disabled: none, run: () => toggleReverse() },
    { label: "Duplicate", hint: "Ctrl D", disabled: none, run: () => duplicate() },
    { label: "Rename clip", disabled: none, run: () => renameClip(c!) },
    {
      label: "Enable",
      active: c?.enabled,
      disabled: none,
      run: () => s.dispatch({ type: "set_clip_enabled", clip_id: c!.id, enabled: !c!.enabled }),
    },
    null,
    { label: "Link selected clips", disabled: none || count !== 2, run: () => linkSelection() },
    { label: "Unlink clip", disabled: none || !c.linked_clip_id, run: () => unlinkClip() },
    { label: "Detach audio", disabled: none, run: () => detachAudio() },
    null,
    {
      label: "Speed and duration",
      disabled: none,
      run: () => {
        if (!s.controlsDocked) s.showPanel("controls");
        patch({ inspector: "Speed" });
      },
    },
    { label: "Open in Source monitor", disabled: !c, run: () => s.openInSource(c!.asset_id) },
  ];
};
const sequence = (s: StudioState): MenuItem[] => {
  const range = s.project?.in_point_us == null || s.project.out_point_us == null || s.inspectingPreview;
  return [
    { label: "Sequence settings", run: () => s.setDialog("sequence") },
    null,
    ...trackActions(),
    { label: "Add adjustment layer", disabled: s.inspectingPreview, run: addAdjustment },
    { label: "Create multicam", disabled: s.inspectingPreview, run: () => s.setDialog("multicam") },
    null,
    { label: "Close all gaps", disabled: s.inspectingPreview, run: closeGaps },
    { label: "Lift range", disabled: range, run: () => changeRange("lift_range") },
    { label: "Extract range", disabled: range, run: () => changeRange("extract_range") },
    null,
    { label: "Snapping", hint: "S", active: s.snapping, run: () => patch({ snapping: !s.snapping }) },
    { label: "Zoom in", hint: "+", run: () => zoom(1.35) },
    { label: "Zoom out", hint: "−", run: () => zoom(1 / 1.35) },
    { label: "Fit timeline", hint: "\\", run: () => patch({ fit: true, scrollX: 0 }) },
  ];
};
const markers = (s: StudioState): MenuItem[] => [
  { label: "Mark in", hint: "I", run: () => markPoint(false) },
  { label: "Mark out", hint: "O", run: () => markPoint(true) },
  {
    label: "Clear in and out",
    disabled: s.inspectingPreview,
    run: () => s.dispatch({ type: "set_in_out", in_point_us: null, out_point_us: null }),
  },
  null,
  { label: "Add marker", hint: "M", disabled: s.inspectingPreview, run: mark },
  { label: "Next marker", disabled: !s.project?.markers.length, run: () => nextMarker(1) },
  { label: "Previous marker", disabled: !s.project?.markers.length, run: () => nextMarker(-1) },
];
const view = (s: StudioState): MenuItem[] => [
  ...qualities.map(([q, , label]) => ({
    label,
    active: s.qualityDivisor === q,
    run: () => s.setQuality(q),
  })),
  null,
  { label: "Loop playback", active: s.loopEnabled, run: () => s.setLoop(!s.loopEnabled) },
  {
    label: "Full screen",
    hint: "F",
    disabled: !duration(s.project),
    run: () => window.dispatchEvent(new Event("refilm-fullscreen")),
  },
];
const windows = (s: StudioState): MenuItem[] => [
  ...workspaceNames.map(([id, label]) => ({
    label: label + " workspace",
    active: s.workspace === id,
    run: () => s.setWorkspace(id),
  })),
  { label: "Reset layout", run: resetLayout },
  null,
  ...panelNames.map(([id, label]) => ({
    label,
    active: s.inspectorOpen && s.upper === id,
    run: () => (s.inspectorOpen && s.upper === id ? patch({ inspectorOpen: false }) : s.showPanel(id)),
  })),
  {
    label: "Project panel",
    active: s.libraryOpen,
    run: () => (s.libraryOpen ? patch({ libraryOpen: false, focusedPanel: null }) : s.setTab(s.tab)),
  },
  null,
  {
    label: "AI Assist",
    hint: "Ctrl .",
    run: () => s.setDialog(s.assistant.pending ? "review" : "assistant"),
  },
  { label: "Agent control (MCP)", run: () => s.setDialog("agents") },
  ...(desktop ? [{ label: "Hardware & drivers", run: () => s.setHardwareModalOpen(true) }] : []),
];
const help = (s: StudioState): MenuItem[] => [
  { label: "Getting started", run: () => s.setDialog("guide") },
  { label: "Keyboard shortcuts", hint: "?", run: () => s.setDialog("shortcuts") },
  { label: "Connect an agent", run: () => s.setDialog("agents") },
  { label: "Open sample project", run: () => s.setDialog("confirm") },
];
const menus: [string, (s: StudioState) => MenuItem[]][] = [
  ["File", file],
  ["Edit", edit],
  ["Clip", clip],
  ["Sequence", sequence],
  ["Markers", markers],
  ["View", view],
  ["Window", windows],
  ["Help", help],
];

/** One open menu at a time. Pointing at a neighbour while one is open switches to it. */
export function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  const beside = (name: string, by: number) =>
    menus[(menus.findIndex(([n]) => n === name) + by + menus.length) % menus.length][0];
  return (
    <nav className="menu-bar" aria-label="Application menu">
      {menus.map(([name, items]) => (
        <Dropdown.Root
          key={name}
          modal={false}
          open={open === name}
          onOpenChange={(on) => setOpen((now) => (on ? name : now === name ? null : now))}
        >
          <Dropdown.Trigger className="menu-title" onPointerEnter={() => open && setOpen(name)}>
            {name}
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content
              className="rf-menu"
              align="start"
              sideOffset={3}
              collisionPadding={8}
              onCloseAutoFocus={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight") setOpen(beside(name, 1));
                if (e.key === "ArrowLeft") setOpen(beside(name, -1));
              }}
            >
              <DropdownItems items={items(studio())} />
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      ))}
    </nav>
  );
}
/** Narrow windows fold the bar into a single button. */
export function CompactMenu() {
  const s = studio();
  return (
    <Menu
      className="compact-menu"
      label="ReFilm menu"
      items={[
        ...file(s),
        null,
        ...edit(s).slice(0, 3),
        null,
        ...workspaceNames.map(([id, label]) => ({
          label: label + " workspace",
          run: () => s.setWorkspace(id),
        })),
        null,
        {
          label: "AI Assist",
          run: () => studio().setDialog(studio().assistant.pending ? "review" : "assistant"),
        },
        { label: "Agent control (MCP)", run: () => s.setDialog("agents") },
        { label: "Getting started", run: () => s.setDialog("guide") },
        { label: "Preferences", run: () => s.setDialog("settings") },
      ]}
    >
      <MenuIcon size={18} />
    </Menu>
  );
}
