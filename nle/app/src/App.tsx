import { listen } from "@tauri-apps/api/event";
import { Check, CircleAlert, LoaderCircle, Redo2, Undo2, Upload, X } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { CompactMenu, MenuBar, workspaceNames } from "./components/MenuBar";
import { StatusBar } from "./components/StatusBar";
import { IconButton } from "./components/ui/Button";
import { CutAssist, LocalSave } from "./components/ui/StudioIcons";
import { ToastStack } from "./components/ui/Toast";
import { Tooltip, TooltipProvider } from "./components/ui/Tooltip";
import { WorkspaceLayout } from "./components/WorkspaceLayout";
import { isTauriRuntime } from "./engine/commandBus";
import { attachStudioShortcuts } from "./shortcuts";
import {
  flushRecovery,
  studio,
  useStudioStore as useStudio,
  type AgentCall,
  type AgentView,
  type QueuedExport,
} from "./store/useStudioStore";
import { ExportProgress, IngestProgressEvent, PlaybackTick, Project } from "./types";

// Dialogs load after the editor is interactive, so they never delay the first frame.
const loadModals = () => import("./components/modals/StudioModals");
const StudioModals = lazy(() => loadModals().then((m) => ({ default: m.StudioModals })));
const desktop = isTauriRuntime();
function Logo({ size = 18 }: { size?: number }) {
  return (
    <svg
      className="logo"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M2 2h12.5a7.1 7.1 0 0 1 2.66 13.68L22.1 22H16l-7.6-10.45h6.1a2.45 2.45 0 1 0 0-4.9H2ZM2 9h5v13H2Z" />
    </svg>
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
function Header() {
  const index = useStudio((s) => s.undoIndex);
  const last = useStudio((s) => s.history.length - 1);
  const pending = useStudio((s) => !!s.assistant.pending);
  const planning = useStudio((s) => s.planning);
  const workspace = useStudio((s) => s.workspace);
  const render = useStudio((s) =>
    s.exportJobs.find((j) => j.status === "rendering" || j.status === "queued"),
  );
  const previewing = useStudio((s) => s.inspectingPreview);
  return (
    <header className="topbar">
      <div className="bar-left">
        <Logo />
        <CompactMenu />
        <MenuBar />
        <IconButton
          label="Undo"
          disabled={index <= 0 || previewing}
          shortcut="Ctrl Z"
          onClick={() => studio().undo()}
        >
          <Undo2 size={15} />
        </IconButton>
        <IconButton
          label="Redo"
          disabled={index >= last || previewing}
          shortcut="Ctrl Shift Z"
          onClick={() => studio().redo()}
        >
          <Redo2 size={15} />
        </IconButton>
      </div>
      <nav className="workspaces" aria-label="Workspaces">
        {workspaceNames.map(([id, name]) => (
          <button
            key={id}
            aria-label={name + " workspace"}
            aria-pressed={workspace === id}
            onClick={() => studio().setWorkspace(id)}
          >
            {name}
          </button>
        ))}
      </nav>
      <div className="bar-right">
        <ProjectName />
        {(pending || planning) && (
          <button
            className="review-button"
            onClick={() => studio().setDialog(pending ? "review" : "assistant")}
          >
            {planning && !pending && <LoaderCircle size={14} className="spin" />}
            {pending ? "Review edits" : "Working…"}
          </button>
        )}
        <button className="primary export-button" onClick={() => studio().setDialog("export")}>
          {render ? Math.round(render.progress) + "%" : "Export"}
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
  const busy = useStudio((s) => !!s.dialog || s.hardwareModalOpen);
  useEffect(() => {
    const s = studio();
    void s.init();
    const detach = attachStudioShortcuts();
    window.addEventListener("pagehide", flushRecovery);
    const warm = window.setTimeout(loadModals, 1200);
    const listeners = desktop
      ? [
          listen<Project>("project-updated", (e) => s.setProjectFromEvent(e.payload)),
          listen<PlaybackTick>("playback-tick", (e) => s.applyTick(e.payload)),
          listen<ExportProgress>("export-progress", (e) => s.applyExportProgress(e.payload)),
          listen<IngestProgressEvent>("ingest-progress", (e) => s.applyIngestProgress(e.payload)),
          listen("assistant-updated", () => s.refreshAssistant()),
          listen<AgentCall>("agent-call", (e) => s.recordAgentCall(e.payload)),
          listen<AgentView>("agent-view", (e) => s.applyAgentView(e.payload)),
          // The engine already switched to the sequence before it started moving.
          listen("agent-playback", () => s.yieldSource()),
          listen<QueuedExport>("export-queued", (e) => s.adoptExport(e.payload)),
          listen<{ paths: string[] }>("tauri://drag-drop", (e) => s.importMediaPaths(e.payload.paths)),
        ]
      : [];
    return () => {
      window.removeEventListener("pagehide", flushRecovery);
      clearTimeout(warm);
      detach();
      for (const listener of listeners) void listener.then((fn) => fn());
    };
  }, []);
  if (!projectId)
    return (
      <div className="boot">
        <Logo size={34} />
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
        <StatusBar />
        <ReviewStrip />
        <Suspense fallback={null}>{busy && <StudioModals />}</Suspense>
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
