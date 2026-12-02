import React, { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, CheckCheck, ChevronLeft, ChevronRight, Columns2, Sparkles, X } from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";
import { Button, IconButton } from "./Button";

export const ReviewBar: React.FC = () => {
  const proposals = useStudioStore((s) => s.proposals);
  const compareMode = useStudioStore((s) => s.compareMode);
  const setCompareMode = useStudioStore((s) => s.setCompareMode);
  const acceptProposalHunk = useStudioStore((s) => s.acceptProposalHunk);
  const rejectProposalHunk = useStudioStore((s) => s.rejectProposalHunk);
  const acceptAllProposalHunks = useStudioStore((s) => s.acceptAllProposalHunks);
  const rejectProposal = useStudioStore((s) => s.rejectProposal);
  const seek = useStudioStore((s) => s.seek);

  const [hunkIndex, setHunkIndex] = useState(0);

  const active = proposals[0];
  const pendingHunks = active ? active.hunks.filter((h) => h.status === "pending") : [];
  const safeIdx = pendingHunks.length > 0 ? Math.min(hunkIndex, pendingHunks.length - 1) : 0;
  const currentHunk = pendingHunks[safeIdx];

  const jumpHunk = (delta: number) => {
    if (pendingHunks.length === 0) return;
    const next = (safeIdx + delta + pendingHunks.length) % pendingHunks.length;
    setHunkIndex(next);
    seek(pendingHunks[next].start_us);
  };

  return (
    <AnimatePresence>
      {active && currentHunk && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ duration: 0.2, ease: [0.2, 0.85, 0.25, 1] }}
          className="rf-review-bar"
          role="region"
          aria-label="Agent Proposal Review"
        >
          <div className="rf-review-badge">
            <Sparkles size={13} strokeWidth={1.75} />
            <span>{active.agent_name} Proposal</span>
          </div>

          <div className="rf-review-hunk">
            <IconButton
              label="Previous proposed change"
              size="xs"
              onClick={() => jumpHunk(-1)}
              disabled={pendingHunks.length <= 1}
            >
              <ChevronLeft size={14} />
            </IconButton>
            <button
              type="button"
              className="rf-review-hunk-info"
              onClick={() => seek(currentHunk.start_us)}
              title="Jump playhead to this proposed change"
            >
              <span className="rf-review-count">
                {safeIdx + 1}/{pendingHunks.length}
              </span>
              <span className="rf-review-title">{currentHunk.title}</span>
            </button>
            <IconButton
              label="Next proposed change"
              size="xs"
              onClick={() => jumpHunk(1)}
              disabled={pendingHunks.length <= 1}
            >
              <ChevronRight size={14} />
            </IconButton>
          </div>

          <div className="rf-review-divider" />

          <Button
            variant="ghost"
            size="xs"
            active={compareMode === "before"}
            onClick={() => setCompareMode(compareMode === "after" ? "before" : "after")}
            tooltip="Toggle A/B comparison in Program Monitor"
          >
            <Columns2 size={13} strokeWidth={1.5} />
            Compare: {compareMode === "after" ? "Proposed (B)" : "Original (A)"}
          </Button>

          <div className="rf-review-actions">
            <Button
              variant="secondary"
              size="xs"
              onClick={() => rejectProposalHunk(active.id, currentHunk.id)}
              tooltip="Reject current hunk"
            >
              <X size={13} /> Reject
            </Button>
            <Button
              variant="agent"
              size="xs"
              onClick={() => acceptProposalHunk(active.id, currentHunk.id)}
              tooltip="Accept current hunk"
            >
              <Check size={13} /> Accept
            </Button>
            {pendingHunks.length > 1 && (
              <Button
                variant="primary"
                size="xs"
                onClick={() => acceptAllProposalHunks(active.id)}
                tooltip="Accept all hunks as one undoable step"
              >
                <CheckCheck size={13} /> Accept all ({pendingHunks.length})
              </Button>
            )}
            <IconButton
              label="Reject entire proposal"
              size="xs"
              variant="danger"
              onClick={() => rejectProposal(active.id)}
            >
              <X size={14} />
            </IconButton>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
