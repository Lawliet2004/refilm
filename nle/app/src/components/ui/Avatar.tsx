import React from "react";
import { Sparkles } from "lucide-react";
import { AgentStatus, Collaborator } from "../../types";
import { Tooltip } from "./Tooltip";

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: "Idle",
  reading: "Reading timeline",
  planning: "Planning edit",
  editing: "Editing",
  waiting_approval: "Waiting for approval",
  error: "Disconnected / Error",
};

interface AvatarProps {
  collaborator: Collaborator;
  size?: "sm" | "md";
  onClick?: () => void;
}

export const CollaboratorAvatar: React.FC<AvatarProps> = ({ collaborator, size = "sm", onClick }) => {
  const isAgent = collaborator.kind === "agent";
  const statusClass = !collaborator.connected
    ? "status-error"
    : collaborator.status === "waiting_approval"
    ? "status-warn"
    : collaborator.status === "reading" || collaborator.status === "planning" || collaborator.status === "editing"
    ? "status-active"
    : collaborator.status === "error"
    ? "status-error"
    : "status-idle";

  const tip = `${collaborator.name} · ${
    collaborator.connected ? collaborator.status_detail || STATUS_LABELS[collaborator.status] : "Disconnected"
  }`;

  return (
    <Tooltip label={tip}>
      <button
        type="button"
        onClick={onClick}
        className={`rf-avatar ${isAgent ? "rf-avatar--agent" : "rf-avatar--human"} rf-avatar--${size} ${
          !collaborator.connected ? "is-offline" : ""
        }`}
        aria-label={tip}
      >
        {isAgent ? (
          <span className="rf-avatar-inner">
            <Sparkles size={size === "sm" ? 11 : 13} strokeWidth={1.75} />
          </span>
        ) : (
          <span className="rf-avatar-inner">{collaborator.initials}</span>
        )}
        <span className={`rf-avatar-dot ${statusClass}`} />
      </button>
    </Tooltip>
  );
};
