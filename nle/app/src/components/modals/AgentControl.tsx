import { invoke } from "@tauri-apps/api/core";
import { Check, CircleAlert, Unplug } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { isTauriRuntime } from "../../engine/commandBus";
import { studio, useStudioStore as useStudio } from "../../store/useStudioStore";
import { Modal } from "../ui/Controls";
import { CodeBlock, Mode } from "./Assistant";

interface AgentTool {
  name: string;
  title: string;
  description: string;
  _meta?: { "refilm/group"?: string };
}
const desktop = isTauriRuntime();
const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
const clients: Record<string, { about: string; code: (path: string) => string }> = {
  "Claude Code": {
    about: "Run this in a terminal, then start a new session.",
    code: (p) => "claude mcp add --scope user --transport stdio refilm-studio -- " + quote(p),
  },
  Codex: {
    about: "Run this in a terminal, then start a new session.",
    code: (p) => "codex mcp add refilm-studio -- " + quote(p),
  },
  "Other apps": {
    about: "Add this entry to the app's MCP configuration and keep its existing servers.",
    code: (p) => JSON.stringify({ mcpServers: { "refilm-studio": { command: p, args: [] } } }, null, 2),
  },
};

function Connect() {
  const path = useStudio((s) => s.assistant.mcp_path);
  const [app, setApp] = useState(Object.keys(clients)[0]);
  if (!path)
    return (
      <p className="notice">
        {desktop
          ? "The MCP server is not built yet. Run ./nle/studio --build, then reopen this window."
          : "Agents connect to the desktop app. Start it with ./nle/studio, then open this window there."}
      </p>
    );
  return (
    <>
      <div className="segments">
        {Object.keys(clients).map((name) => (
          <button key={name} className={name === app ? "selected" : ""} onClick={() => setApp(name)}>
            {name}
          </button>
        ))}
      </div>
      <p>{clients[app].about}</p>
      <CodeBlock code={clients[app].code(path)} />
    </>
  );
}
function Activity() {
  const calls = useStudio((s) => s.agentCalls);
  const [tools, setTools] = useState<AgentTool[]>([]);
  useEffect(() => {
    if (desktop)
      void invoke<AgentTool[]>("get_agent_tools")
        .then(setTools)
        .catch(() => {});
  }, []);
  const titles = useMemo(() => new Map(tools.map((t) => [t.name, t.title])), [tools]);
  const groups = useMemo(() => {
    const out = new Map<string, AgentTool[]>();
    for (const t of tools) {
      const group = t._meta?.["refilm/group"] ?? "Other";
      out.set(group, [...(out.get(group) ?? []), t]);
    }
    return Array.from(out);
  }, [tools]);
  if (!desktop) return null;
  return (
    <>
      <div>
        <h3>Recent activity</h3>
        {calls.length ? (
          <ol className="agent-log">
            {calls
              .slice(-12)
              .reverse()
              .map((c, i) => (
                <li key={c.time_ms + "-" + i}>
                  {c.ok ? <Check size={13} /> : <CircleAlert size={13} className="warning" />}
                  <span>{titles.get(c.tool) ?? c.tool}</span>
                  <small>{c.client}</small>
                  <small className="mono">{new Date(c.time_ms).toLocaleTimeString()}</small>
                </li>
              ))}
          </ol>
        ) : (
          <p>No requests this session. Ask a connected agent to read the timeline.</p>
        )}
      </div>
      {groups.length > 0 && (
        <details className="agent-tools">
          <summary>{tools.length} tools available</summary>
          {groups.map(([group, list]) => (
            <section key={group}>
              <h3>{group}</h3>
              <dl>
                {list.map((t) => (
                  <div key={t.name}>
                    <dt>{t.name}</dt>
                    <dd title={t.description}>{t.title}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </details>
      )}
    </>
  );
}

export function AgentControl() {
  const listening = useStudio((s) => s.assistant.listening);
  useEffect(() => void studio().refreshAssistant(), []);
  return (
    <Modal title="Agent control" wide icon={Unplug} onClose={() => studio().setDialog(null)}>
      <div className="stack">
        <div>
          <div className="status-line">
            <span className={listening ? "online" : ""} />
            {listening ? "Ready for local agents over MCP" : "Not accepting connections"}
          </div>
          <p>
            Connected agents can watch the cut, drive playback, arrange panels, edit clips and export, all in
            this window.
          </p>
        </div>
        <Mode />
        <div className="stack">
          <h3>Connect an agent</h3>
          <Connect />
        </div>
        <Activity />
      </div>
    </Modal>
  );
}
