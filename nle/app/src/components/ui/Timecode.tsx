import React, { useState } from "react";
import { formatSmpteTimecode, parseSmpteTimecode } from "../../types";

interface TimecodeProps {
  timeUs: number;
  fps?: number;
  editable?: boolean;
  accent?: boolean;
  onCommit?: (nextUs: number) => void;
  title?: string;
}

export const Timecode: React.FC<TimecodeProps> = ({
  timeUs,
  fps = 30,
  editable = true,
  accent = true,
  onCommit,
  title = "SMPTE Timecode (Click to edit)",
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const formatted = formatSmpteTimecode(timeUs, fps);

  if (editing && editable) {
    return (
      <input
        className="rf-timecode-input"
        value={draft}
        autoFocus
        aria-label="Edit SMPTE Timecode"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          const parsed = parseSmpteTimecode(draft, fps);
          if (parsed !== null && onCommit) onCommit(parsed);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            setEditing(false);
            const parsed = parseSmpteTimecode(draft, fps);
            if (parsed !== null && onCommit) onCommit(parsed);
          } else if (e.key === "Escape") {
            setEditing(false);
          }
        }}
      />
    );
  }

  return (
    <button
      type="button"
      className={`rf-timecode ${accent ? "is-accent" : ""} ${editable ? "is-editable" : ""}`}
      title={title}
      onClick={() => {
        if (!editable) return;
        setDraft(formatted);
        setEditing(true);
      }}
    >
      {formatted}
    </button>
  );
};
