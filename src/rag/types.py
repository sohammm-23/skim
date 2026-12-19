"""Shared contracts for Skim's cross-lecture search (RAG).

Every module in src/rag codes against these types. Change them only with care:
chunker, store, retrieval, answering and the eval harness all depend on them.

Data flow
---------
data/jobs/<video_id>/{transcript.json, notes/notes.json}
    -> chunker.build_chunks(job_dir)            -> list[Chunk]
    -> Embedder.embed_documents([...])          -> np.ndarray (n, dim) float32, L2-normalised
    -> Store.upsert(chunks, vectors)            (SQLite: rows + FTS5 + embedding BLOBs)

question
    -> retrieve.search(store, embedder, reranker, question, mode=..., k=...)  -> list[Hit]
    -> answer.answer(question, hits, llm=...)                                 -> Answer
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal, Protocol, Sequence

import numpy as np


@dataclass(frozen=True)
class Chunk:
    """One retrievable passage: a contiguous window of one lecture's transcript."""

    chunk_id: str        # f"{video_id}:{start_sec:06d}", stable across re-indexing
    video_id: str        # YouTube id or local-file job id (the data/jobs/<id> folder name)
    video_title: str     # first notes section title, else the video_id
    section_title: str   # notes section whose [ts_start, ts_end) contains start_sec, else ""
    start_sec: float
    end_sec: float
    text: str            # transcript text for the window (what the LLM reads)
    extra: str = ""      # slide captions shown during the window (indexed, shown as context)
    sha: str = ""        # sha256 of (text + extra), used to skip re-embedding unchanged chunks

    def index_text(self) -> str:
        """Text fed to the embedder and the keyword index."""
        head = f"{self.video_title} - {self.section_title}".strip(" -")
        return "\n".join(p for p in (head, self.text, self.extra) if p)


@dataclass(frozen=True)
class Hit:
    chunk: Chunk
    score: float                     # higher is better; meaning depends on `source`
    source: Literal["vector", "bm25", "hybrid", "rerank"]


@dataclass(frozen=True)
class Citation:
    n: int            # the [n] marker used in the answer text
    chunk: Chunk
    url: str | None   # https://youtu.be/<id>?t=<sec> for YouTube ids, None for local files


@dataclass(frozen=True)
class Answer:
    text: str
    citations: list[Citation] = field(default_factory=list)
    refused: bool = False   # True when the sources didn't contain the answer


class Embedder(Protocol):
    dim: int
    name: str   # stored with the index; a mismatch forces a re-embed

    def embed_documents(self, texts: Sequence[str]) -> np.ndarray: ...
    def embed_query(self, text: str) -> np.ndarray: ...   # shape (dim,)


class Reranker(Protocol):
    name: str

    def score(self, query: str, texts: Sequence[str]) -> list[float]: ...  # higher = more relevant


class LLM(Protocol):
    def complete(self, system: str, user: str) -> str: ...


Mode = Literal["vector", "bm25", "hybrid", "hybrid+rerank"]
