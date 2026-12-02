import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Info, Sparkles, X, XCircle } from "lucide-react";
import { useStudioStore } from "../../store/useStudioStore";

export const ToastStack: React.FC = () => {
  const toasts = useStudioStore((s) => s.toasts);
  const dismissToast = useStudioStore((s) => s.dismissToast);

  return (
    <div className="rf-toast-stack" role="region" aria-label="Notifications" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
            className={`rf-toast rf-toast--${t.kind}`}
          >
            <span className="rf-toast-icon">
              {t.kind === "success" ? (
                <CheckCircle2 size={15} strokeWidth={1.6} />
              ) : t.kind === "warn" ? (
                <AlertTriangle size={15} strokeWidth={1.6} />
              ) : t.kind === "error" ? (
                <XCircle size={15} strokeWidth={1.6} />
              ) : t.kind === "agent" ? (
                <Sparkles size={15} strokeWidth={1.6} />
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
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
};
