"""Append-only session.json operation log, atomic snapshots, and draft edit sessions.

Follows MakeMyClip's deterministic op-log pattern and OpenChatCut's draft-session
approval concept (MIT-clean implementation), layered cleanly over CutVoke's EditService.
"""

from __future__ import annotations

import copy
import json
import os
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write JSON atomically using a temp file + os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
    data = json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8")
    with tmp.open("wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


class SessionLog:
    """Project-scoped append-only operation log (`session.json`) with rollback snapshots
    and draft edit-session approval state."""

    def __init__(self, cache_root: Path) -> None:
        self.cache_root = Path(cache_root).resolve()
        self._lock = threading.RLock()

    def project_dir(self, project_id: str) -> Path:
        safe_id = "".join(ch if ch.isalnum() or ch in ("-", "_") else "_" for ch in project_id)
        return self.cache_root / "projects" / safe_id

    def session_path(self, project_id: str) -> Path:
        return self.project_dir(project_id) / "session.json"

    def cache_dir(self, project_id: str, subdir: str = "artifacts") -> Path:
        target = self.project_dir(project_id) / subdir
        target.mkdir(parents=True, exist_ok=True)
        return target

    def _load(self, project_id: str) -> dict[str, Any]:
        path = self.session_path(project_id)
        if not path.is_file():
            return {
                "schemaVersion": 1,
                "projectId": project_id,
                "createdAt": time.time(),
                "operations": [],
                "snapshots": {},
                "draftSessions": {},
            }
        return json.loads(path.read_text(encoding="utf-8"))

    def record_operation(
        self,
        project_id: str,
        *,
        tool: str,
        actor: str,
        before_revision: str,
        after_revision: str,
        summary: str,
        params: Optional[dict[str, Any]] = None,
        snapshot_before: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        with self._lock:
            doc = self._load(project_id)
            op_id = f"op-{uuid.uuid4().hex[:12]}"
            snap_id = None
            if snapshot_before is not None:
                snap_id = f"snap-{uuid.uuid4().hex[:12]}"
                doc["snapshots"][snap_id] = {
                    "snapshotId": snap_id,
                    "revision": before_revision,
                    "createdAt": time.time(),
                    "state": snapshot_before,
                }
            entry = {
                "opId": op_id,
                "seq": len(doc["operations"]) + 1,
                "timestamp": time.time(),
                "tool": tool,
                "actor": actor,
                "beforeRevision": before_revision,
                "afterRevision": after_revision,
                "summary": summary,
                "params": params or {},
                "snapshotId": snap_id,
            }
            doc["operations"].append(entry)
            _atomic_write_json(self.session_path(project_id), doc)
            return entry

    def get_history(self, project_id: str, *, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            doc = self._load(project_id)
            return list(doc["operations"][-max(1, limit):])

    def get_snapshot(self, project_id: str, snapshot_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            doc = self._load(project_id)
            return copy.deepcopy(doc["snapshots"].get(snapshot_id))

    # ------------------------------------------------------------------
    # Draft Edit Session Approval (propose / approve / reject)
    # ------------------------------------------------------------------

    def propose_session(
        self,
        project_id: str,
        *,
        actor: str,
        base_revision: str,
        description: str,
        operations: list[dict[str, Any]],
        lease_id: Optional[str] = None,
    ) -> dict[str, Any]:
        with self._lock:
            doc = self._load(project_id)
            session_id = f"draft-{uuid.uuid4().hex[:12]}"
            draft = {
                "sessionId": session_id,
                "projectId": project_id,
                "actor": actor,
                "baseRevision": base_revision,
                "description": description,
                "operations": operations,
                "leaseId": lease_id,
                "status": "pending_approval",
                "createdAt": time.time(),
                "updatedAt": time.time(),
            }
            doc["draftSessions"][session_id] = draft
            _atomic_write_json(self.session_path(project_id), doc)
            return copy.deepcopy(draft)

    def update_draft_status(
        self,
        project_id: str,
        session_id: str,
        status: str,
        *,
        reviewer: str = "human",
        result: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        with self._lock:
            doc = self._load(project_id)
            draft = doc["draftSessions"].get(session_id)
            if not draft:
                raise KeyError(f"Unknown draft session: {session_id}")
            draft["status"] = status
            draft["reviewer"] = reviewer
            draft["updatedAt"] = time.time()
            if result is not None:
                draft["result"] = result
            _atomic_write_json(self.session_path(project_id), doc)
            return copy.deepcopy(draft)

    def get_draft(self, project_id: str, session_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            doc = self._load(project_id)
            draft = doc["draftSessions"].get(session_id)
            return copy.deepcopy(draft) if draft else None

    def list_drafts(self, project_id: str) -> list[dict[str, Any]]:
        with self._lock:
            doc = self._load(project_id)
            return list(doc["draftSessions"].values())
