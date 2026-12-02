"""Phase 1 acceptance tests: doctor, Streamable HTTP /mcp, stdio MCP, shared live UI store, undo/redo."""

from __future__ import annotations

import json
import subprocess
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from cutvoke.editing.service import EditService
from cutvoke.interfaces.httpapi import HttpApi, build_handler
from cutvoke.interfaces.mcp_server import MCPServer
from cutvoke.refilm.http_mcp import StreamableHttpMcpHandler
from cutvoke.runtime import diagnose_environment
from cutvoke.storage.store import ProjectStore


def _make_synthetic_clip(path: Path, duration: float = 3.0) -> Path:
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"testsrc2=size=640x360:rate=30:duration={duration}",
            "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={duration}",
            "-c:v", "libx264", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", "48000", "-ac", "2",
            str(path),
        ],
        check=True,
        timeout=30,
    )
    return path


def test_doctor_reports_linux_environment():
    info = diagnose_environment()
    assert info["ok"] is True
    assert info["ffmpeg"] is not None
    assert info["ffprobe"] is not None
    assert info["gpuEncoders"]["libx264"] is True
    check_map = {c["name"]: c for c in info["checks"]}
    assert check_map["ffmpeg:xfade"]["ok"] is True
    assert check_map["ffmpeg:lut3d"]["ok"] is True
    assert check_map["ffmpeg:loudnorm"]["ok"] is True
    assert check_map["ffmpeg:sidechaincompress"]["ok"] is True
    assert check_map["node>=22"]["ok"] is True
    assert check_map["web-editor"]["ok"] is True


def test_compact_mcp_tool_surface_and_discovery():
    server = MCPServer(compact=True)
    tools = server.list_tools()
    names = {t["name"] for t in tools}
    assert 18 <= len(tools) <= 25
    assert "project_open" in names
    assert "timeline_edit" in names
    assert "list_operations" in names
    assert "describe_operation" in names

    listed = server.call_tool("list_operations", {"query": "clip"})
    assert listed["ok"] is True
    assert listed["total"] > 0

    described = server.call_tool("describe_operation", {"name": "clip.trim"})
    assert described["ok"] is True
    assert described["kind"] == "cutvoke_command"


def test_streamable_http_security_checks():
    server = MCPServer(compact=True)
    handler = StreamableHttpMcpHandler(server, bearer_token="secret-token")

    # Bad Host rejected
    st, _, _ = handler.handle_post({"Host": "evil.example.com"}, b'{"jsonrpc":"2.0","id":1,"method":"ping"}')
    assert st == 403

    # Bad Origin rejected
    st, _, _ = handler.handle_post(
        {"Host": "127.0.0.1:8787", "Origin": "https://evil.example.com", "Authorization": "Bearer secret-token"},
        b'{"jsonrpc":"2.0","id":1,"method":"ping"}',
    )
    assert st == 403

    # Missing Bearer token rejected
    st, _, _ = handler.handle_post({"Host": "127.0.0.1:8787"}, b'{"jsonrpc":"2.0","id":1,"method":"ping"}')
    assert st == 401

    # Valid localhost + Bearer succeeds
    st, hdrs, body = handler.handle_post(
        {"Host": "127.0.0.1:8787", "Authorization": "Bearer secret-token"},
        b'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}',
    )
    assert st == 200
    assert "Mcp-Session-Id" in hdrs
    assert json.loads(body)["result"]["serverInfo"]["name"] == "cutvoke"


def test_phase1_live_mcp_http_import_trim_undo_redo(tmp_path: Path):
    clip_path = _make_synthetic_clip(tmp_path / "sample.mp4", duration=3.0)
    db_path = tmp_path / "projects.sqlite"
    store = ProjectStore(str(db_path))
    service = EditService(store=store)
    api = HttpApi(service, media_dir=str(tmp_path / "media"))

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), build_handler(api))
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()

    base = f"http://127.0.0.1:{port}"
    session_id = None

    def mcp_rpc(method: str, params: dict, req_id: int = 1) -> dict:
        nonlocal session_id
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if session_id:
            headers["Mcp-Session-Id"] = session_id
        req = urllib.request.Request(
            f"{base}/mcp",
            data=json.dumps({"jsonrpc": "2.0", "id": req_id, "method": method, "params": params}).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.headers.get("Mcp-Session-Id"):
                session_id = resp.headers.get("Mcp-Session-Id")
            return json.loads(resp.read().decode("utf-8"))

    def call_tool(name: str, arguments: dict) -> dict:
        rpc = mcp_rpc("tools/call", {"name": name, "arguments": arguments})
        assert "result" in rpc, rpc
        text = rpc["result"]["content"][0]["text"]
        return json.loads(text)

    try:
        # 1. Initialize Streamable HTTP MCP session
        init = mcp_rpc("initialize", {})
        assert "result" in init
        assert session_id is not None

        # 2. Create project
        opened = call_tool("project_open", {"projectId": "phase1_demo", "aspect": "16:9", "fps": 30})
        assert opened["ok"] is True
        assert opened["width"] == 1920 and opened["height"] == 1080

        # 3. Probe media + waveform + import
        probed = call_tool("probe_media", {"path": str(clip_path)})
        assert probed["ok"] is True
        assert probed["media"]["width"] == 640
        assert probed["media"]["has_audio"] is True

        wf = call_tool("extract_waveform", {"path": str(clip_path), "bins": 30})
        assert wf["ok"] is True
        assert wf["waveform"]["binCount"] > 0

        imported = call_tool("media_import", {"projectId": "phase1_demo", "paths": [str(clip_path)]})
        assert imported["ok"] is True
        asset_id = imported["assets"][0]["assetId"]

        # 4. Acquire lease, insert clip, trim clip via timeline_edit
        lease = call_tool("acquire_lease", {"projectId": "phase1_demo", "owner": "phase1-agent"})
        assert lease["ok"] is True
        lease_id = lease["lease"]["leaseId"]

        inserted = call_tool("timeline_edit", {
            "projectId": "phase1_demo",
            "editLeaseId": lease_id,
            "operations": [
                {"op": "insert", "clipId": "c1", "assetId": asset_id, "timelineStart": 0.0, "timelineEnd": 3.0},
            ],
        })
        assert inserted["ok"] is True

        trimmed = call_tool("timeline_edit", {
            "projectId": "phase1_demo",
            "editLeaseId": lease_id,
            "operations": [
                {"op": "trim", "clipId": "c1", "timelineEnd": 1.5},
            ],
        })
        assert trimmed["ok"] is True

        # 5. Verify live change appears immediately in Desktop UI HTTP API
        def _get_clips():
            with urllib.request.urlopen(f"{base}/api/v1/projects/phase1_demo", timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            proj_obj = data.get("project") or data
            return [c for t in proj_obj["sequence"]["tracks"] for c in t["clips"]]

        clips = _get_clips()
        assert len(clips) == 1
        assert (clips[0].get("clipId") or clips[0].get("id")) == "c1"
        assert clips[0]["timelineEnd"] == {"num": "3", "den": "2"}

        # 6. Undo & Redo
        undone = call_tool("project_undo", {"projectId": "phase1_demo", "editLeaseId": lease_id})
        assert undone["ok"] is True
        clips_undo = _get_clips()
        assert clips_undo[0]["timelineEnd"] == {"num": "3", "den": "1"}

        redone = call_tool("project_redo", {"projectId": "phase1_demo", "editLeaseId": lease_id})
        assert redone["ok"] is True
        clips_redo = _get_clips()
        assert clips_redo[0]["timelineEnd"] == {"num": "3", "den": "2"}

        # 7. Draft session proposal + approval + lease release + session.json op-log
        draft = call_tool("propose_edit_session", {
            "projectId": "phase1_demo",
            "action": "propose",
            "description": "Trim clip further to 1.0s",
            "operations": [{"op": "trim", "clipId": "c1", "timelineEnd": 1.0}],
            "editLeaseId": lease_id,
        })
        assert draft["ok"] is True
        approved = call_tool("propose_edit_session", {
            "projectId": "phase1_demo",
            "action": "approve",
            "sessionId": draft["draft"]["sessionId"],
            "editLeaseId": lease_id,
        })
        assert approved["ok"] is True
        assert approved["draft"]["status"] == "approved"

        state = call_tool("project_state", {"projectId": "phase1_demo"})
        assert state["ok"] is True
        assert len(state["sessionLog"]) >= 5

        rel = call_tool("release_lease", {"projectId": "phase1_demo", "leaseId": lease_id})
        assert rel["ok"] is True
    finally:
        httpd.shutdown()
        api.close()
        store.close()
