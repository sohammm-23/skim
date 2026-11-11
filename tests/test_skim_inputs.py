import subprocess
import sys

import pytest

import skim


# ---------- clean_source: every ugly paste survives ----------

def test_clean_source_plain():
    assert skim.clean_source("https://www.youtube.com/watch?v=abc") == \
        "https://www.youtube.com/watch?v=abc"


def test_clean_source_strips_invisible_chars():
    dirty = " https://www.youtube.com/watch?v=abc\u200b \r"
    assert skim.clean_source(dirty) == "https://www.youtube.com/watch?v=abc"


def test_clean_source_extracts_url_from_prose():
    assert skim.clean_source('watch: www.youtu.be/x99?t=2 great video') == \
        "www.youtu.be/x99?t=2"


def test_clean_source_strips_quotes_and_trailing_punct():
    assert skim.clean_source('"https://youtube.com/watch?v=q".') == \
        "https://youtube.com/watch?v=q"


def test_clean_source_keeps_local_paths():
    assert skim.clean_source('/Users/me/lecture.mp4') == "/Users/me/lecture.mp4"


def test_clean_source_empty():
    assert skim.clean_source("") == ""
    assert skim.clean_source("   \u200b ") == ""


# ---------- video_id: youtu.be / shorts / plain ----------

def test_video_id_sources():
    assert skim.video_id("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1s") == "jNQXAC9IVRw"
    assert skim.video_id("https://youtu.be/jNQXAC9IVRw?si=1") == "jNQXAC9IVRw"
    assert skim.video_id("https://www.youtube.com/shorts/abcd1234") == "abcd1234"
    assert skim.video_id("/a/b/dinner.mp4") == "dinner.mp4"


# ---------- read_line: cannot crash on EOF/Ctrl-C ----------

def test_read_line_eof_returns_none(monkeypatch):
    def boom(*a):
        raise EOFError
    monkeypatch.setattr("builtins.input", boom)
    assert skim.read_line("  > ") is None


def test_read_line_interrupt_returns_none(monkeypatch):
    def boom(*a):
        raise KeyboardInterrupt
    monkeypatch.setattr("builtins.input", boom)
    assert skim.read_line("  > ") is None


# ---------- interactive flow ----------

def test_interactive_reprompts_then_accepts(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    answers = iter(["", "  https://youtu.be/jNQXAC9IVRw \u200b", ""])
    monkeypatch.setattr("builtins.input", lambda _p: next(answers))
    args = skim.interactive(skim.parse_args([])[0])
    assert args.source == "https://youtu.be/jNQXAC9IVRw"


def test_interactive_empty_then_eof_exits_cleanly(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    answers = iter([None])
    monkeypatch.setattr("builtins.input", lambda _p: next(answers) or (_ for _ in ()).throw(EOFError))
    with pytest.raises(SystemExit) as e:
        skim.interactive(skim.parse_args([])[0])
    assert e.value.code == 0


def test_interactive_diagrams_default_yes_on_enter(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda _p: iter(["https://x", ""]).__next__())
    args = skim.interactive(skim.parse_args([])[0])
    assert args.images is True
    assert args.source == "https://x"


# ---------- integration: real subprocess with piped stdin ----------

def test_piped_empty_stdin_exits_cleanly():
    r = subprocess.run([sys.executable, "skim.py"], input="",
                       capture_output=True, text=True, timeout=120)
    assert r.returncode == 0
    assert "EOFError" not in (r.stderr or "")
    assert "bye" in r.stdout.lower()
