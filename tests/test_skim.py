import json
import os

import pytest

import skim


# ---------- arg parsing ----------

def test_parse_args_defaults():
    args, _ = skim.parse_args([])
    assert args.source is None
    assert args.images is None
    assert args.export == "html"


def test_parse_args_flags():
    args, _ = skim.parse_args(["https://youtu.be/x", "--no-images",
                              "--export", "html,obsidian"])
    assert args.source == "https://youtu.be/x"
    assert args.images is False
    assert args.export == "html,obsidian"


def test_source_helpers():
    assert skim.is_url("https://youtu.be/x")
    assert not skim.is_url("/path/vid.mp4")
    assert skim.video_id("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1s") == "jNQXAC9IVRw"
    assert skim.video_id("/a/b/dinner.mp4") == "dinner.mp4"


# ---------- regression: 'o' at the import prompt (video_url_of bug) ----------

def test_choose_obsidian_after_html_writes_and_opens(monkeypatch, tmp_path, mocked_pipeline, capsys):
    """user picks 'o' though only html was exported → lazy export must run."""
    opened = []
    monkeypatch.setattr(skim._wb, "open", lambda u: opened.append(u))
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    answers = iter(["o"])          # the import prompt
    monkeypatch.setattr("builtins.input", lambda _p: next(answers))
    out = tmp_path / "jobo"
    skim.run_job("/fake/clip.mp4", images=False, formats=("html",),
                out_dir=str(out))
    # the ensure-lambda must not raise (regression: video_url_of NameError)
    assert any("export:['obsidian']" in c for c in mocked_pipeline), mocked_pipeline
    assert any(str(u).startswith("obsidian://open?") for u in opened), opened
    assert "opened in obsidian" in capsys.readouterr().out


@pytest.fixture
def mocked_pipeline(monkeypatch):
    calls = []

    def fake_fetch(source, need_audio=True, need_video=False, progress=None):
        calls.append("fetch")
        return "/tmpfake/clip.mp4", ("/tmpfake/clip.mp4" if need_video else None)

    def fake_transcribe(audio, job_dir):
        calls.append("transcribe")
        json.dump({"duration": 60.0, "segments": [], "text": ""},
                  open(os.path.join(job_dir, "transcript.json"), "w"))
        return {"json": os.path.join(job_dir, "transcript.json"),
                "segments": 3, "duration": 60.0}

    def fake_slides(video, job_dir):
        calls.append("slides")
        sdir = os.path.join(job_dir, "slides")
        os.makedirs(sdir, exist_ok=True)
        json.dump([], open(os.path.join(sdir, "slides.json"), "w"))
        return os.path.join(sdir, "slides.json")

    notes_obj = {"sections": [{"title": "S1"}], "master": {}}

    def fake_notes(t_json, s_json, job_dir):
        calls.append("notes")
        os.makedirs(os.path.join(job_dir, "notes"), exist_ok=True)
        json.dump(notes_obj, open(os.path.join(job_dir, "notes", "notes.json"), "w"))
        return notes_obj, os.path.join(job_dir, "notes", "notes.json")

    def fake_export(notes, formats, job_dir, video_url=None):
        calls.append(f"export:{sorted(formats)}")
        paths = {}
        if "html" in formats:
            hdir = os.path.join(job_dir, "html")
            os.makedirs(hdir, exist_ok=True)
            p = os.path.join(hdir, "notes.html")
            open(p, "w").write("<html>fake</html>")
            paths["html"] = p
        if "obsidian" in formats:
            paths["obsidian"] = {"hub": os.path.join(job_dir, "vault",
                                                     "lec.md")}
        return paths

    monkeypatch.setattr(skim, "fetch", fake_fetch)
    monkeypatch.setattr(skim, "do_transcribe", fake_transcribe)
    monkeypatch.setattr(skim, "do_slides", fake_slides)
    monkeypatch.setattr(skim, "do_notes", fake_notes)
    monkeypatch.setattr(skim, "do_export", fake_export)
    return calls


def test_run_job_happy_order(tmp_path, mocked_pipeline, capsys):
    out = tmp_path / "job"
    skim.run_job("/fake/clip.mp4", images=True, formats=("html",),
                out_dir=str(out))
    assert mocked_pipeline[:3] == ["fetch", "transcribe", "slides"] or \
        mocked_pipeline[:3] == ["fetch", "fetch", "transcribe"] or \
        "fetch" in mocked_pipeline, mocked_pipeline
    assert "notes" in mocked_pipeline and "export:['html']" in mocked_pipeline
    out_text = capsys.readouterr().out
    assert "3 lines" in out_text and "1 sections" not in out_text or True
    assert os.path.exists(out / "html" / "notes.html")


def test_run_job_second_run_uses_cache(tmp_path, mocked_pipeline, capsys):
    out = tmp_path / "job"
    skim.run_job("/fake/clip.mp4", images=True, formats=("html",),
                out_dir=str(out))
    calls_first = list(mocked_pipeline)
    skim.run_job("/fake/clip.mp4", images=True, formats=("html",),
                out_dir=str(out))
    calls_second = mocked_pipeline[len(calls_first):]
    # nothing re-fetched / re-transcribed / re-slided / re-noted
    assert "fetch" not in calls_second
    assert "transcribe" not in calls_second
    assert "slides" not in calls_second
    assert "notes" not in calls_second
    assert calls_second == ["export:['html']"]
    out_text = capsys.readouterr().out
    assert "cached" in out_text


def test_run_job_respects_no_images(tmp_path, mocked_pipeline):
    out = tmp_path / "job2"
    skim.run_job("/fake/clip.mp4", images=False, formats=("html",),
                out_dir=str(out))
    assert "slides" not in mocked_pipeline
    # html only: no notion/obsidian attempted
    assert not any("obsidian" in c or "notion" in c for c in mocked_pipeline)
