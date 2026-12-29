import { PanelLeft, Settings2, X } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import { clamp } from "../engine/demoProject";
import { patch, studio, useStudioStore as useStudio, type UpperPanel } from "../store/useStudioStore";
import { AudioMeters } from "./panels/AudioMeters";
import { AudioMixerPanel } from "./panels/AudioMixerPanel";
import { InspectorPanel } from "./panels/InspectorPanel";
import { LumetriScopesPanel } from "./panels/LumetriScopesPanel";
import { ProgramMonitorPanel, SourceMonitorPanel } from "./panels/ProgramMonitorPanel";
import { ProjectBinPanel } from "./panels/ProjectBinPanel";
import { TimelinePanel, ToolStrip } from "./panels/TimelinePanel";

type Size = "timeline" | "library" | "inspector" | "controls";
type Sizes = Partial<Record<Size, number>>;
const key = "refilm.panels.3";

const narrow = window.matchMedia("(max-width: 960px)");
function useNarrow() {
  const [value, set] = useState(narrow.matches);
  useEffect(() => {
    const update = () => set(narrow.matches);
    narrow.addEventListener("change", update);
    return () => narrow.removeEventListener("change", update);
  }, []);
  return value;
}
const upperPanels: [UpperPanel, string][] = [
  ["source", "Source"],
  ["controls", "Effect Controls"],
  ["mixer", "Audio Mixer"],
  ["scopes", "Scopes"],
];
function UpperGroup({ docked }: { docked: boolean }) {
  const chosen = useStudio((s) => s.upper);
  const panels = upperPanels.filter(([id]) => id !== "controls" || !docked);
  const upper = panels.some(([id]) => id === chosen) ? chosen : panels[0][0];
  return (
    <aside className="inspector panel" aria-label="Source and controls">
      <nav className="panel-tabs" aria-label="Source and control panels">
        {panels.map(([id, name]) => (
          <button key={id} aria-pressed={id === upper} onClick={() => studio().showPanel(id)}>
            {name}
          </button>
        ))}
      </nav>
      {upper === "source" ? (
        <SourceMonitorPanel />
      ) : upper === "controls" ? (
        <InspectorPanel />
      ) : (
        <div className="scroll technical">
          {upper === "mixer" ? <AudioMixerPanel /> : <LumetriScopesPanel />}
        </div>
      )}
    </aside>
  );
}

export function WorkspaceLayout() {
  const [sizes, resize] = useState<Sizes>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "{}");
    } catch {
      return {};
    }
  });
  const root = useRef<HTMLDivElement>(null);
  const focused = useRef<Element | null>(null);
  const left = useStudio((s) => s.libraryOpen),
    upper = useStudio((s) => s.inspectorOpen),
    panel = useStudio((s) => s.focusedPanel);
  // A phone has room for one overlay, so clip controls stay in the group there.
  const compact = useNarrow();
  const docked = useStudio((s) => s.controlsDocked) && !compact;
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
  // Outline the panel in use. An attribute avoids rendering the workspace on every click.
  function follow(e: SyntheticEvent) {
    const next = (e.target as Element).closest(".panel");
    if (!next || next === focused.current) return;
    focused.current?.removeAttribute("data-focused");
    next.setAttribute("data-focused", "");
    focused.current = next;
  }
  function drag(e: PointerEvent, kind: Size) {
    const host = root.current;
    if (!host) return;
    e.preventDefault();
    const box = host.getBoundingClientRect();
    const update = (evt: globalThis.PointerEvent) => {
      const value =
        kind === "timeline"
          ? clamp(box.bottom - evt.clientY, 170, box.height * 0.7)
          : kind === "controls"
            ? clamp(box.right - evt.clientX, 250, box.width * 0.35)
            : clamp(evt.clientX - box.left, 240, box.width * (kind === "library" ? 0.42 : 0.55));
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
      onPointerDownCapture={follow}
      onFocusCapture={follow}
      className={`workspace ${left ? "" : "no-library"} ${upper ? "" : "no-inspector"} ${docked ? "docked" : ""} ${panel ? "show-" + panel : ""}`}
      style={
        Object.fromEntries(
          Object.entries(sizes)
            .filter(([, v]) => v)
            .map(([k, v]) => ["--" + k + "-size", v + "px"]),
        ) as CSSProperties
      }
    >
      <div className="top-panels">
        <UpperGroup docked={docked} />
        {divider("inspector")}
        <ProgramMonitorPanel />
        {docked && (
          <>
            {divider("controls")}
            <aside className="clip-controls panel" aria-label="Clip controls">
              <InspectorPanel />
            </aside>
          </>
        )}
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
      <div className="bottom-panels">
        <aside className="library panel" aria-label="Library">
          <ProjectBinPanel />
        </aside>
        {divider("library")}
        <ToolStrip />
        <TimelinePanel />
        <AudioMeters />
      </div>
    </div>
  );
}
