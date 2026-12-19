"""Answer generation: prompt an LLM over retrieved sources and parse citations."""
from __future__ import annotations

import os
import re

from src.rag.types import Answer, Chunk, Citation, Hit, LLM

_NOT_FOUND_TEXT = "I couldn't find this in your indexed lectures."

_YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_MARKER_RE = re.compile(r"\[(\d+)\]")
# Models also emit 【1】, 【1†L3-L5】 and [1, 3]; normalise those to [1] / [1][3].
_FULLWIDTH_RE = re.compile(r"【\s*(\d+)[^】]*】")
_LIST_RE = re.compile(r"\[(\d+(?:\s*,\s*\d+)+)\]")


def _normalise_markers(text: str) -> str:
    text = _FULLWIDTH_RE.sub(lambda m: f"[{m.group(1)}]", text)
    return _LIST_RE.sub(lambda m: "".join(f"[{n.strip()}]" for n in m.group(1).split(",")), text)

_SYSTEM_PROMPT = (
    "Answer the question using only the numbered sources below. "
    "Cite every factual sentence with [n] markers referring to those sources "
    "(use multiple markers for a single sentence where relevant, e.g. [1][3]). "
    "If the sources do not contain the answer, reply with exactly NOT_FOUND and nothing else. "
    "Be concise. Never invent timestamps."
)


def format_timestamp(sec: float) -> str:
    """Format seconds as ``mm:ss``, or ``h:mm:ss`` when at least an hour."""
    total = max(0, int(round(sec)))
    hours, rem = divmod(total, 3600)
    minutes, seconds = divmod(rem, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{seconds:02d}"
    return f"{minutes:02d}:{seconds:02d}"


class GroqLLM:
    """Thin wrapper over the Groq chat-completions API."""

    def __init__(self, model: str = "openai/gpt-oss-120b", temperature: float = 0.2):
        from dotenv import load_dotenv

        load_dotenv()
        api_key = os.getenv("GROK_API_KEY")
        if not api_key:
            raise RuntimeError(
                "GROK_API_KEY is not set: add it to your .env file (or environment) "
                "before using GroqLLM."
            )
        from groq import Groq

        self._client = Groq(api_key=api_key)
        self._model = model
        self._temperature = temperature

    def complete(self, system: str, user: str) -> str:
        resp = self._client.chat.completions.create(
            model=self._model,
            temperature=self._temperature,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
        )
        return resp.choices[0].message.content or ""


def _citation_url(chunk: Chunk) -> str | None:
    if _YOUTUBE_ID_RE.fullmatch(chunk.video_id):
        return f"https://youtu.be/{chunk.video_id}?t={int(chunk.start_sec)}"
    return None


def _source_block(n: int, chunk: Chunk) -> str:
    head = chunk.video_title + (f" — {chunk.section_title}" if chunk.section_title else "")
    lines = [f"[{n}] {head} @ {format_timestamp(chunk.start_sec)}", chunk.text]
    if chunk.extra:
        lines.append(f"Slides: {chunk.extra}")
    return "\n".join(lines)


def _build_user_prompt(question: str, hits: list[Hit]) -> str:
    blocks = [_source_block(i, hit.chunk) for i, hit in enumerate(hits, start=1)]
    return "\n\n".join(blocks) + f"\n\nQuestion: {question}"


def _parse_citations(text: str, hits: list[Hit]) -> tuple[str, list[Citation]]:
    """Strip markers for non-existent sources and build ordered ``Citation``s."""
    text = _normalise_markers(text)
    real: set[int] = set()
    order: list[int] = []
    for match in _MARKER_RE.finditer(text):
        n = int(match.group(1))
        if 1 <= n <= len(hits) and n not in real:
            real.add(n)
            order.append(n)

    def _keep(match: "re.Match[str]") -> str:
        n = int(match.group(1))
        return match.group(0) if 1 <= n <= len(hits) else ""

    cleaned = _MARKER_RE.sub(_keep, text)
    citations = [
        Citation(n=n, chunk=hits[n - 1].chunk, url=_citation_url(hits[n - 1].chunk))
        for n in order
    ]
    return cleaned, citations


def answer(
    question: str,
    hits: list[Hit],
    llm: LLM,
    *,
    min_rerank_score: float | None = None,
) -> Answer:
    """Answer ``question`` from ``hits``, citing sources; refuse when unsupported."""
    if not hits:
        return Answer(text=_NOT_FOUND_TEXT, refused=True)

    if (
        min_rerank_score is not None
        and all(h.source == "rerank" for h in hits)
        and max(h.score for h in hits) < min_rerank_score
    ):
        return Answer(text=_NOT_FOUND_TEXT, refused=True)

    raw = llm.complete(_SYSTEM_PROMPT, _build_user_prompt(question, hits))
    if raw.strip().upper() == "NOT_FOUND":
        return Answer(text=_NOT_FOUND_TEXT, refused=True)

    cleaned, citations = _parse_citations(raw, hits)
    return Answer(text=cleaned, citations=citations)
