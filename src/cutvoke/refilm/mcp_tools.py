"""ReFilm high-level MCP tool suite (compact 24-tool starter surface + progressive discovery).

Wraps CutVoke's EditService, SQLite store, and RenderService with:
- SessionLog (append-only session.json op-log + rollback snapshots + draft sessions)
- Phase 1: project_open, project_state, project_undo, project_redo, acquire_lease,
  release_lease, propose_edit_session, media_import, probe_media, extract_waveform,
  timeline_edit, list_operations, describe_operation
- Phase 2: audio_clean, audio_normalize_and_duck, transcribe_verbatim,
  plan_smart_cuts, apply_cut_plan
- Phase 3: color_grade, render_preview_grid, export_video, verify_export
- Phase 4: remotion_render_overlay, translate_captions, export_interchange
"""

from __future__ import annotations

import uuid
from fractions import Fraction
from pathlib import Path
from typing import Any, Optional

from cutvoke.domain.protocol import Actor, Command, ErrorCode
from cutvoke.domain.rational import Rational
from cutvoke.editing.service import EditError, EditService
from cutvoke.refilm.media_probe import extract_waveform, probe_media
from cutvoke.refilm.session_log import SessionLog


def _schema(name: str, description: str, properties: dict[str, Any], required: tuple[str, ...] = ()) -> dict[str, Any]:
    return {
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": list(required),
            "additionalProperties": True,
        },
    }


REFILM_TOOLS: list[dict[str, Any]] = [
    _schema(
        "project_open",
        "Open an existing project by projectId or create a new 9:16 / 16:9 project.",
        {
            "projectId": {"type": "string"},
            "name": {"type": "string"},
            "aspect": {"type": "string", "enum": ["16:9", "9:16", "custom"], "default": "16:9"},
            "width": {"type": "integer", "minimum": 16},
            "height": {"type": "integer", "minimum": 16},
            "fps": {"type": "number", "exclusiveMinimum": 0, "default": 30},
            "createIfMissing": {"type": "boolean", "default": True},
        },
    ),
    _schema(
        "project_state",
        "Return current project timeline state, tracks, clips, revision, active lease, and recent session.json op-log.",
        {
            "projectId": {"type": "string"},
            "includeFullTimeline": {"type": "boolean", "default": False},
            "historyLimit": {"type": "integer", "minimum": 1, "maximum": 100, "default": 20},
        },
        ("projectId",),
    ),
    _schema(
        "project_undo",
        "Undo the latest timeline mutation and record the undo in session.json.",
        {
            "projectId": {"type": "string"},
            "expectedRevision": {"type": "string"},
            "editLeaseId": {"type": "string"},
        },
        ("projectId",),
    ),
    _schema(
        "project_redo",
        "Redo the most recently undone timeline mutation and record it in session.json.",
        {
            "projectId": {"type": "string"},
            "expectedRevision": {"type": "string"},
            "editLeaseId": {"type": "string"},
        },
        ("projectId",),
    ),
    _schema(
        "acquire_lease",
        "Acquire or renew an explicit editing lease so the agent and human editor never collide.",
        {
            "projectId": {"type": "string"},
            "owner": {"type": "string", "default": "agent"},
            "leaseId": {"type": "string"},
            "ttlSeconds": {"type": "integer", "minimum": 5, "maximum": 3600, "default": 120},
        },
        ("projectId",),
    ),
    _schema(
        "release_lease",
        "Release an active editing lease for human takeover.",
        {
            "projectId": {"type": "string"},
            "leaseId": {"type": "string"},
        },
        ("projectId", "leaseId"),
    ),
    _schema(
        "propose_edit_session",
        "Create, approve, reject, or list draft edit sessions for human-in-the-loop review before mutating the timeline.",
        {
            "projectId": {"type": "string"},
            "action": {"type": "string", "enum": ["propose", "approve", "reject", "list"], "default": "propose"},
            "sessionId": {"type": "string"},
            "description": {"type": "string"},
            "operations": {"type": "array", "items": {"type": "object"}},
            "actor": {"type": "string", "default": "agent"},
            "editLeaseId": {"type": "string"},
        },
        ("projectId",),
    ),
    _schema(
        "probe_media",
        "Run ffprobe on a local media file and return exact width, height, fps, duration, pix_fmt, audio_channels, and sample_rate.",
        {"path": {"type": "string"}},
        ("path",),
    ),
    _schema(
        "extract_waveform",
        "Extract normalized peak/RMS waveform bins from an audio or video file.",
        {
            "path": {"type": "string"},
            "bins": {"type": "integer", "minimum": 1, "maximum": 4000, "default": 200},
        },
        ("path",),
    ),
    _schema(
        "timeline_edit",
        "Apply transactional batch timeline edits (insert, trim, split, ripple_delete, move, speed, xfade) with automatic rollback snapshot and session.json logging.",
        {
            "projectId": {"type": "string"},
            "operations": {"type": "array", "items": {"type": "object"}, "minItems": 1},
            "expectedRevision": {"type": "string"},
            "editLeaseId": {"type": "string"},
            "actor": {"type": "string", "default": "agent"},
        },
        ("projectId", "operations"),
    ),
    _schema(
        "audio_clean",
        "Run 48 kHz delay-compensated audio denoising (DeepFilterNet3 -D --pf, optional ClearerVoice-Studio mode, or FFmpeg afftdn fallback) into project cache.",
        {
            "projectId": {"type": "string"},
            "inputPath": {"type": "string"},
            "mode": {"type": "string", "enum": ["deepfilter", "clearervoice", "auto"], "default": "auto"},
            "outputName": {"type": "string"},
        },
        ("projectId", "inputPath"),
    ),
    _schema(
        "audio_normalize_and_duck",
        "Apply two-pass linear EBU R128 loudness normalization (-14 or -16 LUFS) and optional sidechaincompress music ducking (loudnorm always last).",
        {
            "projectId": {"type": "string"},
            "voicePath": {"type": "string"},
            "musicPath": {"type": "string"},
            "targetLufs": {"type": "number", "default": -14.0},
            "truePeak": {"type": "number", "default": -1.5},
            "lra": {"type": "number", "default": 11.0},
            "duckThreshold": {"type": "number", "default": 0.03},
            "duckRatio": {"type": "number", "default": 8.0},
            "duckAttackMs": {"type": "number", "default": 20.0},
            "duckReleaseMs": {"type": "number", "default": 500.0},
            "outputName": {"type": "string"},
        },
        ("projectId", "voicePath"),
    ),
    _schema(
        "transcribe_verbatim",
        "Pre-segment speech with Silero VAD and transcribe independently (condition_on_previous_text=False) with word timestamps and ASR confidence signals.",
        {
            "projectId": {"type": "string"},
            "inputPath": {"type": "string"},
            "modelSize": {"type": "string", "default": "base"},
            "language": {"type": "string"},
            "verbatimDisfluencies": {"type": "boolean", "default": True},
        },
        ("projectId", "inputPath"),
    ),
    _schema(
        "plan_smart_cuts",
        "Generate an auditable cut_plan.json flagging long silences, fillers (um/uh), low-confidence gibberish, and repeated takes (keeping cleanest final take).",
        {
            "projectId": {"type": "string"},
            "transcript": {"type": "object"},
            "transcriptPath": {"type": "string"},
            "minSilenceSec": {"type": "number", "default": 0.6},
            "retakeSimilarity": {"type": "number", "default": 0.65},
            "dryRun": {"type": "boolean", "default": True},
        },
        ("projectId",),
    ),
    _schema(
        "apply_cut_plan",
        "Apply a cut_plan.json non-destructively onto the project timeline with 20-40 ms audio crossfades and rollback snapshot.",
        {
            "projectId": {"type": "string"},
            "cutPlanPath": {"type": "string"},
            "cutPlan": {"type": "object"},
            "sourcePath": {"type": "string"},
            "assetId": {"type": "string"},
            "crossfadeMs": {"type": "number", "minimum": 0, "maximum": 100, "default": 30.0},
            "dryRun": {"type": "boolean", "default": False},
            "editLeaseId": {"type": "string"},
        },
        ("projectId",),
    ),
    _schema(
        "color_grade",
        "Apply typed color grading (lut3d tetrahedral, eq, curves, colorbalance pl=1) or bundled open-source .cube LUT presets to a clip or media file.",
        {
            "projectId": {"type": "string"},
            "inputPath": {"type": "string"},
            "clipId": {"type": "string"},
            "lutPreset": {"type": "string"},
            "lutPath": {"type": "string"},
            "eq": {"type": "object"},
            "curves": {"type": "object"},
            "colorbalance": {"type": "object"},
            "listPresets": {"type": "boolean", "default": False},
        },
        ("projectId",),
    ),
    _schema(
        "remotion_render_overlay",
        "Render a transparent 9:16 or 16:9 Remotion motion graphic, lower third, callout, or 2-line mobile-safe word-highlighted caption overlay (ProRes 4444 or VP9 alpha) onto an upper track.",
        {
            "projectId": {"type": "string"},
            "template": {"type": "string", "enum": ["shorts_captions", "lower_third", "callout"], "default": "shorts_captions"},
            "aspect": {"type": "string", "enum": ["9:16", "16:9"], "default": "9:16"},
            "props": {"type": "object"},
            "codec": {"type": "string", "enum": ["prores4444", "vp9"], "default": "prores4444"},
            "durationSec": {"type": "number", "default": 5.0},
            "fps": {"type": "integer", "default": 30},
            "attachToTimeline": {"type": "boolean", "default": True},
            "timelineStart": {"type": "number", "default": 0.0},
        },
        ("projectId",),
    ),
    _schema(
        "translate_captions",
        "Translate transcript/captions with reading-speed and max-chars-per-line constraints, exporting .srt and Remotion caption JSON plus optional voiceover alignment metadata.",
        {
            "projectId": {"type": "string"},
            "captions": {"type": "array", "items": {"type": "object"}},
            "targetLanguage": {"type": "string", "default": "en"},
            "translations": {"type": "array", "items": {"type": "string"}},
            "aspect": {"type": "string", "enum": ["9:16", "16:9"], "default": "9:16"},
            "maxCharsPerLine": {"type": "integer"},
            "maxCps": {"type": "number", "default": 20.0},
            "voiceoverPath": {"type": "string"},
        },
        ("projectId", "captions"),
    ),
    _schema(
        "render_preview_grid",
        "Render a 4x4 PNG contact sheet (MCP ImageContent) around cut points, xfade midpoints, color-graded frames, or 9:16 safe-zone overlays, with optional before/after diff.",
        {
            "projectId": {"type": "string"},
            "inputPath": {"type": "string"},
            "comparePath": {"type": "string"},
            "timestamps": {"type": "array", "items": {"type": "number"}},
            "cols": {"type": "integer", "minimum": 1, "maximum": 6, "default": 4},
            "rows": {"type": "integer", "minimum": 1, "maximum": 6, "default": 4},
            "tileWidth": {"type": "integer", "minimum": 160, "maximum": 640, "default": 320},
            "safeZone9x16": {"type": "boolean", "default": False},
        },
        ("projectId",),
    ),
    _schema(
        "export_video",
        "Export the project timeline (or a processed render graph) to MP4 with Linux HW encoder detection (NVENC/VA-API) and libx264 fallback.",
        {
            "projectId": {"type": "string"},
            "outPath": {"type": "string"},
            "quality": {"type": "string", "enum": ["high", "medium", "low"], "default": "high"},
            "aspect": {"type": "string", "enum": ["project", "16:9", "9:16"], "default": "project"},
            "overwrite": {"type": "boolean", "default": True},
            "asyncJob": {"type": "boolean", "default": False},
        },
        ("projectId", "outPath"),
    ),
    _schema(
        "verify_export",
        "Post-render QC gate running ffprobe, full decode (-f null -), loudness/peak audit, and black/freeze-frame detection.",
        {
            "path": {"type": "string"},
            "expectedWidth": {"type": "integer"},
            "expectedHeight": {"type": "integer"},
            "expectedFps": {"type": "number"},
            "expectedDuration": {"type": "number"},
            "durationToleranceSec": {"type": "number", "default": 0.1},
            "targetLufs": {"type": "number"},
            "lufsToleranceDb": {"type": "number", "default": 1.5},
            "checkBlackFreeze": {"type": "boolean", "default": True},
        },
        ("path",),
    ),
    _schema(
        "export_interchange",
        "Export the project timeline to OpenTimelineIO (.otio), Final Cut Pro XML 1.10 (.fcpxml), or SubRip (.srt).",
        {
            "projectId": {"type": "string"},
            "format": {"type": "string", "enum": ["otio", "fcpxml", "srt"], "default": "otio"},
            "outPath": {"type": "string"},
            "overwrite": {"type": "boolean", "default": True},
        },
        ("projectId", "format"),
    ),
    _schema(
        "list_operations",
        "Progressive disclosure catalog: list all available ReFilm tools and underlying CutVoke timeline commands.",
        {"query": {"type": "string"}},
    ),
    _schema(
        "describe_operation",
        "Return the exact JSON input schema for any ReFilm tool or CutVoke timeline command.",
        {"name": {"type": "string"}},
        ("name",),
    ),
]

REFILM_TOOL_NAMES = {t["name"] for t in REFILM_TOOLS}


def _to_rat_str(seconds: float) -> dict[str, str]:
    frac = Fraction(str(seconds)).limit_denominator(1_000_000)
    return {"num": str(frac.numerator), "den": str(frac.denominator)}


class RefilmToolRouter:
    """Executes ReFilm high-level MCP tools against a shared CutVoke MCPServer."""

    def __init__(self, mcp_server: Any) -> None:
        self.mcp = mcp_server
        self.service: EditService = mcp_server.service
        media_dir = mcp_server._media_directory()
        self.session_log = SessionLog(Path(media_dir).parent / "refilm_cache")

    def call(self, name: str, args: dict[str, Any]) -> dict[str, Any]:
        handler = getattr(self, f"_tool_{name}", None)
        if handler is None:
            return {"ok": False, "error": {"code": "UNKNOWN_TOOL", "message": f"Unknown ReFilm tool: {name}"}}
        return handler(args)

    # ------------------------------------------------------------------
    # Phase 1: Project, Leases, Draft Sessions, Media Probe, Timeline Edit
    # ------------------------------------------------------------------

    def _tool_project_open(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a.get("projectId") or ""
        if pid:
            try:
                proj = self.service.get_project(pid)
                return {
                    "ok": True,
                    "created": False,
                    "projectId": proj.project_id,
                    "revision": proj.revision,
                    "width": proj.sequence.width,
                    "height": proj.sequence.height,
                    "fps": proj.sequence.fps.to_json(),
                }
            except EditError:
                if not a.get("createIfMissing", True):
                    raise
        else:
            pid = f"refilm_{uuid.uuid4().hex[:8]}"

        aspect = a.get("aspect", "16:9")
        if aspect == "9:16":
            default_w, default_h = 1080, 1920
        else:
            default_w, default_h = 1920, 1080
        width = int(a.get("width") or default_w)
        height = int(a.get("height") or default_h)
        fps_raw = float(a.get("fps") or 30)
        frac = Fraction(str(fps_raw)).limit_denominator(1_000_000)
        fps = Rational.of(30000, 1001) if abs(fps_raw - 29.97) < 0.01 else Rational.of(frac.numerator, frac.denominator)
        proj = self.service.create_project(pid, width=width, height=height, fps=fps, name_hint=a.get("name", ""))
        self.session_log.record_operation(
            proj.project_id,
            tool="project_open",
            actor="agent",
            before_revision="none",
            after_revision=proj.revision,
            summary=f"Created project {proj.project_id} ({width}x{height}@{fps_raw}fps)",
            params={"width": width, "height": height, "fps": fps_raw, "aspect": aspect},
        )
        return {
            "ok": True,
            "created": True,
            "projectId": proj.project_id,
            "revision": proj.revision,
            "width": proj.sequence.width,
            "height": proj.sequence.height,
            "fps": proj.sequence.fps.to_json(),
        }

    def _tool_project_state(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a["projectId"]
        proj = self.service.get_project(pid)
        summary = self.service.project_summary(pid)
        res: dict[str, Any] = {
            "ok": True,
            "projectId": pid,
            "revision": proj.revision,
            "summary": summary,
            "sessionLog": self.session_log.get_history(pid, limit=int(a.get("historyLimit", 20))),
            "draftSessions": self.session_log.list_drafts(pid),
        }
        if a.get("includeFullTimeline"):
            res["project"] = proj.to_dict()
        return res

    def _tool_project_undo(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a["projectId"]
        proj = self.service.get_project(pid)
        rev = a.get("expectedRevision") or proj.revision
        cmd = Command(
            type="history.undo",
            payload={},
            project_id=pid,
            expected_revision=rev,
            actor=Actor("mcp", "agent"),
            edit_lease_id=a.get("editLeaseId", ""),
        )
        result = self.service.execute(cmd)
        new_proj = self.service.get_project(pid)
        self.session_log.record_operation(
            pid,
            tool="project_undo",
            actor="agent",
            before_revision=rev,
            after_revision=new_proj.revision,
            summary="Undo last timeline operation",
        )
        return {"ok": True, "revision": new_proj.revision, **result.to_dict()}

    def _tool_project_redo(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a["projectId"]
        proj = self.service.get_project(pid)
        rev = a.get("expectedRevision") or proj.revision
        cmd = Command(
            type="history.redo",
            payload={},
            project_id=pid,
            expected_revision=rev,
            actor=Actor("mcp", "agent"),
            edit_lease_id=a.get("editLeaseId", ""),
        )
        result = self.service.execute(cmd)
        new_proj = self.service.get_project(pid)
        self.session_log.record_operation(
            pid,
            tool="project_redo",
            actor="agent",
            before_revision=rev,
            after_revision=new_proj.revision,
            summary="Redo last undone timeline operation",
        )
        return {"ok": True, "revision": new_proj.revision, **result.to_dict()}

    def _tool_acquire_lease(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a["projectId"]
        lease = self.service.acquire_edit_lease(
            pid,
            owner=a.get("owner", "agent"),
            lease_id=a.get("leaseId", ""),
            ttl_seconds=int(a.get("ttlSeconds", 120)),
        )
        return {"ok": True, "locked": True, "lease": lease}

    def _tool_release_lease(self, a: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True, **self.service.release_edit_lease_status(a["projectId"], a["leaseId"])}

    def _tool_propose_edit_session(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a["projectId"]
        action = a.get("action", "propose")
        if action == "list":
            return {"ok": True, "draftSessions": self.session_log.list_drafts(pid)}
        if action == "propose":
            proj = self.service.get_project(pid)
            draft = self.session_log.propose_session(
                pid,
                actor=a.get("actor", "agent"),
                base_revision=proj.revision,
                description=a.get("description", "Proposed agent edit session"),
                operations=list(a.get("operations") or []),
                lease_id=a.get("editLeaseId"),
            )
            return {"ok": True, "draft": draft}
        sid = a.get("sessionId", "")
        if not sid:
            raise EditError(ErrorCode.INVALID_ARGUMENT, "sessionId is required for approve/reject")
        draft = self.session_log.get_draft(pid, sid)
        if not draft:
            raise EditError(ErrorCode.INVALID_ARGUMENT, f"Draft session not found: {sid}")
        if action == "reject":
            updated = self.session_log.update_draft_status(pid, sid, "rejected", reviewer=a.get("actor", "human"))
            return {"ok": True, "draft": updated}
        if action == "approve":
            ops = draft.get("operations") or []
            apply_res = self._tool_timeline_edit({
                "projectId": pid,
                "operations": ops,
                "editLeaseId": a.get("editLeaseId") or draft.get("leaseId") or "",
                "actor": f"approved:{draft.get('actor', 'agent')}",
            })
            updated = self.session_log.update_draft_status(
                pid, sid, "approved", reviewer=a.get("actor", "human"), result=apply_res
            )
            return {"ok": True, "draft": updated, "applied": apply_res}
        raise EditError(ErrorCode.INVALID_ARGUMENT, f"Unknown propose_edit_session action: {action}")

    def _tool_probe_media(self, a: dict[str, Any]) -> dict[str, Any]:
        meta = probe_media(a["path"])
        return {"ok": True, "media": meta.to_dict()}

    def _tool_extract_waveform(self, a: dict[str, Any]) -> dict[str, Any]:
        wf = extract_waveform(a["path"], bins=int(a.get("bins", 200)))
        return {"ok": True, "waveform": wf}

    def _tool_timeline_edit(self, a: dict[str, Any]) -> dict[str, Any]:
        pid = a["projectId"]
        ops = a.get("operations") or []
        if not ops:
            raise EditError(ErrorCode.INVALID_ARGUMENT, "operations must be a non-empty list")

        proj = self.service.get_project(pid)
        before_rev = a.get("expectedRevision") or proj.revision
        snapshot_before = proj.to_dict()
        lease_id = a.get("editLeaseId", "")
        actor_name = str(a.get("actor") or "agent")[:200]

        # Ensure a default video track exists if an insert op doesn't specify trackId.
        default_track_id = None
        if proj.sequence.tracks:
            default_track_id = getattr(proj.sequence.tracks[0], "id", None) or getattr(proj.sequence.tracks[0], "track_id", None)

        sub_commands: list[dict[str, Any]] = []
        xfade_specs: list[dict[str, Any]] = []
        for op in ops:
            kind = op.get("op") or op.get("type")
            if kind == "insert":
                payload: dict[str, Any] = {}
                if op.get("trackId"):
                    payload["trackId"] = op["trackId"]
                elif default_track_id:
                    payload["trackId"] = default_track_id
                else:
                    default_track_id = "v1"
                    sub_commands.append({
                        "type": "track.add",
                        "payload": {"kind": op.get("trackKind", "video"), "trackId": default_track_id},
                    })
                    payload["trackId"] = default_track_id
                if op.get("assetId"):
                    payload["assetId"] = op["assetId"]
                if op.get("sourcePath"):
                    payload["sourcePath"] = str(Path(op["sourcePath"]).expanduser().resolve())
                if op.get("clipId"):
                    payload["clipId"] = op["clipId"]
                if op.get("sourceStart") is not None:
                    payload["sourceStart"] = _to_rat_str(float(op["sourceStart"]))
                if op.get("timelineStart") is not None:
                    payload["timelineStart"] = _to_rat_str(float(op["timelineStart"]))
                if op.get("timelineEnd") is not None:
                    payload["timelineEnd"] = _to_rat_str(float(op["timelineEnd"]))
                elif op.get("duration") is not None:
                    start_s = float(op.get("timelineStart") or 0.0)
                    payload["timelineEnd"] = _to_rat_str(start_s + float(op["duration"]))
                sub_commands.append({"type": "clip.insert", "payload": payload})
            elif kind == "trim":
                payload = {"clipId": op["clipId"]}
                if op.get("timelineStart") is not None:
                    payload["timelineStart"] = _to_rat_str(float(op["timelineStart"]))
                if op.get("timelineEnd") is not None:
                    payload["timelineEnd"] = _to_rat_str(float(op["timelineEnd"]))
                if op.get("sourceStart") is not None:
                    payload["sourceStart"] = _to_rat_str(float(op["sourceStart"]))
                sub_commands.append({"type": "clip.trim", "payload": payload})
            elif kind == "split":
                sub_commands.append({"type": "clip.split", "payload": {
                    "clipId": op["clipId"],
                    "at": _to_rat_str(float(op["at"])),
                }})
            elif kind == "ripple_delete":
                sub_commands.append({"type": "clip.rippleDelete", "payload": {
                    "clipId": op["clipId"],
                    **({"scope": op["scope"]} if op.get("scope") else {}),
                }})
            elif kind == "remove":
                sub_commands.append({"type": "clip.remove", "payload": {"clipId": op["clipId"]}})
            elif kind == "move":
                payload = {"clipId": op["clipId"], "timelineStart": _to_rat_str(float(op["timelineStart"]))}
                if op.get("trackId"):
                    payload["trackId"] = op["trackId"]
                sub_commands.append({"type": "clip.move", "payload": payload})
            elif kind == "speed":
                sub_commands.append({"type": "clip.speed", "payload": {
                    "clipId": op["clipId"],
                    "speed": float(op["speed"]),
                    "preservePitch": bool(op.get("preservePitch", True)),
                }})
            elif kind == "audio":
                payload = {"clipId": op["clipId"]}
                for k in ("volume", "fadeIn", "fadeOut", "pitch"):
                    if op.get(k) is not None:
                        payload[k] = float(op[k])
                sub_commands.append({"type": "clip.audio", "payload": payload})
            elif kind == "xfade":
                # Validated xfade transition (also handled by color_and_transitions in Phase 3)
                from cutvoke.refilm.color_and_transitions import validate_xfade_offset
                clip1_dur = float(op["clip1Duration"])
                trans_dur = float(op["duration"])
                offset = float(op["offset"])
                validate_xfade_offset(clip1_dur, trans_dur, offset)
                xfade_specs.append({
                    "transition": op.get("transition", "fade"),
                    "duration": trans_dur,
                    "offset": offset,
                    "clip1Duration": clip1_dur,
                })
                if op.get("clipId"):
                    sub_commands.append({"type": "effect.add", "payload": {
                        "targetId": op["clipId"],
                        "effectId": op.get("effectId", "transition.dissolve"),
                        "params": {"duration": trans_dur},
                    }})
            elif kind and "." in kind:
                # Pass-through for any native CutVoke command type
                sub_commands.append({"type": kind, "payload": op.get("payload", {})})
            else:
                raise EditError(ErrorCode.INVALID_ARGUMENT, f"Unsupported timeline_edit operation: {kind}")

        cmd_result_dict: dict[str, Any] = {}
        if sub_commands:
            if len(sub_commands) == 1:
                cmd = Command(
                    type=sub_commands[0]["type"],
                    payload=sub_commands[0]["payload"],
                    project_id=pid,
                    expected_revision=before_rev,
                    actor=Actor("mcp", actor_name),
                    edit_lease_id=lease_id,
                )
            else:
                cmd = Command(
                    type="edit.batch",
                    payload={"commands": sub_commands},
                    project_id=pid,
                    expected_revision=before_rev,
                    actor=Actor("mcp", actor_name),
                    edit_lease_id=lease_id,
                )
            res = self.service.execute(cmd)
            cmd_result_dict = res.to_dict()

        after_proj = self.service.get_project(pid)
        op_entry = self.session_log.record_operation(
            pid,
            tool="timeline_edit",
            actor=actor_name,
            before_revision=before_rev,
            after_revision=after_proj.revision,
            summary=f"Applied {len(ops)} timeline operation(s)",
            params={"operations": ops},
            snapshot_before=snapshot_before,
        )
        return {
            "ok": True,
            "projectId": pid,
            "beforeRevision": before_rev,
            "revision": after_proj.revision,
            "operationCount": len(ops),
            "xfadeValidated": xfade_specs,
            "sessionOp": op_entry,
            **cmd_result_dict,
        }

    # ------------------------------------------------------------------
    # Progressive Tool Discovery (KinoCut pattern)
    # ------------------------------------------------------------------

    def _tool_list_operations(self, a: dict[str, Any]) -> dict[str, Any]:
        query = (a.get("query") or "").strip().lower()
        refilm_ops = [
            {"name": t["name"], "category": "refilm", "description": t["description"]}
            for t in REFILM_TOOLS
            if not query or query in t["name"].lower() or query in t["description"].lower()
        ]
        cutvoke_cmds = [
            {"name": c.get("type") or c.get("name"), "category": "cutvoke_command",
             "description": c.get("description", "")}
            for c in self.service.command_catalog()
            if not query or query in str(c.get("type", "")).lower() or query in str(c.get("description", "")).lower()
        ]
        return {
            "ok": True,
            "refilmTools": refilm_ops,
            "cutvokeCommands": cutvoke_cmds,
            "total": len(refilm_ops) + len(cutvoke_cmds),
        }

    def _tool_describe_operation(self, a: dict[str, Any]) -> dict[str, Any]:
        target = a["name"]
        for t in REFILM_TOOLS:
            if t["name"] == target:
                return {"ok": True, "kind": "refilm_tool", "schema": t}
        for c in self.service.command_catalog():
            if (c.get("type") or c.get("name")) == target:
                return {"ok": True, "kind": "cutvoke_command", "schema": c}
        return {"ok": False, "error": {"code": "NOT_FOUND", "message": f"Operation not found: {target}"}}

    # ------------------------------------------------------------------
    # Phase 2 / 3 / 4 Delegations (imported lazily so each phase stays modular)
    # ------------------------------------------------------------------

    def _tool_audio_clean(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.audio_pipeline import audio_clean
        cache_dir = self.session_log.cache_dir(a["projectId"], "audio")
        return {"ok": True, **audio_clean(
            a["inputPath"],
            cache_dir,
            mode=a.get("mode", "auto"),
            output_name=a.get("outputName"),
        )}

    def _tool_audio_normalize_and_duck(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.audio_pipeline import audio_normalize_and_duck
        cache_dir = self.session_log.cache_dir(a["projectId"], "audio")
        return {"ok": True, **audio_normalize_and_duck(
            a["voicePath"],
            cache_dir,
            music_path=a.get("musicPath"),
            target_lufs=float(a.get("targetLufs", -14.0)),
            true_peak=float(a.get("truePeak", -1.5)),
            lra=float(a.get("lra", 11.0)),
            duck_threshold=float(a.get("duckThreshold", 0.03)),
            duck_ratio=float(a.get("duckRatio", 8.0)),
            duck_attack_ms=float(a.get("duckAttackMs", 20.0)),
            duck_release_ms=float(a.get("duckReleaseMs", 500.0)),
            output_name=a.get("outputName"),
        )}

    def _tool_transcribe_verbatim(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.transcript_engine import transcribe_verbatim
        cache_dir = self.session_log.cache_dir(a["projectId"], "transcripts")
        return {"ok": True, **transcribe_verbatim(
            a["inputPath"],
            cache_dir,
            model_size=a.get("modelSize", "base"),
            language=a.get("language"),
            verbatim_disfluencies=bool(a.get("verbatimDisfluencies", True)),
        )}

    def _tool_plan_smart_cuts(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.transcript_engine import plan_smart_cuts
        cache_dir = self.session_log.cache_dir(a["projectId"], "cut_plans")
        return {"ok": True, **plan_smart_cuts(
            cache_dir,
            transcript=a.get("transcript"),
            transcript_path=a.get("transcriptPath"),
            min_silence_sec=float(a.get("minSilenceSec", 0.6)),
            retake_similarity=float(a.get("retakeSimilarity", 0.65)),
            dry_run=bool(a.get("dryRun", True)),
        )}

    def _tool_apply_cut_plan(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.transcript_engine import apply_cut_plan
        return {"ok": True, **apply_cut_plan(
            self,
            project_id=a["projectId"],
            cut_plan=a.get("cutPlan"),
            cut_plan_path=a.get("cutPlanPath"),
            source_path=a.get("sourcePath"),
            asset_id=a.get("assetId"),
            crossfade_ms=float(a.get("crossfadeMs", 30.0)),
            dry_run=bool(a.get("dryRun", False)),
            edit_lease_id=a.get("editLeaseId", ""),
        )}

    def _tool_color_grade(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.color_and_transitions import apply_color_grade, list_bundled_luts
        if a.get("listPresets"):
            return {"ok": True, "presets": list_bundled_luts()}
        cache_dir = self.session_log.cache_dir(a["projectId"], "graded")
        return {"ok": True, **apply_color_grade(
            a.get("inputPath"),
            cache_dir,
            lut_preset=a.get("lutPreset"),
            lut_path=a.get("lutPath"),
            eq=a.get("eq"),
            curves=a.get("curves"),
            colorbalance=a.get("colorbalance"),
        )}

    def _tool_render_preview_grid(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.visual_qa import render_preview_grid
        cache_dir = self.session_log.cache_dir(a["projectId"], "previews")
        res = render_preview_grid(
            a.get("inputPath"),
            cache_dir,
            compare_path=a.get("comparePath"),
            timestamps=a.get("timestamps"),
            cols=int(a.get("cols", 4)),
            rows=int(a.get("rows", 4)),
            tile_width=int(a.get("tileWidth", 320)),
            safe_zone_9x16=bool(a.get("safeZone9x16", False)),
        )
        return {"ok": True, **res}

    def _tool_export_video(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.visual_qa import export_project_video
        return {"ok": True, **export_project_video(
            self,
            project_id=a["projectId"],
            out_path=a["outPath"],
            quality=a.get("quality", "high"),
            aspect=a.get("aspect", "project"),
            overwrite=bool(a.get("overwrite", True)),
            async_job=bool(a.get("asyncJob", False)),
        )}

    def _tool_verify_export(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.visual_qa import verify_export
        return {"ok": True, **verify_export(
            a["path"],
            expected_width=a.get("expectedWidth"),
            expected_height=a.get("expectedHeight"),
            expected_fps=a.get("expectedFps"),
            expected_duration=a.get("expectedDuration"),
            duration_tolerance_sec=float(a.get("durationToleranceSec", 0.1)),
            target_lufs=a.get("targetLufs"),
            lufs_tolerance_db=float(a.get("lufsToleranceDb", 1.5)),
            check_black_freeze=bool(a.get("checkBlackFreeze", True)),
        )}

    def _tool_remotion_render_overlay(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.remotion_and_captions import remotion_render_overlay
        cache_dir = self.session_log.cache_dir(a["projectId"], "overlays")
        return {"ok": True, **remotion_render_overlay(
            self,
            project_id=a["projectId"],
            cache_dir=cache_dir,
            template=a.get("template", "shorts_captions"),
            aspect=a.get("aspect", "9:16"),
            props=a.get("props") or {},
            codec=a.get("codec", "prores4444"),
            duration_sec=float(a.get("durationSec", 5.0)),
            fps=int(a.get("fps", 30)),
            attach_to_timeline=bool(a.get("attachToTimeline", True)),
            timeline_start=float(a.get("timelineStart", 0.0)),
        )}

    def _tool_translate_captions(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.remotion_and_captions import translate_captions
        cache_dir = self.session_log.cache_dir(a["projectId"], "captions")
        return {"ok": True, **translate_captions(
            cache_dir,
            captions=a["captions"],
            target_language=a.get("targetLanguage", "en"),
            translations=a.get("translations"),
            aspect=a.get("aspect", "9:16"),
            max_chars_per_line=a.get("maxCharsPerLine"),
            max_cps=float(a.get("maxCps", 20.0)),
            voiceover_path=a.get("voiceoverPath"),
        )}

    def _tool_export_interchange(self, a: dict[str, Any]) -> dict[str, Any]:
        from cutvoke.refilm.remotion_and_captions import export_interchange
        cache_dir = self.session_log.cache_dir(a["projectId"], "interchange")
        return {"ok": True, **export_interchange(
            self.service,
            project_id=a["projectId"],
            fmt=a.get("format", "otio"),
            out_path=a.get("outPath"),
            cache_dir=cache_dir,
            overwrite=bool(a.get("overwrite", True)),
        )}
