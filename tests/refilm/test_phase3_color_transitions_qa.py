"""Phase 3 tests: color_grade (.cube LUT + eq + curves + colorbalance), validated xfade, 4x4 preview grid ImageContent, verify_export."""

from __future__ import annotations

import base64
import json
import subprocess
from pathlib import Path

import pytest

from cutvoke.editing.service import EditService
from cutvoke.interfaces.mcp_server import MCPServer
from cutvoke.refilm.color_and_transitions import (
    ColorTransitionError,
    list_bundled_luts,
    render_xfade_chain,
    validate_xfade_offset,
)
from cutvoke.storage.store import ProjectStore


def _make_clip(path: Path, *, duration: float = 2.5, freq: int = 330, testsrc: str = "testsrc2") -> Path:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"{testsrc}=size=640x360:rate=30:duration={duration}",
            "-f", "lavfi", "-i", f"sine=frequency={freq}:sample_rate=48000:duration={duration}",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", "48000", "-ac", "2",
            str(path),
        ],
        check=True,
        timeout=30,
    )
    return path


def test_bundled_luts_and_xfade_validation():
    luts = list_bundled_luts()
    assert len(luts) >= 4
    assert all(item["exists"] and item["license"] == "MIT" for item in luts)

    # Valid offset passes
    validate_xfade_offset(clip1_duration=3.0, transition_duration=0.5, offset=2.5)
    # Invalid offset (> clip1_duration - transition_duration) raises
    with pytest.raises(ColorTransitionError):
        validate_xfade_offset(clip1_duration=3.0, transition_duration=0.5, offset=2.8)


def test_phase3_lut_xfade_preview_grid_and_verify_export(tmp_path: Path):
    c1 = _make_clip(tmp_path / "c1.mp4", duration=2.5, freq=330, testsrc="testsrc2")
    c2 = _make_clip(tmp_path / "c2.mp4", duration=2.5, freq=440, testsrc="smptebars")

    # 1. Chained xfade transition
    xfaded = render_xfade_chain(
        [c1, c2],
        [{"transition": "dissolve", "duration": 0.5}],
        tmp_path / "xfaded.mp4",
    )
    assert Path(xfaded["outputPath"]).is_file()
    assert abs(xfaded["actualDuration"] - 4.5) <= 0.15

    # 2. MCP loop: color_grade (.cube LUT + eq + colorbalance), render_preview_grid (MCP ImageContent), verify_export
    store = ProjectStore(str(tmp_path / "p3.sqlite"))
    service = EditService(store=store)
    mcp = MCPServer(service=service, media_dir=str(tmp_path / "media"), compact=True)
    try:
        mcp.call_tool("project_open", {"projectId": "p3", "aspect": "16:9", "fps": 30})

        presets = mcp.call_tool("color_grade", {"projectId": "p3", "listPresets": True})
        assert presets["ok"] is True
        assert any(p["id"] == "kodak_warm_2383" for p in presets["presets"])

        graded = mcp.call_tool("color_grade", {
            "projectId": "p3",
            "inputPath": xfaded["outputPath"],
            "lutPreset": "kodak_warm_2383",
            "eq": {"brightness": 0.02, "contrast": 1.05, "saturation": 1.08},
            "colorbalance": {"rs": 0.02, "bh": -0.02, "preserveLightness": True},
        })
        assert graded["ok"] is True
        assert "interp=tetrahedral" in graded["filtergraph"]
        assert "pl=1" in graded["filtergraph"]
        assert Path(graded["outputPath"]).is_file()

        # Call via JSON-RPC tools/call to verify MCP ImageContent emission!
        rpc = mcp._handle({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "tools/call",
            "params": {
                "name": "render_preview_grid",
                "arguments": {
                    "projectId": "p3",
                    "inputPath": graded["outputPath"],
                    "comparePath": xfaded["outputPath"],
                    "cols": 2,
                    "rows": 2,
                    "tileWidth": 240,
                    "safeZone9x16": True,
                },
            },
        })
        assert rpc is not None
        content = rpc["result"]["content"]
        # 1 text block + 2 PNG ImageContent blocks (graded + compare)
        assert content[0]["type"] == "text"
        meta_payload = json.loads(content[0]["text"])
        assert meta_payload["ok"] is True
        assert meta_payload["imageCount"] == 2
        img_blocks = [c for c in content if c["type"] == "image"]
        assert len(img_blocks) == 2
        assert img_blocks[0]["mimeType"] == "image/png"
        raw_png = base64.b64decode(img_blocks[0]["data"])
        assert raw_png[:8] == b"\x89PNG\r\n\x1a\n"

        # 3. verify_export post-flight QC gate
        qc = mcp.call_tool("verify_export", {
            "path": graded["outputPath"],
            "expectedWidth": 640,
            "expectedHeight": 360,
            "expectedFps": 30.0,
            "expectedDuration": 4.5,
            "durationToleranceSec": 0.2,
            "checkBlackFreeze": True,
        })
        assert qc["ok"] is True
        assert qc["passed"] is True, qc["issues"]
        assert qc["decodeOk"] is True
        assert qc["blackSegments"] == []
    finally:
        mcp.close()
        store.close()
