"""Unit tests for the RAG evaluation harness's pure metric functions.

These tests use hand-made Hit/Chunk objects and read the question set and
transcripts from disk. They intentionally do NOT import ``src.rag.store``,
``src.rag.embed`` or ``src.rag.retrieve`` (those modules may not exist yet).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import pytest

from evals.metrics import (
    has_relevant_in_top_k,
    is_relevant,
    mrr,
    recall_at_k,
    recall_at_k_by_type,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
QUESTIONS_PATH = PROJECT_ROOT / "evals" / "questions.jsonl"
JOBS_DIR = PROJECT_ROOT / "data" / "jobs"

VIDEO_IDS = ["0Rwb4Xmlcwc", "a3C1DMswClQ", "edfHZq5lrTA", "hcM__IyNwiI", "mZ27vUoOEB0"]


@dataclass(frozen=True)
class Chunk:
    video_id: str
    start_sec: float
    end_sec: float


@dataclass(frozen=True)
class Hit:
    chunk: Chunk
    score: float = 0.0


def make_hit(video_id, start, end, score=0.0) -> Hit:
    return Hit(Chunk(video_id, start, end), score)


def gold(start, end, video_id="v", qtype="factual") -> dict:
    return {"gold_start": start, "gold_end": end, "video_id": video_id, "type": qtype}


# --------------------------------------------------------------------------- #
# is_relevant — overlap rule edge cases
# --------------------------------------------------------------------------- #

def test_touching_at_a_single_point_is_not_relevant():
    hit = make_hit("v", 0.0, 10.0)
    assert is_relevant(hit, 10.0, 20.0, "v") is False


def test_one_second_overlap_is_relevant():
    hit = make_hit("v", 0.0, 10.0)
    assert is_relevant(hit, 9.0, 20.0, "v") is True


def test_subsecond_overlap_is_not_relevant():
    hit = make_hit("v", 0.0, 10.0)
    assert is_relevant(hit, 9.5, 20.0, "v") is False


def test_gold_fully_inside_chunk_is_relevant():
    hit = make_hit("v", 0.0, 30.0)
    assert is_relevant(hit, 5.0, 15.0, "v") is True


def test_gold_fully_inside_chunk_even_when_overlap_under_one_second():
    # A very short gold span that is entirely inside the chunk counts even
    # though its overlap is less than one second.
    hit = make_hit("v", 0.0, 20.0)
    assert is_relevant(hit, 10.0, 10.5, "v") is True


def test_different_video_is_not_relevant():
    hit = make_hit("a", 0.0, 30.0)
    assert is_relevant(hit, 5.0, 15.0, "b") is False


def test_overlap_boundary_is_inclusive():
    # [0, 10] vs gold [10, 20] touches (overlap 0) -> not relevant; but a
    # one-second shift makes it relevant.
    assert is_relevant(make_hit("v", 0.0, 10.0), 10.0, 20.0, "v") is False
    assert is_relevant(make_hit("v", 0.0, 11.0), 10.0, 20.0, "v") is True


# --------------------------------------------------------------------------- #
# recall_at_k / has_relevant_in_top_k
# --------------------------------------------------------------------------- #

def test_recall_at_k_counts_questions_with_any_relevant_hit():
    # Question 1 has its relevant hit at rank 3; question 2 has none.
    results = [
        ([make_hit("v", 0, 9), make_hit("v", 20, 30), make_hit("v", 10, 20)],
         gold(10.0, 20.0)),
        ([make_hit("v", 0, 5), make_hit("v", 6, 9), make_hit("v", 30, 40)],
         gold(10.0, 20.0)),
    ]
    assert has_relevant_in_top_k(results[0][0], results[0][1], k=2) is False
    assert has_relevant_in_top_k(results[0][0], results[0][1], k=3) is True
    assert recall_at_k(results, k=2) == pytest.approx(0.0)
    assert recall_at_k(results, k=3) == pytest.approx(0.5)


def test_recall_at_k_empty_results_is_zero():
    assert recall_at_k([], k=5) == 0.0


def test_recall_at_k_perfect_score():
    results = [([make_hit("v", 0, 20)], gold(5.0, 15.0))] * 4
    assert recall_at_k(results, k=1) == 1.0


# --------------------------------------------------------------------------- #
# mrr
# --------------------------------------------------------------------------- #

def test_mrr_averages_reciprocal_ranks():
    results = [
        ([make_hit("v", 20, 30), make_hit("v", 0, 20)], gold(5.0, 15.0)),   # rank 2
        ([make_hit("v", 0, 20)], gold(5.0, 15.0)),                            # rank 1
        ([make_hit("v", 40, 50)], gold(5.0, 15.0)),                           # none
    ]
    # 1/2 + 1/1 + 0 = 1.5 ; /3 = 0.5
    assert mrr(results, k=10) == pytest.approx(0.5)


def test_mrr_ignores_relevant_hits_beyond_k():
    results = [(
        [make_hit("v", 0, 5)] * 4 + [make_hit("v", 5, 15)],
        gold(5.0, 15.0),
    )]
    assert mrr(results, k=4) == pytest.approx(0.0)
    assert mrr(results, k=5) == pytest.approx(0.2)


# --------------------------------------------------------------------------- #
# recall_at_k_by_type
# --------------------------------------------------------------------------- #

def test_recall_at_k_by_type_groups_results():
    results = [
        ([make_hit("v", 0, 20)], gold(5.0, 15.0, qtype="factual")),
        ([make_hit("v", 0, 20)], gold(5.0, 15.0, qtype="conceptual")),
        ([make_hit("v", 90, 100)], gold(5.0, 15.0, qtype="conceptual")),
    ]
    by_type = recall_at_k_by_type(results, k=5)
    assert by_type["factual"] == pytest.approx(1.0)
    assert by_type["conceptual"] == pytest.approx(0.5)


# --------------------------------------------------------------------------- #
# questions.jsonl
# --------------------------------------------------------------------------- #

def _load_questions():
    with QUESTIONS_PATH.open() as f:
        return [json.loads(line) for line in f if line.strip()]


def _transcript_duration(video_id: str) -> float:
    with (JOBS_DIR / video_id / "transcript.json").open() as f:
        data = json.load(f)
    return data["segments"][-1]["end"]


def test_question_set_has_40_answerable_and_5_unanswerable():
    questions = _load_questions()
    answerable = [q for q in questions if q["type"] != "unanswerable"]
    unanswerable = [q for q in questions if q["type"] == "unanswerable"]
    assert len(questions) == 45
    assert len(answerable) == 40
    assert len(unanswerable) == 5


def test_question_ids_are_unique():
    questions = _load_questions()
    ids = [q["id"] for q in questions]
    assert len(ids) == len(set(ids))


def test_question_types_are_valid():
    valid = {"factual", "conceptual", "keyword", "unanswerable"}
    questions = _load_questions()
    assert all(q["type"] in valid for q in questions)


def test_answerable_questions_have_ordered_gold_spans_within_duration():
    questions = _load_questions()
    durations = {vid: _transcript_duration(vid) for vid in VIDEO_IDS}
    for q in questions:
        if q["type"] == "unanswerable":
            continue
        assert q["video_id"] in durations, f"{q['id']} unknown video {q['video_id']}"
        assert q["gold_start"] is not None and q["gold_end"] is not None
        assert q["gold_start"] < q["gold_end"], f"{q['id']} gold span not ordered"
        assert q["gold_end"] <= durations[q["video_id"]] + 1e-6, (
            f"{q['id']} gold span beyond transcript duration"
        )


def test_unanswerable_questions_have_no_target():
    questions = _load_questions()
    for q in questions:
        if q["type"] != "unanswerable":
            continue
        assert q["video_id"] is None
        assert q["gold_start"] is None
        assert q["gold_end"] is None


def test_every_video_has_at_least_three_questions():
    questions = _load_questions()
    from collections import Counter
    counts = Counter(q["video_id"] for q in questions if q["type"] != "unanswerable")
    for vid in VIDEO_IDS:
        assert counts[vid] >= 3, f"{vid} has only {counts[vid]} questions"
