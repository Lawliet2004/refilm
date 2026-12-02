"""Phase 3: Typed FFmpeg color grading (lut3d tetrahedral, eq, curves, colorbalance pl=1),
bundled open-source .cube LUT presets, and strictly validated xfade transition chains.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any, Optional

from cutvoke.refilm.media_probe import detect_linux_hw_encoder, probe_media


SUPPORTED_XFADE_TRANSITIONS = {
    "fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight",
    "wipeup", "wipedown", "slideleft", "slideright", "slideup", "slidedown",
    "smoothleft", "smoothright", "smoothup", "smoothdown", "circleopen",
    "circleclose", "zoomin", "radial", "pixelize", "diagtl", "diagtr",
}


class ColorTransitionError(ValueError):
    """Raised when color grading or xfade validation/rendering fails."""


def _ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise ColorTransitionError("ffmpeg not found on PATH")
    return path


def _luts_dir() -> Path:
    # Repo root resources/luts
    return Path(__file__).resolve().parents[3] / "resources" / "luts"


def list_bundled_luts() -> list[dict[str, Any]]:
    """Return bundled open-source .cube LUT presets with license metadata."""
    manifest_path = _luts_dir() / "manifest.json"
    if not manifest_path.is_file():
        return []
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    out = []
    for item in data.get("luts", []):
        cube = _luts_dir() / item["file"]
        out.append({**item, "path": str(cube), "exists": cube.is_file()})
    return out


def resolve_lut_path(*, lut_preset: Optional[str] = None, lut_path: Optional[str] = None) -> Optional[Path]:
    if lut_path:
        p = Path(lut_path).expanduser().resolve()
        if not p.is_file() or p.suffix.lower() not in (".cube", ".3dl"):
            raise ColorTransitionError(f"Invalid LUT file (must be existing .cube or .3dl): {p}")
        return p
    if lut_preset:
        for item in list_bundled_luts():
            if item["id"] == lut_preset or item["name"].lower() == lut_preset.lower():
                p = Path(item["path"])
                if not p.is_file():
                    raise ColorTransitionError(f"Bundled LUT file missing: {p}")
                return p
        raise ColorTransitionError(f"Unknown LUT preset: {lut_preset}")
    return None


def _escape_ffmpeg_filter_path(path: Path) -> str:
    # Escape backslashes, colons, and single quotes for FFmpeg filter option values
    s = str(path).replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")
    return f"'{s}'"


def build_color_filtergraph(
    *,
    lut_file: Optional[Path] = None,
    eq: Optional[dict[str, Any]] = None,
    curves: Optional[dict[str, Any]] = None,
    colorbalance: Optional[dict[str, Any]] = None,
) -> str:
    """Build a typed, validated FFmpeg video color filterchain."""
    filters: list[str] = []

    if eq:
        parts = []
        bounds = {
            "brightness": (-1.0, 1.0),
            "contrast": (-2.0, 2.0),
            "saturation": (0.0, 3.0),
            "gamma": (0.1, 10.0),
        }
        for key, (lo, hi) in bounds.items():
            if key in eq and eq[key] is not None:
                val = float(eq[key])
                if not (lo <= val <= hi):
                    raise ColorTransitionError(f"eq.{key}={val} out of range [{lo}, {hi}]")
                parts.append(f"{key}={val:.4f}")
        if parts:
            filters.append("eq=" + ":".join(parts))

    if curves:
        parts = []
        if curves.get("preset"):
            allowed_presets = {
                "none", "color_negative", "cross_process", "darker",
                "increase_contrast", "lighter", "linear_negative",
                "medium_contrast", "negative", "strong_contrast", "vintage",
            }
            preset = str(curves["preset"])
            if preset not in allowed_presets:
                raise ColorTransitionError(f"Unsupported curves preset: {preset}")
            parts.append(f"preset={preset}")
        for ch in ("all", "r", "g", "b", "master"):
            if curves.get(ch):
                parts.append(f"{ch}='{curves[ch]}'")
        if parts:
            filters.append("curves=" + ":".join(parts))

    if colorbalance:
        parts = []
        keys = ("rs", "gs", "bs", "rm", "gm", "bm", "rh", "gh", "bh")
        for key in keys:
            if key in colorbalance and colorbalance[key] is not None:
                val = float(colorbalance[key])
                if not (-1.0 <= val <= 1.0):
                    raise ColorTransitionError(f"colorbalance.{key}={val} out of range [-1.0, 1.0]")
                parts.append(f"{key}={val:.4f}")
        if parts:
            # Preserve lightness (pl=1) by default
            pl = 1 if colorbalance.get("preserveLightness", True) else 0
            parts.append(f"pl={pl}")
            filters.append("colorbalance=" + ":".join(parts))

    if lut_file is not None:
        filters.append(f"lut3d=file={_escape_ffmpeg_filter_path(lut_file)}:interp=tetrahedral")

    if not filters:
        raise ColorTransitionError("At least one of lutPreset/lutPath, eq, curves, or colorbalance must be specified")
    return ",".join(filters)


def apply_color_grade(
    input_path: Optional[str | Path],
    cache_dir: Path,
    *,
    lut_preset: Optional[str] = None,
    lut_path: Optional[str] = None,
    eq: Optional[dict[str, Any]] = None,
    curves: Optional[dict[str, Any]] = None,
    colorbalance: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Apply typed color grading filters non-destructively into the project cache directory."""
    if not input_path:
        raise ColorTransitionError("inputPath is required for color_grade")
    meta = probe_media(input_path)
    if not meta.has_video:
        raise ColorTransitionError(f"Input has no video stream: {meta.path}")

    lut_file = resolve_lut_path(lut_preset=lut_preset, lut_path=lut_path)
    vf = build_color_filtergraph(lut_file=lut_file, eq=eq, curves=curves, colorbalance=colorbalance)

    cache_dir.mkdir(parents=True, exist_ok=True)
    out_path = cache_dir / f"{Path(meta.path).stem}_graded_{uuid.uuid4().hex[:6]}.mp4"
    enc = detect_linux_hw_encoder(probe_runtime=False)

    cmd = [
        _ffmpeg(), "-y", "-v", "error",
        "-i", meta.path,
        "-vf", vf,
        *enc["ffmpegArgs"],
    ]
    if meta.has_audio:
        cmd += ["-c:a", "copy"]
    cmd.append(str(out_path))

    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    if proc.returncode != 0:
        raise ColorTransitionError(f"FFmpeg color_grade failed: {proc.stderr[-400:]}")

    out_meta = probe_media(out_path)
    return {
        "inputPath": meta.path,
        "outputPath": str(out_path),
        "filtergraph": vf,
        "lutUsed": str(lut_file) if lut_file else None,
        "encoder": enc["selected"],
        "width": out_meta.width,
        "height": out_meta.height,
        "duration": out_meta.duration,
    }


def validate_xfade_offset(clip1_duration: float, transition_duration: float, offset: float) -> None:
    """Strictly validate FFmpeg xfade timing invariants."""
    if clip1_duration <= 0:
        raise ColorTransitionError(f"clip1_duration must be > 0, got {clip1_duration}")
    if transition_duration <= 0 or transition_duration >= clip1_duration:
        raise ColorTransitionError(
            f"transition_duration ({transition_duration}) must be > 0 and < clip1_duration ({clip1_duration})"
        )
    max_offset = clip1_duration - transition_duration
    if offset < 0 or offset > max_offset + 1e-6:
        raise ColorTransitionError(
            f"Invalid xfade offset={offset}: must satisfy 0 <= offset <= clip1_duration - transition_duration ({max_offset:.4f})"
        )


def render_xfade_chain(
    clip_paths: list[str | Path],
    transitions: list[dict[str, Any]],
    out_path: str | Path,
) -> dict[str, Any]:
    """Concatenate N clips with validated chained FFmpeg xfade + acrossfade transitions.

    Automatically probes every clip first, normalizes frame rate/resolution to clip 0,
    and computes cumulative offsets across chained clips.
    """
    if len(clip_paths) < 2:
        raise ColorTransitionError("render_xfade_chain requires at least 2 clips")
    if len(transitions) != len(clip_paths) - 1:
        raise ColorTransitionError("transitions count must equal len(clip_paths) - 1")

    metas = [probe_media(p) for p in clip_paths]
    w, h = metas[0].width, metas[0].height
    fps = metas[0].fps or 30.0
    all_have_audio = all(m.has_audio for m in metas)

    cmd = [_ffmpeg(), "-y", "-v", "error"]
    for m in metas:
        cmd += ["-i", m.path]

    filter_parts: list[str] = []
    for idx, m in enumerate(metas):
        filter_parts.append(
            f"[{idx}:v]scale={w}:{h}:force_original_aspect_ratio=decrease,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps={fps},format=yuv420p,settb=AVTB[v{idx}]"
        )
        if all_have_audio:
            filter_parts.append(
                f"[{idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a{idx}]"
            )

    cumulative_dur = metas[0].duration
    prev_v = "v0"
    prev_a = "a0"
    computed_offsets: list[dict[str, Any]] = []

    for i, tr in enumerate(transitions):
        t_name = str(tr.get("transition", "fade"))
        if t_name not in SUPPORTED_XFADE_TRANSITIONS:
            raise ColorTransitionError(f"Unsupported xfade transition: {t_name}")
        t_dur = float(tr.get("duration", 0.5))
        next_dur = metas[i + 1].duration
        if t_dur >= next_dur:
            raise ColorTransitionError(f"Transition {i} duration {t_dur} >= next clip duration {next_dur}")
        offset = float(tr["offset"]) if "offset" in tr and tr["offset"] is not None else round(cumulative_dur - t_dur, 4)
        validate_xfade_offset(cumulative_dur, t_dur, offset)

        out_v = f"xv{i}"
        filter_parts.append(
            f"[{prev_v}][v{i + 1}]xfade=transition={t_name}:duration={t_dur:.4f}:offset={offset:.4f}[{out_v}]"
        )
        prev_v = out_v

        if all_have_audio:
            out_a = f"xa{i}"
            filter_parts.append(f"[{prev_a}][a{i + 1}]acrossfade=d={t_dur:.4f}:c1=tri:c2=tri[{out_a}]")
            prev_a = out_a

        computed_offsets.append({
            "index": i,
            "transition": t_name,
            "duration": t_dur,
            "offset": offset,
            "midpoint": round(offset + t_dur / 2.0, 4),
        })
        cumulative_dur = offset + next_dur

    out_file = Path(out_path).expanduser().resolve()
    out_file.parent.mkdir(parents=True, exist_ok=True)
    enc = detect_linux_hw_encoder(probe_runtime=False)

    cmd += ["-filter_complex", ";".join(filter_parts), "-map", f"[{prev_v}]"]
    if all_have_audio:
        cmd += ["-map", f"[{prev_a}]", "-c:a", "aac", "-b:a", "192k"]
    cmd += [*enc["ffmpegArgs"], str(out_file)]

    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    if proc.returncode != 0:
        raise ColorTransitionError(f"FFmpeg xfade chain failed: {proc.stderr[-400:]}")

    out_meta = probe_media(out_file)
    return {
        "outputPath": str(out_file),
        "expectedDuration": round(cumulative_dur, 4),
        "actualDuration": out_meta.duration,
        "transitions": computed_offsets,
        "width": out_meta.width,
        "height": out_meta.height,
    }
