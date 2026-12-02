import React, { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  History,
  Loader2,
  Lock,
  MessageSquare,
  Plug,
  Send,
  Shield,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";
import { AgentPermission, formatSmpteTimecode } from "../../types";
import { CollaboratorAvatar } from "../ui/Avatar";
import { Button, IconButton } from "../ui/Button";
import { Chip } from "../ui/Chip";

type DockTab = "chat" | "activity" | "comments" | "locks";

export const AgentDockPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const collaborators = useStudioStore((s) => s.collaborators);
  const activeAgentId = useStudioStore((s) => s.activeAgentId);
  const agentMessages = useStudioStore((s) => s.agentMessages);
  const promptChips = useStudioStore((s) => s.promptChips);
  const agentRunning = useStudioStore((s) => s.agentRunning);
  const history = useStudioStore((s) => s.history);
  const comments = useStudioStore((s) => s.comments);
  const locks = useStudioStore((s) => s.locks);

  const setActiveAgentId = useStudioStore((s) => s.setActiveAgentId);
  const setAgentPermission = useStudioStore((s) => s.setAgentPermission);
  const removePromptChip = useStudioStore((s) => s.removePromptChip);
  const addPromptChip = useStudioStore((s) => s.addPromptChip);
  const sendAgentPrompt = useStudioStore((s) => s.sendAgentPrompt);
  const stopAgent = useStudioStore((s) => s.stopAgent);
  const jumpToHistory = useStudioStore((s) => s.jumpToHistory);
  const addComment = useStudioStore((s) => s.addComment);
  const replyComment = useStudioStore((s) => s.replyComment);
  const toggleResolveComment = useStudioStore((s) => s.toggleResolveComment);
  const addLock = useStudioStore((s) => s.addLock);
  const removeLock = useStudioStore((s) => s.removeLock);
  const seek = useStudioStore((s) => s.seek);
  const setConnectAgentOpen = useStudioStore((s) => s.setConnectAgentOpen);

  const [tab, setTab] = useState<DockTab>("chat");
  const [draft, setDraft] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  const fps = project?.settings.fps ?? 30;
  const agents = collaborators.filter((c) => c.kind === "agent");
  const activeAgent = agents.find((a) => a.id === activeAgentId) ?? agents[0];
  const openComments = comments.filter((c) => !c.resolved).length;

  const submitPrompt = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!draft.trim() || agentRunning) return;
    const text = draft;
    setDraft("");
    sendAgentPrompt(text);
  };

  return (
    <aside className="rf-agent-dock" aria-label="Agent Collaboration Dock">
      {/* Agent Header */}
      <div className="rf-dock-head">
        <div className="rf-dock-agent-select">
          {activeAgent && <CollaboratorAvatar collaborator={activeAgent} size="sm" />}
          <select
            className="rf-select compact"
            aria-label="Active AI Agent"
            value={activeAgent?.id ?? ""}
            onChange={(e) => setActiveAgentId(e.target.value)}
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>

        <div className="rf-toolbar-group">
          {activeAgent && (
            <select
              className="rf-select compact rf-mode-select"
              aria-label="Agent Edit Mode"
              value={activeAgent.permission}
              onChange={(e) => setAgentPermission(activeAgent.id, e.target.value as AgentPermission)}
              title="Proposal mode stages ghost diffs; Direct mode applies as 1 undo step"
            >
              <option value="propose">Propose</option>
              <option value="direct">Direct</option>
              <option value="read_only">Read-only</option>
            </select>
          )}
          <IconButton label="Configure MCP Agents" size="xs" onClick={() => setConnectAgentOpen(true)}>
            <Plug size={13} />
          </IconButton>
        </div>
      </div>

      {/* Dock Sub-Tabs */}
      <div className="rf-dock-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "chat"} className={`rf-dock-tab ${tab === "chat" ? "is-active" : ""}`} onClick={() => setTab("chat")}>
          <Sparkles size={12} /> Chat
        </button>
        <button type="button" role="tab" aria-selected={tab === "activity"} className={`rf-dock-tab ${tab === "activity" ? "is-active" : ""}`} onClick={() => setTab("activity")}>
          <History size={12} /> History
        </button>
        <button type="button" role="tab" aria-selected={tab === "comments"} className={`rf-dock-tab ${tab === "comments" ? "is-active" : ""}`} onClick={() => setTab("comments")}>
          <MessageSquare size={12} /> Review {openComments > 0 && <span className="rf-count-pill">{openComments}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "locks"} className={`rf-dock-tab ${tab === "locks" ? "is-active" : ""}`} onClick={() => setTab("locks")}>
          <Lock size={12} /> Locks {locks.length > 0 && <span className="rf-count-pill">{locks.length}</span>}
        </button>
      </div>

      {/* CHAT TAB */}
      {tab === "chat" && (
        <div className="rf-dock-chat-wrap">
          <div className="rf-dock-messages">
            {agentMessages.map((msg) => {
              const toolsOpen = Boolean(expandedTools[msg.id]);
              return (
                <div key={msg.id} className={`rf-msg rf-msg--${msg.role}`}>
                  <div className="rf-msg-head">
                    <span className="rf-msg-author">{msg.author_name}</span>
                    {msg.estimate && (
                      <span className="rf-msg-est">
                        <Clock size={10} /> ~{msg.estimate.eta_sec}s · ${msg.estimate.cost_usd.toFixed(3)}
                      </span>
                    )}
                  </div>

                  {msg.chips && msg.chips.length > 0 && (
                    <div className="rf-chip-row">
                      {msg.chips.map((c) => (
                        <Chip key={c.id} chip={c} />
                      ))}
                    </div>
                  )}

                  <div className="rf-msg-text">{msg.text}</div>

                  {/* Live Streaming Plan Checklist */}
                  {msg.plan && msg.plan.length > 0 && (
                    <div className="rf-plan-box">
                      {msg.plan.map((st) => (
                        <div key={st.id} className={`rf-plan-step is-${st.status}`}>
                          {st.status === "done" ? (
                            <CheckCircle2 size={12} className="rf-ok-icon" />
                          ) : st.status === "running" ? (
                            <Loader2 size={12} className="rf-spin rf-agent-icon" />
                          ) : st.status === "cancelled" ? (
                            <XCircle size={12} className="rf-err-icon" />
                          ) : (
                            <Circle size={12} className="rf-muted-icon" />
                          )}
                          <span>{st.label}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Collapsible MCP Tool-Call Transcript */}
                  {msg.tool_calls && msg.tool_calls.length > 0 && (
                    <div className="rf-tools-box">
                      <button
                        type="button"
                        className="rf-tools-toggle"
                        onClick={() => setExpandedTools((p) => ({ ...p, [msg.id]: !p[msg.id] }))}
                      >
                        {toolsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <Terminal size={11} />
                        <span>{msg.tool_calls.length} MCP tool call(s)</span>
                      </button>
                      {toolsOpen && (
                        <div className="rf-tools-list">
                          {msg.tool_calls.map((tc) => (
                            <div key={tc.id} className="rf-tool-item">
                              <div className="rf-tool-top">
                                <code>{tc.tool}()</code>
                                <span className="rf-mono-val">{tc.duration_ms}ms</span>
                              </div>
                              <div className="rf-muted-text">{tc.result_summary}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Quick Prompt Suggestions */}
          <div className="rf-quick-prompts">
            <button type="button" className="rf-quick-pill" disabled={agentRunning} onClick={() => sendAgentPrompt("Remove filler words and add captions")}>
              Tighten pauses + captions
            </button>
            <button type="button" className="rf-quick-pill" disabled={agentRunning} onClick={() => sendAgentPrompt("Assemble a rough cut from the media bin")}>
              Propose rough cut
            </button>
          </div>

          {/* Prompt Composer with Drag-to-Mention Dropzone & Working Stop Button */}
          <form
            className="rf-composer"
            onSubmit={submitPrompt}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const raw = e.dataTransfer.getData("application/x-refilm-asset");
              if (!raw) return;
              try {
                const asset = JSON.parse(raw) as { id: string; name: string; duration_us: number; swatch_color?: string };
                addPromptChip({
                  id: `chip-${asset.id}`,
                  kind: "clip",
                  label: asset.name,
                  timecode: formatSmpteTimecode(asset.duration_us, fps),
                  swatch: asset.swatch_color,
                });
              } catch {
                // ignore
              }
            }}
          >
            {promptChips.length > 0 && (
              <div className="rf-chip-row">
                {promptChips.map((c) => (
                  <Chip key={c.id} chip={c} onRemove={removePromptChip} />
                ))}
              </div>
            )}
            <div className="rf-composer-row">
              <textarea
                className="rf-composer-input"
                rows={2}
                placeholder="Ask agent to edit, caption, or cut... (drag clips here)"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitPrompt();
                  }
                }}
              />
              {agentRunning ? (
                <Button variant="danger" size="sm" onClick={stopAgent} tooltip="Stop running agent immediately">
                  <Square size={12} fill="currentColor" /> Stop
                </Button>
              ) : (
                <Button variant="agent" size="sm" type="submit" disabled={!draft.trim()}>
                  <Send size={13} />
                </Button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* HISTORY / ATTRIBUTION TAB */}
      {tab === "activity" && (
        <div className="rf-dock-scroll">
          <div className="rf-dock-hint">Every edit is attributed to a human or agent and shares one undo stack.</div>
          {[...history].reverse().map((h) => (
            <button
              key={h.index}
              type="button"
              className={`rf-history-row ${h.current ? "is-current" : ""}`}
              onClick={() => jumpToHistory(h.index)}
            >
              <span className={`rf-actor-tag ${h.actor_kind === "agent" ? "is-agent" : "is-human"}`}>
                {h.actor_kind === "agent" ? <Sparkles size={10} /> : null}
                {h.actor_name ?? "You"}
              </span>
              <span className="rf-history-label">{h.label}</span>
              <span className="rf-mono-val">r{h.revision}</span>
            </button>
          ))}
        </div>
      )}

      {/* COMMENTS & REVIEW TAB */}
      {tab === "comments" && (
        <div className="rf-dock-chat-wrap">
          <div className="rf-dock-scroll">
            {comments.map((c) => (
              <div key={c.id} className={`rf-comment-card ${c.resolved ? "is-resolved" : ""}`}>
                <div className="rf-comment-head">
                  <button type="button" className="rf-tc-link" onClick={() => seek(c.time_us)}>
                    {formatSmpteTimecode(c.time_us, fps)}
                  </button>
                  <span className={`rf-actor-tag ${c.author_kind === "agent" ? "is-agent" : "is-human"}`}>
                    {c.author_name}
                  </span>
                  <button type="button" className="rf-resolve-btn" onClick={() => toggleResolveComment(c.id)}>
                    {c.resolved ? "Reopen" : "Resolve"}
                  </button>
                </div>
                <div className="rf-comment-body">{c.text}</div>
                {c.replies.map((r) => (
                  <div key={r.id} className="rf-comment-reply">
                    <strong>{r.author_name}:</strong> {r.text}
                  </div>
                ))}
                {!c.resolved && (
                  <form
                    className="rf-reply-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const val = replyDrafts[c.id] ?? "";
                      if (!val.trim()) return;
                      replyComment(c.id, val);
                      setReplyDrafts((p) => ({ ...p, [c.id]: "" }));
                    }}
                  >
                    <input
                      className="rf-reply-input"
                      placeholder="Reply..."
                      value={replyDrafts[c.id] ?? ""}
                      onChange={(e) => setReplyDrafts((p) => ({ ...p, [c.id]: e.target.value }))}
                    />
                  </form>
                )}
              </div>
            ))}
          </div>

          <form
            className="rf-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (!commentDraft.trim()) return;
              addComment(playheadUs, commentDraft);
              setCommentDraft("");
            }}
          >
            <div className="rf-composer-row">
              <input
                className="rf-input"
                placeholder={`Pin comment at ${formatSmpteTimecode(playheadUs, fps)}...`}
                value={commentDraft}
                onChange={(e) => setCommentDraft(e.target.value)}
              />
              <Button variant="primary" size="sm" type="submit" disabled={!commentDraft.trim()}>
                Pin
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* AGENT LOCKS TAB */}
      {tab === "locks" && (
        <div className="rf-dock-scroll">
          <div className="rf-dock-hint">
            Locked tracks, clips, and ranges are visible to agents in their MCP context and enforced by the Command Bus.
          </div>
          {project?.in_point_us != null && project?.out_point_us != null && (
            <Button
              variant="secondary"
              size="sm"
              className="rf-full-btn"
              onClick={() =>
                addLock({
                  scope: "range",
                  start_us: project.in_point_us!,
                  end_us: project.out_point_us!,
                  owner_name: "You",
                  reason: `Locked In/Out (${formatSmpteTimecode(project.in_point_us!, fps)}–${formatSmpteTimecode(project.out_point_us!, fps)})`,
                })
              }
            >
              <Shield size={13} /> Lock Current In/Out Range
            </Button>
          )}
          {locks.map((l) => (
            <div key={l.id} className="rf-lock-card">
              <div className="rf-lock-info">
                <div className="rf-lock-title">{l.reason}</div>
                <div className="rf-muted-text">
                  Scope: {l.scope} · Owner: {l.owner_name}
                </div>
              </div>
              <IconButton label="Remove lock" size="xs" variant="danger" onClick={() => removeLock(l.id)}>
                <Trash2 size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
};
