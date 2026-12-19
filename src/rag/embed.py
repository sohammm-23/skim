"""Embedding and reranking backends for Skim's cross-lecture search.

Three embedders live here:

* :class:`FastEmbedEmbedder` — the production embedder, backed by fastembed's
  ONNX ``BAAI/bge-small-en-v1.5`` model (dim 384). Loaded lazily on first use.
* :class:`HashEmbedder` — a deterministic, dependency-free hashing embedder used
  by tests and offline tooling.
* :class:`FastEmbedReranker` / :class:`NoopReranker` — cross-encoder reranking
  and a no-op stand-in.
"""
from __future__ import annotations

import hashlib
import re
from typing import Sequence

import numpy as np

from src.rag.types import Embedder, Reranker

_WORD_RE = re.compile(r"[a-z0-9]+")


def _l2_normalize(vecs: np.ndarray) -> np.ndarray:
    """L2-normalise each vector (or row) to unit length, in place of zero vectors.

    Returns a ``float32`` array of the same shape as the input.
    """
    arr = np.asarray(vecs, dtype=np.float32)
    norm = np.linalg.norm(arr, axis=-1, keepdims=True)
    norm[norm == 0.0] = 1.0
    return arr / norm


class FastEmbedEmbedder:
    """fastembed-backed dense embedder using ``BAAI/bge-small-en-v1.5``."""

    def __init__(self, model: str = "BAAI/bge-small-en-v1.5", cache_dir: str | None = None):
        self.model = model
        self.cache_dir = cache_dir
        self.dim = 384
        self.name = f"fastembed:{model}"
        self._model = None

    def _load(self):
        if self._model is None:
            from fastembed import TextEmbedding

            self._model = TextEmbedding(
                model_name=self.model, cache_dir=self.cache_dir, lazy_load=False
            )
        return self._model

    def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        model = self._load()
        vecs = np.array(list(model.passage_embed(list(texts))), dtype=np.float32)
        return _l2_normalize(vecs)

    def embed_query(self, text: str) -> np.ndarray:
        model = self._load()
        vecs = np.array(list(model.query_embed(text)), dtype=np.float32)
        return _l2_normalize(vecs).reshape(self.dim)


class HashEmbedder:
    """Deterministic, dependency-free hashing embedder (feature hashing).

    Lower-cased word unigrams are hashed into ``dim`` signed buckets (using
    ``hashlib``, so results are stable across processes), then L2-normalised.
    """

    def __init__(self, dim: int = 256):
        self.dim = dim
        self.name = f"hash:{dim}"

    def _embed(self, text: str) -> np.ndarray:
        vec = np.zeros(self.dim, dtype=np.float32)
        for word in _WORD_RE.findall(text.lower()):
            digest = hashlib.sha256(word.encode("utf-8")).digest()
            h = int.from_bytes(digest[:4], "big")
            sign = 1.0 if (h & 1) else -1.0
            vec[h % self.dim] += sign
        norm = np.linalg.norm(vec)
        if norm > 0.0:
            vec /= norm
        return vec

    def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        return np.stack([self._embed(t) for t in texts]).astype(np.float32)

    def embed_query(self, text: str) -> np.ndarray:
        return self._embed(text)


class FastEmbedReranker:
    """Cross-encoder reranker backed by fastembed's ``TextCrossEncoder``."""

    def __init__(self, model: str = "Xenova/ms-marco-MiniLM-L-6-v2", cache_dir: str | None = None):
        self.model = model
        self.cache_dir = cache_dir
        self.name = f"fastembed-rerank:{model}"
        self._model = None

    def _load(self):
        if self._model is None:
            from fastembed.rerank.cross_encoder import TextCrossEncoder

            self._model = TextCrossEncoder(
                model_name=self.model, cache_dir=self.cache_dir, lazy_load=False
            )
        return self._model

    def score(self, query: str, texts: Sequence[str]) -> list[float]:
        model = self._load()
        return [float(s) for s in model.rerank(query, list(texts))]


class NoopReranker:
    """Reranker that preserves the input order (descending dummy scores)."""

    name = "noop"

    def score(self, query: str, texts: Sequence[str]) -> list[float]:
        return [float(len(texts) - i) for i in range(len(texts))]


__all__ = [
    "FastEmbedEmbedder",
    "HashEmbedder",
    "FastEmbedReranker",
    "NoopReranker",
]
