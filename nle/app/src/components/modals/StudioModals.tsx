import React, { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Check,
  Copy,
  Download,
  Film,
  Link2,
  Plug,
  Radio,
  Shield,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";
import { getMcpConfigSnippets, invokeMcpTool, MCP_TOOL_DEFINITIONS } from "../../mcp/mcpServerStub";
import { AgentPermission } from "../../types";
import { Button } from "../ui/Button";
import { CollaboratorAvatar } from "../ui/Avatar";

/* ==========================================================================
   Connect Agent Modal (MCP Endpoint, Snippets, Connection Test, Permissions)
   ========================================================================== */

export const ConnectAgentModal: React.FC = () => {
  const open = useStudioStore((s) => s.connectAgentOpen);
  const setOpen = useStudioStore((s) => s.setConnectAgentOpen);
  const engineInfo = useStudioStore((s) => s.engineInfo);
  const collaborators = useStudioStore((s) => s.collaborators);
  const setAgentPermission = useStudioStore((s) => s.setAgentPermission);
  const toggleAgentConnected = useStudioStore((s) => s.toggleAgentConnected);
  const pushToast = useStudioStore((s) => s.pushToast);

  const [clientTab, setClientTab] = useState<"claudeCode" | "codex" | "antigravity">("claudeCode");
  const [copied, setCopied] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const endpoint = engineInfo?.ipc_socket || "ws://127.0.0.1:4891/mcp";
  const snippets = getMcpConfigSnippets(endpoint);
  const activeSnippet = snippets[clientTab];
  const agents = collaborators.filter((c) => c.kind === "agent");

  const copySnippet = () => {
    navigator.clipboard?.writeText(activeSnippet);
    setCopied(true);
    pushToast({ kind: "success", title: "Copied MCP config snippet" });
    window.setTimeout(() => setCopied(false), 1800);
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    const res = await invokeMcpTool("get_project", {});
    setTesting(false);
    if (res.ok) {
      setTestResult(`OK · Handshake verified (${MCP_TOOL_DEFINITIONS.length} tools active over Command Bus)`);
    } else {
      setTestResult(`Error · ${res.error?.message ?? "Connection failed"}`);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content className="rf-modal rf-modal--wide">
          <div className="rf-modal-head">
            <div className="rf-modal-title-group">
              <Plug size={16} strokeWidth={1.6} className="rf-agent-icon" />
              <Dialog.Title className="rf-modal-title">Connect AI Agent (MCP)</Dialog.Title>
            </div>
            <Dialog.Close className="rf-icon-btn rf-icon-btn--ghost rf-icon-btn--xs" aria-label="Close">
              <X size={15} />
            </Dialog.Close>
          </div>

          <div className="rf-modal-body">
            <div className="rf-field-block">
              <label className="rf-field-label">Local MCP Endpoint</label>
              <div className="rf-endpoint-row">
                <code className="rf-endpoint-code">{endpoint}</code>
                <Button variant="secondary" size="sm" onClick={runTest} disabled={testing}>
                  <Radio size={13} /> {testing ? "Testing..." : "Test Connection"}
                </Button>
              </div>
              {testResult && (
                <div className={`rf-test-banner ${testResult.startsWith("OK") ? "is-ok" : "is-err"}`}>
                  {testResult}
                </div>
              )}
            </div>

            <div className="rf-field-block">
              <div className="rf-field-head">
                <label className="rf-field-label">Client Configuration Snippet</label>
                <div className="rf-seg-group">
                  {(
                    [
                      ["claudeCode", "Claude Code"],
                      ["codex", "Codex"],
                      ["antigravity", "Antigravity"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`rf-seg-btn ${clientTab === id ? "is-active" : ""}`}
                      onClick={() => setClientTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="rf-code-box">
                <pre>{activeSnippet}</pre>
                <Button variant="ghost" size="xs" className="rf-code-copy" onClick={copySnippet}>
                  {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>

            <div className="rf-field-block">
              <div className="rf-field-head">
                <label className="rf-field-label">
                  <Shield size={12} /> Per-Agent Permissions
                </label>
                <span className="rf-muted-text">All mutations share human undo &amp; respect track/range locks</span>
              </div>
              <div className="rf-agent-perm-list">
                {agents.map((ag) => (
                  <div key={ag.id} className="rf-agent-perm-row">
                    <div className="rf-agent-perm-id">
                      <CollaboratorAvatar collaborator={ag} size="md" />
                      <div>
                        <div className="rf-agent-perm-name">{ag.name}</div>
                        <div className="rf-muted-text">{ag.status_detail}</div>
                      </div>
                    </div>
                    <div className="rf-agent-perm-controls">
                      <select
                        className="rf-select"
                        aria-label={`Permission for ${ag.name}`}
                        value={ag.permission}
                        onChange={(e) => setAgentPermission(ag.id, e.target.value as AgentPermission)}
                      >
                        <option value="read_only">Read-only</option>
                        <option value="propose">Propose (Default)</option>
                        <option value="direct">Direct Edit (Grouped Undo)</option>
                      </select>
                      <Button
                        variant={ag.connected ? "secondary" : "agent"}
                        size="xs"
                        onClick={() => toggleAgentConnected(ag.id)}
                      >
                        {ag.connected ? "Disconnect" : "Reconnect"}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

/* ==========================================================================
   Export Modal (Presets: YouTube, Shorts 9:16, ProRes, Custom + Render Queue)
   ========================================================================== */

const EXPORT_PRESETS = [
  { id: "youtube", name: "YouTube 1080p", resolution: "1920×1080", fps: 30, codec: "H.264 High · 16 Mbps", estMb: 64, estSec: 12 },
  { id: "shorts", name: "Shorts / Reels 9:16", resolution: "1080×1920", fps: 30, codec: "H.264 Vertical · 12 Mbps", estMb: 48, estSec: 9 },
  { id: "prores", name: "Apple ProRes 422", resolution: "3840×2160", fps: 30, codec: "ProRes 422 HQ · 10-bit", estMb: 620, estSec: 28 },
  { id: "custom", name: "Custom Master", resolution: "1920×1080", fps: 60, codec: "HEVC Main10 · 24 Mbps", estMb: 96, estSec: 18 },
];

export const ExportModal: React.FC = () => {
  const open = useStudioStore((s) => s.exportModalOpen);
  const setOpen = useStudioStore((s) => s.setExportModalOpen);
  const project = useStudioStore((s) => s.project);
  const exportJobs = useStudioStore((s) => s.exportJobs);
  const enqueueExport = useStudioStore((s) => s.enqueueExport);

  const [presetId, setPresetId] = useState("youtube");
  const [filename, setFilename] = useState(`${project?.name ?? "export"}.mp4`);

  const preset = EXPORT_PRESETS.find((p) => p.id === presetId) ?? EXPORT_PRESETS[0];

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content className="rf-modal rf-modal--wide">
          <div className="rf-modal-head">
            <div className="rf-modal-title-group">
              <Download size={16} strokeWidth={1.6} />
              <Dialog.Title className="rf-modal-title">Export Sequence</Dialog.Title>
            </div>
            <Dialog.Close className="rf-icon-btn rf-icon-btn--ghost rf-icon-btn--xs" aria-label="Close">
              <X size={15} />
            </Dialog.Close>
          </div>

          <div className="rf-modal-body">
            <div className="rf-preset-grid">
              {EXPORT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`rf-preset-card ${presetId === p.id ? "is-active" : ""}`}
                  onClick={() => {
                    setPresetId(p.id);
                    const ext = p.id === "prores" ? "mov" : "mp4";
                    setFilename(`${project?.name ?? "sequence"}_${p.id}.${ext}`);
                  }}
                >
                  <div className="rf-preset-name">{p.name}</div>
                  <div className="rf-preset-meta">
                    {p.resolution} · {p.fps} fps
                  </div>
                  <div className="rf-preset-codec">{p.codec}</div>
                </button>
              ))}
            </div>

            <div className="rf-export-summary">
              <div className="rf-export-file">
                <label className="rf-field-label" htmlFor="export-filename">
                  Output Filename
                </label>
                <input
                  id="export-filename"
                  className="rf-input"
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                />
              </div>
              <div className="rf-export-stats">
                <div>
                  <span className="rf-muted-text">Est. Size</span>
                  <strong className="rf-mono-val">~{preset.estMb} MB</strong>
                </div>
                <div>
                  <span className="rf-muted-text">Est. Time</span>
                  <strong className="rf-mono-val">~{preset.estSec}s</strong>
                </div>
              </div>
            </div>

            {exportJobs.length > 0 && (
              <div className="rf-field-block">
                <label className="rf-field-label">Render Queue ({exportJobs.length})</label>
                <div className="rf-queue-list">
                  {exportJobs.map((j) => (
                    <div key={j.id} className="rf-queue-item">
                      <div className="rf-queue-top">
                        <span>{j.filename}</span>
                        <span className="rf-mono-val">
                          {j.status === "done" ? "Done" : `${j.progress}%`}
                        </span>
                      </div>
                      <div className="rf-progress-track">
                        <div className="rf-progress-fill" style={{ width: `${j.progress}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rf-modal-foot">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button
              variant="primary"
              onClick={() => enqueueExport(preset.name, filename, preset.resolution, preset.fps, preset.estMb)}
            >
              <Download size={13} /> Add to Render Queue
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

/* ==========================================================================
   First-Run Ingest Modal (Drop footage -> Rough cut with agent OR Edit myself)
   ========================================================================== */

export const FirstRunModal: React.FC = () => {
  const open = useStudioStore((s) => s.firstRunOpen);
  const setOpen = useStudioStore((s) => s.setFirstRunOpen);
  const importDroppedFiles = useStudioStore((s) => s.importDroppedFiles);
  const sendAgentPrompt = useStudioStore((s) => s.sendAgentPrompt);
  const setAgentDockOpen = useStudioStore((s) => s.setAgentDockOpen);

  const [dragOver, setDragOver] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content className="rf-modal">
          <div className="rf-modal-head">
            <div className="rf-modal-title-group">
              <Film size={16} strokeWidth={1.6} />
              <Dialog.Title className="rf-modal-title">Import Media &amp; Start Cut</Dialog.Title>
            </div>
            <Dialog.Close className="rf-icon-btn rf-icon-btn--ghost rf-icon-btn--xs" aria-label="Close">
              <X size={15} />
            </Dialog.Close>
          </div>

          <div className="rf-modal-body">
            <label
              className={`rf-dropzone ${dragOver ? "is-dragover" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files.length > 0) {
                  importDroppedFiles(e.dataTransfer.files);
                }
              }}
            >
              <Upload size={20} strokeWidth={1.5} />
              <div className="rf-dropzone-title">Drop footage, audio, or stills here</div>
              <div className="rf-muted-text">Auto-ingests proxies, waveforms, transcripts, and scene splits</div>
              <input
                type="file"
                multiple
                accept="video/*,audio/*,image/*"
                className="rf-sr-only"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    importDroppedFiles(e.target.files);
                  }
                }}
              />
            </label>

            <div className="rf-first-run-actions">
              <Button
                variant="agent"
                size="md"
                onClick={() => {
                  setOpen(false);
                  setAgentDockOpen(true);
                  sendAgentPrompt("Assemble a rough cut from the media bin");
                }}
              >
                <Sparkles size={14} /> Rough cut with an agent
              </Button>
              <Button variant="secondary" size="md" onClick={() => setOpen(false)}>
                Edit myself
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

/* ==========================================================================
   Share Modal
   ========================================================================== */

export const ShareModal: React.FC = () => {
  const open = useStudioStore((s) => s.shareModalOpen);
  const setOpen = useStudioStore((s) => s.setShareModalOpen);
  const project = useStudioStore((s) => s.project);
  const pushToast = useStudioStore((s) => s.pushToast);
  const link = `refilm://session/${project?.id ?? "launch-v04"}?mode=review`;

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content className="rf-modal">
          <div className="rf-modal-head">
            <div className="rf-modal-title-group">
              <Link2 size={16} strokeWidth={1.6} />
              <Dialog.Title className="rf-modal-title">Share Collaborative Session</Dialog.Title>
            </div>
            <Dialog.Close className="rf-icon-btn rf-icon-btn--ghost rf-icon-btn--xs" aria-label="Close">
              <X size={15} />
            </Dialog.Close>
          </div>
          <div className="rf-modal-body">
            <p className="rf-muted-text">
              Invite human editors or reviewers to view timecoded comments and A/B agent proposals.
            </p>
            <div className="rf-endpoint-row">
              <code className="rf-endpoint-code">{link}</code>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  navigator.clipboard?.writeText(link);
                  pushToast({ kind: "success", title: "Session link copied" });
                }}
              >
                <Copy size={13} /> Copy Link
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
