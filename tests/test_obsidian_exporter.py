import json
import os

import pytest

from src.export import obsidian_exporter as oe


@pytest.fixture(autouse=True)
def _guard_real_obsidian_config(tmp_path, monkeypatch):
    """No suite run may ever touch the user's real obsidian.json."""
    monkeypatch.setattr(oe, "OBSIDIAN_CONFIG", str(tmp_path / "obsidian.json"))


def test_export_creates_hub_concepts_attachments(tmp_path, mini_notes, slide_image):
    vault = tmp_path / "vault"
    out = oe.export_obsidian(mini_notes, vault_path=str(vault),
                             lecture_dir_name="Backend 101")

    assert out["hub"].startswith(str(vault))
    hub = open(out["hub"], encoding="utf-8").read()
    # frontmatter + structure
    assert hub.startswith("---\ntitle: Backend 101")
    assert "## Agenda" in hub and "1. Foundations" in hub
    assert "- Reliable systems" in hub
    # highlights + callouts syntax
    assert "==Backend &" in hub.replace("&gt;", ">") or "==Backend > CRUD APIs==" in hub
    assert "> [!info] definition" in hub.lower() or "> [!info] Definition" in hub
    assert "> [!warning] Misconception" in hub
    assert "> [!abstract] Recap" in hub
    assert "- Learn HTTP deep" in hub
    # image embed + caption
    assert "![[attachments/slide_00.jpg]]" in hub
    assert "*method flow*" in hub
    assert os.path.exists(vault / "Backend-101" / "attachments" / "slide_00.jpg")
    # connotes: one file per concept, backlinked from hub's term rendering
    conc = sorted(os.listdir(vault / "Backend-101" / "concepts"))
    assert conc == ["acid.md", "oauth.md"]
    acid = open(vault / "Backend-101" / "concepts" / "acid.md").read()
    assert "Mentioned in: [[Lecture Notes]]" in acid
    assert "# ACID" in acid


def test_fallback_root_without_env(tmp_path, monkeypatch, mini_notes):
    monkeypatch.setenv("OBSIDIAN_VAULT_PATH", "")
    monkeypatch.setattr(oe, "DEFAULT_VAULT", str(tmp_path / "fallback"))
    out = oe.export_obsidian(mini_notes)
    assert out["hub"].startswith(str(tmp_path / "fallback"))
    # a new default vault must be a REGISTERED-vault-shaped folder
    assert os.path.isdir(tmp_path / "fallback" / ".obsidian")


def test_env_vault_used_when_set(tmp_path, monkeypatch, mini_notes):
    monkeypatch.setenv("OBSIDIAN_VAULT_PATH", str(tmp_path / "myvault"))
    out = oe.export_obsidian(mini_notes)
    assert out["hub"].startswith(str(tmp_path / "myvault"))


def test_register_vault_writes_config(tmp_path, monkeypatch):
    cfg = tmp_path / "obsidian.json"
    cfg.write_text(json.dumps({"vaults": {"abc": {"path": "/x", "ts": 1}}}))
    monkeypatch.setattr(oe, "OBSIDIAN_CONFIG", str(cfg))
    vault = tmp_path / "v"
    assert oe.register_vault(str(vault)) is True
    data = json.loads(cfg.read_text())
    paths = [v["path"] for v in data["vaults"].values()]
    assert os.path.normpath(str(vault)) in map(os.path.normpath, paths)
    # idempotent: second call adds nothing new
    assert oe.register_vault(str(vault)) is True
    assert len(json.loads(cfg.read_text())["vaults"]) == 2


def test_register_vault_missing_config_is_safe(monkeypatch, tmp_path):
    monkeypatch.setattr(oe, "OBSIDIAN_CONFIG", str(tmp_path / "none.json"))
    assert oe.register_vault(str(tmp_path / "v")) is False


def test_register_vault_existing_entries_preserved(tmp_path, monkeypatch):
    cfg = tmp_path / "obsidian.json"
    existing = {"vaults": {"z": {"path": "/personal", "ts": 5}}}
    cfg.write_text(json.dumps(existing))
    monkeypatch.setattr(oe, "OBSIDIAN_CONFIG", str(cfg))
    oe.register_vault(str(tmp_path / "v"))
    data = json.loads(cfg.read_text())
    assert data["vaults"]["z"]["path"] == "/personal"
