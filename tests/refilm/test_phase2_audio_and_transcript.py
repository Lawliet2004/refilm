"""Phase 2 tests: 48 kHz audio_clean, two-pass loudnorm + sidechain ducking, smart cut planner & timeline apply."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from cutvoke.editing.service import EditService
from cutvoke.interfaces.mcp_server import MCPServer
from cutvoke.refilm.audio_pipeline import audio_clean, audio_normalize_and_duck, measure_loudness
from cutvoke.refilm.transcript_engine import detect_speech_segments, plan_smart_cuts
from cutvoke.storage.store import ProjectStore


def _make_noisy_voice_and_music(tmp_path: Path, duration: float = 4.0) -> tuple[Path, Path]:
    voice = tmp_path / "noisy_voice.mp4"
    music = tmp_path / "bg_music.wav"
    # Synthetic talking-head video with speech-band tone bursts + broadband fan noise
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"color=c=0x1e293b:s=640x360:r=30:d={duration}",
            "-f", "lavfi", "-i", f"sine=frequency=220:sample_rate=48000:duration={duration}",
            "-f", "lavfi", "-i", f"anoisesrc=color=pink:amplitude=0.04:sample_rate=48000:duration={duration}",
            "-filter_complex", "[1:a]volume=0.25[v];[v][2:a]amix=inputs=2:normalize=0:duration=first[a]",
            "-map", "0:v", "-map", "[a]",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", "48000", "-ac", "2",
            str(voice),
        ],
        check=True,
        timeout=30,
    )
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", f"sine=frequency=110:sample_rate=48000:duration={duration}",
            "-af", "volume=0.3",
            "-acodec", "pcm_s16le", "-ar", "48000", "-ac", "2",
            str(music),
        ],
        check=True,
        timeout=30,
    )
    return voice, music


def test_audio_clean_and_two_pass_loudnorm_with_ducking(tmp_path: Path):
    voice, music = _make_noisy_voice_and_music(tmp_path)
    cache_dir = tmp_path / "cache"

    cleaned = audio_clean(voice, cache_dir, mode="auto")
    assert Path(cleaned["outputPath"]).is_file()
    assert cleaned["sampleRate"] == 48000
    assert cleaned["driftSeconds"] <= 0.08
    assert cleaned["delayCompensated"] is True

    # Two-pass linear EBU R128 loudnorm + sidechain ducking
    mixed = audio_normalize_and_duck(
        cleaned["outputPath"],
        cache_dir,
        music_path=music,
        target_lufs=-14.0,
        true_peak=-1.5,
        lra=11.0,
    )
    assert Path(mixed["outputPath"]).is_file()
    assert mixed["ducked"] is True
    assert mixed["sampleRate"] == 48000
    # Acceptance criterion: passes -14 LUFS (+/- 1 dB) loudness check
    measured = measure_loudness(mixed["outputPath"], target_lufs=-14.0)
    assert abs(measured["input_i"] - (-14.0)) <= 1.0, f"Measured LUFS {measured['input_i']} outside -14 +/- 1 dB"


def test_vad_segments_silence_and_speech(tmp_path: Path):
    # 1s silence + 1s tone + 1s silence + 1s tone
    wav = tmp_path / "bursts.wav"
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=1.0",
            "-f", "lavfi", "-i", "sine=f=300:r=48000:d=1.0",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=1.0",
            "-f", "lavfi", "-i", "sine=f=350:r=48000:d=1.0",
            "-filter_complex", "[0:a][1:a][2:a][3:a]concat=n=4:v=0:a=1[a]",
            "-map", "[a]", "-acodec", "pcm_s16le",
            str(wav),
        ],
        check=True,
        timeout=30,
    )
    segs, engine = detect_speech_segments(wav)
    assert len(segs) == 2, f"Expected 2 speech segments from {engine}, got {segs}"
    assert 0.8 <= segs[0]["start"] <= 1.1
    assert 2.8 <= segs[1]["start"] <= 3.1


def test_plan_smart_cuts_flags_silence_filler_gibberish_and_retake(tmp_path: Path):
    voice, _ = _make_noisy_voice_and_music(tmp_path, duration=14.0)
    transcript = {
        "schemaVersion": 1,
        "inputPath": str(voice),
        "duration": 14.0,
        "utterances": [
            # Long leading silence (0.0 -> 1.2)
            {
                "id": "u1",
                "start": 1.2,
                "end": 2.0,
                "text": "um uh",
                "avg_logprob": -0.3,
                "compression_ratio": 1.1,
                "no_speech_prob": 0.1,
                "words": [
                    {"word": "um", "start": 1.2, "end": 1.5, "probability": 0.9},
                    {"word": "uh", "start": 1.6, "end": 2.0, "probability": 0.9},
                ],
            },
            {
                "id": "u2",
                "start": 2.1,
                "end": 3.5,
                "text": "mblgrbl fzzzt xkcd",
                "avg_logprob": -1.65,
                "compression_ratio": 2.8,
                "no_speech_prob": 0.72,
                "words": [
                    {"word": "mblgrbl", "start": 2.1, "end": 2.8, "probability": 0.18},
                    {"word": "fzzzt", "start": 2.8, "end": 3.5, "probability": 0.21},
                ],
            },
            # Take 1 (bad/earlier take)
            {
                "id": "u3",
                "start": 4.5,
                "end": 7.5,
                "text": "Today we are building a local video editor.",
                "avg_logprob": -0.25,
                "compression_ratio": 1.2,
                "no_speech_prob": 0.05,
                "words": [],
            },
            # Take 2 (clean final take — should be KEPT)
            {
                "id": "u4",
                "start": 7.8,
                "end": 11.2,
                "text": "Today we are building a local video editor with MCP.",
                "avg_logprob": -0.18,
                "compression_ratio": 1.2,
                "no_speech_prob": 0.02,
                "words": [],
            },
            # Clean closing sentence
            {
                "id": "u5",
                "start": 11.4,
                "end": 13.0,
                "text": "Let us run the tests now.",
                "avg_logprob": -0.15,
                "compression_ratio": 1.1,
                "no_speech_prob": 0.02,
                "words": [],
            },
        ],
    }

    planned = plan_smart_cuts(tmp_path / "plans", transcript=transcript, min_silence_sec=0.6, dry_run=True)
    plan_path = Path(planned["cutPlanPath"])
    assert plan_path.is_file()
    segs = planned["cutPlan"]["segments"]
    by_id = {s["id"]: s for s in segs}

    assert by_id["u1"]["action"] == "cut_filler"
    assert by_id["u2"]["action"] == "cut_gibberish"
    assert by_id["u3"]["action"] == "cut_retake"
    assert by_id["u4"]["action"] == "keep"
    assert by_id["u5"]["action"] == "keep"
    assert any(s["action"] == "cut_silence" for s in segs)

    # Apply cut plan non-destructively via MCP server
    store = ProjectStore(str(tmp_path / "p.sqlite"))
    service = EditService(store=store)
    mcp = MCPServer(service=service, media_dir=str(tmp_path / "media"), compact=True)
    try:
        mcp.call_tool("project_open", {"projectId": "p2", "aspect": "16:9", "fps": 30})
        dry = mcp.call_tool("apply_cut_plan", {
            "projectId": "p2",
            "cutPlanPath": str(plan_path),
            "sourcePath": str(voice),
            "crossfadeMs": 30.0,
            "dryRun": True,
        })
        assert dry["ok"] is True
        assert dry["dryRun"] is True
        assert dry["keptClips"] == 2

        applied = mcp.call_tool("apply_cut_plan", {
            "projectId": "p2",
            "cutPlanPath": str(plan_path),
            "sourcePath": str(voice),
            "crossfadeMs": 30.0,
            "dryRun": False,
        })
        assert applied["ok"] is True
        assert applied["keptClips"] == 2
        assert applied["applied"]["ok"] is True

        # Verify rollback works
        undone = mcp.call_tool("project_undo", {"projectId": "p2"})
        assert undone["ok"] is True
    finally:
        mcp.close()
        store.close()
