import os
from types import SimpleNamespace

import pytest

import skim


# ---------- ask_import ----------

def test_ask_interactive_choice(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    got = []
    monkeypatch.setattr("builtins.input", lambda _p: (got.append(1), "o")[1])
    assert skim.ask_import(None) == ["obsidian"]


def test_ask_interactive_both(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda _p: "on")
    assert skim.ask_import(None) == ["obsidian", "notion"]


def test_ask_enter_is_none(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda _p: "")
    assert skim.ask_import(None) == []


def test_pre_chosen_skips_the_question(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)
    def no_input(*a):
        raise AssertionError("should not ask when pre-chosen")
    monkeypatch.setattr("builtins.input", no_input)
    assert skim.ask_import(["notion"]) == ["notion"]


def test_non_tty_never_asks(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: False)
    def no_input(*a):
        raise AssertionError("piped stdin must not prompt")
    monkeypatch.setattr("builtins.input", no_input)
    assert skim.ask_import(None) == []


# ---------- open_in_app ----------

def test_open_obsidian_uri(monkeypatch):
    opened = []
    monkeypatch.setattr(skim._wb, "open", lambda url: opened.append(url))
    skim.open_in_app("obsidian", {"hub": "/v/lec/lec.md",
                                 "vault_root": "/v",
                                 "rel_path": "lec/lec.md"})
    url = opened[0]
    assert url.startswith("obsidian://open?")
    assert "vault=v" in url and "file=lec%2Flec.md" in url


def test_open_notion_only_when_ok(monkeypatch):
    opened = []
    monkeypatch.setattr(skim._wb, "open", lambda url: opened.append(url))
    skim.open_in_app("notion", {"ok": False})
    assert opened == []
    skim.open_in_app("notion", {"ok": True, "url": "https://n.so/p"})
    assert opened == ["https://n.so/p"]


# ---------- handoff flow ----------

def test_handoff_lazy_exports_then_opens(monkeypatch):
    opened = []
    monkeypatch.setattr(skim._wb, "open", lambda url: opened.append(url))
    monkeypatch.setattr(skim, "_stdin_tty", lambda: False)
    paths = {}
    ensured = []
    skim.handoff(paths, pre_chosen=["obsidian"],
                ensure=lambda k: (ensured.append(k),
                                  {"hub": "/v/x.md", "vault_root": "/v",
                                   "rel_path": "x.md"})[1])
    assert ensured == ["obsidian"]
    assert opened and paths["obsidian"]["hub"] == "/v/x.md"


# ---------- html editability ----------

def test_html_is_editable_and_persists(mini_notes, tmp_path):
    from src.export.html_renderer import render_html
    path = render_html(mini_notes, out_dir=str(tmp_path / "h"))
    html = open(path, encoding="utf-8").read()
    assert "contenteditable" in html
    assert "localStorage" in html          # edits persist between opens
    assert "downloadEdits" in html          # save-a-copy button
    assert "editbar" in html
    assert "saved" in html
