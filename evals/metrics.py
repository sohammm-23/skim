"""Pure metric functions for the RAG evaluation harness.

These have no dependency on the RAG modules (``src.rag.*``) or on any
database/network, so they can be unit-tested in isolation with hand-made
Hit/Chunk objects.
"""

from __future__ import annotations

import statistics

QUESTION_TYPES = ("factual", "conceptual", "keyword")


def is_relevant(hit, gold_start: float, gold_end: float, gold_video_id: str) -> bool:
    """Whether ``hit`` answers the question anchored at ``[gold_start, gold_end)``.

    A hit is relevant when it comes from the same video and its
    ``[start_sec, end_sec]`` window overlaps the gold span by at least one
    second, or the gold span sits entirely inside the hit.
    """
    chunk = hit.chunk
    if chunk.video_id != gold_video_id:
        return False
    overlap = min(chunk.end_sec, gold_end) - max(chunk.start_sec, gold_start)
    if overlap >= 1.0:
        return True
    contains = chunk.start_sec <= gold_start and chunk.end_sec >= gold_end
    return contains


def _relevant_rank(hits, gold, k: int) -> int | None:
    """1-based position of the first relevant hit in ``hits[:k]``, else None."""
    for i, hit in enumerate(hits[:k], start=1):
        if is_relevant(hit, gold["gold_start"], gold["gold_end"], gold["video_id"]):
            return i
    return None


def has_relevant_in_top_k(hits, gold, k: int) -> bool:
    """True if at least one relevant hit appears within the top ``k`` hits."""
    return _relevant_rank(hits, gold, k) is not None


def recall_at_k(results, k: int) -> float:
    """Fraction of ``(hits, gold)`` pairs with >=1 relevant hit in the top ``k``.

    ``results`` is an iterable of ``(hits, gold)`` tuples where ``gold`` is a
    mapping with ``gold_start``, ``gold_end`` and ``video_id`` keys.
    """
    results = list(results)
    if not results:
        return 0.0
    return sum(1 for hits, gold in results if has_relevant_in_top_k(hits, gold, k)) / len(results)


def mrr(results, k: int = 10) -> float:
    """Mean Reciprocal Rank over ``(hits, gold)`` tuples, considering top ``k``."""
    results = list(results)
    if not results:
        return 0.0
    total = 0.0
    for hits, gold in results:
        rank = _relevant_rank(hits, gold, k)
        if rank is not None:
            total += 1.0 / rank
    return total / len(results)


def recall_at_k_by_type(results, k: int = 5):
    """Recall@k grouped by question type -> ``{type: recall}``."""
    grouped: dict[str, list] = {}
    for hits, gold in results:
        grouped.setdefault(gold["type"], []).append((hits, gold))
    return {qtype: recall_at_k(items, k) for qtype, items in grouped.items()}


def median(values) -> float | None:
    """Median of a sequence, or None when empty."""
    values = list(values)
    if not values:
        return None
    return statistics.median(values)


def fmt_ts(seconds: float) -> str:
    """Format seconds as ``mm:ss`` (rounds to the nearest second)."""
    total = int(round(seconds))
    minutes, secs = divmod(total, 60)
    return f"{minutes:02d}:{secs:02d}"
