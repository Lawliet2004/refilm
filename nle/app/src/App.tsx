import { CutAssist, ExportCut, Layout, LocalSave } from "./components/ui/StudioIcons";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Command,
  Cpu,
  FilePlus2,
  Files,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Keyboard,
  LoaderCircle,
  Menu as MenuIcon,
  PanelLeft,
  PanelRight,
  Pencil,
  Redo2,
  RotateCcw,
  Save,
  SaveAll,
  Settings2,
  SlidersHorizontal,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { StudioModals } from "./components/modals/StudioModals";
import { IconButton } from "./components/ui/Button";
import { Menu, type MenuItem } from "./components/ui/Controls";
import { ToastStack } from "./components/ui/Toast";
import { Tooltip, TooltipProvider } from "./components/ui/Tooltip";
import { WorkspaceLayout } from "./components/WorkspaceLayout";
import { isTauriRuntime } from "./engine/commandBus";
import { attachStudioShortcuts } from "./shortcuts";
import { flushRecovery, patch, studio, useStudioStore as useStudio } from "./store/useStudioStore";
import { ExportProgress, IngestProgressEvent, PlaybackTick, Project } from "./types";

const desktop = isTauriRuntime();
function Wordmark() {
  return (
    <span className="wordmark">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M2 2h12.5a7.1 7.1 0 0 1 2.66 13.68L22.1 22H16l-7.6-10.45h6.1a2.45 2.45 0 1 0 0-4.9H2ZM2 9h5v13H2Z" />
      </svg>
      ReFilm
    </span>
  );
}
function ProjectName() {
  const name = useStudio((s) => s.project?.name);
  const disk = useStudio((s) => s.diskState);
  const [draft, setDraft] = useState<string | null>(null);
  const cancel = useRef(false);
  function edit() {
    cancel.current = false;
    setDraft(name ?? "");
  }
  const status =
    disk === "saved"
      ? "Saved on this device"
      : disk === "saving"
        ? "Saving on this device"
        : "Recovery unavailable. Save a copy.";
  return (
    <div className="project-title">
      {draft !== null ? (
        <input
          aria-label="Project name"
          autoFocus
          onFocus={(e) => e.target.select()}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={120}
          onBlur={() => {
            if (!cancel.current && draft.trim() && draft.trim() !== name)
              void studio().dispatch({ type: "rename_project", name: draft.trim() });
            setDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") cancel.current = true;
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
        />
      ) : (
        <button onClick={edit} className="name" title="Rename project">
          {name}
        </button>
      )}
      <Menu
        label="Project options"
        align="center"
        className="project-options"
        items={[
          { label: "Rename project", icon: Pencil, run: edit },
          { label: "Sequence settings", icon: SlidersHorizontal, run: () => studio().setDialog("sequence") },
          { label: "Save project", icon: Save, run: () => studio().saveProject() },
          { label: "Version history", icon: History, run: () => studio().setDialog("history") },
        ]}
      >
        <ChevronDown size={15} />
      </Menu>
      <Tooltip label={status}>
        <button className="autosave" aria-label={status} onClick={() => studio().saveProject()}>
          {disk === "failed" ? (
            <CircleAlert className="warning" size={17} />
          ) : disk === "saving" ? (
            <LoaderCircle className="spin" size={16} />
          ) : (
            <LocalSave size={16} />
          )}
        </button>
      </Tooltip>
    </div>
  );
}
export function projectMenu(): MenuItem[] {
  const s = studio();
  return [
    { label: "New project", hint: "Ctrl N", icon: FilePlus2, run: () => s.setDialog("new") },
    { label: "Open project", hint: "Ctrl O", icon: FolderOpen, run: s.openProject },
    { label: "Recent projects", icon: Clock3, run: () => s.setDialog("open") },
    { label: "Save project", hint: "Ctrl S", icon: Save, run: () => s.saveProject() },
    ...(desktop ? [{ label: "Save as…", icon: SaveAll, run: () => s.saveProject(true) }] : []),
    { label: "Open sample project", icon: Files, run: () => s.setDialog("confirm") },
    null,
    { label: "Import media", icon: Upload, hint: "Ctrl I", run: s.importMedia },
    { label: "Import folder", icon: FolderPlus, run: s.importFolder },
    { label: "Sequence settings", icon: SlidersHorizontal, run: () => s.setDialog("sequence") },
    { label: "Export video", hint: "Ctrl E", icon: ExportCut, run: () => s.setDialog("export") },
    ...(desktop ? [{ label: "Export to Shotcut", icon: HardDrive, run: s.exportShotcutMlt }] : []),
    null,
    { label: "History", icon: Clock3, run: () => s.setDialog("history") },
    { label: "Find a command", icon: Command, hint: "Ctrl P", run: () => s.setDialog("commands") },
    { label: "Keyboard shortcuts", icon: Keyboard, hint: "?", run: () => s.setDialog("shortcuts") },
    ...(desktop ? [{ label: "Hardware & drivers", icon: Cpu, run: () => s.setHardwareModalOpen(true) }] : []),
    { label: "Preferences", icon: Settings2, run: () => s.setDialog("settings") },
  ];
}
function Header() {
  const history = useStudio((s) => s.history);
  const index = useStudio((s) => s.undoIndex);
  const pending = useStudio((s) => s.assistant.pending);
  const planning = useStudio((s) => s.planning);
  const left = useStudio((s) => s.libraryOpen),
    right = useStudio((s) => s.inspectorOpen);
  const render = useStudio((s) =>
    s.exportJobs.find((j) => j.status === "rendering" || j.status === "queued"),
  );
  const previewing = useStudio((s) => s.inspectingPreview);
  return (
    <header className="topbar">
      <div className="bar-left">
        <Menu className="brand-button" label="ReFilm menu" items={projectMenu()}>
          <Wordmark />
          <ChevronDown size={14} />
          <MenuIcon className="mobile-menu" size={19} />
        </Menu>
        <i className="divider" />
        <IconButton
          label="Undo"
          disabled={index <= 0 || previewing}
          shortcut="Ctrl Z"
          onClick={() => studio().undo()}
        >
          <Undo2 size={18} />
        </IconButton>
        <IconButton
          label="Redo"
          disabled={index >= history.length - 1 || previewing}
          shortcut="Ctrl Shift Z"
          onClick={() => studio().redo()}
        >
          <Redo2 size={18} />
        </IconButton>
        <IconButton
          className="history-button"
          label="Edit history"
          onClick={() => studio().setDialog("history")}
        >
          <History size={17} />
        </IconButton>
      </div>
      <ProjectName />
      <div className="bar-right">
        <Menu
          label="Workspace layout"
          align="end"
          className="layout-button"
          items={[
            {
              label: "Media library",
              icon: PanelLeft,
              active: left,
              run: () => patch({ libraryOpen: !left }),
            },
            {
              label: "Inspector",
              icon: PanelRight,
              active: right,
              run: () => patch({ inspectorOpen: !right }),
            },
            {
              label: "Focus on playback",
              icon: Layout,
              run: () => patch({ libraryOpen: false, inspectorOpen: false }),
            },
            null,
            {
              label: "Reset layout",
              icon: RotateCcw,
              run: () => {
                patch({ libraryOpen: true, inspectorOpen: true, fit: true });
                window.dispatchEvent(new Event("reset-layout"));
              },
            },
          ]}
        >
          <Layout size={19} />
          <ChevronDown size={13} />
        </Menu>
        <i className="divider" />
        <button
          className={"assist-btn" + (pending ? " pending" : "")}
          aria-label={pending ? "Review edits" : "AI Assist"}
          onClick={() => studio().setDialog(pending ? "review" : "assistant")}
        >
          {planning ? <LoaderCircle size={16} className="spin" /> : <CutAssist size={16} />}
          <span>{pending ? "Review edits" : planning ? "Working…" : "AI Assist"}</span>
        </button>
        <button className="primary export-button" onClick={() => studio().setDialog("export")}>
          <ExportCut size={16} />
          <span>{render ? Math.round(render.progress) + "%" : "Export"}</span>
        </button>
      </div>
    </header>
  );
}
function ReviewStrip() {
  const draft = useStudio((s) => s.assistant.pending),
    preview = useStudio((s) => s.inspectingPreview),
    compare = useStudio((s) => s.compare);
  if (!draft || !preview) return null;
  return (
    <div className="review-strip">
      <CutAssist size={15} />
      <b>{draft.summary}</b>
      {(["before", "after"] as const).map((mode) => (
        <button
          key={mode}
          className={compare === mode ? "selected" : ""}
          onClick={() => studio().audition(mode)}
        >
          {mode}
        </button>
      ))}
      <button onClick={() => studio().resolve(false)}>
        <X size={14} />
        Dismiss
      </button>
      <button className="primary" onClick={() => studio().resolve(true)}>
        <Check size={14} />
        Apply edit
      </button>
    </div>
  );
}

export function App() {
  const projectId = useStudio((s) => s.project?.id);
  const startupError = useStudio((s) => s.startupError);
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    const s = studio();
    void s.init();
    const detach = attachStudioShortcuts();
    window.addEventListener("pagehide", flushRecovery);
    const listeners = desktop
      ? [
          listen<Project>("project-updated", (e) => s.setProjectFromEvent(e.payload)),
          listen<PlaybackTick>("playback-tick", (e) => s.applyTick(e.payload)),
          listen<ExportProgress>("export-progress", (e) => s.applyExportProgress(e.payload)),
          listen<IngestProgressEvent>("ingest-progress", (e) => s.applyIngestProgress(e.payload)),
          listen("assistant-updated", () => s.refreshAssistant()),
          listen<{ paths: string[] }>("tauri://drag-drop", (e) => s.importMediaPaths(e.payload.paths)),
        ]
      : [];
    return () => {
      window.removeEventListener("pagehide", flushRecovery);
      detach();
      for (const listener of listeners) void listener.then((fn) => fn());
    };
  }, []);
  if (!projectId)
    return (
      <div className="boot">
        <Wordmark />
        {startupError ? (
          <>
            <p>{startupError}</p>
            <button className="secondary" onClick={() => studio().init()}>
              Retry
            </button>
          </>
        ) : (
          <LoaderCircle className="spin" />
        )}
      </div>
    );
  return (
    <TooltipProvider>
      <div
        className="studio"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDropping(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.relatedTarget) setDropping(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDropping(false);
          if (e.dataTransfer.files.length) void studio().importDroppedFiles(e.dataTransfer.files);
        }}
      >
        <Header />
        <WorkspaceLayout />
        <ReviewStrip />
        <StudioModals />
        <ToastStack />
        {dropping && (
          <div className="file-drop">
            <Upload size={32} />
            Drop files to import
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
