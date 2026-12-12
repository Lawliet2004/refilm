import { PanelLeft, Settings2, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { clamp } from "../engine/demoProject";
import { patch, useStudioStore as useStudio } from "../store/useStudioStore";
import { InspectorPanel } from "./panels/InspectorPanel";
import { ProgramMonitorPanel } from "./panels/ProgramMonitorPanel";
import { ProjectBinPanel } from "./panels/ProjectBinPanel";
import { TimelinePanel } from "./panels/TimelinePanel";

type Size = "timeline" | "library" | "inspector";
type Sizes = Partial<Record<Size, number>>;
const key = "refilm.panels.2";
export function WorkspaceLayout() {
  const [sizes, resize] = useState<Sizes>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "{}");
    } catch {
      return {};
    }
  });
  const root = useRef<HTMLDivElement>(null);
  const left = useStudio((s) => s.libraryOpen),
    right = useStudio((s) => s.inspectorOpen),
    panel = useStudio((s) => s.focusedPanel);
  useEffect(() => {
    const reset = () => resize({});
    window.addEventListener("reset-layout", reset);
    return () => window.removeEventListener("reset-layout", reset);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(sizes));
    } catch {}
  }, [sizes]);
  function drag(e: PointerEvent, kind: Size) {
    const host = root.current;
    if (!host) return;
    e.preventDefault();
    const box = host.getBoundingClientRect();
    const update = (evt: globalThis.PointerEvent) => {
      const value =
        kind === "timeline"
          ? clamp(box.bottom - evt.clientY, 170, box.height * 0.63)
          : kind === "library"
            ? clamp(evt.clientX - box.left, 300, box.width * 0.38)
            : clamp(box.right - evt.clientX, 250, box.width * 0.33);
      resize((s) => ({ ...s, [kind]: value }));
    };
    function stop() {
      window.removeEventListener("pointermove", update);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.cursor = "";
    }
    document.body.style.cursor = kind === "timeline" ? "row-resize" : "col-resize";
    window.addEventListener("pointermove", update);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }
  function divider(kind: Size) {
    return (
      <div
        className={"sash sash-" + kind}
        onPointerDown={(e) => drag(e, kind)}
        title="Drag to resize · Double-click to reset"
        onDoubleClick={() => resize((s) => ({ ...s, [kind]: undefined }))}
      />
    );
  }
  return (
    <div
      ref={root}
      className={`workspace ${!left ? "no-library" : ""} ${!right ? "no-inspector" : ""} ${panel ? "show-" + panel : ""}`}
      style={
        Object.fromEntries(
          Object.entries(sizes)
            .filter(([, v]) => v)
            .map(([k, v]) => ["--" + k + "-size", v + "px"]),
        ) as CSSProperties
      }
    >
      <div className="top-panels">
        <aside className="library panel" aria-label="Library">
          <ProjectBinPanel />
        </aside>
        {divider("library")}
        <ProgramMonitorPanel />
        {divider("inspector")}
        <aside className="inspector panel" aria-label="Inspector">
          <InspectorPanel />
        </aside>
      </div>
      <div className="compact-docks">
        <button
          className={panel === "library" ? "selected" : ""}
          onClick={() => patch({ focusedPanel: panel === "library" ? null : "library", libraryOpen: true })}
        >
          <PanelLeft size={16} />
          Library
        </button>
        {panel && (
          <button aria-label="Close panel" onClick={() => patch({ focusedPanel: null })}>
            <X size={17} />
          </button>
        )}
        <button
          className={panel === "inspector" ? "selected" : ""}
          onClick={() =>
            patch({ focusedPanel: panel === "inspector" ? null : "inspector", inspectorOpen: true })
          }
        >
          <Settings2 size={16} />
          Inspector
        </button>
      </div>
      {divider("timeline")}
      <TimelinePanel />
    </div>
  );
}
