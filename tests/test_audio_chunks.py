import os
import subprocess
from pathlib import Path

import pytest

from src.components import text_generater as tg


def _make_wav(path, seconds=6):
    """Generate a small test WAV via ffmpeg (sine wave)."""
    subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=%d" % seconds,
         "-ar", "16000", "-ac", "1", str(path)],
        check=True, capture_output=True,
    )


def _count_chunks(chunks, min_bytes=1):
    return len([c for c in chunks if os.path.getsize(c) >= min_bytes])


def test_prepare_audio_small_file_single_chunk(tmp_path, monkeypatch):
    wav = tmp_path / "small.wav"
    _make_wav(wav, seconds=4)
    monkeypatch.setattr(tg, "CHUNKS_DIR", str(tmp_path / "chunks"))

    chunks = tg.TextGenerator()._prepare_audio(str(wav))
    assert len(chunks) == 1
    assert chunks[0].endswith(".opus")
    assert os.path.getsize(chunks[0]) > 0


def test_prepare_audio_big_file_splits_into_chunks(tmp_path, monkeypatch):
    """Force the 'too big' branch with a tiny byte threshold + 2s segments."""
    wav = tmp_path / "longish.wav"
    _make_wav(wav, seconds=8)
    monkeypatch.setattr(tg, "CHUNKS_DIR", str(tmp_path / "chunks"))
    monkeypatch.setattr(tg, "MAX_UPLOAD_BYTES", 1)     # force split
    monkeypatch.setattr(tg, "SEGMENT_SECONDS", 2)      # 2s segments

    chunks = tg.TextGenerator()._prepare_audio(str(wav))
    assert len(chunks) >= 3, f"8s audio with 2s segments should yield >=3 chunks, got {len(chunks)}"
    assert all(c.endswith(".opus") for c in chunks)
    assert chunks == sorted(chunks), "chunks must be ordered by time"


def test_split_chunks_report_their_own_duration(tmp_path, monkeypatch):
    """Regression: stream-copied Ogg/Opus segments kept the source timestamps,
    so ffprobe reported each chunk's *end time* (2s, 4s, 6s...) as its duration.
    transcribe() sums those durations into offsets, which spread chunk n to
    SEGMENT_SECONDS * n(n+1)/2 and left growing gaps in long transcripts."""
    from src.components.transcriber import ffprobe_duration

    wav = tmp_path / "longish.wav"
    _make_wav(wav, seconds=8)
    monkeypatch.setattr(tg, "CHUNKS_DIR", str(tmp_path / "chunks"))
    monkeypatch.setattr(tg, "MAX_UPLOAD_BYTES", 1)
    monkeypatch.setattr(tg, "SEGMENT_SECONDS", 2)

    chunks = tg.prepare_audio(str(wav))
    durations = [ffprobe_duration(c) for c in chunks]
    assert all(d <= 2.5 for d in durations), durations
    assert sum(durations) == pytest.approx(8, abs=0.5)


def test_module_paths_are_project_relative(tmp_path, monkeypatch):
    assert not str(tg.TRANSCRIPT_DIR).startswith("C:")
    assert "data" in str(tg.TRANSCRIPT_DIR)
    assert not str(tg.CHUNKS_DIR).startswith("C:")
