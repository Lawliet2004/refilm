import React, { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Keyboard, Search, X } from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";

interface PaletteAction {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const open = useStudioStore((s) => s.commandPaletteOpen);
  const setOpen = useStudioStore((s) => s.setCommandPaletteOpen);
  const shortcuts = useStudioStore((s) => s.shortcuts);
  const rebindShortcut = useStudioStore((s) => s.rebindShortcut);

  const togglePlay = useStudioStore((s) => s.togglePlay);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const setTool = useStudioStore((s) => s.setTool);
  const setWorkspace = useStudioStore((s) => s.setWorkspace);
  const setConnectAgentOpen = useStudioStore((s) => s.setConnectAgentOpen);
  const setExportModalOpen = useStudioStore((s) => s.setExportModalOpen);
  const setAgentDockOpen = useStudioStore((s) => s.setAgentDockOpen);
  const agentDockOpen = useStudioStore((s) => s.agentDockOpen);
  const theme = useStudioStore((s) => s.theme);
  const setTheme = useStudioStore((s) => s.setTheme);
  const sendAgentPrompt = useStudioStore((s) => s.sendAgentPrompt);
  const dispatch = useStudioStore((s) => s.dispatch);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const project = useStudioStore((s) => s.project);
  const setPxPerSec = useStudioStore((s) => s.setPxPerSec);
  const setScrollX = useStudioStore((s) => s.setScrollX);

  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"actions" | "shortcuts">("actions");
  const [recordingId, setRecordingId] = useState<string | null>(null);

  const keyFor = (id: string) => shortcuts.find((s) => s.id === id)?.keys;

  const actions: PaletteAction[] = useMemo(
    () => [
      { id: "play", label: "Play / Pause Transport", category: "Transport", shortcut: keyFor("play_pause"), run: () => togglePlay() },
      { id: "undo", label: "Undo Last Edit", category: "Edit", shortcut: keyFor("undo"), run: () => undo() },
      { id: "redo", label: "Redo Edit", category: "Edit", shortcut: keyFor("redo"), run: () => redo() },
      {
        id: "marker",
        label: "Add Timeline Marker at Playhead",
        category: "Edit",
        shortcut: keyFor("add_marker"),
        run: () => dispatch({ type: "add_marker", time_us: playheadUs, label: "Marker" }),
      },
      {
        id: "fit",
        label: "Fit Timeline to Window",
        category: "View",
        shortcut: keyFor("fit_timeline"),
        run: () => {
          setPxPerSec(32);
          setScrollX(0);
        },
      },
      { id: "tool_v", label: "Select Tool", category: "Tools", shortcut: keyFor("tool_select"), run: () => setTool("select") },
      { id: "tool_c", label: "Razor Tool", category: "Tools", shortcut: keyFor("tool_razor"), run: () => setTool("razor") },
      { id: "tool_b", label: "Ripple Edit Tool", category: "Tools", shortcut: keyFor("tool_ripple"), run: () => setTool("ripple") },
      { id: "tool_n", label: "Roll Edit Tool", category: "Tools", shortcut: keyFor("tool_roll"), run: () => setTool("roll") },
      { id: "tool_y", label: "Slip Tool", category: "Tools", shortcut: keyFor("tool_slip"), run: () => setTool("slip") },
      { id: "tool_u", label: "Slide Tool", category: "Tools", shortcut: keyFor("tool_slide"), run: () => setTool("slide") },
      { id: "tool_t", label: "Text / Title Tool", category: "Tools", shortcut: keyFor("tool_text"), run: () => setTool("text") },
      { id: "ws_edit", label: "Workspace: Edit", category: "Workspace", run: () => setWorkspace("edit") },
      { id: "ws_cut", label: "Workspace: Cut", category: "Workspace", run: () => setWorkspace("cut") },
      { id: "ws_color", label: "Workspace: Color", category: "Workspace", run: () => setWorkspace("color") },
      { id: "ws_audio", label: "Workspace: Audio", category: "Workspace", run: () => setWorkspace("audio") },
      { id: "ws_captions", label: "Workspace: Captions (Text-Based Editing)", category: "Workspace", run: () => setWorkspace("captions") },
      { id: "ws_agent", label: "Workspace: Agent", category: "Workspace", run: () => setWorkspace("agent") },
      { id: "dock", label: "Toggle Agent Dock", category: "Agent", shortcut: keyFor("toggle_agent_dock"), run: () => setAgentDockOpen(!agentDockOpen) },
      { id: "connect", label: "Connect MCP Agent (Claude Code / Codex / Antigravity)", category: "Agent", run: () => setConnectAgentOpen(true) },
      {
        id: "agent_filler",
        label: "Agent: Remove Filler Words & Add Captions",
        category: "Agent",
        run: () => {
          setAgentDockOpen(true);
          sendAgentPrompt("Remove filler words and add captions");
        },
      },
      {
        id: "agent_rough",
        label: "Agent: Assemble Rough Cut Proposal",
        category: "Agent",
        run: () => {
          setAgentDockOpen(true);
          sendAgentPrompt("Assemble a rough cut from the media bin");
        },
      },
      { id: "export", label: "Open Export Modal", category: "File", run: () => setExportModalOpen(true) },
      {
        id: "theme",
        label: `Switch to ${theme === "dark" ? "Light" : "Dark"} Theme`,
        category: "View",
        run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
    ],
    [
      shortcuts,
      playheadUs,
      project,
      agentDockOpen,
      theme,
      togglePlay,
      undo,
      redo,
      dispatch,
      setPxPerSec,
      setScrollX,
      setTool,
      setWorkspace,
      setAgentDockOpen,
      setConnectAgentOpen,
      sendAgentPrompt,
      setExportModalOpen,
      setTheme,
    ]
  );

  const filtered = actions.filter(
    (a) =>
      a.label.toLowerCase().includes(query.toLowerCase()) ||
      a.category.toLowerCase().includes(query.toLowerCase())
  );

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content className="rf-palette" aria-label="Command Palette">
          <div className="rf-palette-head">
            <Search size={15} strokeWidth={1.6} className="rf-muted-icon" />
            <input
              className="rf-palette-input"
              placeholder="Search commands, tools, workspaces, or agent actions..."
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="rf-palette-tabs">
              <button
                type="button"
                className={`rf-seg-btn ${tab === "actions" ? "is-active" : ""}`}
                onClick={() => setTab("actions")}
              >
                Commands
              </button>
              <button
                type="button"
                className={`rf-seg-btn ${tab === "shortcuts" ? "is-active" : ""}`}
                onClick={() => setTab("shortcuts")}
              >
                <Keyboard size={12} /> Shortcuts
              </button>
            </div>
            <Dialog.Close className="rf-icon-btn rf-icon-btn--ghost rf-icon-btn--xs" aria-label="Close">
              <X size={14} />
            </Dialog.Close>
          </div>

          {tab === "actions" ? (
            <div className="rf-palette-list" role="listbox">
              {filtered.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="rf-palette-item"
                  onClick={() => {
                    setOpen(false);
                    a.run();
                  }}
                >
                  <span className="rf-palette-cat">{a.category}</span>
                  <span className="rf-palette-label">{a.label}</span>
                  {a.shortcut && <kbd className="rf-kbd">{a.shortcut}</kbd>}
                </button>
              ))}
              {filtered.length === 0 && (
                <div className="rf-empty-inline">No matching commands for "{query}".</div>
              )}
            </div>
          ) : (
            <div className="rf-palette-list">
              <div className="rf-shortcut-hint">
                Click any binding below and press a new key combination to rebind it immediately.
              </div>
              {shortcuts
                .filter((sc) => sc.label.toLowerCase().includes(query.toLowerCase()))
                .map((sc) => (
                  <div key={sc.id} className="rf-shortcut-row">
                    <span className="rf-palette-cat">{sc.category}</span>
                    <span className="rf-palette-label">{sc.label}</span>
                    <button
                      type="button"
                      className={`rf-kbd-btn ${recordingId === sc.id ? "is-recording" : ""}`}
                      onClick={() => setRecordingId(sc.id)}
                      onKeyDown={(e) => {
                        if (recordingId !== sc.id) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const mods: string[] = [];
                        if (e.metaKey || e.ctrlKey) mods.push("Mod");
                        if (e.shiftKey) mods.push("Shift");
                        if (e.altKey) mods.push("Alt");
                        const key = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
                        if (!["Control", "Meta", "Shift", "Alt"].includes(e.key)) {
                          rebindShortcut(sc.id, [...mods, key].join("+"));
                          setRecordingId(null);
                        }
                      }}
                    >
                      {recordingId === sc.id ? "Press keys..." : sc.keys}
                    </button>
                  </div>
                ))}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
