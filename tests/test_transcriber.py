import json
import os
import subprocess
from types import SimpleNamespace

import pytest

from src.components import transcriber as tr


# ---------- normalize & merge (unit) ----------

def test_normalize_segment_dict_with_offset():
    seg = tr.normalize_segment({"start": 1.5, "end": 3.0, "text": " hello "}, offset=600)
    assert seg == {"start": 601.5, "end": 603.0, "text": "hello"}


def test_normalize_segment_object_style():
    obj = SimpleNamespace(start=2.0, end=4.0, text="world")
    assert tr.normalize_segment(obj, offset=10) == {"start": 12.0, "end": 14.0, "text": "world"}


def test_normalize_empty_text_dropped():
    assert tr.normalize_segment({"start": 0, "end": 1, "text": "   "}) is None
    assert tr.normalize_segment(SimpleNamespace(start=0, end=1, text="")) is None


def test_merge_chunks_offsets_and_order():
    chunks = [
        (600.0, [{"start": 0.0, "end": 2.0, "text": "second chunk"},
                 {"start": 3.0, "end": 4.0, "text": " b"}]),
        (0.0, [{"start": 10.0, "end": 12.0, "text": "first but later-in-file"},
               {"start": 1.0, "end": 2.0, "text": "first"}]),
    ]
    merged = tr.merge_chunk_segments(chunks)
    starts = [s["start"] for s in merged]
    assert starts == sorted(starts)
    assert merged[0]["text"] == "first" and merged[0]["start"] == 1.0
    assert merged[2]["start"] == 600.0 and merged[2]["text"] == "second chunk"
    assert all(s["text"] for s in merged)


def test_build_full_text():
    text = tr.transcript_text([{"text": "A"}, {"text": "B"}, {"text": "C"}])
    assert text == "A B C"


# ---------- ffprobe (local integration) ----------

def test_ffprobe_duration(tmp_path):
    wav = tmp_path / "x.wav"
    subprocess.run(["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=5",
                    str(wav)], check=True, capture_output=True)
    d = tr.ffprobe_duration(str(wav))
    assert 4.0 < d < 7.0


# ---------- live network integration (skipped without key) ----------

def _have_key():
    try:
        from dotenv import load_dotenv
        load_dotenv()
    except Exception:
        pass
    return bool(os.getenv("GROK_API_KEY"))


@pytest.mark.skipif(not _have_key(), reason="GROK_API_KEY not set — live test")
def test_live_transcribe_zoo_clip():
    audio = "data/youtube/2026-11-10_20-02-23.mp3"
    if not os.path.exists(audio):  # keep suite portable
        pytest.skip("sample audio not present")
    out = tr.transcribe(audio)
    assert out["segments"] >= 1
    data = json.load(open(out["json"], encoding="utf-8"))
    assert data["text"].strip()
    assert data["duration"] > 10
    segs = data["segments"]
    assert all(s["end"] >= s["start"] for s in segs)
    assert segs == sorted(segs, key=lambda s: s["start"])
