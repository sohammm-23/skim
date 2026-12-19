"""SQLite storage for chunks, their embeddings, and a keyword (FTS5) index."""
from __future__ import annotations

import re
import sqlite3

import numpy as np

from .types import Chunk

_WORD = re.compile(r"[A-Za-z0-9]+")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS chunks (
    chunk_id      TEXT PRIMARY KEY,
    video_id      TEXT NOT NULL,
    video_title   TEXT NOT NULL,
    section_title TEXT NOT NULL DEFAULT '',
    start_sec     REAL NOT NULL,
    end_sec       REAL NOT NULL,
    text          TEXT NOT NULL,
    extra         TEXT NOT NULL DEFAULT '',
    sha           TEXT NOT NULL,
    embedding     BLOB,
    dim           INTEGER
);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    chunk_id UNINDEXED,
    content,
    tokenize='porter unicode61'
);
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"""


def _tokenize_query(query: str) -> list[str]:
    """Alphanumeric words of length >= 2 from a free-text query."""
    return [w for w in _WORD.findall(query.lower()) if len(w) >= 2]


class Store:
    """A SQLite store of chunks plus a vector index and an FTS5 keyword index."""

    def __init__(self, path: str):
        self._path = path
        self._conn = sqlite3.connect(path)
        if path != ":memory:":
            self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA synchronous=NORMAL")
        self._conn.executescript(_SCHEMA)
        self._cache: tuple[list[str], list[str], np.ndarray] | None = None

    def close(self) -> None:
        """Close the underlying connection."""
        self._conn.close()

    def get_meta(self, key: str) -> str | None:
        """Return the metadata value for ``key``, or None."""
        row = self._conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
        return row[0] if row else None

    def set_meta(self, key: str, value: str) -> None:
        """Set (or overwrite) a metadata value."""
        self._conn.execute(
            "INSERT INTO meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )
        self._conn.commit()

    def existing_shas(self, video_id: str) -> dict[str, str]:
        """Map chunk_id -> sha for every stored chunk of a video."""
        rows = self._conn.execute(
            "SELECT chunk_id, sha FROM chunks WHERE video_id = ?", (video_id,)
        ).fetchall()
        return {chunk_id: sha for chunk_id, sha in rows}

    def upsert(self, chunks: list[Chunk], vectors: np.ndarray) -> None:
        """Insert or update chunks (row i <-> chunks[i]) and their vectors.

        Also keeps the FTS5 table in sync and invalidates the vector cache.
        """
        arr = np.asarray(vectors, dtype=np.float32)
        if arr.ndim == 1:
            arr = arr.reshape(1, -1)
        for i, chunk in enumerate(chunks):
            vec = arr[i]
            blob = vec.tobytes()
            self._conn.execute(
                "INSERT INTO chunks "
                "(chunk_id, video_id, video_title, section_title, start_sec, end_sec, "
                " text, extra, sha, embedding, dim) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(chunk_id) DO UPDATE SET "
                "video_id = excluded.video_id, video_title = excluded.video_title, "
                "section_title = excluded.section_title, start_sec = excluded.start_sec, "
                "end_sec = excluded.end_sec, text = excluded.text, extra = excluded.extra, "
                "sha = excluded.sha, embedding = excluded.embedding, dim = excluded.dim",
                (
                    chunk.chunk_id,
                    chunk.video_id,
                    chunk.video_title,
                    chunk.section_title,
                    chunk.start_sec,
                    chunk.end_sec,
                    chunk.text,
                    chunk.extra,
                    chunk.sha,
                    blob,
                    int(vec.shape[0]),
                ),
            )
            self._conn.execute("DELETE FROM chunks_fts WHERE chunk_id = ?", (chunk.chunk_id,))
            self._conn.execute(
                "INSERT INTO chunks_fts (chunk_id, content) VALUES (?, ?)",
                (chunk.chunk_id, chunk.index_text()),
            )
        self._conn.commit()
        self._cache = None

    def delete_missing(self, video_id: str, keep_ids: set[str]) -> int:
        """Delete a video's chunks not present in ``keep_ids``; return the count."""
        rows = self._conn.execute(
            "SELECT chunk_id FROM chunks WHERE video_id = ?", (video_id,)
        ).fetchall()
        to_delete = [row[0] for row in rows if row[0] not in keep_ids]
        for chunk_id in to_delete:
            self._conn.execute("DELETE FROM chunks_fts WHERE chunk_id = ?", (chunk_id,))
            self._conn.execute("DELETE FROM chunks WHERE chunk_id = ?", (chunk_id,))
        self._conn.commit()
        self._cache = None
        return len(to_delete)

    def get_chunks(self, ids: list[str]) -> list[Chunk]:
        """Return the chunks for ``ids`` in the same order, skipping unknown ids."""
        if not ids:
            return []
        placeholders = ",".join("?" for _ in ids)
        rows = self._conn.execute(
            f"SELECT chunk_id, video_id, video_title, section_title, start_sec, end_sec, "
            f"text, extra, sha FROM chunks WHERE chunk_id IN ({placeholders})",
            list(ids),
        ).fetchall()
        by_id = {
            r[0]: Chunk(
                chunk_id=r[0],
                video_id=r[1],
                video_title=r[2],
                section_title=r[3],
                start_sec=r[4],
                end_sec=r[5],
                text=r[6],
                extra=r[7],
                sha=r[8],
            )
            for r in rows
        }
        return [by_id[i] for i in ids if i in by_id]

    def _vectors(self) -> tuple[list[str], list[str], np.ndarray]:
        """Return (chunk_ids, video_ids, matrix) of all stored embeddings, cached."""
        if self._cache is not None:
            return self._cache
        rows = self._conn.execute(
            "SELECT chunk_id, video_id, embedding FROM chunks WHERE embedding IS NOT NULL"
        ).fetchall()
        ids: list[str] = []
        vids: list[str] = []
        arrays: list[np.ndarray] = []
        for chunk_id, video_id, blob in rows:
            if not blob:
                continue
            arr = np.frombuffer(blob, dtype=np.float32)
            if arr.size == 0:
                continue
            ids.append(chunk_id)
            vids.append(video_id)
            arrays.append(arr)
        if arrays:
            matrix = np.vstack(arrays).astype(np.float32, copy=False)
            norms = np.linalg.norm(matrix, axis=1, keepdims=True)
            norms[norms == 0.0] = 1.0
            matrix = matrix / norms
        else:
            matrix = np.empty((0, 0), dtype=np.float32)
        self._cache = (ids, vids, matrix)
        return self._cache

    def bm25(
        self, query: str, k: int, video_ids: list[str] | None = None
    ) -> list[tuple[str, float]]:
        """Keyword search; returns (chunk_id, score) with higher = better."""
        words = _tokenize_query(query)
        if not words:
            return []
        match = " OR ".join(f'"{w}"' for w in words)

        if video_ids is not None:
            if not video_ids:
                return []
            placeholders = ",".join("?" for _ in video_ids)
            sql = (
                "SELECT chunks_fts.chunk_id, bm25(chunks_fts) AS score "
                "FROM chunks_fts JOIN chunks ON chunks.chunk_id = chunks_fts.chunk_id "
                "WHERE chunks_fts MATCH ? AND chunks.video_id IN (" + placeholders + ") "
                "ORDER BY score LIMIT ?"
            )
            rows = self._conn.execute(sql, [match, *video_ids, k]).fetchall()
        else:
            sql = (
                "SELECT chunk_id, bm25(chunks_fts) AS score "
                "FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY score LIMIT ?"
            )
            rows = self._conn.execute(sql, [match, k]).fetchall()
        return [(chunk_id, -score) for chunk_id, score in rows]

    def vector(
        self, qvec: np.ndarray, k: int, video_ids: list[str] | None = None
    ) -> list[tuple[str, float]]:
        """Brute-force cosine similarity; returns top-k (chunk_id, cosine)."""
        ids, vids, matrix = self._vectors()
        if not ids:
            return []
        q = np.asarray(qvec, dtype=np.float32).reshape(-1)
        if matrix.shape[1] != q.shape[0]:
            return []
        qn = float(np.linalg.norm(q))
        if qn == 0.0:
            return []
        q = q / qn

        if video_ids is not None:
            if not video_ids:
                return []
            allowed = set(video_ids)
            ranked = sorted(
                (
                    (chunk_id, float(score))
                    for chunk_id, vid, score in zip(ids, vids, matrix @ q)
                    if vid in allowed
                ),
                key=lambda pair: -pair[1],
            )
            return ranked[:k]

        sims = matrix @ q
        order = np.argsort(-sims)
        top = order[: min(k, len(ids))]
        return [(ids[i], float(sims[i])) for i in top]

    def count(self) -> int:
        """Total number of stored chunks."""
        return self._conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0]

    def videos(self) -> list[tuple[str, str, int]]:
        """Return (video_id, video_title, n_chunks) sorted by title."""
        rows = self._conn.execute(
            "SELECT video_id, MAX(video_title) AS title, COUNT(*) AS n "
            "FROM chunks GROUP BY video_id ORDER BY title"
        ).fetchall()
        return [(video_id, title, n) for video_id, title, n in rows]
