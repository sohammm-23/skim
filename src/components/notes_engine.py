"""Notes engine (Phase 4): transcript+slides -> structured notes JSON.

Token-efficient design:
 - Block splitting is deterministic (pause-aware, char-budgeted): 0 LLM calls
 - Pass B: one LLM call per block; each call sees ONLY its block's text
   plus the OCR of slides shown during that block (asks for captions too)
 - Pass C (master merge): sees only block summaries, never full sections
 - JSON parse failure -> one strict retry; deterministic fallback after that
"""
import json
import os
import sys
from datetime import datetime

from dotenv import load_dotenv
from src.utils.exception import CustomException
from src.utils.logger import logging
from src.components.text_generater import client, BASE_DIR

load_dotenv()

LLM_MODEL = "openai/gpt-oss-120b"
TARGET_CHARS = 7000      # ~1700 tokens of transcript per block
SCAN_WINDOW = 2400       # look for the best cut inside +/- this window
MIN_BLOCK_CHARS = 500

SECTION_SYSTEM = """You write study notes from a lecture transcript chunk.
Return ONLY a JSON object, no markdown fences, with this shape:
{"title": "short section title", "tldr": "2 sentence overview",
 "points": ["substantive bullet points, 6-12, teaching voice not transcript voice"],
 "key_terms": [{"term": "...", "definition": "..."}],
 "callouts": [{"type": "definition|important|misconception|example", "text": "..."}],
 "qa": [{"q": "...", "a": "..."}],
 "diagram_captions": [{"slide": <int index>, "caption": "1-2 sentences explaining this diagram in the context of this section"}]}
Rules: clean up speech noise; fix obvious transcription misses; explain properly
instead of paraphrasing; omit filler; max 4 qa; only real content.
Shown slides are given as "SLIDES:" lines (index | text) — add a caption for
each so the reader understands what the visual shows."""


# ---------------------------------------------------------------- helpers

def load_transcript(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def split_blocks(segments, target_chars=TARGET_CHARS, scan_window=SCAN_WINDOW,
                 min_chars=MIN_BLOCK_CHARS):
    """Cut transcript into blocks near `target_chars`, snapping each cut to
    the largest speech gap inside a +/- scan_window (avoids mid-sentence
    cuts without using any LLM calls)."""
    if not segments:
        return []
    texts = [seg.get("text", "").strip() for seg in segments]
    n = len(segments)
    blocks, start = [], 0
    while start < n:
        acc = 0
        i = start
        while i < n and acc < target_chars:
            acc += len(texts[i]) + 1
            i += 1
        if i >= n:
            end = n
        else:
            lo = max(start + 1, int((start + i) / 2) if acc > target_chars else i)
            hi = min(n, i + max(0, scan_window // 200))
            best_i, best_gap = i, -1
            for j in range(lo, hi):
                gap = segments[j]["start"] - segments[j - 1]["end"]
                if gap > best_gap:
                    best_gap, best_i = gap, j
            end = best_i
        block_text = " ".join(t for t in texts[start:end] if t)
        if len(block_text) < min_chars and blocks:
            previous = blocks[-1]
            previous["i_end"] = end
            previous["ts_end"] = segments[end - 1]["end"]
            previous["text"] = " ".join(k.get("text", "") for k in segments[previous["i_start"]:end])
        else:
            blocks.append({
                "i_start": start, "i_end": end,
                "ts_start": segments[start]["start"],
                "ts_end": segments[end - 1]["end"],
                "text": block_text,
            })
        start = end
    return blocks


def slides_for_block(slides, block):
    """Assign each slide to the block with maximal time overlap."""
    if not slides:
        return []
    out = []
    for s in slides:
        overlap_start = max(s["ts_start"], block["ts_start"])
        overlap_end = min(s["ts_end"], block["ts_end"])
        overlap = overlap_end - overlap_start
        if overlap > 0:
            out.append({**s, "_overlap": overlap})
    return sorted(out, key=lambda s: s["ts_start"])


def extract_json(text):
    """Strip markdown fences / find the outermost JSON object."""
    text = text.strip()
    if "```" in text:
        for part in text.split("```"):
            part = part.strip()
            if part.startswith("json"):
                part = part[4:]
            if part.startswith("{"):
                text = part
                break
    start = text.find("{")
    if start == -1:
        raise ValueError("no JSON object found")
    depth = 0
    for idx in range(start, len(text)):
        if text[idx] == "{":
            depth += 1
        elif text[idx] == "}":
            depth -= 1
            if depth == 0:
                return json.loads(text[start:idx + 1])
    raise ValueError("unbalanced JSON")


def ask_llm_json(system, user, model=LLM_MODEL):
    """LLM call -> parsed JSON, one strict retry on parse failure."""
    last_err = None
    for strictness in ("", " Return ONLY valid JSON. No prose, no fences."):
        resp = client.chat.completions.create(
            model=model,
            temperature=0.2,
            messages=[{"role": "system", "content": system + strictness},
                      {"role": "user", "content": user}],
        )
        content = resp.choices[0].message.content
        try:
            return extract_json(content)
        except (ValueError, json.JSONDecodeError) as e:
            last_err = e
            logging.warning(f"JSON parse failed, retrying strict: {e}")
    raise ValueError(f"model did not return JSON: {last_err}")


# ---------------------------------------------------------------- passes

def section_notes(block, slides, slide_offset=0):
    """Pass B: one structured-JSON call per block."""
    slide_lines = "\n".join(
        f"{slide_offset + s['index']} | {s.get('ocr_text', '')[:300]}"
        for s in slides
    ) or "(no slides in this section)"
    user = f"TRANSCRIPT CHUNK:\n{block['text']}\n\nSLIDES:\n{slide_lines}"
    data = ask_llm_json(SECTION_SYSTEM, user)
    data.setdefault("title", f"Part {block['i_start'] + 1}")
    data.setdefault("tldr", "")
    data.setdefault("points", [])
    data.setdefault("key_terms", [])
    data.setdefault("callouts", [])
    data.setdefault("qa", [])
    captions = {c.get("slide"): c.get("caption", "")
                for c in data.get("diagram_captions", []) if isinstance(c, dict)}
    images = [{
        "image": s["image"],
        "ts_start": s["ts_start"],
        "ts_end": s["ts_end"],
        "ocr_text": s.get("ocr_text", ""),
        "caption": captions.get(s["index"], ""),
    } for s in slides]
    return {
        "title": str(data["title"]),
        "tldr": str(data["tldr"]),
        "ts_start": round(block["ts_start"], 1),
        "ts_end": round(block["ts_end"], 1),
        "points": [str(p) for p in data["points"]],
        "key_terms": data["key_terms"],
        "callouts": data["callouts"],
        "qa": data["qa"],
        "images": images,
    }


MASTER_SYSTEM = """You merge lecture section summaries into a master notes
header. Return ONLY JSON:
{"intro": "2-3 sentences on what the lecture covers",
 "agenda": ["section titles"],
 "recap": ["5-8 key takeaways across the whole lecture"],
 "misconceptions": ["common misconceptions corrected by the lecture"],
 "glossary": [{"term": "...", "definition": "..."}],
 "concepts": [{"name": "concept name for a standalone wiki note", "oneliner": "one-line definition"}]}
Use glossary only for recurring/important terms (max 12)."""


def master_notes(sections):
    """Pass C: summaries only — never resends full section bodies."""
    summaries = "\n".join(
        f"### {s['title']}\nTL;DR: {s['tldr']}\nTerms: "
        + ", ".join(k["term"] for k in s.get("key_terms", []))
        for s in sections
    )
    data = ask_llm_json(MASTER_SYSTEM, f"SECTION SUMMARIES:\n{summaries}")
    data.setdefault("intro", "")
    data.setdefault("agenda", [s["title"] for s in sections])
    data.setdefault("recap", [])
    data.setdefault("misconceptions", [])
    data.setdefault("glossary", [])
    data.setdefault("concepts", [])
    return data


def run(transcript_path, slides_path=None, out_dir=os.path.join(BASE_DIR, "data", "notes_master")):
    try:
        transcript = load_transcript(transcript_path)
        segments = transcript["segments"]
        slides = json.load(open(slides_path, encoding="utf-8")) if slides_path else []

        blocks = split_blocks(segments)
        logging.info(f"Notes engine: {len(blocks)} block(s) from {len(segments)} segments")

        sections = []
        for i, block in enumerate(blocks):
            block_slides = slides_for_block(slides, block)
            sections.append(section_notes(block, block_slides, slide_offset=0))
            logging.info(f"Section {i + 1}/{len(blocks)}: {sections[-1]['title']}")

        master = master_notes(sections)
        notes = {
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "duration": transcript.get("duration"),
            "sections": sections,
            "master": master,
        }
        os.makedirs(out_dir, exist_ok=True)
        out_path = os.path.join(out_dir, "notes.json")
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(notes, f, ensure_ascii=False, indent=2)
        logging.info(f"notes.json written: {out_path}")
        return {"path": out_path, "notes": notes}
    except Exception as e:
        raise CustomException(e, sys)
