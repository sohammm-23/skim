import json
import os
from types import SimpleNamespace

import pytest

from src.components import notes_engine as ne


def _seg(i, text_len=100, start=None, end=None):
    return {"start": start if start is not None else i * 10.0,
            "end": end if end is not None else i * 10.0 + 8.0,
            "text": f"word{i} " * (text_len // 6 + 1)}


# ---------- block splitting (deterministic, no LLM) ----------

def test_split_blocks_continuity_and_bounds():
    segments = [_seg(i) for i in range(12)]
    blocks = ne.split_blocks(segments, target_chars=300, scan_window=1200,
                             min_chars=0)
    assert blocks, "must produce blocks"
    assert blocks[0]["i_start"] == 0
    assert blocks[-1]["i_end"] == 12
    for prev, cur in zip(blocks, blocks[1:]):
        assert cur["i_start"] == prev["i_end"], "blocks must tile the transcript"


def test_split_blocks_snaps_cut_to_largest_gap():
    # segs 0..4 (routine 2s gaps), huge pause before seg 5, segs 5..11
    segments = [_seg(i) for i in range(12)]
    for s in range(5, 12):
        segments[s] = _seg(s, start=(s - 5) * 10.0 + 8.0 + 60.0,
                           end=(s - 5) * 10.0 + 66.0)
    blocks = ne.split_blocks(segments, target_chars=300, scan_window=1200,
                             min_chars=0)
    assert blocks[0]["i_end"] == 5, "cut must snap to the big pause"
    assert blocks[0]["ts_end"] <= segments[4]["end"] + 0.01


def test_split_blocks_empty():
    assert ne.split_blocks([]) == []


# ---------- slide binding ----------

def test_slides_for_block_overlap_math():
    block = {"ts_start": 100.0, "ts_end": 200.0}
    slides = [
        {"index": 0, "ts_start": 20.0, "ts_end": 40.0},   # before -> excluded
        {"index": 1, "ts_start": 150.0, "ts_end": 250.0}, # overlaps
        {"index": 2, "ts_start": 180.0, "ts_end": 190.0}, # inside
    ]
    got = ne.slides_for_block(slides, block)
    assert [s["index"] for s in got] == [1, 2]
    assert got[0]["ts_start"] == 150.0


def test_slide_spanning_both_blocks_bound_to_each():
    block1 = {"ts_start": 0.0, "ts_end": 100.0}
    block2 = {"ts_start": 100.0, "ts_end": 200.0}
    slide = {"index": 0, "ts_start": 80.0, "ts_end": 120.0}
    assert ne.slides_for_block([slide], block1)
    assert ne.slides_for_block([slide], block2)


# ---------- JSON extraction ----------

def test_extract_json_plain_fenced_prose():
    assert ne.extract_json('{"a": 1}') == {"a": 1}
    assert ne.extract_json('```json\n{"a": [1,2]}\n```') == {"a": [1, 2]}
    assert ne.extract_json('Sure! here is: {"a": {"b": 2}} hope that helps') == {"a": {"b": 2}}
    with pytest.raises(ValueError):
        ne.extract_json("no json here")
    with pytest.raises(ValueError):
        ne.extract_json('{"unbalanced": 1')


# ---------- LLM retry (mocked client) ----------

class _FakeResp:
    def __init__(self, content):
        self.choices = [SimpleNamespace(message=SimpleNamespace(content=content))]


def test_ask_llm_json_retries_once_with_strict_suffix(monkeypatch):
    calls = []

    def fake_create(**kwargs):
        calls.append(kwargs["messages"][0]["content"])
        if len(calls) == 1:
            return _FakeResp("I think the answer is {...oops")
        return _FakeResp('{"title": "ok"}')

    monkeypatch.setattr(ne.client.chat.completions, "create", fake_create)
    out = ne.ask_llm_json("SYS", "USR")
    assert out == {"title": "ok"}
    assert len(calls) == 2
    assert "valid JSON" in calls[1], "second call must use the strict suffix"
    assert calls[0].startswith("SYS")


def test_ask_llm_json_raises_after_two_failures(monkeypatch):
    monkeypatch.setattr(ne.client.chat.completions, "create",
                        lambda **k: _FakeResp("garbage"))
    with pytest.raises(ValueError):
        ne.ask_llm_json("SYS", "USR")


# ---------- full engine with mocked LLM (integration) ----------

@pytest.fixture
def fake_llm(monkeypatch):
    real_split = ne.split_blocks

    def small_split(segments, **kw):
        return real_split(segments, target_chars=300, scan_window=1200, min_chars=0)

    monkeypatch.setattr(ne, "split_blocks", small_split)

    def fake_ask(system, user, **kw):
        if "SECTION" in system or "study notes" in system:
            slide_idx = int(user.split("SLIDES:")[1].strip().split("|")[0]) \
                if "| " in user.split("SLIDES:")[1] else None
            caps = [{"slide": slide_idx, "caption": "explains the flow"}] \
                if slide_idx is not None else []
            return {"title": "Section " + str(len(fake_ask.sections)),
                    "tldr": "overview " + str(len(fake_ask.sections)),
                    "points": ["p1", "p2"], "key_terms": [{"term": "ACID",
                                                           "definition": "d"}],
                    "callouts": [{"type": "important", "text": "x"}],
                    "qa": [], "diagram_captions": caps}
        # master pass
        assert "SECTION SUMMARIES" in user, "master pass must see summaries only"
        assert "word0" not in user and "p1" not in user, \
            "master pass must NOT contain full section bodies"
        fake_ask.master_seen = user
        return {"intro": "about lecture", "agenda": [], "recap": ["r1"],
                "misconceptions": [], "glossary": [],
                "concepts": [{"name": "ACID", "oneliner": "d"}]}
    fake_ask.sections = []
    fake_ask.master_seen = None
    monkeypatch.setattr(ne, "ask_llm_json", fake_ask)
    return fake_ask


def test_full_run_with_mocked_llm(tmp_path, fake_llm):
    segments = [_seg(i, text_len=120) for i in range(10)]
    transcript = {"duration": 100.0, "segments": segments}
    tpath = tmp_path / "transcript.json"
    tpath.write_text(json.dumps(transcript), encoding="utf-8")

    img = tmp_path / "slide.jpg"
    img.write_bytes(b"fakejpg")
    slides = [{"index": 0, "image": str(img), "ts_start": 0.0, "ts_end": 8.0,
               "seconds": 8, "complex": False, "ocr_text": "HTTP methods"}]
    spath = tmp_path / "slides.json"
    spath.write_text(json.dumps(slides), encoding="utf-8")

    out = ne.run(str(tpath), str(spath), out_dir=str(tmp_path / "out"))

    notes = json.load(open(out["path"], encoding="utf-8"))
    n_blocks = len(ne.split_blocks([_seg(i, text_len=120) for i in range(10)]))
    assert len(notes["sections"]) == n_blocks
    s0 = notes["sections"][0]
    assert s0["title"] and s0["tldr"] and s0["points"]
    # slide 0 overlaps first block -> attached with LLM caption
    assert s0["images"][0]["caption"] == "explains the flow"
    assert s0["images"][0]["image"].endswith("slide.jpg")
    assert s0["ts_start"] == 0.0
    # master header produced from summaries
    assert notes["master"]["intro"] == "about lecture"
    assert notes["master"]["recap"] == ["r1"]
    assert notes["master"]["concepts"][0]["name"] == "ACID"
    # token efficiency invariant: master never got the full text
    assert "p1" not in fake_llm.master_seen


def test_full_run_slideless(tmp_path, fake_llm):
    segments = [_seg(i) for i in range(6)]
    tpath = tmp_path / "transcript.json"
    tpath.write_text(json.dumps({"duration": 60.0, "segments": segments}),
                     encoding="utf-8")
    out = ne.run(str(tpath), None, out_dir=str(tmp_path / "out"))
    notes = json.load(open(out["path"], encoding="utf-8"))
    assert notes["sections"], "works with zero slides"
    assert all(s["images"] == [] for s in notes["sections"])


# ---------- live (opt-in: RUN_LIVE=1, burns real Groq quota) ----------

@pytest.mark.skipif(not os.getenv("RUN_LIVE"),
                    reason="live pass burns tokens; set RUN_LIVE=1 to run")
def test_live_engine_on_real_lecture():
    tpath = "data/transcripts/2026-11-11_00-04-54/transcript.json"
    assert os.path.exists(tpath)
    out = ne.run(tpath, None,
                 out_dir=os.path.join(str(tpath.split("/transcripts")[0]), "data", "notes_master"))
    notes = json.load(open(out["path"], encoding="utf-8"))
    assert len(notes["sections"]) >= 3
    assert notes["master"]["agenda"]
    for s in notes["sections"]:
        assert s["points"] and s["title"]
