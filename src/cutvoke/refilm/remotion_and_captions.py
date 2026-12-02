"""Phase 4: Transparent Remotion overlays (ProRes 4444 / single-pass VP9 alpha),
timing-constrained multilingual caption translation, and OTIO / FCPXML 1.10 / SRT interchange.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import textwrap
import uuid
from pathlib import Path
from typing import Any, Optional

from PIL import Image, ImageDraw, ImageFont

from cutvoke.domain.protocol import Actor, Command
from cutvoke.refilm.media_probe import probe_media
from cutvoke.refilm.session_log import _atomic_write_json


class RemotionOverlayError(RuntimeError):
    """Raised when Remotion overlay rendering, caption translation, or interchange export fails."""


_TEMPLATE_TO_COMP = {
    "shorts_captions": "ShortsCaptions",
    "lower_third": "LowerThird",
    "callout": "CalloutCard",
}


def _ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise RemotionOverlayError("ffmpeg not found on PATH")
    return path


def _remotion_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "remotion"


def _render_fallback_rgba_png(
    out_png: Path,
    *,
    width: int,
    height: int,
    template: str,
    props: dict[str, Any],
) -> None:
    """Render a transparent RGBA PNG overlay frame matching the Remotion template layout."""
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    try:
        font_lg = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", max(28, width // 22))
        font_sm = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", max(20, width // 36))
    except OSError:
        font_lg = ImageFont.load_default()
        font_sm = ImageFont.load_default()

    if template == "lower_third":
        title = str(props.get("title") or "ReFilm Engine")
        subtitle = str(props.get("subtitle") or "Non-Destructive Agentic Video Editor")
        x0, y0 = int(width * 0.05), int(height * 0.78)
        x1, y1 = int(width * 0.58), int(height * 0.92)
        draw.rounded_rectangle([x0, y0, x1, y1], radius=16, fill=(15, 23, 42, 224))
        draw.rectangle([x0, y0, x0 + 12, y1], fill=(56, 189, 248, 255))
        draw.text((x0 + 32, y0 + 22), title, fill=(248, 250, 252, 255), font=font_lg)
        draw.text((x0 + 32, y0 + 78), subtitle, fill=(203, 213, 225, 255), font=font_sm)
    elif template == "callout":
        label = str(props.get("label") or "KEY INSIGHT")
        body = str(props.get("body") or "Verified non-destructive edit")
        x0, y0 = int(width * 0.08), int(height * 0.14)
        x1, y1 = int(width * 0.92), int(height * 0.28)
        draw.rounded_rectangle([x0, y0, x1, y1], radius=18, fill=(15, 23, 42, 228), outline=(16, 185, 129, 255), width=4)
        draw.text((x0 + 28, y0 + 20), label, fill=(16, 185, 129, 255), font=font_sm)
        wrapped = "\n".join(textwrap.wrap(body, width=30)[:2])
        draw.text((x0 + 28, y0 + 62), wrapped, fill=(248, 250, 252, 255), font=font_lg)
    else:
        # shorts_captions: 2-line mobile-safe caption box
        captions = props.get("captions") or []
        text = str(captions[0].get("text", "ReFilm Captions")) if captions else str(props.get("text") or "ReFilm Captions")
        lines = textwrap.wrap(text, width=26)[:2]
        x0, y0 = int(width * 0.07), int(height * 0.68)
        x1, y1 = int(width * 0.85), int(height * 0.79)
        draw.rounded_rectangle([x0, y0, x1, y1], radius=18, fill=(15, 23, 42, 210))
        draw.multiline_text((x0 + 28, y0 + 24), "\n".join(lines), fill=(248, 250, 252, 255), font=font_lg, spacing=10)

    img.save(out_png, format="PNG")


def remotion_render_overlay(
    router: Any,
    *,
    project_id: str,
    cache_dir: Path,
    template: str = "shorts_captions",
    aspect: str = "9:16",
    props: dict[str, Any],
    codec: str = "prores4444",
    duration_sec: float = 5.0,
    fps: int = 30,
    attach_to_timeline: bool = True,
    timeline_start: float = 0.0,
) -> dict[str, Any]:
    """Render a transparent 9:16 or 16:9 Remotion overlay (ProRes 4444 or single-pass VP9 alpha)
    and optionally attach it onto an upper video track in the project timeline."""
    comp_id = _TEMPLATE_TO_COMP.get(template)
    if not comp_id:
        raise RemotionOverlayError(f"Unsupported overlay template: {template}")

    width, height = (1080, 1920) if aspect == "9:16" else (1920, 1080)
    frames = max(1, int(round(duration_sec * fps)))
    cache_dir.mkdir(parents=True, exist_ok=True)
    ext = ".mov" if codec == "prores4444" else ".webm"
    out_file = cache_dir / f"overlay_{template}_{aspect.replace(':', 'x')}_{uuid.uuid4().hex[:6]}{ext}"

    remotion_root = _remotion_dir()
    remotion_bin = remotion_root / "node_modules" / ".bin" / "remotion"
    engine = "ffmpeg_alpha_fallback"

    if remotion_bin.is_file():
        props_file = cache_dir / f"props_{uuid.uuid4().hex[:6]}.json"
        props_file.write_text(json.dumps(props, ensure_ascii=False), encoding="utf-8")
        cmd = [
            str(remotion_bin), "render", "src/index.ts", comp_id, str(out_file),
            "--props", str(props_file),
            "--width", str(width),
            "--height", str(height),
            "--fps", str(fps),
            "--frames", f"0-{frames - 1}",
            "--image-format=png",
        ]
        if codec == "prores4444":
            cmd += ["--pixel-format=yuva444p10le", "--codec=prores", "--prores-profile=4444"]
        else:
            # Single-pass local WebM VP9 alpha (never chunked)
            cmd += ["--pixel-format=yuva420p", "--codec=vp9"]
        proc = subprocess.run(cmd, cwd=str(remotion_root), capture_output=True, text=True, timeout=300)
        if proc.returncode == 0 and out_file.is_file():
            engine = "remotion_cli"

    if not out_file.is_file():
        # Deterministic transparent RGBA overlay fallback encoded to true alpha ProRes 4444 or VP9
        with tempfile.TemporaryDirectory(prefix="refilm_overlay_") as tmpdir:
            png = Path(tmpdir) / "overlay.png"
            _render_fallback_rgba_png(png, width=width, height=height, template=template, props=props)
            cmd = [
                _ffmpeg(), "-y", "-v", "error",
                "-loop", "1", "-i", str(png),
                "-t", f"{duration_sec:.3f}",
                "-r", str(fps),
            ]
            if codec == "prores4444":
                cmd += ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le"]
            else:
                cmd += ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-b:v", "2M"]
            cmd.append(str(out_file))
            subprocess.run(cmd, check=True, timeout=120)
            engine = "ffmpeg_alpha_fallback"

    meta = probe_media(out_file)
    attached = None
    if attach_to_timeline:
        proj = router.service.get_project(project_id)
        overlay_track_id = "v_overlay"
        existing_ids = {getattr(t, "id", None) for t in proj.sequence.tracks}
        ops: list[dict[str, Any]] = []
        if overlay_track_id not in existing_ids:
            ops.append({"type": "track.add", "payload": {"kind": "video", "trackId": overlay_track_id}})
        ops.append({
            "op": "insert",
            "trackId": overlay_track_id,
            "clipId": f"ov_{uuid.uuid4().hex[:6]}",
            "sourcePath": str(out_file),
            "timelineStart": timeline_start,
            "timelineEnd": round(timeline_start + duration_sec, 4),
        })
        attached = router._tool_timeline_edit({
            "projectId": project_id,
            "operations": ops,
            "actor": "remotion_overlay_engine",
        })

    return {
        "outputPath": str(out_file),
        "template": template,
        "composition": comp_id,
        "aspect": aspect,
        "codec": codec,
        "engine": engine,
        "width": meta.width,
        "height": meta.height,
        "pixFmt": meta.pix_fmt,
        "duration": meta.duration,
        "attachedToTimeline": attach_to_timeline,
        "timelineResult": attached,
    }


def _fmt_srt_time(seconds: float) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hrs, rem = divmod(ms_total, 3_600_000)
    mins, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def translate_captions(
    cache_dir: Path,
    *,
    captions: list[dict[str, Any]],
    target_language: str = "en",
    translations: Optional[list[str]] = None,
    aspect: str = "9:16",
    max_chars_per_line: Optional[int] = None,
    max_cps: float = 20.0,
    voiceover_path: Optional[str] = None,
) -> dict[str, Any]:
    """Export timing-constrained translated .srt and Remotion caption JSON, plus optional voiceover alignment."""
    max_cpl = int(max_chars_per_line or (28 if aspect == "9:16" else 42))
    max_lines = 2
    cache_dir.mkdir(parents=True, exist_ok=True)

    remotion_items: list[dict[str, Any]] = []
    srt_blocks: list[str] = []
    warnings: list[dict[str, Any]] = []

    for idx, cap in enumerate(captions):
        start = float(cap["start"])
        end = float(cap["end"])
        dur = max(0.1, end - start)
        raw_text = (
            str(translations[idx]).strip()
            if translations and idx < len(translations)
            else str(cap.get("translatedText") or cap.get("text") or "").strip()
        )
        wrapped_lines = textwrap.wrap(raw_text, width=max_cpl)
        if len(wrapped_lines) > max_lines:
            warnings.append({
                "index": idx + 1,
                "code": "EXCEEDS_MAX_LINES",
                "message": f"Caption {idx + 1} wrapped to {len(wrapped_lines)} lines (limit {max_lines})",
            })
            wrapped_lines = wrapped_lines[:max_lines]

        formatted = "\n".join(wrapped_lines)
        cps = round(len(raw_text) / dur, 2)
        if cps > max_cps:
            warnings.append({
                "index": idx + 1,
                "code": "READING_SPEED_HIGH",
                "cps": cps,
                "maxCps": max_cps,
                "message": f"Caption {idx + 1} reading speed {cps} CPS exceeds {max_cps} CPS",
            })

        # Synthesize word-level timing evenly across translated words for Remotion highlight
        words_list = raw_text.split()
        span = dur / max(1, len(words_list))
        word_timings = [
            {
                "word": w,
                "start": round(start + i * span, 3),
                "end": round(start + (i + 1) * span, 3),
            }
            for i, w in enumerate(words_list)
        ]
        remotion_items.append({
            "index": idx + 1,
            "start": round(start, 3),
            "end": round(end, 3),
            "text": formatted,
            "cps": cps,
            "words": word_timings,
        })
        srt_blocks.append(f"{idx + 1}\n{_fmt_srt_time(start)} --> {_fmt_srt_time(end)}\n{formatted}\n")

    srt_path = cache_dir / f"captions_{target_language}_{uuid.uuid4().hex[:6]}.srt"
    json_path = cache_dir / f"captions_{target_language}_{uuid.uuid4().hex[:6]}.json"
    srt_path.write_text("\n".join(srt_blocks), encoding="utf-8")
    _atomic_write_json(json_path, {
        "schemaVersion": 1,
        "language": target_language,
        "aspect": aspect,
        "maxCharsPerLine": max_cpl,
        "maxCps": max_cps,
        "captions": remotion_items,
    })

    voiceover_alignment = None
    if voiceover_path:
        vo_meta = probe_media(voiceover_path)
        caption_span = max((c["end"] for c in remotion_items), default=0.0)
        voiceover_alignment = {
            "voiceoverPath": vo_meta.path,
            "voiceoverDuration": vo_meta.duration,
            "captionSpan": round(caption_span, 3),
            "tempoRatio": round(vo_meta.duration / caption_span, 4) if caption_span > 0 else 1.0,
        }

    return {
        "language": target_language,
        "srtPath": str(srt_path),
        "remotionJsonPath": str(json_path),
        "captionCount": len(remotion_items),
        "maxCharsPerLine": max_cpl,
        "warnings": warnings,
        "voiceoverAlignment": voiceover_alignment,
    }


def export_interchange(
    service: Any,
    *,
    project_id: str,
    fmt: str = "otio",
    out_path: Optional[str] = None,
    cache_dir: Path,
    overwrite: bool = True,
) -> dict[str, Any]:
    """Export project timeline to OpenTimelineIO (.otio), FCPXML 1.10 (.fcpxml), or SubRip (.srt)."""
    proj = service.get_project(project_id)
    cache_dir.mkdir(parents=True, exist_ok=True)
    ext_map = {"otio": ".otio", "fcpxml": ".fcpxml", "srt": ".srt"}
    if fmt not in ext_map:
        raise RemotionOverlayError(f"Unsupported interchange format: {fmt}")

    target = Path(out_path).expanduser().resolve() if out_path else (cache_dir / f"{project_id}{ext_map[fmt]}")
    target.parent.mkdir(parents=True, exist_ok=True)

    if fmt == "srt":
        blocks = []
        for idx, cap in enumerate(proj.sequence.captions, start=1):
            start_s = float(cap.start.to_fraction())
            end_s = float(cap.end.to_fraction())
            blocks.append(f"{idx}\n{_fmt_srt_time(start_s)} --> {_fmt_srt_time(end_s)}\n{cap.text}\n")
        target.write_text("\n".join(blocks), encoding="utf-8")
        return {"format": "srt", "outputPath": str(target), "captionCount": len(proj.sequence.captions)}

    cmd = Command(
        type="project.interchangeExport",
        payload={"format": fmt, "strict": False, "outPath": str(target), "overwrite": overwrite},
        project_id=project_id,
        expected_revision=proj.revision,
        actor=Actor("mcp", "agent"),
    )
    res = service.execute(cmd)
    return {
        "format": fmt,
        "outputPath": str(target),
        "exists": target.is_file(),
        "sizeBytes": target.stat().st_size if target.is_file() else 0,
        **res.to_dict(),
    }
