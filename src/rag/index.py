"""Incremental indexing of job directories into a Store."""
from __future__ import annotations

from pathlib import Path

from .chunker import build_chunks


def index_jobs(
    jobs_dir: str,
    store,
    embedder,
    batch_size: int = 64,
    progress=None,
) -> dict:
    """Index every job under ``jobs_dir`` that has a transcript.json.

    Chunks whose sha is unchanged are skipped (no re-embedding). When the stored
    embedder name differs from ``embedder.name``, every chunk is re-embedded.
    """
    jobs_dir = Path(jobs_dir)
    video_dirs = sorted(
        (d for d in jobs_dir.iterdir() if d.is_dir() and (d / "transcript.json").exists()),
        key=lambda d: d.name,
    )
    total = len(video_dirs)

    current_name = store.get_meta("embedder")
    force = current_name is not None and current_name != embedder.name

    stats = {"videos": 0, "chunks": 0, "embedded": 0, "deleted": 0}

    for done, video_dir in enumerate(video_dirs, start=1):
        one = _index_dir(video_dir, store, embedder, force, batch_size)
        for key in ("chunks", "embedded", "deleted"):
            stats[key] += one[key]
        stats["videos"] += 1

        if progress is not None:
            progress(video_dir.name, done, total)

    store.set_meta("embedder", embedder.name)
    return stats


def index_video(video_dir: str, store, embedder, batch_size: int = 64) -> dict:
    """Index one job directory (incremental). Used by `skim open` so a fresh
    lecture is searchable without re-scanning every other job.

    When the stored embedder differs, the whole index is rebuilt instead, so
    vectors from two embedders never end up in one index."""
    current_name = store.get_meta("embedder")
    if current_name is not None and current_name != embedder.name:
        return index_jobs(str(Path(video_dir).parent), store, embedder, batch_size)
    stats = _index_dir(Path(video_dir), store, embedder, False, batch_size)
    store.set_meta("embedder", embedder.name)
    return stats


def _index_dir(video_dir: Path, store, embedder, force: bool, batch_size: int) -> dict:
    video_id = video_dir.name
    chunks = build_chunks(video_dir)

    existing = {} if force else store.existing_shas(video_id)
    new_chunks = [c for c in chunks if existing.get(c.chunk_id) != c.sha]

    embedded = 0
    for start in range(0, len(new_chunks), batch_size):
        batch = new_chunks[start : start + batch_size]
        vectors = embedder.embed_documents([c.index_text() for c in batch])
        store.upsert(batch, vectors)
        embedded += len(batch)

    keep_ids = {c.chunk_id for c in chunks}
    deleted = store.delete_missing(video_id, keep_ids)
    return {"chunks": len(chunks), "embedded": embedded, "deleted": deleted}
