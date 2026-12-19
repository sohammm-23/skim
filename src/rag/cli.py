"""`skim index` and `skim ask` — search across every processed lecture."""
from __future__ import annotations

import os
from typing import Callable

from src.rag.types import Answer, Hit

DIM, BOLD, RESET = "\033[2m", "\033[1m", "\033[0m"

# Refuse without calling the LLM when the best rerank score is below this.
# Set from the threshold section of evals/results.md.
MIN_RERANK_SCORE: float | None = -6.0


def _db_path(base_dir: str) -> str:
    path = os.path.join(base_dir, "data", "rag", "index.sqlite")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return path


def _open(base_dir: str):
    from src.rag.embed import FastEmbedEmbedder
    from src.rag.store import Store
    return Store(_db_path(base_dir)), FastEmbedEmbedder()


def run_index(base_dir: str, say: Callable[[str], None]) -> dict:
    """Index every job under data/jobs (incremental: unchanged chunks are skipped)."""
    from src.rag.index import index_jobs

    store, embedder = _open(base_dir)
    try:
        def progress(video_id: str, done: int, total: int) -> None:
            say(f"  index    {video_id}  {done}/{total}")

        stats = index_jobs(os.path.join(base_dir, "data", "jobs"), store, embedder, progress=progress)
        say(f"  indexed  {stats['videos']} videos · {stats['chunks']} passages · "
            f"{stats['embedded']} embedded · {stats['deleted']} removed")
        return stats
    finally:
        store.close()


def format_answer(ans: Answer) -> str:
    if ans.refused:
        return ans.text
    from src.rag.answer import format_timestamp

    lines = [ans.text, ""]
    for c in ans.citations:
        where = f"{c.chunk.video_title} @ {format_timestamp(c.chunk.start_sec)}"
        lines.append(f"{DIM}[{c.n}] {where}{'  ' + c.url if c.url else ''}{RESET}")
    return "\n".join(lines)


def run_ask(base_dir: str, question: str, say: Callable[[str], None],
            sources_only: bool = False) -> Answer | list[Hit]:
    """Answer one question from the index, with citations. Indexes first if empty."""
    from src.rag.answer import GroqLLM, answer
    from src.rag.embed import FastEmbedReranker
    from src.rag.retrieve import search

    store, embedder = _open(base_dir)
    try:
        if store.count() == 0:
            store.close()
            run_index(base_dir, say)
            store, embedder = _open(base_dir)
        hits = search(store, embedder, question, mode="hybrid+rerank", k=5,
                      reranker=FastEmbedReranker())
        if sources_only:
            return hits
        return answer(question, hits, GroqLLM(), min_rerank_score=MIN_RERANK_SCORE)
    finally:
        store.close()
