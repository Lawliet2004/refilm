import React from "react";
import { Film, Scissors, X } from "lucide-react";
import { PromptMentionChip } from "../../types";

interface ChipProps {
  chip: PromptMentionChip;
  onRemove?: (id: string) => void;
}

export const Chip: React.FC<ChipProps> = ({ chip, onRemove }) => {
  return (
    <span className="rf-chip">
      <span
        className="rf-chip-thumb"
        style={{ background: chip.swatch ?? "var(--clip-video-bg)" }}
        aria-hidden="true"
      >
        {chip.kind === "range" ? <Scissors size={10} /> : <Film size={10} />}
      </span>
      <span className="rf-chip-label">{chip.label}</span>
      <span className="rf-chip-tc">{chip.timecode}</span>
      {onRemove && (
        <button
          type="button"
          className="rf-chip-remove"
          onClick={() => onRemove(chip.id)}
          aria-label={`Remove ${chip.label}`}
        >
          <X size={11} />
        </button>
      )}
    </span>
  );
};
