"""Typed ffprobe media probing, waveform extraction, and Linux HW encoder detection.

All FFmpeg/ffprobe invocations pass explicit argument lists (never shell strings).
"""

from __future__ import annotations

import array
import json
import math
import shutil
import subprocess
from dataclasses import dataclass, asdict
from fractions import Fraction
from pathlib import Path
from typing import Any, Optional


class MediaProbeError(RuntimeError):
    """Raised when ffprobe or ffmpeg fails to inspect media."""


def _find_bin(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise MediaProbeError(f"{name} executable not found on PATH")
    return found


def _parse_fps(rate_str: Optional[str]) -> float:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return 0.0
    try:
        frac = Fraction(rate_str)
        return round(float(frac), 6) if frac > 0 else 0.0
    except (ValueError, ZeroDivisionError):
        return 0.0


@dataclass(frozen=True)
class MediaMetadata:
    path: str
    width: int
    height: int
    fps: float
    duration: float
    pix_fmt: Optional[str]
    audio_channels: int
    sample_rate: int
    video_codec: Optional[str]
    audio_codec: Optional[str]
    has_video: bool
    has_audio: bool
    bit_rate: int
    format_name: Optional[str]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def probe_media(path: str | Path, *, ffprobe_bin: Optional[str] = None, timeout: int = 30) -> MediaMetadata:
    """Return exact ffprobe metadata for a local media file."""
    target = Path(path).expanduser().resolve()
    if not target.is_file():
        raise MediaProbeError(f"Media file not found: {target}")

    ffprobe = ffprobe_bin or _find_bin("ffprobe")
    cmd = [
        ffprobe,
        "-v", "error",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(target),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if proc.returncode != 0:
        raise MediaProbeError(f"ffprobe failed ({proc.returncode}): {proc.stderr.strip()[:400]}")

    try:
        raw = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise MediaProbeError(f"Invalid ffprobe JSON: {exc}") from exc

    streams = raw.get("streams") or []
    fmt = raw.get("format") or {}

    v_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    a_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    width = int(v_stream.get("width") or 0) if v_stream else 0
    height = int(v_stream.get("height") or 0) if v_stream else 0
    fps = 0.0
    if v_stream:
        fps = _parse_fps(v_stream.get("avg_frame_rate")) or _parse_fps(v_stream.get("r_frame_rate"))

    duration_raw = fmt.get("duration")
    if not duration_raw and v_stream:
        duration_raw = v_stream.get("duration")
    if not duration_raw and a_stream:
        duration_raw = a_stream.get("duration")
    try:
        duration = float(duration_raw) if duration_raw is not None else 0.0
    except (TypeError, ValueError):
        duration = 0.0

    audio_channels = int(a_stream.get("channels") or 0) if a_stream else 0
    sample_rate = int(a_stream.get("sample_rate") or 0) if a_stream else 0
    bit_rate = int(fmt.get("bit_rate") or 0) if str(fmt.get("bit_rate") or "").isdigit() else 0

    return MediaMetadata(
        path=str(target),
        width=width,
        height=height,
        fps=fps,
        duration=round(duration, 6),
        pix_fmt=v_stream.get("pix_fmt") if v_stream else None,
        audio_channels=audio_channels,
        sample_rate=sample_rate,
        video_codec=v_stream.get("codec_name") if v_stream else None,
        audio_codec=a_stream.get("codec_name") if a_stream else None,
        has_video=v_stream is not None,
        has_audio=a_stream is not None,
        bit_rate=bit_rate,
        format_name=fmt.get("format_name"),
    )


def extract_waveform(
    path: str | Path,
    *,
    bins: int = 200,
    sample_rate: int = 8000,
    ffmpeg_bin: Optional[str] = None,
    timeout: int = 60,
) -> dict[str, Any]:
    """Extract normalized peak/RMS waveform envelope bins from a media file."""
    meta = probe_media(path)
    if not meta.has_audio:
        return {
            "path": meta.path,
            "duration": meta.duration,
            "bins": [],
            "peaks": [],
            "rms": [],
            "hasAudio": False,
        }

    bins = max(1, min(int(bins), 4000))
    ffmpeg = ffmpeg_bin or _find_bin("ffmpeg")
    cmd = [
        ffmpeg,
        "-v", "error",
        "-i", meta.path,
        "-vn",
        "-ac", "1",
        "-ar", str(sample_rate),
        "-f", "s16le",
        "-acodec", "pcm_s16le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, timeout=timeout)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()[:300]
        raise MediaProbeError(f"Waveform extraction failed: {err}")

    samples = array.array("h")
    usable = len(proc.stdout) - (len(proc.stdout) % 2)
    samples.frombytes(proc.stdout[:usable])
    total = len(samples)
    if total == 0:
        return {
            "path": meta.path,
            "duration": meta.duration,
            "bins": [],
            "peaks": [],
            "rms": [],
            "hasAudio": True,
        }

    step = max(1, total // bins)
    peaks: list[float] = []
    rms_vals: list[float] = []
    scale = 32768.0
    for i in range(0, total, step):
        chunk = samples[i : i + step]
        if not chunk:
            continue
        peak = max(abs(s) for s in chunk) / scale
        rms = math.sqrt(sum((s / scale) ** 2 for s in chunk) / len(chunk))
        peaks.append(round(peak, 4))
        rms_vals.append(round(rms, 4))
        if len(peaks) >= bins:
            break

    return {
        "path": meta.path,
        "duration": meta.duration,
        "sampleRate": meta.sample_rate,
        "channels": meta.audio_channels,
        "binCount": len(peaks),
        "peaks": peaks,
        "rms": rms_vals,
        "hasAudio": True,
    }


def detect_linux_hw_encoder(*, ffmpeg_bin: Optional[str] = None, probe_runtime: bool = False) -> dict[str, Any]:
    """Detect available Linux hardware H.264 encoders with clean libx264 fallback.

    Returns encoder name, recommended FFmpeg output flags, and probed availability.
    """
    ffmpeg = ffmpeg_bin or shutil.which("ffmpeg")
    if not ffmpeg:
        return {
            "selected": "libx264",
            "available": {"h264_nvenc": False, "h264_vaapi": False, "libx264": False},
            "ffmpegArgs": ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
        }

    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-encoders"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=10,
    )
    out = proc.stdout + proc.stderr
    compiled = {
        "h264_nvenc": "h264_nvenc" in out,
        "h264_vaapi": "h264_vaapi" in out,
        "libx264": "libx264" in out,
    }

    usable = dict(compiled)
    if probe_runtime:
        if compiled["h264_nvenc"]:
            test = subprocess.run(
                [ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
                 "-c:v", "h264_nvenc", "-f", "null", "-"],
                capture_output=True,
                timeout=10,
            )
            usable["h264_nvenc"] = test.returncode == 0
        if compiled["h264_vaapi"]:
            vaapi_dev = Path("/dev/dri/renderD128")
            if vaapi_dev.exists():
                test = subprocess.run(
                    [ffmpeg, "-v", "error", "-vaapi_device", str(vaapi_dev),
                     "-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
                     "-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-f", "null", "-"],
                    capture_output=True,
                    timeout=10,
                )
                usable["h264_vaapi"] = test.returncode == 0
            else:
                usable["h264_vaapi"] = False

    if probe_runtime and usable["h264_nvenc"]:
        selected = "h264_nvenc"
        args = ["-c:v", "h264_nvenc", "-preset", "p4", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
    elif probe_runtime and usable["h264_vaapi"]:
        selected = "h264_vaapi"
        args = ["-c:v", "h264_vaapi", "-movflags", "+faststart"]
    else:
        selected = "libx264"
        args = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart"]

    return {
        "selected": selected,
        "compiled": compiled,
        "available": usable,
        "ffmpegArgs": args,
    }
