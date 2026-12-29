import { useEffect, useState } from "react";
import { isTauriRuntime } from "../engine/commandBus";
import { studio, useStudioStore as useStudio } from "../store/useStudioStore";
import { toolHints } from "./panels/TimelinePanel";

const desktop = isTauriRuntime();
const recent = 5 * 60_000;

function AgentStatus() {
  const listening = useStudio((s) => s.assistant.listening);
  const automatic = useStudio((s) => s.assistant.automatic);
  const last = useStudio((s) => s.assistant.last_request);
  const [, tick] = useState(0);
  useEffect(() => {
    // "Connected" describes recent requests, so it needs to expire on its own.
    if (!last?.time_ms) return;
    const timer = window.setTimeout(() => tick((n) => n + 1), last.time_ms + recent - Date.now() + 500);
    return () => clearTimeout(timer);
  }, [last?.time_ms]);
  const active = !!last?.time_ms && Date.now() - last.time_ms < recent;
  const text = !desktop
    ? "MCP in desktop app"
    : !listening
      ? "MCP offline"
      : active
        ? last.client + (automatic ? " · automatic edits" : " · edits need review")
        : "MCP ready";
  return (
    <button
      className={"agent-status" + (active ? " active" : listening ? " ready" : "")}
      title="Agent control"
      aria-label={"Agent control: " + text}
      onClick={() => studio().setDialog("agents")}
    >
      <i />
      {text}
    </button>
  );
}
export function StatusBar() {
  const tool = useStudio((s) => s.tool);
  const preview = useStudio((s) => s.inspectingPreview);
  const stats = useStudio((s) => s.stats);
  const playing = useStudio((s) => s.playing);
  const count = useStudio((s) => s.project?.selected_clip_ids.length ?? 0);
  const encoding = useStudio((s) => s.exportJobs.find((j) => j.status === "rendering"));
  return (
    <footer className="status-bar">
      <span className="hint">
        {preview ? "Comparing a proposed edit. Apply or dismiss it to continue." : toolHints[tool]}
      </span>
      <div className="spacer" />
      {count > 1 && <span>{count} clips selected</span>}
      {encoding && (
        <button onClick={() => studio().setDialog("export")}>
          Exporting {encoding.filename} {Math.round(encoding.progress)}%
        </button>
      )}
      {desktop && playing && stats.fps > 0 && (
        <span className={stats.dropped ? "warning" : ""}>
          {stats.fps} fps{stats.dropped ? " · " + stats.dropped + " dropped" : ""}
        </span>
      )}
      <button onClick={() => studio().setDialog("guide")}>Getting started</button>
      <AgentStatus />
    </footer>
  );
}
