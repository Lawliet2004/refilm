"""Phase 2: Silero VAD + Verbatim ASR + Smart Cut Planner (silence, fillers, gibberish, repeated takes).

Generates an auditable `cut_plan.json` with `--dry-run` preview and applies non-destructive
timeline edits with 20-40 ms audio crossfades to eliminate clicks.
"""

from __future__ import annotations

import array
import difflib
import json
import math
import re
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any, Optional

from cutvoke.refilm.media_probe import probe_media
from cutvoke.refilm.session_log import _atomic_write_json

FILLER_WORDS = {
    "um", "uh", "umm", "uhh", "er", "erm", "ah", "ahh", "hmm", "hm", "mm", "mhm",
}


class TranscriptError(RuntimeError):
    """Raised when VAD, ASR, or cut-plan execution fails."""


def _ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise TranscriptError("ffmpeg not found on PATH")
    return path


def detect_speech_segments(
    input_path: str | Path,
    *,
    min_speech_sec: float = 0.2,
    min_silence_sec: float = 0.35,
    pad_sec: float = 0.08,
) -> tuple[list[dict[str, float]], str]:
    """Pre-segment speech with Silero VAD if available, else deterministic 16 kHz RMS VAD."""
    meta = probe_media(input_path)
    if not meta.has_audio:
        return [], "no_audio"

    with tempfile.TemporaryDirectory(prefix="refilm_vad_") as tmpdir:
        wav16 = Path(tmpdir) / "mono16k.wav"
        subprocess.run(
            [
                _ffmpeg(), "-y", "-v", "error",
                "-i", meta.path,
                "-vn", "-ac", "1", "-ar", "16000",
                "-acodec", "pcm_s16le",
                str(wav16),
            ],
            check=True,
            timeout=120,
        )

        # Try Silero VAD v6 if installed
        try:
            import silero_vad  # type: ignore
            model = silero_vad.load_silero_vad(onnx=True)
            wav = silero_vad.read_audio(str(wav16), sampling_rate=16000)
            ts = silero_vad.get_speech_timestamps(
                wav, model, sampling_rate=16000, return_seconds=True,
                min_speech_duration_ms=int(min_speech_sec * 1000),
                min_silence_duration_ms=int(min_silence_sec * 1000),
            )
            segments = [
                {
                    "start": round(max(0.0, float(seg["start"]) - pad_sec), 3),
                    "end": round(min(meta.duration, float(seg["end"]) + pad_sec), 3),
                }
                for seg in ts
            ]
            return segments, "silero_vad_onnx"
        except Exception:
            pass

        # Deterministic energy-based 16 kHz VAD fallback (frame = 20 ms)
        raw = wav16.read_bytes()[44:]  # skip standard 44-byte WAV header
        samples = array.array("h")
        usable = len(raw) - (len(raw) % 2)
        samples.frombytes(raw[:usable])
        frame_len = 320  # 20 ms at 16 kHz
        energies: list[float] = []
        for i in range(0, len(samples), frame_len):
            chunk = samples[i : i + frame_len]
            if not chunk:
                continue
            rms = math.sqrt(sum((s / 32768.0) ** 2 for s in chunk) / len(chunk))
            energies.append(rms)

        if not energies:
            return [], "energy_vad"

        sorted_e = sorted(energies)
        noise_floor = sorted_e[max(0, int(len(sorted_e) * 0.2))]
        peak_e = sorted_e[-1]
        threshold = max(0.015, min(noise_floor * 3.0 + 0.01, peak_e * 0.25))

        raw_segs: list[list[float]] = []
        in_speech = False
        seg_start = 0.0
        for idx, e in enumerate(energies):
            t = idx * 0.02
            if e >= threshold and not in_speech:
                in_speech = True
                seg_start = t
            elif e < threshold and in_speech:
                in_speech = False
                raw_segs.append([seg_start, t])
        if in_speech:
            raw_segs.append([seg_start, len(energies) * 0.02])

        # Merge gaps shorter than min_silence_sec and filter short blips
        merged: list[list[float]] = []
        for s, e in raw_segs:
            if merged and (s - merged[-1][1]) < min_silence_sec:
                merged[-1][1] = e
            else:
                merged.append([s, e])

        segments = []
        for s, e in merged:
            if (e - s) >= min_speech_sec:
                segments.append({
                    "start": round(max(0.0, s - pad_sec), 3),
                    "end": round(min(meta.duration, e + pad_sec), 3),
                })
        return segments, "energy_vad"


def transcribe_verbatim(
    input_path: str | Path,
    cache_dir: Path,
    *,
    model_size: str = "base",
    language: Optional[str] = None,
    verbatim_disfluencies: bool = True,
) -> dict[str, Any]:
    """Pre-segment with VAD and transcribe each speech segment independently with faster-whisper.

    Sets `condition_on_previous_text=False` and `word_timestamps=True` and preserves
    `avg_logprob`, `compression_ratio`, `no_speech_prob`, and per-word probabilities.
    """
    meta = probe_media(input_path)
    cache_dir.mkdir(parents=True, exist_ok=True)
    vad_segments, vad_engine = detect_speech_segments(meta.path)

    utterances: list[dict[str, Any]] = []
    asr_engine = "faster_whisper"
    try:
        from faster_whisper import WhisperModel  # type: ignore
        model = WhisperModel(model_size, device="cpu", compute_type="int8")
        initial_prompt = (
            "Um, uh, like, you know, verbatim transcription keeping stutters and hesitations."
            if verbatim_disfluencies
            else None
        )
        with tempfile.TemporaryDirectory(prefix="refilm_asr_") as tmpdir:
            tmp_path = Path(tmpdir)
            for idx, seg in enumerate(vad_segments):
                seg_wav = tmp_path / f"seg_{idx:04d}.wav"
                dur = max(0.05, seg["end"] - seg["start"])
                subprocess.run(
                    [
                        _ffmpeg(), "-y", "-v", "error",
                        "-ss", str(seg["start"]),
                        "-t", str(dur),
                        "-i", meta.path,
                        "-vn", "-ac", "1", "-ar", "16000",
                        "-acodec", "pcm_s16le",
                        str(seg_wav),
                    ],
                    check=True,
                    timeout=60,
                )
                fw_segs, _info = model.transcribe(
                    str(seg_wav),
                    language=language,
                    word_timestamps=True,
                    condition_on_previous_text=False,
                    initial_prompt=initial_prompt,
                    vad_filter=False,
                )
                for fseg in fw_segs:
                    words = []
                    for w in (fseg.words or []):
                        words.append({
                            "word": w.word.strip(),
                            "start": round(seg["start"] + float(w.start), 3),
                            "end": round(seg["start"] + float(w.end), 3),
                            "probability": round(float(getattr(w, "probability", 1.0)), 4),
                        })
                    utterances.append({
                        "id": f"utt_{len(utterances) + 1:04d}",
                        "start": round(seg["start"] + float(fseg.start), 3),
                        "end": round(seg["start"] + float(fseg.end), 3),
                        "text": fseg.text.strip(),
                        "avg_logprob": round(float(fseg.avg_logprob), 4),
                        "compression_ratio": round(float(fseg.compression_ratio), 4),
                        "no_speech_prob": round(float(fseg.no_speech_prob), 4),
                        "words": words,
                    })
    except Exception as exc:
        asr_engine = f"vad_only_fallback ({type(exc).__name__})"
        for idx, seg in enumerate(vad_segments):
            utterances.append({
                "id": f"utt_{idx + 1:04d}",
                "start": seg["start"],
                "end": seg["end"],
                "text": "",
                "avg_logprob": 0.0,
                "compression_ratio": 1.0,
                "no_speech_prob": 0.0,
                "words": [],
            })

    transcript_doc = {
        "schemaVersion": 1,
        "inputPath": meta.path,
        "duration": meta.duration,
        "vadEngine": vad_engine,
        "asrEngine": asr_engine,
        "verbatimDisfluencies": verbatim_disfluencies,
        "vadSegments": vad_segments,
        "utterances": utterances,
    }
    out_path = cache_dir / f"{Path(meta.path).stem}_transcript_{uuid.uuid4().hex[:6]}.json"
    _atomic_write_json(out_path, transcript_doc)
    return {
        "transcriptPath": str(out_path),
        "transcript": transcript_doc,
    }


def _normalize_text(text: str) -> str:
    cleaned = re.sub(r"[^a-z0-9\s]", " ", text.lower())
    tokens = [t for t in cleaned.split() if t not in FILLER_WORDS]
    return " ".join(tokens)


def _text_similarity(a: str, b: str) -> float:
    na, nb = _normalize_text(a), _normalize_text(b)
    if not na or not nb:
        return 0.0
    seq_ratio = difflib.SequenceMatcher(None, na, nb).ratio()
    ta, tb = set(na.split()), set(nb.split())
    jaccard = len(ta & tb) / max(1, len(ta | tb))
    # Also check prefix match for aborted false starts ("Today we are going to..." -> "Today we are going to build...")
    prefix_bonus = 0.0
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter.split()) >= 3 and longer.startswith(shorter[: max(12, int(len(shorter) * 0.8))]):
        prefix_bonus = 0.85
    return round(max(seq_ratio, jaccard, prefix_bonus), 4)


def plan_smart_cuts(
    cache_dir: Path,
    *,
    transcript: Optional[dict[str, Any]] = None,
    transcript_path: Optional[str | Path] = None,
    min_silence_sec: float = 0.6,
    retake_similarity: float = 0.65,
    dry_run: bool = True,
) -> dict[str, Any]:
    """Generate an auditable `cut_plan.json` classifying silence, fillers, gibberish, and repeated takes."""
    if transcript is None:
        if not transcript_path:
            raise TranscriptError("Either transcript or transcriptPath is required")
        transcript = json.loads(Path(transcript_path).read_text(encoding="utf-8"))

    duration = float(transcript.get("duration") or 0.0)
    utterances = sorted(transcript.get("utterances") or [], key=lambda u: float(u["start"]))

    # Step 1: Classify each utterance for gibberish / filler first
    prelim: list[dict[str, Any]] = []
    for u in utterances:
        start = float(u["start"])
        end = float(u["end"])
        text = str(u.get("text") or "").strip()
        avg_logprob = float(u.get("avg_logprob", 0.0))
        comp_ratio = float(u.get("compression_ratio", 1.0))
        no_speech = float(u.get("no_speech_prob", 0.0))
        words = u.get("words") or []
        avg_word_prob = (
            sum(float(w.get("probability", 1.0)) for w in words) / len(words)
            if words
            else 1.0
        )

        action = "keep"
        reason = "clean_speech"
        confidence = round(max(0.0, min(1.0, avg_word_prob)), 4)

        # Native ASR gibberish/hallucination signals
        gibberish_reasons = []
        if avg_logprob < -1.0:
            gibberish_reasons.append(f"avg_logprob={avg_logprob:.2f}<-1.0")
        if comp_ratio > 2.4:
            gibberish_reasons.append(f"compression_ratio={comp_ratio:.2f}>2.4")
        if no_speech > 0.6:
            gibberish_reasons.append(f"no_speech_prob={no_speech:.2f}>0.6")
        if words and avg_word_prob < 0.35:
            gibberish_reasons.append(f"avg_word_prob={avg_word_prob:.2f}<0.35")

        tokens = re.findall(r"[a-zA-Z']+", text.lower())
        if gibberish_reasons:
            action = "cut_gibberish"
            reason = "; ".join(gibberish_reasons)
            confidence = round(1.0 - min(0.95, avg_word_prob), 4)
        elif tokens and all(t in FILLER_WORDS for t in tokens):
            action = "cut_filler"
            reason = f"pure_filler: {text}"
            confidence = 0.95

        prelim.append({
            "id": u.get("id") or f"seg_{len(prelim) + 1:04d}",
            "start": round(start, 3),
            "end": round(end, 3),
            "text": text,
            "action": action,
            "reason": reason,
            "confidence": confidence,
            "words": words,
            "avg_logprob": avg_logprob,
        })

    # Step 2: Detect repeated takes across consecutive kept utterances (keep cleanest final take)
    kept_indices = [i for i, item in enumerate(prelim) if item["action"] == "keep"]
    for pos in range(len(kept_indices) - 1):
        i_prev = kept_indices[pos]
        i_next = kept_indices[pos + 1]
        sim = _text_similarity(prelim[i_prev]["text"], prelim[i_next]["text"])
        if sim >= retake_similarity:
            prelim[i_prev]["action"] = "cut_retake"
            prelim[i_prev]["reason"] = f"repeated_take_superseded_by_{prelim[i_next]['id']} (similarity={sim:.2f})"
            prelim[i_prev]["confidence"] = sim

    # Step 3: Split out inline filler words inside kept utterances if word timestamps are present
    expanded: list[dict[str, Any]] = []
    for item in prelim:
        if item["action"] != "keep" or not item.get("words"):
            expanded.append({k: v for k, v in item.items() if k not in ("words", "avg_logprob")})
            continue
        words = item["words"]
        # Check if there are isolated filler words with distinct timestamps
        has_filler = any(re.sub(r"[^a-z]", "", str(w.get("word", "")).lower()) in FILLER_WORDS for w in words)
        if not has_filler:
            expanded.append({k: v for k, v in item.items() if k not in ("words", "avg_logprob")})
            continue

        cur_words: list[dict[str, Any]] = []
        for w in words:
            clean_w = re.sub(r"[^a-z]", "", str(w.get("word", "")).lower())
            if clean_w in FILLER_WORDS:
                if cur_words:
                    expanded.append({
                        "id": f"{item['id']}_k{len(expanded)}",
                        "start": round(float(cur_words[0]["start"]), 3),
                        "end": round(float(cur_words[-1]["end"]), 3),
                        "text": " ".join(str(x["word"]) for x in cur_words),
                        "action": "keep",
                        "reason": "clean_speech",
                        "confidence": item["confidence"],
                    })
                    cur_words = []
                expanded.append({
                    "id": f"{item['id']}_f{len(expanded)}",
                    "start": round(float(w["start"]), 3),
                    "end": round(float(w["end"]), 3),
                    "text": str(w["word"]),
                    "action": "cut_filler",
                    "reason": f"inline_filler: {w['word']}",
                    "confidence": 0.9,
                })
            else:
                cur_words.append(w)
        if cur_words:
            expanded.append({
                "id": f"{item['id']}_k{len(expanded)}",
                "start": round(float(cur_words[0]["start"]), 3),
                "end": round(float(cur_words[-1]["end"]), 3),
                "text": " ".join(str(x["word"]) for x in cur_words),
                "action": "keep",
                "reason": "clean_speech",
                "confidence": item["confidence"],
            })

    # Step 4: Insert explicit cut_silence entries for long gaps
    final_items: list[dict[str, Any]] = []
    cursor = 0.0
    for item in sorted(expanded, key=lambda x: x["start"]):
        gap = item["start"] - cursor
        if gap >= min_silence_sec:
            final_items.append({
                "id": f"sil_{len(final_items) + 1:04d}",
                "start": round(cursor, 3),
                "end": round(item["start"], 3),
                "text": "",
                "action": "cut_silence",
                "reason": f"silence_gap={gap:.2f}s>={min_silence_sec}s",
                "confidence": 0.99,
            })
        final_items.append(item)
        cursor = max(cursor, item["end"])

    if duration > 0 and (duration - cursor) >= min_silence_sec:
        final_items.append({
            "id": f"sil_{len(final_items) + 1:04d}",
            "start": round(cursor, 3),
            "end": round(duration, 3),
            "text": "",
            "action": "cut_silence",
            "reason": f"trailing_silence={duration - cursor:.2f}s>={min_silence_sec}s",
            "confidence": 0.99,
        })

    counts: dict[str, int] = {}
    for it in final_items:
        counts[it["action"]] = counts.get(it["action"], 0) + 1

    cut_plan = {
        "schemaVersion": 1,
        "inputPath": transcript.get("inputPath"),
        "sourceDuration": duration,
        "dryRun": dry_run,
        "summary": {
            "totalSegments": len(final_items),
            "counts": counts,
            "keptDuration": round(sum(it["end"] - it["start"] for it in final_items if it["action"] == "keep"), 3),
            "removedDuration": round(sum(it["end"] - it["start"] for it in final_items if it["action"] != "keep"), 3),
        },
        "segments": final_items,
    }
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_path = cache_dir / f"cut_plan_{uuid.uuid4().hex[:6]}.json"
    _atomic_write_json(out_path, cut_plan)
    return {
        "cutPlanPath": str(out_path),
        "cutPlan": cut_plan,
    }


def apply_cut_plan(
    router: Any,
    *,
    project_id: str,
    cut_plan: Optional[dict[str, Any]] = None,
    cut_plan_path: Optional[str | Path] = None,
    source_path: Optional[str] = None,
    asset_id: Optional[str] = None,
    crossfade_ms: float = 30.0,
    dry_run: bool = False,
    edit_lease_id: str = "",
) -> dict[str, Any]:
    """Apply keep segments from cut_plan.json non-destructively onto the timeline with audio crossfades."""
    if cut_plan is None:
        if not cut_plan_path:
            raise TranscriptError("Either cutPlan or cutPlanPath is required")
        cut_plan = json.loads(Path(cut_plan_path).read_text(encoding="utf-8"))

    keeps = [seg for seg in (cut_plan.get("segments") or []) if seg.get("action") == "keep" and seg["end"] > seg["start"]]
    if not keeps:
        raise TranscriptError("cut_plan contains no keep segments")

    fade_sec = round(max(0.0, min(crossfade_ms, 100.0)) / 1000.0, 4)
    src = source_path or cut_plan.get("inputPath")
    operations: list[dict[str, Any]] = []
    cursor = 0.0
    for idx, seg in enumerate(keeps):
        dur = round(float(seg["end"]) - float(seg["start"]), 4)
        cid = f"keep_{idx + 1:03d}"
        insert_op: dict[str, Any] = {
            "op": "insert",
            "clipId": cid,
            "sourceStart": float(seg["start"]),
            "timelineStart": round(cursor, 4),
            "timelineEnd": round(cursor + dur, 4),
        }
        if asset_id:
            insert_op["assetId"] = asset_id
        elif src:
            insert_op["sourcePath"] = src
        operations.append(insert_op)

        if fade_sec > 0 and dur > fade_sec * 2.5:
            operations.append({
                "op": "audio",
                "clipId": cid,
                "fadeIn": fade_sec if idx > 0 else 0.0,
                "fadeOut": fade_sec if idx < len(keeps) - 1 else 0.0,
            })
        cursor += dur

    if dry_run:
        return {
            "dryRun": True,
            "projectId": project_id,
            "keptClips": len(keeps),
            "outputDuration": round(cursor, 3),
            "crossfadeMs": crossfade_ms,
            "plannedOperations": operations,
        }

    applied = router._tool_timeline_edit({
        "projectId": project_id,
        "operations": operations,
        "editLeaseId": edit_lease_id,
        "actor": "smart_cut_engine",
    })
    return {
        "dryRun": False,
        "projectId": project_id,
        "keptClips": len(keeps),
        "outputDuration": round(cursor, 3),
        "crossfadeMs": crossfade_ms,
        "applied": applied,
    }
