"""Retrieval: vector / BM25 / hybrid / rerank search over indexed chunks."""
from __future__ import annotations

from collections import defaultdict

from src.rag.types import Chunk, Embedder, Hit, Mode, Reranker

# Reciprocal Rank Fusion smoothing constant.
RRF_K = 60


def _store_hits(store, id_scores: list[tuple[str, float]], source: str) -> list[Hit]:
    """Resolve ``(chunk_id, score)`` pairs into ``Hit`` objects, preserving order."""
    ids = [cid for cid, _ in id_scores]
    by_id = {c.chunk_id: c for c in store.get_chunks(ids)}
    return [
        Hit(chunk=by_id[cid], score=float(score), source=source)  # type: ignore[arg-type]
        for cid, score in id_scores
        if cid in by_id
    ]


def _rrf_fuse(
    vector_ids: list[tuple[str, float]], bm25_ids: list[tuple[str, float]]
) -> list[tuple[str, float]]:
    """Fuse two ranked lists with Reciprocal Rank Fusion.

    ``score(id) = sum(1 / (RRF_K + rank))`` over each list, ranks starting at 1.
    Ties are broken by best individual rank, then ``chunk_id``.
    """
    rrf: dict[str, float] = defaultdict(float)
    best_rank: dict[str, int] = {}
    for rank, (cid, _) in enumerate(vector_ids, start=1):
        rrf[cid] += 1.0 / (RRF_K + rank)
        best_rank[cid] = min(best_rank.get(cid, rank), rank)
    for rank, (cid, _) in enumerate(bm25_ids, start=1):
        rrf[cid] += 1.0 / (RRF_K + rank)
        best_rank[cid] = min(best_rank.get(cid, rank), rank)
    ranked = sorted(rrf, key=lambda cid: (-rrf[cid], best_rank[cid], cid))
    return [(cid, rrf[cid]) for cid in ranked]


def _overlap_ratio(a: Chunk, b: Chunk) -> float:
    """Fraction of the shorter of two windows that overlaps, in ``[0, 1]``."""
    overlap = min(a.end_sec, b.end_sec) - max(a.start_sec, b.start_sec)
    if overlap <= 0.0:
        return 0.0
    shorter = min(a.end_sec - a.start_sec, b.end_sec - b.start_sec)
    if shorter <= 0.0:
        return 0.0
    return overlap / shorter


def _dedupe_overlaps(hits: list[Hit]) -> list[Hit]:
    """Drop same-video chunks whose time spans overlap by >50% of the shorter.

    ``hits`` is assumed to be sorted best-first, so the first chunk of any
    overlapping pair (the higher-scored one) is the one kept.
    """
    kept: list[Hit] = []
    for hit in hits:
        if any(
            prev.chunk.video_id == hit.chunk.video_id
            and _overlap_ratio(prev.chunk, hit.chunk) > 0.5
            for prev in kept
        ):
            continue
        kept.append(hit)
    return kept


def search(
    store,
    embedder: Embedder,
    question: str,
    *,
    mode: Mode = "hybrid+rerank",
    k: int = 5,
    candidates: int = 8,
    reranker: Reranker | None = None,
    video_ids: list[str] | None = None,
) -> list[Hit]:
    """Retrieve the top ``k`` chunks for ``question`` under the given ``mode``."""
    if not question or not question.strip():
        return []

    # Over-fetch so that dropping overlapping windows still leaves k hits.
    fetch = max(k * 3, k + 10)
    if mode == "vector":
        scored = _store_hits(
            store, store.vector(embedder.embed_query(question), fetch, video_ids), "vector"
        )
        scored.sort(key=lambda h: (-h.score, h.chunk.chunk_id))
    elif mode == "bm25":
        scored = _store_hits(store, store.bm25(question, fetch, video_ids), "bm25")
        scored.sort(key=lambda h: (-h.score, h.chunk.chunk_id))
    elif mode in ("hybrid", "hybrid+rerank"):
        vec = store.vector(embedder.embed_query(question), candidates, video_ids)
        bm = store.bm25(question, candidates, video_ids)
        fused = _rrf_fuse(vec, bm)
        scored = _store_hits(store, fused, "hybrid")
        if mode == "hybrid+rerank":
            if reranker is None:
                raise ValueError("hybrid+rerank mode requires a reranker")
            texts = [h.chunk.index_text() for h in scored]
            r_scores = reranker.score(question, texts)
            scored = [
                Hit(chunk=h.chunk, score=float(s), source="rerank")
                for h, s in zip(scored, r_scores)
            ]
            scored.sort(key=lambda h: (-h.score, h.chunk.chunk_id))
    else:
        raise ValueError(f"unknown mode: {mode!r}")

    return _dedupe_overlaps(scored)[:k]
