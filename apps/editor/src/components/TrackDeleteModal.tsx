import { useEffect, useRef, useState, type Dispatch } from "react";
import { createPortal } from "react-dom";
import { msg, tr, useLocale } from "../i18n";
import { deleteTrack } from "../store/clipEdit";
import { getLatestState } from "../store/actions";
import type { EditorAction, EditorState } from "../store/editor";
import type { Track } from "../types/api";

export function useTrackDelete(
  state: EditorState,
  dispatch: Dispatch<EditorAction>,
) {
  useLocale();
  const [pendingTrack, setPendingTrack] = useState<{ track: Track; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!pendingTrack || !dialog) return;
    const focus = document.activeElement as HTMLElement | null;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (focus?.isConnected) focus.focus();
    };
  }, [pendingTrack]);

  useEffect(() => {
    if (pendingTrack && state.editLock) setPendingTrack(null);
  }, [pendingTrack, state.editLock]);

  const requestDeleteTrack = (track: Track, label: string) => {
    const latest = getLatestState() || state;
    if (track.locked) {
      dispatch({ type: "STATUS_SET", severity: "warn", text: tr("请先解锁轨道后再删除") });
      return;
    }
    if (latest.editLock) {
      dispatch({
        type: "STATUS_SET",
        severity: "warn",
        text: msg("Agent {0} 正在编辑，页面暂时只读", latest.editLock.owner),
      });
      return;
    }
    if (track.clips.length === 0) {
      setBusy(true);
      void deleteTrack(dispatch, latest, track).finally(() => setBusy(false));
      return;
    }
    setPendingTrack({ track, label });
  };

  const confirmDelete = () => {
    if (!pendingTrack || busy) return;
    const target = pendingTrack.track;
    setBusy(true);
    void deleteTrack(dispatch, getLatestState() || state, target).finally(() => {
      setBusy(false);
      setPendingTrack(null);
    });
  };

  const confirmDialog = pendingTrack
    ? createPortal(
      <dialog
        ref={dialogRef}
        className="track-delete-dialog"
        aria-label={tr("确认删除轨道")}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) setPendingTrack(null);
        }}
      >
        <div className="track-delete-dialog__head">
          <h3 className="track-delete-dialog__title">{tr("确认删除轨道")}</h3>
        </div>
        <p className="track-delete-dialog__body">
          {tr(
            "轨道 {0} 中有 {1} 个片段。删除该轨道会同时删除其上的片段及关联图层，之后可通过 Ctrl/⌘ + Z 撤销。",
            pendingTrack.label,
            pendingTrack.track.clips.length,
          )}
        </p>
        <div className="track-delete-dialog__actions">
          <button
            type="button"
            className="cv-btn cv-btn--sm"
            disabled={busy}
            onClick={() => setPendingTrack(null)}
          >
            {tr("取消")}
          </button>
          <button
            type="button"
            className="cv-btn cv-btn--sm cv-btn--danger"
            disabled={busy}
            autoFocus
            onClick={confirmDelete}
          >
            {tr("删除轨道")}
          </button>
        </div>
      </dialog>,
      document.body,
    )
    : null;

  return { requestDeleteTrack, confirmDialog, deleting: busy };
}
