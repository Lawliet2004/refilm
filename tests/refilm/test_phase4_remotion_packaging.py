"""Phase 4 end-to-end acceptance test: raw video -> clean audio -> smart cuts -> color grade ->
transparent Remotion overlay -> translated captions -> preview grid -> 9:16 & 16:9 verified exports + OTIO/FCPXML/SRT.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from cutvoke.editing.service import EditService
from cutvoke.interfaces.mcp_server import MCPServer
from cutvoke.storage.store import ProjectStore


def _make_raw_talking_head(path: Path, duration: float = 8.0) -> Path:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"testsrc2=size=1280x720:rate=30:duration={duration}",
            "-f", "lavfi", "-i", f"sine=frequency=240:sample_rate=48000:duration={duration}",
            "-f", "lavfi", "-i", f"anoisesrc=color=pink:amplitude=0.03:sample_rate=48000:duration={duration}",
            "-filter_complex", "[1:a]volume=0.25[v];[v][2:a]amix=inputs=2:normalize=0:duration=first[a]",
            "-map", "0:v", "-map", "[a]",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", "48000", "-ac", "2",
            str(path),
        ],
        check=True,
        timeout=30,
    )
    return path


def test_phase4_full_agentic_pipeline_and_dual_aspect_export(tmp_path: Path):
    raw_video = _make_raw_talking_head(tmp_path / "raw_talking_head.mp4", duration=8.0)
    store = ProjectStore(str(tmp_path / "p4.sqlite"))
    service = EditService(store=store)
    mcp = MCPServer(service=service, media_dir=str(tmp_path / "media"), compact=True)

    try:
        # 1. Open 16:9 project
        opened = mcp.call_tool("project_open", {"projectId": "p4_master", "aspect": "16:9", "fps": 30})
        assert opened["ok"] is True

        # 2. Clean audio & normalize to -14 LUFS
        cleaned = mcp.call_tool("audio_clean", {"projectId": "p4_master", "inputPath": str(raw_video)})
        assert cleaned["ok"] is True
        norm = mcp.call_tool("audio_normalize_and_duck", {
            "projectId": "p4_master",
            "voicePath": cleaned["outputPath"],
            "targetLufs": -14.0,
        })
        assert norm["ok"] is True
        assert abs(norm["finalMeasuredLufs"] - (-14.0)) <= 1.0

        # 3. Smart cut plan removing gibberish + repeated take
        transcript = {
            "schemaVersion": 1,
            "inputPath": str(raw_video),
            "duration": 8.0,
            "utterances": [
                {"id": "u1", "start": 0.2, "end": 1.2, "text": "mblgrbl", "avg_logprob": -1.7, "compression_ratio": 2.9, "no_speech_prob": 0.8, "words": []},
                {"id": "u2", "start": 1.5, "end": 3.5, "text": "Welcome to ReFilm video editor.", "avg_logprob": -0.2, "compression_ratio": 1.2, "no_speech_prob": 0.05, "words": []},
                {"id": "u3", "start": 4.0, "end": 6.5, "text": "Welcome to ReFilm agentic video editor.", "avg_logprob": -0.15, "compression_ratio": 1.1, "no_speech_prob": 0.02, "words": []},
            ],
        }
        plan = mcp.call_tool("plan_smart_cuts", {"projectId": "p4_master", "transcript": transcript})
        assert plan["ok"] is True

        # 4. Color grade the video with bundled .cube LUT
        graded = mcp.call_tool("color_grade", {
            "projectId": "p4_master",
            "inputPath": str(raw_video),
            "lutPreset": "teal_orange_cinema",
            "eq": {"contrast": 1.04},
        })
        assert graded["ok"] is True

        # 5. Apply smart cuts non-destructively using the graded clip
        applied = mcp.call_tool("apply_cut_plan", {
            "projectId": "p4_master",
            "cutPlanPath": plan["cutPlanPath"],
            "sourcePath": graded["outputPath"],
            "crossfadeMs": 30.0,
            "dryRun": False,
        })
        assert applied["ok"] is True
        assert applied["keptClips"] == 1

        # 6. Translate captions -> .srt + Remotion JSON
        translated = mcp.call_tool("translate_captions", {
            "projectId": "p4_master",
            "targetLanguage": "es",
            "aspect": "9:16",
            "captions": [
                {"start": 0.0, "end": 2.5, "text": "Welcome to ReFilm agentic video editor."},
            ],
            "translations": ["Bienvenidos al editor de video ReFilm."],
        })
        assert translated["ok"] is True
        assert Path(translated["srtPath"]).is_file()
        assert Path(translated["remotionJsonPath"]).is_file()
        remotion_caps = json.loads(Path(translated["remotionJsonPath"]).read_text(encoding="utf-8"))["captions"]

        # 7. Render transparent Remotion overlays (ProRes 4444 alpha + VP9 alpha)
        ov_prores = mcp.call_tool("remotion_render_overlay", {
            "projectId": "p4_master",
            "template": "lower_third",
            "aspect": "16:9",
            "codec": "prores4444",
            "durationSec": 2.0,
            "props": {"title": "ReFilm", "subtitle": "Phase 4 Verified"},
            "attachToTimeline": True,
        })
        assert ov_prores["ok"] is True
        assert Path(ov_prores["outputPath"]).is_file()
        assert "yuva" in (ov_prores["pixFmt"] or "")

        ov_vp9 = mcp.call_tool("remotion_render_overlay", {
            "projectId": "p4_master",
            "template": "shorts_captions",
            "aspect": "9:16",
            "codec": "vp9",
            "durationSec": 2.0,
            "props": {"captions": remotion_caps},
            "attachToTimeline": False,
        })
        assert ov_vp9["ok"] is True
        assert Path(ov_vp9["outputPath"]).is_file()

        # 8. Visual preview grid before final export
        grid = mcp.call_tool("render_preview_grid", {
            "projectId": "p4_master",
            "inputPath": graded["outputPath"],
            "cols": 2,
            "rows": 2,
            "safeZone9x16": True,
        })
        assert grid["ok"] is True
        assert grid["imageCount"] == 1

        # 9. Export BOTH 16:9 master and 9:16 Short and verify BOTH with verify_export!
        out_16x9 = tmp_path / "master_16x9.mp4"
        exp_16 = mcp.call_tool("export_video", {
            "projectId": "p4_master",
            "outPath": str(out_16x9),
            "aspect": "16:9",
            "quality": "medium",
        })
        assert exp_16["ok"] is True
        qc_16 = mcp.call_tool("verify_export", {
            "path": str(out_16x9),
            "expectedWidth": 1920,
            "expectedHeight": 1080,
            "expectedFps": 30.0,
            "expectedDuration": 2.5,
            "durationToleranceSec": 0.25,
            "checkBlackFreeze": True,
        })
        assert qc_16["ok"] is True
        assert qc_16["passed"] is True, qc_16["issues"]

        out_9x16 = tmp_path / "short_9x16.mp4"
        exp_9 = mcp.call_tool("export_video", {
            "projectId": "p4_master",
            "outPath": str(out_9x16),
            "aspect": "9:16",
            "quality": "medium",
        })
        assert exp_9["ok"] is True
        qc_9 = mcp.call_tool("verify_export", {
            "path": str(out_9x16),
            "expectedWidth": 1080,
            "expectedHeight": 1920,
            "expectedFps": 30.0,
            "expectedDuration": 2.5,
            "durationToleranceSec": 0.25,
            "checkBlackFreeze": True,
        })
        assert qc_9["ok"] is True
        assert qc_9["passed"] is True, qc_9["issues"]

        # 10. Interchange export (.otio, .fcpxml, .srt)
        for fmt in ("otio", "fcpxml", "srt"):
            ic = mcp.call_tool("export_interchange", {
                "projectId": "p4_master",
                "format": fmt,
                "outPath": str(tmp_path / f"master.{fmt}"),
            })
            assert ic["ok"] is True, ic
            assert Path(ic["outputPath"]).is_file()
    finally:
        mcp.close()
        store.close()
