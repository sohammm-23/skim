"""Evaluation harness for Skim's cross-lecture search (RAG).

Measures retrieval quality: for each question, does search return the passage of
the right lecture where the answer is stated?

Usage:
    python -m evals.run_eval [--db PATH] [--jobs data/jobs]
        [--modes vector,bm25,hybrid,hybrid+rerank] [--k 1,3,5,10]
        [--embedder fastembed|hash] [--no-rerank] [--out evals/results.md]

The metric code lives in pure functions in ``evals.metrics`` (``is_relevant``,
``recall_at_k``, ``mrr``, ...) so it can be unit-tested without a Store or any
of the RAG modules.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

# The RAG modules are written by other agents and must exist by the time this
# harness runs end-to-end. They are imported here exactly as specified in the
# shared contracts (src/rag/types.py).
from src.rag.embed import FastEmbedEmbedder, FastEmbedReranker, HashEmbedder  # noqa: E402
from src.rag.index import index_jobs  # noqa: E402
from src.rag.retrieve import search  # noqa: E402
from src.rag.store import Store  # noqa: E402

from evals.metrics import (  # noqa: E402
    QUESTION_TYPES,
    fmt_ts,
    has_relevant_in_top_k,
    median,
    mrr,
    recall_at_k,
    recall_at_k_by_type,
)

QUESTIONS_PATH = Path(__file__).resolve().parent / "questions.jsonl"
DEFAULT_DB = "data/rag/eval.sqlite"
DEFAULT_MODES = ["vector", "bm25", "hybrid", "hybrid+rerank"]
DEFAULT_K = [1, 3, 5, 10]


# --------------------------------------------------------------------------- #
# Question loading
# --------------------------------------------------------------------------- #

def load_questions(path: Path = QUESTIONS_PATH) -> list[dict]:
    with path.open() as f:
        return [json.loads(line) for line in f if line.strip()]


def answerable(questions) -> list[dict]:
    return [q for q in questions if q.get("type") != "unanswerable"]


def unanswerable(questions) -> list[dict]:
    return [q for q in questions if q.get("type") == "unanswerable"]


# --------------------------------------------------------------------------- #
# Harness
# --------------------------------------------------------------------------- #

def build_embedder(name: str):
    return FastEmbedEmbedder() if name == "fastembed" else HashEmbedder()


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        prog="python -m evals.run_eval",
        description="Evaluate Skim's cross-lecture retrieval.",
    )
    parser.add_argument("--db", default=DEFAULT_DB, help="SQLite store path (default: data/rag/eval.sqlite)")
    parser.add_argument("--jobs", default="data/jobs", help="Directory of lecture job folders")
    parser.add_argument("--modes", default=",".join(DEFAULT_MODES),
                        help="Comma-separated retrieval modes")
    parser.add_argument("--k", default=",".join(map(str, DEFAULT_K)),
                        help="Comma-separated k values for recall")
    parser.add_argument("--embedder", default="fastembed", choices=["fastembed", "hash"])
    parser.add_argument("--no-rerank", action="store_true",
                        help="Drop the hybrid+rerank mode (and skip the threshold section)")
    parser.add_argument("--out", default="evals/results.md", help="Markdown report path")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)

    modes = [m.strip() for m in args.modes.split(",") if m.strip()]
    ks = sorted({int(k) for k in args.k.split(",") if k.strip()})
    top_k = max(ks)
    if args.no_rerank:
        modes = [m for m in modes if m != "hybrid+rerank"]

    questions = load_questions()
    answered = answerable(questions)
    unanswered = unanswerable(questions)

    # --- Index (incremental; re-runs are fast) -----------------------------
    db_path = Path(args.db)
    db_path.parent.mkdir(parents=True, exist_ok=True)
    store = Store(str(db_path))
    embedder = build_embedder(args.embedder)
    stats = index_jobs(args.jobs, store, embedder)

    reranker = None
    if "hybrid+rerank" in modes:
        reranker = FastEmbedReranker()

    # --- Run queries -------------------------------------------------------
    # mode -> { "results": [(hits, gold), ...], "latencies": [ms, ...] }
    runs: dict[str, dict] = {}
    for mode in modes:
        results = []
        latencies = []
        for gold in answered:
            t0 = time.perf_counter()
            hits = search(
                store,
                embedder,
                gold["question"],
                mode=mode,
                k=top_k,
                reranker=reranker if mode == "hybrid+rerank" else None,
            )
            latencies.append((time.perf_counter() - t0) * 1000.0)
            results.append((hits, gold))
        runs[mode] = {"results": results, "latencies": latencies}

    # --- Metrics -----------------------------------------------------------
    mode_metrics = {}
    for mode in modes:
        results = runs[mode]["results"]
        latencies = runs[mode]["latencies"]
        mode_metrics[mode] = {
            "recall": {k: recall_at_k(results, k) for k in ks},
            "mrr10": mrr(results, k=10),
            "by_type": recall_at_k_by_type(results, k=5),
            "ms_per_query": sum(latencies) / len(latencies) if latencies else 0.0,
        }

    # --- Best mode for the misses list -------------------------------------
    def _sort_key(mode: str):
        return (mode_metrics[mode]["recall"].get(5, 0.0), mode_metrics[mode]["mrr10"])

    best_mode = max(modes, key=_sort_key)

    # --- Refusal threshold (hybrid+rerank only) ----------------------------
    threshold = None
    if "hybrid+rerank" in modes:
        answered_scores = [hits[0].score for hits, _g in runs["hybrid+rerank"]["results"] if hits]
        unanswered_scores = []
        for q in unanswered:
            hits = search(store, embedder, q["question"], mode="hybrid+rerank", k=1, reranker=reranker)
            if hits:
                unanswered_scores.append(hits[0].score)
        threshold = {
            "answered": {"min": min(answered_scores) if answered_scores else None,
                         "median": median(answered_scores),
                         "max": max(answered_scores) if answered_scores else None},
            "unanswered": {"min": min(unanswered_scores) if unanswered_scores else None,
                           "median": median(unanswered_scores),
                           "max": max(unanswered_scores) if unanswered_scores else None},
        }

    # --- Render report -----------------------------------------------------
    report = render_report(
        modes=modes,
        ks=ks,
        mode_metrics=mode_metrics,
        best_mode=best_mode,
        runs=runs,
        unanswered=unanswered,
        threshold=threshold,
        embedder_name=embedder.name,
        reranker_name=reranker.name if reranker is not None else "none",
        chunk_count=stats.get("chunks", "?"),
    )

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(report)

    # Print the main table to stdout.
    print(render_main_table(modes, ks, mode_metrics))
    print(f"\nReport written to {out_path}")
    return 0


def render_main_table(modes, ks, mode_metrics) -> str:
    cols = [f"R@{k}" for k in ks] + ["MRR@10", "ms/query"]
    lines = []
    lines.append("| mode | " + " | ".join(cols) + " |")
    lines.append("|" + "---|" * (len(cols) + 1))
    for mode in modes:
        m = mode_metrics[mode]
        cells = [f"{m['recall'][k]:.3f}" for k in ks]
        cells.append(f"{m['mrr10']:.3f}")
        cells.append(f"{m['ms_per_query']:.1f}")
        lines.append(f"| {mode} | " + " | ".join(cells) + " |")
    return "\n".join(lines)


def render_report(modes, ks, mode_metrics, best_mode, runs, unanswered,
                  threshold, embedder_name, reranker_name, chunk_count) -> str:
    lines = []
    lines.append(
        f"# RAG evaluation — {time.strftime('%Y-%m-%d %H:%M')} "
        f"(embedder: {embedder_name}, reranker: {reranker_name}, chunks: {chunk_count})"
    )
    lines.append("")
    lines.append("## Main results")
    lines.append("")
    lines.append(render_main_table(modes, ks, mode_metrics))
    lines.append("")

    # By-type recall@5.
    lines.append("## Recall@5 by question type")
    lines.append("")
    header = "| mode | " + " | ".join(QUESTION_TYPES) + " |"
    lines.append(header)
    lines.append("|" + "---|" * (len(QUESTION_TYPES) + 1))
    for mode in modes:
        bt = mode_metrics[mode]["by_type"]
        cells = [f"{bt.get(t, 0.0):.3f}" for t in QUESTION_TYPES]
        lines.append(f"| {mode} | " + " | ".join(cells) + " |")
    lines.append("")

    # Refusal threshold.
    if threshold is not None:
        lines.append("## Refusal threshold (hybrid+rerank top-1 score)")
        lines.append("")
        lines.append("| group | min | median | max |")
        lines.append("|---|---|---|---|")

        def _fmt(v):
            return "—" if v is None else f"{v:.4f}"

        for group, label in (("answered", "answerable"), ("unanswered", "unanswerable")):
            d = threshold[group]
            lines.append(f"| {label} | {_fmt(d['min'])} | {_fmt(d['median'])} | {_fmt(d['max'])} |")
        lines.append("")
        lines.append("Choose a refusal threshold between the two medians so "
                     "answerable questions are answered and off-topic ones are refused.")
        lines.append("")

    # Misses for the best mode.
    lines.append(f"## Misses (best mode: {best_mode})")
    lines.append("")
    misses = []
    for hits, gold in runs[best_mode]["results"]:
        if has_relevant_in_top_k(hits, gold, k=10):
            continue
        top = hits[:3]
        top_str = "; ".join(
            f"{h.chunk.video_id} [{fmt_ts(h.chunk.start_sec)}–{fmt_ts(h.chunk.end_sec)}]"
            for h in top
        ) or "(no hits)"
        misses.append((gold, top_str))
    if not misses:
        lines.append("No misses — every question had a relevant hit in the top 10.")
    else:
        lines.append("| question | gold span | top-3 retrieved |")
        lines.append("|---|---|---|")
        for gold, top_str in misses:
            gold_span = f"{fmt_ts(gold['gold_start'])}–{fmt_ts(gold['gold_end'])}"
            lines.append(f"| {gold['question']} | {gold_span} | {top_str} |")
    lines.append("")
    lines.append(f"unanswerable questions evaluated: {len(unanswered)}")
    return "\n".join(lines)


if __name__ == "__main__":
    sys.exit(main())
