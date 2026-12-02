import React from "react";
import { Captions, Scissors, Sparkles, Trash2 } from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";
import { formatSmpteTimecode } from "../../types";
import { Button, IconButton } from "../ui/Button";

export const CaptionsPanel: React.FC = () => {
  const project = useStudioStore((s) => s.project);
  const transcript = useStudioStore((s) => s.transcript);
  const playheadUs = useStudioStore((s) => s.playheadUs);
  const seek = useStudioStore((s) => s.seek);
  const deleteTranscriptSegment = useStudioStore((s) => s.deleteTranscriptSegment);
  const editTranscriptSegment = useStudioStore((s) => s.editTranscriptSegment);
  const sendAgentPrompt = useStudioStore((s) => s.sendAgentPrompt);
  const setAgentDockOpen = useStudioStore((s) => s.setAgentDockOpen);

  const fps = project?.settings.fps ?? 30;
  const fillerCount = transcript.filter((s) => s.has_filler && !s.deleted).length;

  return (
    <div className="rf-panel rf-captions-panel">
      <div className="rf-panel-subbar">
        <div className="rf-toolbar-group">
          <Captions size={14} strokeWidth={1.5} />
          <span className="rf-subbar-title">Text-Based Editing</span>
          {fillerCount > 0 && <span className="rf-warn-pill">{fillerCount} filler(s)</span>}
        </div>
        <div className="rf-toolbar-group">
          <Button
            variant="agent"
            size="xs"
            onClick={() => {
              setAgentDockOpen(true);
              sendAgentPrompt("Remove filler words and add synced captions");
            }}
          >
            <Sparkles size={12} /> Auto-Captions
          </Button>
        </div>
      </div>

      <div className="rf-transcript-list">
        {transcript.map((seg) => {
          const isCurrent = playheadUs >= seg.start_us && playheadUs <= seg.end_us;
          return (
            <div
              key={seg.id}
              className={`rf-transcript-row ${isCurrent ? "is-current" : ""} ${seg.deleted ? "is-deleted" : ""} ${
                seg.has_filler ? "is-filler" : ""
              }`}
              onClick={() => seek(seg.start_us)}
            >
              <div className="rf-transcript-meta">
                <span className="rf-speaker-tag">{seg.speaker}</span>
                <span className="rf-mono-val">{formatSmpteTimecode(seg.start_us, fps)}</span>
                {seg.has_filler && !seg.deleted && <span className="rf-filler-badge">Filler</span>}
                {!seg.deleted && (
                  <IconButton
                    label="Ripple-cut this segment from video"
                    size="xs"
                    variant="danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteTranscriptSegment(seg.id);
                    }}
                  >
                    {seg.has_filler ? <Scissors size={12} /> : <Trash2 size={12} />}
                  </IconButton>
                )}
              </div>
              {seg.deleted ? (
                <div className="rf-transcript-cut">Cut from timeline (ripple-deleted)</div>
              ) : (
                <textarea
                  className="rf-transcript-text"
                  rows={2}
                  value={seg.text}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => editTranscriptSegment(seg.id, e.target.value)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
