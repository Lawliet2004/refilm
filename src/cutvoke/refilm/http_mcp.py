"""Streamable HTTP (/mcp) transport for the ReFilm/CutVoke MCP Server.

Implements MCP Streamable HTTP (JSON-RPC 2.0 over POST /mcp, session management via
Mcp-Session-Id, localhost Host/Origin validation, and optional Bearer token auth)
sharing the exact same live EditService + SQLite store as the CutVoke desktop UI.
"""

from __future__ import annotations

import hmac
import json
import os
import threading
import time
import uuid
from typing import Any, Optional
from urllib.parse import urlparse


_ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}


def validate_localhost_host(host_header: Optional[str]) -> bool:
    """Ensure the HTTP Host header points to localhost to prevent DNS rebinding."""
    if not host_header:
        return True
    raw = host_header.strip().lower()
    if raw.startswith("["):
        # IPv6 literal, e.g. [::1]:8787
        end = raw.find("]")
        hostname = raw[: end + 1] if end != -1 else raw
    else:
        hostname = raw.split(":", 1)[0]
    return hostname in _ALLOWED_HOSTS


def validate_localhost_origin(origin_header: Optional[str]) -> bool:
    """Allow absent Origin (CLI/agent clients) or localhost http(s) origins."""
    if not origin_header:
        return True
    try:
        parsed = urlparse(origin_header.strip())
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    hostname = (parsed.hostname or "").lower()
    return hostname in {"127.0.0.1", "localhost", "::1"}


def validate_bearer_auth(auth_header: Optional[str], expected_token: Optional[str]) -> bool:
    """Verify optional Bearer authentication token using constant-time comparison."""
    if not expected_token:
        return True
    if not auth_header:
        return False
    parts = auth_header.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return False
    return hmac.compare_digest(parts[1].strip(), expected_token)


class StreamableHttpMcpHandler:
    """Stateful Streamable HTTP adapter wrapping a shared MCPServer instance."""

    def __init__(
        self,
        mcp_server: Any,
        *,
        bearer_token: Optional[str] = None,
    ) -> None:
        self.mcp_server = mcp_server
        self._explicit_token = bearer_token
        self._sessions: dict[str, dict[str, Any]] = {}
        self._lock = threading.RLock()

    @property
    def expected_token(self) -> Optional[str]:
        if self._explicit_token is not None:
            return self._explicit_token or None
        env_tok = os.environ.get("REFILM_MCP_TOKEN") or os.environ.get("CUTVOKE_MCP_TOKEN")
        return env_tok.strip() if env_tok else None

    def _check_security(self, headers: dict[str, str]) -> Optional[tuple[int, dict[str, str], bytes]]:
        norm = {k.lower(): v for k, v in headers.items()}
        if not validate_localhost_host(norm.get("host")):
            body = json.dumps({"error": {"code": "FORBIDDEN_HOST", "message": "Only localhost Host headers are allowed"}}).encode("utf-8")
            return 403, {"Content-Type": "application/json"}, body
        if not validate_localhost_origin(norm.get("origin")):
            body = json.dumps({"error": {"code": "FORBIDDEN_ORIGIN", "message": "Only localhost Origin headers are allowed"}}).encode("utf-8")
            return 403, {"Content-Type": "application/json"}, body
        if not validate_bearer_auth(norm.get("authorization"), self.expected_token):
            body = json.dumps({"error": {"code": "UNAUTHORIZED", "message": "Valid Bearer token required for /mcp"}}).encode("utf-8")
            return 401, {"Content-Type": "application/json", "WWW-Authenticate": "Bearer"}, body
        return None

    def handle_get(self, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
        err = self._check_security(headers)
        if err is not None:
            return err
        norm = {k.lower(): v for k, v in headers.items()}
        session_id = norm.get("mcp-session-id")
        with self._lock:
            session_active = session_id in self._sessions if session_id else False
            active_count = len(self._sessions)
        payload = {
            "ok": True,
            "transport": "streamable-http",
            "endpoint": "/mcp",
            "protocolVersion": getattr(self.mcp_server, "PROTOCOL_VERSION", "2024-11-05"),
            "sessionActive": session_active,
            "activeSessions": active_count,
        }
        return 200, {"Content-Type": "application/json"}, json.dumps(payload).encode("utf-8")

    def handle_delete(self, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
        err = self._check_security(headers)
        if err is not None:
            return err
        norm = {k.lower(): v for k, v in headers.items()}
        session_id = norm.get("mcp-session-id")
        removed = False
        if session_id:
            with self._lock:
                removed = self._sessions.pop(session_id, None) is not None
        return 200, {"Content-Type": "application/json"}, json.dumps({"ok": True, "closed": removed}).encode("utf-8")

    def handle_post(self, headers: dict[str, str], raw_body: bytes) -> tuple[int, dict[str, str], bytes]:
        err = self._check_security(headers)
        if err is not None:
            return err

        norm = {k.lower(): v for k, v in headers.items()}
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error: invalid JSON"}}
            return 400, {"Content-Type": "application/json"}, json.dumps(resp).encode("utf-8")

        resp_headers: dict[str, str] = {"Content-Type": "application/json"}
        session_id = norm.get("mcp-session-id")

        def _dispatch_one(msg: Any) -> Optional[dict[str, Any]]:
            nonlocal session_id
            if isinstance(msg, dict) and msg.get("method") == "initialize":
                if not session_id:
                    session_id = uuid.uuid4().hex
                with self._lock:
                    self._sessions[session_id] = {"createdAt": time.time(), "lastSeen": time.time()}
                resp_headers["Mcp-Session-Id"] = session_id
            elif session_id:
                with self._lock:
                    if session_id in self._sessions:
                        self._sessions[session_id]["lastSeen"] = time.time()
                resp_headers["Mcp-Session-Id"] = session_id
            return self.mcp_server._handle(msg)

        if isinstance(payload, list):
            if not payload:
                resp = {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request: empty batch"}}
                return 400, resp_headers, json.dumps(resp).encode("utf-8")
            results = []
            for item in payload:
                r = _dispatch_one(item)
                if r is not None:
                    results.append(r)
            if not results:
                return 202, resp_headers, b""
            return 200, resp_headers, json.dumps(results, ensure_ascii=False).encode("utf-8")

        result = _dispatch_one(payload)
        if result is None:
            return 202, resp_headers, b""

        accept = norm.get("accept", "")
        if "text/event-stream" in accept and "application/json" not in accept:
            sse_data = f"event: message\ndata: {json.dumps(result, ensure_ascii=False)}\n\n".encode("utf-8")
            resp_headers["Content-Type"] = "text/event-stream"
            resp_headers["Cache-Control"] = "no-cache"
            return 200, resp_headers, sse_data

        return 200, resp_headers, json.dumps(result, ensure_ascii=False).encode("utf-8")
