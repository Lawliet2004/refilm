"""Phase 2: Automated 48 kHz audio cleanup, two-pass linear EBU R128 loudness normalization, and sidechain music ducking.

All FFmpeg/DeepFilterNet invocations use subprocess argument arrays (never shell strings),
probe inputs first, and write non-destructively into the project cache directory.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any, Optional

from cutvoke.refilm.media_probe import probe_media


class AudioPipelineError(RuntimeError):
    """Raised when an audio processing step fails."""


def _ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise AudioPipelineError("ffmpeg not found on PATH")
    return path


def _extract_loudnorm_json(stderr: str) -> dict[str, Any]:
    """Parse the JSON stats block emitted by FFmpeg loudnorm=print_format=json."""
    matches = re.findall(r"\{[^{}]*\"input_i\"[^{}]*\}", stderr, flags=re.DOTALL)
    if not matches:
        raise AudioPipelineError(f"Could not parse loudnorm JSON stats from ffmpeg stderr: {stderr[-400:]}")
    return json.loads(matches[-1])


def measure_loudness(
    path: str | Path,
    *,
    target_lufs: float = -14.0,
    true_peak: float = -1.5,
    lra: float = 11.0,
) -> dict[str, Any]:
    """Run Pass 1 FFmpeg loudnorm analysis and return measured EBU R128 stats."""
    meta = probe_media(path)
    if not meta.has_audio:
        raise AudioPipelineError(f"No audio stream found in {meta.path}")

    cmd = [
        _ffmpeg(), "-hide_banner", "-nostats",
        "-i", meta.path,
        "-vn",
        "-af", f"loudnorm=I={target_lufs}:TP={true_peak}:LRA={lra}:print_format=json",
        "-f", "null", "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    if proc.returncode != 0:
        raise AudioPipelineError(f"Loudness measurement failed: {proc.stderr[-400:]}")
    stats = _extract_loudnorm_json(proc.stderr)
    return {
        "input_i": float(stats["input_i"]),
        "input_tp": float(stats["input_tp"]),
        "input_lra": float(stats["input_lra"]),
        "input_thresh": float(stats["input_thresh"]),
        "target_offset": float(stats["target_offset"]),
        "raw": stats,
    }


def audio_clean(
    input_path: str | Path,
    cache_dir: Path,
    *,
    mode: str = "auto",
    output_name: Optional[str] = None,
) -> dict[str, Any]:
    """Clean background noise at 48 kHz with delay compensation (zero A/V drift).

    - mode="deepfilter" or "auto" (when `deep-filter` CLI is available):
      runs `deep-filter <in.wav> -D --pf -o <out_dir>` with delay compensation (-D).
    - mode="clearervoice": runs ClearerVoice-Studio CLI if installed.
    - Fallback when optional ML binaries are absent: 48 kHz FFmpeg `highpass=f=80,afftdn=nf=-25`
      preserving exact input duration.
    """
    meta = probe_media(input_path)
    if not meta.has_audio:
        raise AudioPipelineError(f"Input has no audio stream: {meta.path}")

    cache_dir.mkdir(parents=True, exist_ok=True)
    stem = Path(output_name).stem if output_name else f"{Path(meta.path).stem}_clean_{uuid.uuid4().hex[:6]}"
    out_wav = cache_dir / f"{stem}.wav"
    ffmpeg = _ffmpeg()

    # Step 1: Extract exact 48 kHz PCM WAV into temp working file
    with tempfile.TemporaryDirectory(prefix="refilm_clean_") as tmpdir:
        tmp_path = Path(tmpdir)
        extracted_wav = tmp_path / "source_48k.wav"
        channels = max(1, min(meta.audio_channels or 2, 2))
        subprocess.run(
            [
                ffmpeg, "-y", "-v", "error",
                "-i", meta.path,
                "-vn",
                "-acodec", "pcm_s16le",
                "-ar", "48000",
                "-ac", str(channels),
                str(extracted_wav),
            ],
            check=True,
            timeout=120,
        )

        df_bin = shutil.which("deep-filter")
        cv_bin = shutil.which("clearvoice")
        engine_used = "ffmpeg_afftdn_fallback"
        delay_compensated = True

        if mode in ("deepfilter", "auto") and df_bin:
            df_out_dir = tmp_path / "df_out"
            df_out_dir.mkdir(parents=True, exist_ok=True)
            proc = subprocess.run(
                [df_bin, str(extracted_wav), "-D", "--pf", "-o", str(df_out_dir)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
            )
            if proc.returncode == 0:
                produced = list(df_out_dir.glob("*.wav"))
                if produced:
                    shutil.copy2(produced[0], out_wav)
                    engine_used = "deepfilternet3"
            elif mode == "deepfilter":
                raise AudioPipelineError(f"deep-filter failed: {proc.stderr[-300:]}")

        if not out_wav.is_file() and mode == "clearervoice" and cv_bin:
            cv_out = tmp_path / "cv_out.wav"
            proc = subprocess.run(
                [cv_bin, "--input", str(extracted_wav), "--output", str(cv_out)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=300,
            )
            if proc.returncode == 0 and cv_out.is_file():
                shutil.copy2(cv_out, out_wav)
                engine_used = "clearervoice"
            else:
                raise AudioPipelineError(f"clearvoice failed: {proc.stderr[-300:]}")

        if not out_wav.is_file():
            # Clean deterministic FFmpeg 48 kHz denoising fallback (zero drift)
            subprocess.run(
                [
                    ffmpeg, "-y", "-v", "error",
                    "-i", str(extracted_wav),
                    "-af", "highpass=f=80,afftdn=nf=-25:tn=1",
                    "-acodec", "pcm_s16le",
                    "-ar", "48000",
                    "-ac", str(channels),
                    str(out_wav),
                ],
                check=True,
                timeout=120,
            )
            engine_used = "ffmpeg_afftdn_fallback"

    out_meta = probe_media(out_wav)
    drift_sec = round(abs(out_meta.duration - meta.duration), 6)
    return {
        "inputPath": meta.path,
        "outputPath": str(out_wav),
        "engine": engine_used,
        "sampleRate": out_meta.sample_rate,
        "channels": out_meta.audio_channels,
        "inputDuration": meta.duration,
        "outputDuration": out_meta.duration,
        "driftSeconds": drift_sec,
        "delayCompensated": delay_compensated,
    }


def audio_normalize_and_duck(
    voice_path: str | Path,
    cache_dir: Path,
    *,
    music_path: Optional[str | Path] = None,
    target_lufs: float = -14.0,
    true_peak: float = -1.5,
    lra: float = 11.0,
    duck_threshold: float = 0.03,
    duck_ratio: float = 8.0,
    duck_attack_ms: float = 20.0,
    duck_release_ms: float = 500.0,
    output_name: Optional[str] = None,
) -> dict[str, Any]:
    """Optional sidechaincompress music ducking followed by two-pass linear EBU R128 loudnorm.

    Always forces matching `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo`
    on both voice and music tracks, mixes via `amix=inputs=2:normalize=0:duration=first`,
    and executes two-pass `loudnorm` (`linear=true`) LAST.
    """
    v_meta = probe_media(voice_path)
    if not v_meta.has_audio:
        raise AudioPipelineError(f"Voice input has no audio stream: {v_meta.path}")

    cache_dir.mkdir(parents=True, exist_ok=True)
    stem = Path(output_name).stem if output_name else f"{Path(v_meta.path).stem}_norm_{uuid.uuid4().hex[:6]}"
    out_wav = cache_dir / f"{stem}.wav"
    ffmpeg = _ffmpeg()

    with tempfile.TemporaryDirectory(prefix="refilm_norm_") as tmpdir:
        tmp_path = Path(tmpdir)
        pre_norm_path = Path(v_meta.path)
        ducked = False

        # Step 1: Sidechain music ducking if music_path is provided
        if music_path:
            m_meta = probe_media(music_path)
            if not m_meta.has_audio:
                raise AudioPipelineError(f"Music input has no audio stream: {m_meta.path}")
            mixed_wav = tmp_path / "ducked_mix.wav"
            aformat = "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"
            filter_complex = (
                f"[0:a]{aformat},asplit=2[v_mix][v_sc];"
                f"[1:a]{aformat}[m_fmt];"
                f"[m_fmt][v_sc]sidechaincompress=threshold={duck_threshold}:ratio={duck_ratio}"
                f":attack={duck_attack_ms}:release={duck_release_ms}[m_duck];"
                f"[v_mix][m_duck]amix=inputs=2:normalize=0:duration=first[out]"
            )
            subprocess.run(
                [
                    ffmpeg, "-y", "-v", "error",
                    "-i", v_meta.path,
                    "-stream_loop", "-1", "-i", m_meta.path,
                    "-filter_complex", filter_complex,
                    "-map", "[out]",
                    "-t", str(v_meta.duration),
                    "-acodec", "pcm_s16le",
                    "-ar", "48000",
                    "-ac", "2",
                    str(mixed_wav),
                ],
                check=True,
                timeout=180,
            )
            pre_norm_path = mixed_wav
            ducked = True

        # Step 2: Two-pass linear EBU R128 loudness normalization (ALWAYS LAST)
        pass1 = measure_loudness(pre_norm_path, target_lufs=target_lufs, true_peak=true_peak, lra=lra)

        loudnorm_pass2 = (
            f"loudnorm=I={target_lufs}:TP={true_peak}:LRA={lra}"
            f":measured_I={pass1['input_i']}"
            f":measured_TP={pass1['input_tp']}"
            f":measured_LRA={pass1['input_lra']}"
            f":measured_thresh={pass1['input_thresh']}"
            f":offset={pass1['target_offset']}"
            f":linear=true:print_format=summary"
        )
        subprocess.run(
            [
                ffmpeg, "-y", "-v", "error",
                "-i", str(pre_norm_path),
                "-vn",
                "-af", loudnorm_pass2,
                "-acodec", "pcm_s16le",
                "-ar", "48000",
                "-ac", "2",
                str(out_wav),
            ],
            check=True,
            timeout=180,
        )

    final_stats = measure_loudness(out_wav, target_lufs=target_lufs, true_peak=true_peak, lra=lra)
    out_meta = probe_media(out_wav)
    return {
        "voicePath": v_meta.path,
        "musicPath": str(Path(music_path).resolve()) if music_path else None,
        "outputPath": str(out_wav),
        "ducked": ducked,
        "targetLufs": target_lufs,
        "truePeak": true_peak,
        "lra": lra,
        "pass1MeasuredLufs": pass1["input_i"],
        "finalMeasuredLufs": final_stats["input_i"],
        "finalTruePeak": final_stats["input_tp"],
        "duration": out_meta.duration,
        "sampleRate": out_meta.sample_rate,
    }
