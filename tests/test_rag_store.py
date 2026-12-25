"""Tests for the RAG data layer: chunker, store, and incremental indexing.

No network, no src/rag/embed.py dependency: a deterministic fake embedder is
defined locally.
"""
from __future__ import annotations

import hashlib
import json
import re

import numpy as np
import pytest

from src.rag.chunker import build_chunks
from src.rag.index import index_jobs
from src.rag.store import Store
from src.rag.types import Chunk


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _seg(start: float, end: float, text: str) -> dict:
    return {"start": start, "end": end, "text": text}


def _write_transcript(job, segments: list[dict]) -> None:
    job.mkdir(parents=True, exist_ok=True)
    duration = max((s["end"] for s in segments), default=0.0)
    (job / "transcript.json").write_text(
        json.dumps({"duration": duration, "segments": segments})
    )


def _write_notes(job, sections: list[dict]) -> None:
    notes_dir = job / "notes"
    notes_dir.mkdir(parents=True, exist_ok=True)
    (notes_dir / "notes.json").write_text(json.dumps({"sections": sections}))


def _chunk(chunk_id: str, video_id: str, text: str, **kwargs) -> Chunk:
    return Chunk(
        chunk_id=chunk_id,
        video_id=video_id,
        video_title=kwargs.get("video_title", video_id),
        section_title=kwargs.get("section_title", ""),
        start_sec=kwargs.get("start_sec", 0.0),
        end_sec=kwargs.get("end_sec", 10.0),
        text=text,
        extra=kwargs.get("extra", ""),
        sha=kwargs.get("sha", "x"),
    )


class FakeEmbedder:
    """Deterministic bag-of-words hasher embedding into ``dim`` dimensions."""

    def __init__(self, dim: int = 64, name: str = "fake-hash-64"):
        self.dim = dim
        self.name = name

    def _vec(self, text: str) -> np.ndarray:
        vec = np.zeros(self.dim, dtype=np.float32)
        for word in re.findall(r"[A-Za-z0-9]+", text.lower()):
            h = hashlib.md5(word.encode()).digest()
            idx = int.from_bytes(h[:4], "little") % self.dim
            sign = 1.0 if h[4] % 2 == 0 else -1.0
            vec[idx] += sign
        norm = float(np.linalg.norm(vec))
        if norm == 0.0:
            h = hashlib.sha256(text.encode()).digest()
            vec = (np.frombuffer(h, dtype=np.uint8)[: self.dim].astype(np.float32) - 127.5)
            norm = float(np.linalg.norm(vec))
        return (vec / norm).astype(np.float32)

    def embed_documents(self, texts) -> np.ndarray:
        if not texts:
            return np.empty((0, self.dim), dtype=np.float32)
        return np.vstack([self._vec(t) for t in texts]).astype(np.float32)

    def embed_query(self, text: str) -> np.ndarray:
        return self._vec(text)


# --------------------------------------------------------------------------- #
# chunker
# --------------------------------------------------------------------------- #
def test_window_sizing_overlap_no_split(tmp_path):
    job = tmp_path / "video1"
    segments = [_seg(i * 10.0, (i + 1) * 10.0, f"sentence {i}") for i in range(20)]
    _write_transcript(job, segments)

    chunks = build_chunks(str(job), target_sec=75.0, max_sec=120.0)

    assert [(c.start_sec, c.end_sec) for c in chunks] == [
        (0.0, 80.0),
        (70.0, 150.0),
        (140.0, 200.0),
    ]
    # Never split a segment: text is exactly the joined whole segments.
    assert chunks[0].text == " ".join(f"sentence {i}" for i in range(8))
    assert chunks[1].text == " ".join(f"sentence {i}" for i in range(7, 15))
    assert chunks[2].text == " ".join(f"sentence {i}" for i in range(14, 20))
    # Overlap: the next window starts on the previous window's last segment.
    assert chunks[1].start_sec == 70.0
    assert chunks[2].start_sec == 140.0
    assert [c.chunk_id for c in chunks] == [
        "video1:000000",
        "video1:000070",
        "video1:000140",
    ]


def test_long_segment_is_own_window(tmp_path):
    job = tmp_path / "video2"
    _write_transcript(job, [_seg(0.0, 200.0, "one very long uninterrupted sentence")])

    chunks = build_chunks(str(job), target_sec=75.0, max_sec=120.0)

    assert len(chunks) == 1
    assert chunks[0].start_sec == 0.0
    assert chunks[0].end_sec == 200.0
    assert chunks[0].text == "one very long uninterrupted sentence"


def test_section_and_video_title(tmp_path):
    job = tmp_path / "video3"
    _write_transcript(job, [_seg(0.0, 10.0, "alpha"), _seg(10.0, 20.0, "beta")])
    _write_notes(
        job,
        [
            {"title": "Intro", "ts_start": 0.0, "ts_end": 15.0, "images": []},
            {"title": "Body", "ts_start": 15.0, "ts_end": 30.0, "images": []},
        ],
    )

    chunks = build_chunks(str(job))

    assert len(chunks) == 1
    assert chunks[0].video_title == "Intro"
    assert chunks[0].section_title == "Intro"


def test_section_title_fallback(tmp_path):
    job = tmp_path / "video4"
    _write_transcript(job, [_seg(20.0, 30.0, "after the sections")])
    _write_notes(job, [{"title": "Only", "ts_start": 0.0, "ts_end": 15.0, "images": []}])

    chunks = build_chunks(str(job))

    assert chunks[0].video_title == "Only"
    assert chunks[0].section_title == "Only"


def test_no_notes_defaults_to_video_id(tmp_path):
    job = tmp_path / "video5"
    _write_transcript(job, [_seg(0.0, 5.0, "hello world")])

    chunks = build_chunks(str(job))

    assert chunks[0].video_title == "video5"
    assert chunks[0].section_title == ""


def test_captions_deduped_in_extra(tmp_path):
    job = tmp_path / "video6"
    _write_transcript(job, [_seg(0.0, 30.0, "one"), _seg(30.0, 60.0, "two")])
    _write_notes(
        job,
        [
            {
                "title": "T",
                "ts_start": 0.0,
                "ts_end": 100.0,
                "images": [
                    {"ts_start": 5.0, "ts_end": 10.0, "caption": "slide A", "ocr_text": "noise A"},
                    {"ts_start": 20.0, "ts_end": 25.0, "caption": "slide B", "ocr_text": "noise B"},
                    {"ts_start": 25.0, "ts_end": 30.0, "caption": "slide B", "ocr_text": "dup"},
                    {"ts_start": 40.0, "ts_end": 45.0, "caption": "slide C", "ocr_text": "noise C"},
                    {"ts_start": 60.0, "ts_end": 65.0, "caption": "slide D", "ocr_text": "outside"},
                ],
            }
        ],
    )

    chunks = build_chunks(str(job))

    assert len(chunks) == 1
    assert chunks[0].extra == "slide A\nslide B\nslide C"


def test_chunk_id_uniqueness(tmp_path):
    job = tmp_path / "video7"
    _write_transcript(
        job,
        [_seg(10.0, 10.9, "A"), _seg(10.9, 11.8, "B"), _seg(11.8, 12.7, "C")],
    )

    chunks = build_chunks(str(job), target_sec=1.0, max_sec=5.0)

    ids = [c.chunk_id for c in chunks]
    assert ids == ["video7:000010", "video7:000010-1"]
    assert len(set(ids)) == len(ids)


def test_missing_transcript_returns_empty(tmp_path):
    job = tmp_path / "video8"
    job.mkdir()
    assert build_chunks(str(job)) == []


def test_empty_and_blank_segments(tmp_path):
    job = tmp_path / "video9"
    _write_transcript(job, [_seg(0.0, 5.0, "   "), _seg(5.0, 10.0, "  real   words  ")])
    chunks = build_chunks(str(job))
    assert len(chunks) == 1
    assert chunks[0].text == "real words"

    _write_transcript(tmp_path / "video10", [])
    assert build_chunks(str(tmp_path / "video10")) == []


def test_malformed_transcript_raises(tmp_path):
    job = tmp_path / "video11"
    job.mkdir()
    (job / "transcript.json").write_text("{not valid json")
    with pytest.raises(ValueError) as exc_info:
        build_chunks(str(job))
    assert "transcript.json" in str(exc_info.value)


# --------------------------------------------------------------------------- #
# store: bm25 + vector
# --------------------------------------------------------------------------- #
def test_bm25_finds_rare_term_and_never_raises():
    embedder = FakeEmbedder()
    chunks = [
        _chunk("a:000000", "a", "the quick brown fox jumps over the lazy dog"),
        _chunk("b:000000", "b", "we saw a quokka at the wildlife sanctuary today"),
    ]
    store = Store(":memory:")
    store.upsert(chunks, embedder.embed_documents([c.index_text() for c in chunks]))

    top = store.bm25("quokka", k=5)
    assert top and top[0][0] == "b:000000"
    assert top[0][1] > 0

    # Free-text junk must never raise an FTS5 syntax error.
    result = store.bm25('what\'s "C++" (AND) OR NOT *?', k=5)
    assert isinstance(result, list)

    store.close()


def test_bm25_video_filter():
    embedder = FakeEmbedder()
    chunks = [
        _chunk("a:000000", "va", "alpha mentions quokka here"),
        _chunk("b:000000", "vb", "beta mentions quokka too"),
    ]
    store = Store(":memory:")
    store.upsert(chunks, embedder.embed_documents([c.index_text() for c in chunks]))

    all_hits = store.bm25("quokka", k=10)
    assert {cid for cid, _ in all_hits} == {"a:000000", "b:000000"}

    only_a = store.bm25("quokka", k=10, video_ids=["va"])
    assert {cid for cid, _ in only_a} == {"a:000000"}

    assert store.bm25("quokka", k=10, video_ids=["missing"]) == []

    store.close()


def test_vector_returns_nearest():
    embedder = FakeEmbedder()
    chunks = [
        _chunk("a:000000", "a", "the capital of france is paris"),
        _chunk("b:000000", "b", "backend systems are reliable scalable and maintainable"),
    ]
    store = Store(":memory:")
    store.upsert(chunks, embedder.embed_documents([c.index_text() for c in chunks]))

    q = embedder.embed_query("what is the capital of france")
    top = store.vector(q, k=2)

    assert [cid for cid, _ in top][0] == "a:000000"
    assert top[0][1] > top[1][1]

    store.close()


def test_vector_video_filter_and_empty():
    embedder = FakeEmbedder()
    chunks = [
        _chunk("a:000000", "va", "the capital of france is paris"),
        _chunk("b:000000", "vb", "the capital of italy is rome"),
    ]
    store = Store(":memory:")
    store.upsert(chunks, embedder.embed_documents([c.index_text() for c in chunks]))

    q = embedder.embed_query("capital of europe")

    only_a = store.vector(q, k=10, video_ids=["va"])
    assert {cid for cid, _ in only_a} == {"a:000000"}

    assert store.vector(q, k=10, video_ids=["missing"]) == []

    empty = Store(":memory:")
    assert empty.vector(q, k=10) == []
    assert empty.bm25("anything", k=10) == []
    empty.close()

    store.close()


def test_get_chunks_order_and_unknown_skipped():
    embedder = FakeEmbedder()
    chunks = [
        _chunk("a:000000", "a", "first"),
        _chunk("a:000001", "a", "second"),
    ]
    store = Store(":memory:")
    store.upsert(chunks, embedder.embed_documents([c.index_text() for c in chunks]))

    got = store.get_chunks(["a:000001", "missing", "a:000000"])
    assert [c.chunk_id for c in got] == ["a:000001", "a:000000"]

    store.close()


# --------------------------------------------------------------------------- #
# index_jobs integration
# --------------------------------------------------------------------------- #
def test_reindex_no_changes_embeds_zero(tmp_path):
    jobs = tmp_path / "jobs"
    _write_transcript(jobs / "v1", [_seg(0.0, 10.0, "hello world"), _seg(10.0, 20.0, "more words")])

    store = Store(str(tmp_path / "store.db"))
    embedder = FakeEmbedder()

    r1 = index_jobs(str(jobs), store, embedder)
    assert r1["videos"] == 1
    assert r1["embedded"] == r1["chunks"] > 0

    r2 = index_jobs(str(jobs), store, embedder)
    assert r2["embedded"] == 0
    assert r2["chunks"] == r1["chunks"]

    store.close()


def test_edit_segment_reembeds_affected_only(tmp_path):
    jobs = tmp_path / "jobs"
    job = jobs / "v1"
    segments = [_seg(i * 10.0, (i + 1) * 10.0, f"word{i}") for i in range(20)]
    _write_transcript(job, segments)

    store = Store(str(tmp_path / "store.db"))
    embedder = FakeEmbedder()
    index_jobs(str(jobs), store, embedder)

    # Editing the first segment only affects the first window.
    segments[0]["text"] = "completely different sentence"
    _write_transcript(job, segments)

    r = index_jobs(str(jobs), store, embedder)
    assert r["embedded"] == 1

    store.close()


def test_remove_segments_deletes_stale(tmp_path):
    jobs = tmp_path / "jobs"
    job = jobs / "v1"
    segments = [_seg(i * 10.0, (i + 1) * 10.0, f"word{i}") for i in range(20)]
    _write_transcript(job, segments)

    store = Store(str(tmp_path / "store.db"))
    embedder = FakeEmbedder()
    index_jobs(str(jobs), store, embedder)
    before = store.count()

    _write_transcript(job, segments[:10])
    r = index_jobs(str(jobs), store, embedder)

    assert r["deleted"] > 0
    assert store.count() < before

    store.close()


def test_embedder_name_change_forces_full_reembed(tmp_path):
    jobs = tmp_path / "jobs"
    _write_transcript(jobs / "v1", [_seg(0.0, 10.0, "hello world"), _seg(10.0, 20.0, "more words")])

    store = Store(str(tmp_path / "store.db"))

    r1 = index_jobs(str(jobs), store, FakeEmbedder(name="model-v1"))
    assert r1["embedded"] == r1["chunks"]
    assert store.get_meta("embedder") == "model-v1"

    r2 = index_jobs(str(jobs), store, FakeEmbedder(name="model-v2"))
    assert r2["embedded"] == r2["chunks"]
    assert store.get_meta("embedder") == "model-v2"

    store.close()


# --------------------------------------------------------------------------- #
# index_video (used by `skim open`)
# --------------------------------------------------------------------------- #
def test_index_video_touches_only_that_job(tmp_path):
    from src.rag.index import index_video

    jobs = tmp_path / "jobs"
    _write_transcript(jobs / "v1", [_seg(0.0, 10.0, "hello world")])
    _write_transcript(jobs / "v2", [_seg(0.0, 10.0, "other lecture")])
    store = Store(str(tmp_path / "store.db"))
    embedder = FakeEmbedder()

    r = index_video(str(jobs / "v1"), store, embedder)
    assert r["embedded"] == r["chunks"] > 0
    assert store.existing_shas("v1") and not store.existing_shas("v2")
    assert store.get_meta("embedder") == embedder.name
    assert index_video(str(jobs / "v1"), store, embedder)["embedded"] == 0
    store.close()


def test_index_video_rebuilds_all_on_embedder_change(tmp_path):
    from src.rag.index import index_video

    jobs = tmp_path / "jobs"
    _write_transcript(jobs / "v1", [_seg(0.0, 10.0, "hello world")])
    _write_transcript(jobs / "v2", [_seg(0.0, 10.0, "other lecture")])
    store = Store(str(tmp_path / "store.db"))
    index_jobs(str(jobs), store, FakeEmbedder())
    store.set_meta("embedder", "some-old-model")

    r = index_video(str(jobs / "v1"), store, FakeEmbedder())
    assert r["videos"] == 2 and r["embedded"] == r["chunks"]
    store.close()
