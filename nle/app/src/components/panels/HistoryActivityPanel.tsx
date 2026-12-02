import React, { useState } from "react";
import { Activity, History } from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";

export const HistoryActivityPanel: React.FC = () => {
  const history = useStudioStore((s) => s.history);
  const activity = useStudioStore((s) => s.activity);
  const jumpToHistory = useStudioStore((s) => s.jumpToHistory);
  const [tab, setTab] = useState<"history" | "ai">("history");

  return (
    <div className="pr-panel">
      <div className="pr-panel-toolbar">
        <button
          className={`pr-btn compact ${tab === "history" ? "active" : ""}`}
          onClick={() => setTab("history")}
        >
          <History size={11} /> History ({history.length})
        </button>
        <button
          className={`pr-btn compact ${tab === "ai" ? "active" : ""}`}
          onClick={() => setTab("ai")}
        >
          <Activity size={11} /> AI / CLI ({activity.length})
        </button>
      </div>

      <div className="pr-panel-body">
        {tab === "history" ? (
          <div className="history-list">
            {history.map((h) => (
              <button
                key={`${h.index}-${h.revision}`}
                className={`history-row ${h.current ? "current" : ""}`}
                onClick={() => jumpToHistory(h.index)}
                title="Click to jump directly to this edit state"
              >
                <span className="mono dim">#{h.index}</span>
                <span className="truncate">{h.label}</span>
                {h.current && <span className="pr-pill ok">NOW</span>}
              </button>
            ))}
          </div>
        ) : (
          <div className="activity-list">
            {activity.length === 0 && (
              <div className="pr-empty-state">No edits yet. GUI, CLI, and MCP AI edits appear live here.</div>
            )}
            {activity
              .slice()
              .reverse()
              .map((a) => (
                <div className="activity-item" key={a.revision}>
                  <span className="truncate">{a.summary}</span>
                  <span className={`origin-pill ${a.origin}`}>{a.origin}</span>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
};
