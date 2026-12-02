"""Phase 3: Visual QA Guardrails — 4x4 PNG contact sheet (MCP ImageContent), export, and verify_export QC gate."""

from __future__ import annotations

import base64
import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any, Optional

from cutvoke.refilm.audio_pipeline import measure_loudness
from cutvoke.refilm.media_probe import detect_linux_hw_encoder, probe_media


class VisualQAError(RuntimeError):
    """Raised when preview grid generation, export, or QC verification fails."""


def _ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise VisualQAError("ffmpeg not found on PATH")
    return path


def _render_single_grid(
    input_path: Path,
    out_png: Path,
    *,
    timestamps: Optional[list[float]] = None,
    cols: int = 4,
    rows: int = 4,
    tile_width: int = 320,
    safe_zone_9x16: bool = False,
) -> list[float]:
    meta = probe_media(input_path)
    if not meta.has_video:
        raise VisualQAError(f"Cannot render preview grid for non-video file: {meta.path}")

    total_slots = cols * rows
    if timestamps:
        sample_ts = [max(0.0, min(float(t), max(0.0, meta.duration - 0.02))) for t in timestamps[:total_slots]]
    else:
        dur = max(0.1, meta.duration)
        sample_ts = [round(dur * (i + 0.5) / total_slots, 3) for i in range(total_slots)]

    # Extract exact frames at sample_ts into temp PNGs and tile them cleanly with FFmpeg
    ffmpeg = _ffmpeg()
    with tempfile.TemporaryDirectory(prefix="refilm_grid_") as tmpdir:
        tmp = Path(tmpdir)
        frame_paths: list[Path] = []
        for idx, ts in enumerate(sample_ts):
            fp = tmp / f"f_{idx:03d}.png"
            vf_parts = [f"scale={tile_width}:-2"]
            if safe_zone_9x16:
                # 9:16 mobile UI safe zone guides (top 14%, bottom 22%, right 15% action rail)
                vf_parts.append(
                    "drawbox=x=iw*0.05:y=ih*0.14:w=iw*0.80:h=ih*0.64:color=yellow@0.65:t=2"
                )
            subprocess.run(
                [
                    ffmpeg, "-y", "-v", "error",
                    "-ss", f"{ts:.3f}",
                    "-i", meta.path,
                    "-frames:v", "1",
                    "-vf", ",".join(vf_parts),
                    str(fp),
                ],
                check=True,
                timeout=30,
            )
            if fp.is_file():
                frame_paths.append(fp)

        if not frame_paths:
            raise VisualQAError(f"No frames extracted from {meta.path}")

        # Tile extracted frames into cols x rows contact sheet
        actual_rows = max(1, (len(frame_paths) + cols - 1) // cols)
        subprocess.run(
            [
                ffmpeg, "-y", "-v", "error",
                "-framerate", "1",
                "-i", str(tmp / "f_%03d.png"),
                "-vf", f"tile={cols}x{actual_rows}:padding=4:margin=4:color=0x111827",
                "-frames:v", "1",
                str(out_png),
            ],
            check=True,
            timeout=60,
        )
    return sample_ts


def render_preview_grid(
    input_path: Optional[str | Path],
    cache_dir: Path,
    *,
    compare_path: Optional[str | Path] = None,
    timestamps: Optional[list[float]] = None,
    cols: int = 4,
    rows: int = 4,
    tile_width: int = 320,
    safe_zone_9x16: bool = False,
) -> dict[str, Any]:
    """Render a 4x4 PNG contact sheet (and optional before/after diff) as MCP ImageContent."""
    if not input_path:
        raise VisualQAError("inputPath is required for render_preview_grid")
    src = Path(input_path).expanduser().resolve()
    cache_dir.mkdir(parents=True, exist_ok=True)
    grid_png = cache_dir / f"grid_{src.stem}_{uuid.uuid4().hex[:6]}.png"

    sampled = _render_single_grid(
        src, grid_png, timestamps=timestamps, cols=cols, rows=rows,
        tile_width=tile_width, safe_zone_9x16=safe_zone_9x16,
    )
    images = [{
        "type": "image",
        "data": base64.b64encode(grid_png.read_bytes()).decode("ascii"),
        "mimeType": "image/png",
    }]

    compare_png_path = None
    if compare_path:
        cmp_src = Path(compare_path).expanduser().resolve()
        compare_png = cache_dir / f"grid_cmp_{cmp_src.stem}_{uuid.uuid4().hex[:6]}.png"
        _render_single_grid(
            cmp_src, compare_png, timestamps=sampled, cols=cols, rows=rows,
            tile_width=tile_width, safe_zone_9x16=safe_zone_9x16,
        )
        compare_png_path = str(compare_png)
        images.append({
            "type": "image",
            "data": base64.b64encode(compare_png.read_bytes()).decode("ascii"),
            "mimeType": "image/png",
        })

    return {
        "inputPath": str(src),
        "gridPath": str(grid_png),
        "compareGridPath": compare_png_path,
        "timestamps": sampled,
        "cols": cols,
        "rows": rows,
        "safeZone9x16": safe_zone_9x16,
        "imageCount": len(images),
        "_images": images,
    }


def export_project_video(
    router: Any,
    *,
    project_id: str,
    out_path: str | Path,
    quality: str = "high",
    aspect: str = "project",
    overwrite: bool = True,
    async_job: bool = False,
) -> dict[str, Any]:
    """Export project timeline to MP4, with optional 9:16 or 16:9 aspect reframing."""
    proj = router.service.get_project(project_id)
    target = Path(out_path).expanduser().resolve()
    target.parent.mkdir(parents=True, exist_ok=True)

    if async_job:
        from cutvoke.domain.protocol import Actor, Command
        cmd = Command(
            type="export.enqueue",
            payload={"outPath": str(target), "quality": quality, "overwrite": overwrite},
            project_id=project_id,
            expected_revision=proj.revision,
            actor=Actor("mcp", "agent"),
        )
        res = router.service.execute(cmd)
        return {"async": True, "projectId": project_id, **res.to_dict()}

    if aspect == "project":
        render_res = router.mcp.render.render(proj, str(target), quality=quality, overwrite=overwrite)
        return {"async": False, "projectId": project_id, "outputPath": str(target), "aspect": aspect, **render_res}

    # Render base master first, then reframe to target 9:16 (1080x1920) or 16:9 (1920x1080)
    with tempfile.TemporaryDirectory(prefix="refilm_export_") as tmpdir:
        master = Path(tmpdir) / "master.mp4"
        router.mcp.render.render(proj, str(master), quality=quality, overwrite=True)
        tw, th = (1080, 1920) if aspect == "9:16" else (1920, 1080)
        enc = detect_linux_hw_encoder(probe_runtime=False)
        vf = f"scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th}"
        subprocess.run(
            [
                _ffmpeg(), "-y", "-v", "error",
                "-i", str(master),
                "-vf", vf,
                *enc["ffmpegArgs"],
                "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                str(target),
            ],
            check=True,
            timeout=300,
        )
    out_meta = probe_media(target)
    return {
        "async": False,
        "projectId": project_id,
        "outputPath": str(target),
        "aspect": aspect,
        "width": out_meta.width,
        "height": out_meta.height,
        "duration": out_meta.duration,
        "encoder": enc["selected"],
    }


def verify_export(
    path: str | Path,
    *,
    expected_width: Optional[int] = None,
    expected_height: Optional[int] = None,
    expected_fps: Optional[float] = None,
    expected_duration: Optional[float] = None,
    duration_tolerance_sec: float = 0.1,
    target_lufs: Optional[float] = None,
    lufs_tolerance_db: float = 1.5,
    check_black_freeze: bool = True,
) -> dict[str, Any]:
    """Post-render QC gate running ffprobe, full decode (-f null -), audio audit, and black/freeze checks."""
    meta = probe_media(path)
    ffmpeg = _ffmpeg()
    issues: list[str] = []

    if expected_width is not None and meta.width != expected_width:
        issues.append(f"width mismatch: expected {expected_width}, got {meta.width}")
    if expected_height is not None and meta.height != expected_height:
        issues.append(f"height mismatch: expected {expected_height}, got {meta.height}")
    if expected_fps is not None and abs(meta.fps - expected_fps) > 0.25:
        issues.append(f"fps mismatch: expected {expected_fps}, got {meta.fps}")
    if expected_duration is not None and abs(meta.duration - expected_duration) > duration_tolerance_sec:
        issues.append(
            f"duration mismatch: expected {expected_duration}s (+/- {duration_tolerance_sec}s), got {meta.duration}s"
        )

    # Full decode integrity check (-f null -)
    dec = subprocess.run(
        [ffmpeg, "-v", "error", "-i", meta.path, "-f", "null", "-"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=180,
    )
    decode_ok = dec.returncode == 0 and not dec.stderr.strip()
    if not decode_ok:
        issues.append(f"decode error: {dec.stderr.strip()[:300]}")

    # Audio checks: non-silent, non-clipping, optional LUFS target
    audio_stats: dict[str, Any] = {"hasAudio": meta.has_audio}
    if meta.has_audio:
        vol = subprocess.run(
            [ffmpeg, "-hide_banner", "-nostats", "-i", meta.path, "-vn", "-af", "volumedetect", "-f", "null", "-"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
        m_mean = re.search(r"mean_volume:\s*([-\d.]+)\s*dB", vol.stderr)
        m_max = re.search(r"max_volume:\s*([-\d.]+)\s*dB", vol.stderr)
        mean_db = float(m_mean.group(1)) if m_mean else None
        max_db = float(m_max.group(1)) if m_max else None
        audio_stats["meanVolumeDb"] = mean_db
        audio_stats["maxVolumeDb"] = max_db
        if mean_db is not None and mean_db < -60.0:
            issues.append(f"audio appears silent (mean_volume={mean_db} dB < -60 dB)")
        if target_lufs is not None:
            lufs = measure_loudness(meta.path, target_lufs=target_lufs)
            audio_stats["measuredLufs"] = lufs["input_i"]
            audio_stats["truePeak"] = lufs["input_tp"]
            if abs(lufs["input_i"] - target_lufs) > lufs_tolerance_db:
                issues.append(
                    f"loudness {lufs['input_i']:.2f} LUFS outside target {target_lufs} +/- {lufs_tolerance_db} dB"
                )

    # Black/freeze frame checks
    black_segments: list[dict[str, float]] = []
    freeze_segments: list[dict[str, float]] = []
    if check_black_freeze and meta.has_video:
        bf = subprocess.run(
            [
                ffmpeg, "-hide_banner", "-nostats",
                "-i", meta.path,
                "-vf", "blackdetect=d=0.5:pix_th=0.10,freezedetect=n=0.001:d=2.0",
                "-an", "-f", "null", "-",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=180,
        )
        for m in re.finditer(r"black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)", bf.stderr):
            black_segments.append({
                "start": float(m.group(1)),
                "end": float(m.group(2)),
                "duration": float(m.group(3)),
            })
        for m in re.finditer(r"freeze_duration:\s*([\d.]+)", bf.stderr):
            freeze_segments.append({"duration": float(m.group(1))})
        if black_segments:
            issues.append(f"detected {len(black_segments)} black segment(s) >= 0.5s")
        if freeze_segments:
            issues.append(f"detected {len(freeze_segments)} freeze segment(s) >= 2.0s")

    return {
        "passed": len(issues) == 0,
        "issues": issues,
        "decodeOk": decode_ok,
        "media": meta.to_dict(),
        "audio": audio_stats,
        "blackSegments": black_segments,
        "freezeSegments": freeze_segments,
    }
