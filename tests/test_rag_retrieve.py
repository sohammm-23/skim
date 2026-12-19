"""Tests for src.rag.retrieve and src.rag.answer (no network, no fastembed)."""
from __future__ import annotations

import numpy as np
import pytest

from src.rag.answer import answer, format_timestamp
from src.rag.embed import HashEmbedder
from src.rag.retrieve import search
from src.rag.types import Chunk, Hit


def mk(video_id: str, start: float, end: float, text: str = "",
       section: str = "", extra: str = "") -> Chunk:
    return Chunk(
        chunk_id=f"{video_id}:{int(start):06d}",
        video_id=video_id,
        video_title=f"Title {video_id}",
        section_title=section,
        start_sec=float(start),
        end_sec=float(end),
        text=text,
        extra=extra,
    )


class FakeStore:
    """Implements the Store surface used by ``search``, driven by fixed lists."""

    def __init__(self, chunks, vector_results=(), bm25_results=()):
        self._chunks = {c.chunk_id: c for c in chunks}
        self.vector_results = list(vector_results)
        self.bm25_results = list(bm25_results)
        self.vector_calls: list = []
        self.bm25_calls: list = []

    def vector(self, qvec, k, video_ids=None):
        self.vector_calls.append((k, video_ids))
        return self.vector_results[:k]

    def bm25(self, query, k, video_ids=None):
        self.bm25_calls.append((query, k, video_ids))
        return self.bm25_results[:k]

    def get_chunks(self, ids):
        return [self._chunks[i] for i in ids if i in self._chunks]


class FakeReranker:
    name = "fake"

    def __init__(self, scores=None):
        self.scores = scores

    def score(self, query, texts):
        if self.scores is not None:
            return list(self.scores)
        return [float(len(texts) - i) for i in range(len(texts))]


class FakeLLM:
    def __init__(self, reply: str = ""):
        self.reply = reply
        self.calls: list = []

    def complete(self, system, user):
        self.calls.append((system, user))
        return self.reply


# --------------------------------------------------------------------------- #
# search(): modes
# --------------------------------------------------------------------------- #

def test_vector_mode():
    chunks = [mk("a", 0, 10, "alpha"), mk("b", 0, 10, "beta")]
    store = FakeStore(chunks, vector_results=[("b:000000", 0.5), ("a:000000", 0.9)])
    hits = search(store, HashEmbedder(), "alpha", mode="vector", k=2)
    assert [h.source for h in hits] == ["vector", "vector"]
    assert [h.chunk.chunk_id for h in hits] == ["a:000000", "b:000000"]


def test_bm25_mode():
    chunks = [mk("a", 0, 10, "alpha"), mk("b", 0, 10, "beta")]
    store = FakeStore(chunks, bm25_results=[("a:000000", 4.0), ("b:000000", 9.0)])
    hits = search(store, HashEmbedder(), "beta", mode="bm25", k=2)
    assert [h.source for h in hits] == ["bm25", "bm25"]
    assert [h.chunk.chunk_id for h in hits] == ["b:000000", "a:000000"]


def test_hybrid_rrf_math():
    chunks = [mk(v, 0, 10, "") for v in ("a", "b", "c", "d")]
    store = FakeStore(
        chunks,
        vector_results=[("a:000000", 0.9), ("b:000000", 0.8), ("c:000000", 0.7)],
        bm25_results=[("b:000000", 5.0), ("c:000000", 4.0), ("d:000000", 3.0)],
    )
    hits = search(store, HashEmbedder(), "q", mode="hybrid", k=10)
    assert [h.chunk.chunk_id for h in hits] == [
        "b:000000", "c:000000", "a:000000", "d:000000",
    ]
    assert all(h.source == "hybrid" for h in hits)
    scores = {h.chunk.chunk_id: h.score for h in hits}
    assert scores["b:000000"] == pytest.approx(1 / 62 + 1 / 61)
    assert scores["c:000000"] == pytest.approx(1 / 63 + 1 / 62)
    assert scores["a:000000"] == pytest.approx(1 / 61)
    assert scores["d:000000"] == pytest.approx(1 / 63)


def test_hybrid_rrf_tie_broken_by_chunk_id():
    chunks = [mk("x", 0, 10, ""), mk("y", 0, 10, "")]
    store = FakeStore(
        chunks,
        vector_results=[("x:000000", 0.9)],
        bm25_results=[("y:000000", 0.9)],
    )
    hits = search(store, HashEmbedder(), "q", mode="hybrid", k=2)
    assert [h.chunk.chunk_id for h in hits] == ["x:000000", "y:000000"]


def test_rerank_reorders():
    chunks = [mk("a", 0, 10, "zebra"), mk("b", 0, 10, "apple")]
    store = FakeStore(
        chunks,
        vector_results=[("a:000000", 0.9), ("b:000000", 0.8)],
        bm25_results=[("a:000000", 5.0), ("b:000000", 4.0)],
    )
    reranker = FakeReranker(scores=[0.1, 0.9])
    hits = search(store, HashEmbedder(), "apple", mode="hybrid+rerank", k=2, reranker=reranker)
    assert [h.chunk.chunk_id for h in hits] == ["b:000000", "a:000000"]
    assert all(h.source == "rerank" for h in hits)
    assert [h.score for h in hits] == [0.9, 0.1]


def test_rerank_requires_reranker():
    store = FakeStore(
        [mk("a", 0, 10, "x")],
        vector_results=[("a:000000", 1.0)],
        bm25_results=[("a:000000", 1.0)],
    )
    with pytest.raises(ValueError):
        search(store, HashEmbedder(), "q", mode="hybrid+rerank", reranker=None)


def test_overlap_dedupe():
    keep = mk("v1", 0, 10, "keep")
    drop = mk("v1", 4, 14, "drop")   # overlaps keep by 6s/10s = 0.6
    far = mk("v1", 20, 30, "far")
    store = FakeStore(
        [keep, drop, far],
        vector_results=[(keep.chunk_id, 0.9), (drop.chunk_id, 0.6), (far.chunk_id, 0.3)],
    )
    hits = search(store, HashEmbedder(), "q", mode="vector", k=3)
    assert [h.chunk.chunk_id for h in hits] == [keep.chunk_id, far.chunk_id]


def test_empty_question():
    store = FakeStore([mk("a", 0, 10, "x")], vector_results=[("a:000000", 1.0)])
    assert search(store, HashEmbedder(), "", mode="vector") == []
    assert search(store, HashEmbedder(), "   ", mode="hybrid+rerank") == []


def test_video_ids_forwarded():
    store = FakeStore(
        [mk("a", 0, 10, "x")],
        vector_results=[("a:000000", 1.0)],
        bm25_results=[("a:000000", 1.0)],
    )
    search(store, HashEmbedder(), "q", mode="vector", k=1, video_ids=["a"])
    fetched, vids = store.vector_calls[-1]
    assert vids == ["a"]
    assert fetched >= 1   # over-fetches so overlap-dedupe still leaves k hits


# --------------------------------------------------------------------------- #
# answer(): refusals
# --------------------------------------------------------------------------- #

def test_answer_no_hits():
    llm = FakeLLM("hello")
    ans = answer("q", [], llm)
    assert ans.refused
    assert ans.text == "I couldn't find this in your indexed lectures."
    assert llm.calls == []


def test_answer_low_rerank_score():
    hits = [Hit(chunk=mk("a", 0, 10, "x"), score=0.1, source="rerank")]
    llm = FakeLLM("hello")
    ans = answer("q", hits, llm, min_rerank_score=0.5)
    assert ans.refused
    assert llm.calls == []


def test_answer_above_threshold_calls_llm():
    hits = [Hit(chunk=mk("a", 0, 10, "x"), score=0.9, source="rerank")]
    llm = FakeLLM("answer [1]")
    ans = answer("q", hits, llm, min_rerank_score=0.5)
    assert not ans.refused
    assert len(llm.calls) == 1


def test_answer_mixed_sources_ignore_threshold():
    hits = [Hit(chunk=mk("a", 0, 10, "x"), score=0.1, source="hybrid")]
    llm = FakeLLM("answer [1]")
    ans = answer("q", hits, llm, min_rerank_score=0.5)
    assert not ans.refused


def test_answer_not_found():
    hits = [Hit(chunk=mk("a", 0, 10, "x"), score=0.9, source="rerank")]
    llm = FakeLLM("  not_found \n")
    ans = answer("q", hits, llm)
    assert ans.refused
    assert ans.text == "I couldn't find this in your indexed lectures."


# --------------------------------------------------------------------------- #
# answer(): citation parsing
# --------------------------------------------------------------------------- #

def test_citation_parsing():
    chunks = [mk("a", 0, 10, "x"), mk("b", 0, 10, "y"), mk("c", 0, 10, "z")]
    hits = [Hit(chunk=c, score=1.0, source="rerank") for c in chunks]
    llm = FakeLLM("Sentence one [1][3] and again [1], but [9] is bogus.")
    ans = answer("q", hits, llm)
    assert not ans.refused
    assert "[1][3]" in ans.text
    assert "[9]" not in ans.text
    assert [c.n for c in ans.citations] == [1, 3]
    assert ans.citations[0].chunk.chunk_id == chunks[0].chunk_id
    assert ans.citations[1].chunk.chunk_id == chunks[2].chunk_id


@pytest.mark.parametrize("raw, expected_text, expected_ns", [
    ("Probes restart pods【1】.", "Probes restart pods[1].", [1]),          # gpt-oss style
    ("Probes restart pods【2†L3-L5】.", "Probes restart pods[2].", [2]),
    ("Both say so [1, 3].", "Both say so [1][3].", [1, 3]),
    ("Mixed【3】 and [1,2].", "Mixed[3] and [1][2].", [3, 1, 2]),
])
def test_citation_marker_variants(raw, expected_text, expected_ns):
    chunks = [mk("a", 0, 10, "x"), mk("b", 0, 10, "y"), mk("c", 0, 10, "z")]
    hits = [Hit(chunk=c, score=1.0, source="rerank") for c in chunks]
    ans = answer("q", hits, FakeLLM(raw))
    assert ans.text == expected_text
    assert [c.n for c in ans.citations] == expected_ns


def test_citation_urls():
    yt = mk("dQw4w9WgXcQ", 65, 75, "x")
    local = mk("my-local-job", 0, 10, "y")
    hits = [Hit(chunk=yt, score=1.0, source="rerank"),
            Hit(chunk=local, score=0.9, source="rerank")]
    llm = FakeLLM("A [1] and B [2].")
    ans = answer("q", hits, llm)
    assert ans.citations[0].url == "https://youtu.be/dQw4w9WgXcQ?t=65"
    assert ans.citations[1].url is None


# --------------------------------------------------------------------------- #
# format_timestamp
# --------------------------------------------------------------------------- #

def test_format_timestamp():
    assert format_timestamp(0) == "00:00"
    assert format_timestamp(65.0) == "01:05"
    assert format_timestamp(3599.0) == "59:59"
    assert format_timestamp(3600.0) == "1:00:00"
    assert format_timestamp(3661.0) == "1:01:01"


# --------------------------------------------------------------------------- #
# HashEmbedder
# --------------------------------------------------------------------------- #

def test_hash_embedder_determinism_and_norm():
    a = HashEmbedder(dim=128)
    b = HashEmbedder(dim=128)
    va = a.embed_query("hello world")
    vb = b.embed_query("hello world")
    assert np.array_equal(va, vb)
    assert va.shape == (128,)
    assert va.dtype == np.float32
    assert abs(float(np.linalg.norm(va)) - 1.0) < 1e-6


def test_hash_embedder_documents_norm():
    vecs = HashEmbedder(dim=16).embed_documents(["alpha", "beta", "gamma"])
    assert vecs.shape == (3, 16)
    assert np.allclose(np.linalg.norm(vecs, axis=1), 1.0, atol=1e-6)


def test_hash_embedder_distinguishes_and_empty():
    emb = HashEmbedder(dim=64)
    assert not np.array_equal(emb.embed_query("apple"), emb.embed_query("banana"))
    empty = emb.embed_query("")
    assert empty.shape == (64,)
    assert not np.any(empty)
