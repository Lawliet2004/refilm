import { CutAssist } from "./StudioIcons";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import React from "react";
import { useStudioStore } from "../../store/useStudioStore";

export const ToastStack: React.FC = () => {
  const toasts = useStudioStore((s) => s.toasts);
  const dismissToast = useStudioStore((s) => s.dismissToast);
  const stackClass = "rf-toast-stack";
  return (
    <div className={stackClass} role="region" aria-label="Notifications" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`rf-toast rf-toast--${t.kind}`}>
          <span className="rf-toast-icon">
            {t.kind === "success" ? (
              <CheckCircle2 size={15} strokeWidth={1.6} />
            ) : t.kind === "warn" ? (
              <AlertTriangle size={15} strokeWidth={1.6} />
            ) : t.kind === "error" ? (
              <XCircle size={15} strokeWidth={1.6} />
            ) : t.kind === "agent" ? (
              <CutAssist size={15} strokeWidth={1.6} />
            ) : (
              <Info size={15} strokeWidth={1.6} />
            )}
          </span>
          <div className="rf-toast-body">
            <div className="rf-toast-title">{t.title}</div>
            {t.detail && <div className="rf-toast-detail">{t.detail}</div>}
          </div>
          {t.action_label && t.on_action && (
            <button
              type="button"
              className="rf-toast-action"
              onClick={() => {
                t.on_action?.();
                dismissToast(t.id);
              }}
            >
              {t.action_label}
            </button>
          )}
          <button
            type="button"
            className="rf-toast-close"
            onClick={() => dismissToast(t.id)}
            aria-label="Dismiss notification"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
};
