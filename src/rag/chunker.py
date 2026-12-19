"""Build retrievable chunks from a single video job directory.

Each chunk is a contiguous window of transcript segments, overlapping the
previous window by one segment so a sentence cut at a boundary appears in both
windows. Slide captions that occur during the window are attached as ``extra``.
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from .types import Chunk

_WS = re.compile(r"\s+")


def _clean(text: str) -> str:
    """Collapse all whitespace runs to a single space and strip the ends."""
    return _WS.sub(" ", text).strip()


def _load_sections(job_dir: Path) -> list[dict]:
    """Return the notes sections for a job, or [] if notes are absent/malformed."""
    path = job_dir / "notes" / "notes.json"
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text())
    except (json.JSONDecodeError, OSError, UnicodeDecodeError):
        return []
    sections = data.get("sections") if isinstance(data, dict) else None
    return sections if isinstance(sections, list) else []


def _video_title(sections: list[dict], video_id: str) -> str:
    """First non-empty section title, else the video id."""
    for section in sections:
        if isinstance(section, dict):
            title = _clean(str(section.get("title") or ""))
            if title:
                return title
    return video_id


def _section_title(sections: list[dict], start_sec: float) -> str:
    """Title of the section containing ``start_sec``, else the last that precedes it."""
    fallback = ""
    for section in sections:
        if not isinstance(section, dict):
            continue
        ts0 = section.get("ts_start")
        ts1 = section.get("ts_end")
        title = _clean(str(section.get("title") or ""))
        if isinstance(ts0, (int, float)) and ts0 <= start_sec:
            fallback = title
            if isinstance(ts1, (int, float)) and start_sec < ts1:
                return title
    return fallback


def _captions(sections: list[dict], start_sec: float, end_sec: float) -> str:
    """Deduplicated captions of images whose ts_start falls in [start_sec, end_sec)."""
    seen: set[str] = set()
    result: list[str] = []
    for section in sections:
        if not isinstance(section, dict):
            continue
        for image in section.get("images") or []:
            if not isinstance(image, dict):
                continue
            ts = image.get("ts_start")
            if isinstance(ts, (int, float)) and start_sec <= ts < end_sec:
                caption = _clean(str(image.get("caption") or ""))
                if caption and caption not in seen:
                    seen.add(caption)
                    result.append(caption)
    return "\n".join(result)


def _build_windows(
    segments: list[tuple[float, float, str]], target_sec: float, max_sec: float
) -> list[list[tuple[float, float, str]]]:
    """Group segments into overlapping windows without ever splitting a segment."""
    windows: list[list[tuple[float, float, str]]] = []
    n = len(segments)
    i = 0
    while i < n:
        first = segments[i]
        # A single segment longer than max_sec is its own window.
        if first[1] - first[0] > max_sec:
            windows.append([first])
            i += 1
            continue

        window = [first]
        last_idx = i
        j = i + 1
        while j < n:
            seg = segments[j]
            span = seg[1] - first[0]
            if span <= max_sec:
                window.append(seg)
                last_idx = j
                j += 1
                if window[-1][1] - first[0] >= target_sec:
                    break
            else:
                break

        windows.append(window)
        # No segment follows this window's last segment: nothing to overlap into.
        if last_idx == n - 1:
            break
        # Otherwise the next window overlaps on this window's last segment,
        # unless the window could not grow past its first segment.
        i = last_idx if last_idx > i else i + 1
    return windows


def build_chunks(
    job_dir: str, target_sec: float = 75.0, max_sec: float = 120.0
) -> list[Chunk]:
    """Build the list of chunks for a single job directory.

    Returns [] when the job has no transcript.json, and raises ValueError when
    the transcript is malformed JSON.
    """
    job_dir = Path(job_dir)
    video_id = job_dir.name

    transcript_path = job_dir / "transcript.json"
    if not transcript_path.exists():
        return []
    try:
        data = json.loads(transcript_path.read_text())
    except (json.JSONDecodeError, OSError, UnicodeDecodeError) as exc:
        raise ValueError(str(transcript_path)) from exc

    raw = data.get("segments") if isinstance(data, dict) else None
    segments: list[tuple[float, float, str]] = []
    if isinstance(raw, list):
        for seg in raw:
            if not isinstance(seg, dict):
                continue
            text = _clean(str(seg.get("text") or ""))
            start = seg.get("start")
            end = seg.get("end")
            if not text:
                continue
            if not isinstance(start, (int, float)) or not isinstance(end, (int, float)):
                continue
            segments.append((float(start), float(end), text))

    sections = _load_sections(job_dir)
    video_title = _video_title(sections, video_id)

    chunks: list[Chunk] = []
    seen_starts: dict[str, int] = {}
    for window in _build_windows(segments, target_sec, max_sec):
        start_sec = window[0][0]
        end_sec = window[-1][1]
        text = " ".join(seg[2] for seg in window)

        base_id = f"{video_id}:{int(start_sec):06d}"
        seen_starts[base_id] = seen_starts.get(base_id, 0) + 1
        chunk_id = base_id if seen_starts[base_id] == 1 else f"{base_id}-{seen_starts[base_id] - 1}"

        section_title = _section_title(sections, start_sec)
        extra = _captions(sections, start_sec, end_sec)
        sha = hashlib.sha256(f"{text}\n{extra}".encode("utf-8")).hexdigest()

        chunks.append(
            Chunk(
                chunk_id=chunk_id,
                video_id=video_id,
                video_title=video_title,
                section_title=section_title,
                start_sec=start_sec,
                end_sec=end_sec,
                text=text,
                extra=extra,
                sha=sha,
            )
        )
    return chunks
