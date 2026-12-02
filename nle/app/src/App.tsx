import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence, motion } from "framer-motion";
import {
  Command,
  Cpu,
  Download,
  FolderOpen,
  HardDrive,
  Menu,
  Moon,
  PanelRight,
  Plug,
  Redo2,
  RotateCcw,
  Save,
  Share2,
  Sparkles,
  Sun,
  Undo2,
  Upload,
} from "lucide-react";
import { WorkspaceLayout } from "./components/WorkspaceLayout";
import { AgentDockPanel } from "./components/panels/AgentDockPanel";
import { attachStudioShortcuts } from "./shortcuts";
import { useStudioStore } from "./store/useStudioStore";
import { isTauriRuntime } from "./engine/commandBus";
import { PlaybackTick, Project, WorkspaceId } from "./types";
import { TooltipProvider } from "./components/ui/Tooltip";
import { Button, IconButton } from "./components/ui/Button";
import { CollaboratorAvatar } from "./components/ui/Avatar";
import { ToastStack } from "./components/ui/Toast";
import { CommandPalette } from "./components/ui/CommandPalette";
import {
  ConnectAgentModal,
  ExportModal,
  FirstRunModal,
  ShareModal,
} from "./components/modals/StudioModals";

const WORKSPACES: { id: WorkspaceId; label: string }[] = [
  { id: "edit", label: "Edit" },
  { id: "cut", label: "Cut" },
  { id: "color", label: "Color" },
  { id: "audio", label: "Audio" },
  { id: "captions", label: "Captions" },
  { id: "agent", label: "Agent" },
];

export const App: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const engineInfo = useStudioStore((s) => s.engineInfo);
  const activeWorkspace = useStudioStore((s) => s.activeWorkspace);
  const collaborators = useStudioStore((s) => s.collaborators);
  const agentDockOpen = useStudioStore((s) => s.agentDockOpen);
  const theme = useStudioStore((s) => s.theme);
  const uiScale = useStudioStore((s) => s.uiScale);
  const fps = useStudioStore((s) => s.fps);
  const renderMs = useStudioStore((s) => s.renderMs);
  const exportJobs = useStudioStore((s) => s.exportJobs);

  const init = useStudioStore((s) => s.init);
  const setProjectFromEvent = useStudioStore((s) => s.setProjectFromEvent);
  const applyTick = useStudioStore((s) => s.applyTick);
  const refreshRenderBar = useStudioStore((s) => s.refreshRenderBar);
  const importMedia = useStudioStore((s) => s.importMedia);
  const openProject = useStudioStore((s) => s.openProject);
  const saveProject = useStudioStore((s) => s.saveProject);
  const undo = useStudioStore((s) => s.undo);
  const redo = useStudioStore((s) => s.redo);
  const dispatch = useStudioStore((s) => s.dispatch);
  const setWorkspace = useStudioStore((s) => s.setWorkspace);
  const setTheme = useStudioStore((s) => s.setTheme);
  const setUiScale = useStudioStore((s) => s.setUiScale);
  const setAgentDockOpen = useStudioStore((s) => s.setAgentDockOpen);
  const setCommandPaletteOpen = useStudioStore((s) => s.setCommandPaletteOpen);
  const setConnectAgentOpen = useStudioStore((s) => s.setConnectAgentOpen);
  const setExportModalOpen = useStudioStore((s) => s.setExportModalOpen);
  const setShareModalOpen = useStudioStore((s) => s.setShareModalOpen);

  const [resetCounter, setResetCounter] = useState(0);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");

  useEffect(() => {
    init();
    const detachKeys = attachStudioShortcuts();

    if (!isTauriRuntime()) {
      return () => detachKeys();
    }

    const unlistenProj = listen<Project>("project-updated", (e) => setProjectFromEvent(e.payload));
    const unlistenTick = listen<PlaybackTick>("playback-tick", (e) => applyTick(e.payload));
    const barTimer = window.setInterval(() => refreshRenderBar(), 1200);

    return () => {
      unlistenProj.then((fn) => fn());
      unlistenTick.then((fn) => fn());
      detachKeys();
      window.clearInterval(barTimer);
    };
  }, [init, setProjectFromEvent, applyTick, refreshRenderBar]);

  if (!project) {
    return (
      <div className="rf-boot">
        <div className="rf-boot-mark">Rf</div>
        <div className="rf-boot-title">ReFilm Studio</div>
        <div className="rf-muted-text">Loading timeline &amp; compositor...</div>
      </div>
    );
  }

  const connectedAgents = collaborators.filter((c) => c.kind === "agent" && c.connected);
  const activeRenderJob = exportJobs.find((j) => j.status === "rendering");

  return (
    <TooltipProvider>
      <div className="rf-shell">
        {/* 40px Top Bar */}
        <header className="rf-topbar">
          {/* Left: App Menu + Editable Project Name + Undo/Redo */}
          <div className="rf-topbar-left">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button type="button" className="rf-brand-btn" aria-label="Application Menu">
                  <span className="rf-brand-mark">Rf</span>
                  <Menu size={13} strokeWidth={1.6} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="rf-menu" align="start" sideOffset={6}>
                  <DropdownMenu.Item className="rf-menu-item" onSelect={() => importMedia()}>
                    <Upload size={13} /> <span>Import Media...</span> <kbd className="rf-kbd">Cmd+I</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="rf-menu-item" onSelect={() => openProject()}>
                    <FolderOpen size={13} /> <span>Open Project...</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="rf-menu-item" onSelect={() => saveProject()}>
                    <Save size={13} /> <span>Save Project</span> <kbd className="rf-kbd">Cmd+S</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="rf-menu-sep" />
                  <DropdownMenu.Item className="rf-menu-item" onSelect={() => setCommandPaletteOpen(true)}>
                    <Command size={13} /> <span>Command Palette &amp; Shortcuts</span> <kbd className="rf-kbd">Cmd+P</kbd>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item className="rf-menu-item" onSelect={() => setResetCounter((c) => c + 1)}>
                    <RotateCcw size={13} /> <span>Reset Workspace Layout</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="rf-menu-sep" />
                  <DropdownMenu.Item className="rf-menu-item" onSelect={() => setTheme(theme === "dark" ? "light" : "dark")}>
                    {theme === "dark" ? <Sun size={13} /> : <Moon size={13} />}
                    <span>Switch to {theme === "dark" ? "Light" : "Dark"} Theme</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="rf-menu-item"
                    onSelect={() => setUiScale(uiScale === 1 ? 1.1 : uiScale === 1.1 ? 0.9 : 1)}
                  >
                    <span>UI Scale: {Math.round(uiScale * 100)}%</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            {editingTitle ? (
              <input
                className="rf-title-input"
                value={titleDraft}
                autoFocus
                aria-label="Project Name"
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  setEditingTitle(false);
                  if (titleDraft.trim() && titleDraft.trim() !== project.name) {
                    dispatch({ type: "rename_project", name: titleDraft.trim() });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    setEditingTitle(false);
                    if (titleDraft.trim()) dispatch({ type: "rename_project", name: titleDraft.trim() });
                  } else if (e.key === "Escape") {
                    setEditingTitle(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="rf-project-name"
                title="Click to rename project"
                onClick={() => {
                  setTitleDraft(project.name);
                  setEditingTitle(true);
                }}
              >
                {project.name}
              </button>
            )}

            <span className="rf-v-sep" />
            <IconButton label="Undo" shortcut="Cmd+Z" size="xs" onClick={() => undo()}>
              <Undo2 size={14} strokeWidth={1.5} />
            </IconButton>
            <IconButton label="Redo" shortcut="Cmd+Shift+Z" size="xs" onClick={() => redo()}>
              <Redo2 size={14} strokeWidth={1.5} />
            </IconButton>
          </div>

          {/* Center: Workspace Tabs */}
          <nav className="rf-ws-nav" aria-label="Workspaces">
            {WORKSPACES.map((ws) => (
              <button
                key={ws.id}
                type="button"
                className={`rf-ws-tab ${activeWorkspace === ws.id ? "is-active" : ""} ${
                  ws.id === "agent" ? "is-agent-tab" : ""
                }`}
                onClick={() => setWorkspace(ws.id)}
              >
                {ws.id === "agent" && <Sparkles size={11} strokeWidth={1.75} />}
                {ws.label}
              </button>
            ))}
          </nav>

          {/* Right: Collaborator Avatars + Agent Dock Toggle + Share + Export */}
          <div className="rf-topbar-right">
            <div className="rf-avatar-stack" aria-label="Active Collaborators">
              {collaborators.map((c) => (
                <CollaboratorAvatar
                  key={c.id}
                  collaborator={c}
                  onClick={() => (c.kind === "agent" ? setConnectAgentOpen(true) : setShareModalOpen(true))}
                />
              ))}
            </div>

            <IconButton
              label="Toggle Agent Dock"
              shortcut="Cmd+."
              size="sm"
              active={agentDockOpen}
              onClick={() => setAgentDockOpen(!agentDockOpen)}
            >
              <PanelRight size={15} strokeWidth={1.5} />
            </IconButton>

            <Button variant="ghost" size="sm" onClick={() => setShareModalOpen(true)} tooltip="Share collaborative session">
              <Share2 size={13} strokeWidth={1.5} /> Share
            </Button>

            <Button variant="primary" size="sm" onClick={() => setExportModalOpen(true)}>
              <Download size={13} strokeWidth={1.75} /> Export
            </Button>
          </div>
        </header>

        {/* Main Workspace + Collapsible Agent Dock */}
        <div className="rf-main-stage">
          <div className="rf-workspace-area">
            <WorkspaceLayout workspace={activeWorkspace} resetCounter={resetCounter} />
          </div>

          <AnimatePresence initial={false}>
            {agentDockOpen && (
              <motion.div
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: 320, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={{ duration: 0.22, ease: [0.2, 0.85, 0.25, 1] }}
                className="rf-dock-drawer"
              >
                <AgentDockPanel />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* 24px Status Bar */}
        <footer className="rf-statusbar">
          <div className="rf-status-group">
            <span className="rf-status-item">
              <Cpu size={11} strokeWidth={1.5} />
              {engineInfo?.gpu ? `${renderMs.toFixed(1)} ms` : "CPU"}
            </span>
            <span className="rf-status-item">
              <HardDrive size={11} strokeWidth={1.5} />
              {project.use_proxies ? "Proxies ON" : "Originals"}
            </span>
            {activeRenderJob ? (
              <span className="rf-status-item is-accent">
                Rendering {activeRenderJob.filename} ({activeRenderJob.progress}%)
              </span>
            ) : (
              <span className="rf-status-item">Cache Ready</span>
            )}
          </div>

          <div className="rf-status-group">
            <span className="rf-status-item rf-mono-val">
              {project.settings.width}×{project.settings.height} · {fps > 0 ? `${fps.toFixed(0)}/` : ""}
              {project.settings.fps} fps
            </span>
            <button
              type="button"
              className="rf-status-btn"
              onClick={() => setConnectAgentOpen(true)}
              title="Configure MCP agent connection"
            >
              <Plug size={11} className={connectedAgents.length > 0 ? "rf-agent-icon" : "rf-err-icon"} />
              <span>
                MCP: {connectedAgents.length > 0 ? `${connectedAgents.length} agent(s) live` : "Disconnected"}
              </span>
            </button>
            <button
              type="button"
              className="rf-status-btn"
              onClick={() => setCommandPaletteOpen(true)}
            >
              <Command size={11} /> Cmd+P
            </button>
          </div>
        </footer>

        {/* Overlays & Modals */}
        <CommandPalette />
        <ConnectAgentModal />
        <ExportModal />
        <FirstRunModal />
        <ShareModal />
        <ToastStack />
      </div>
    </TooltipProvider>
  );
};
