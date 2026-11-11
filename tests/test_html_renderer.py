import json
import os

from src.export.html_renderer import render_html


def _as_file(notes, tmp_path):
    p = tmp_path / "notes_input.json"
    p.write_text(json.dumps(notes), encoding="utf-8")
    return json.load(open(p, encoding="utf-8"))


def test_render_html_structure_and_assets(tmp_path, mini_notes, slide_image):
    notes = _as_file(mini_notes, tmp_path)
    out_dir = tmp_path / "html"
    path = render_html(notes, out_dir=str(out_dir), video_url="https://youtu.be/xyz",
                       embed_images=False)

    html = open(path, encoding="utf-8").read()
    assert html.startswith("<!DOCTYPE html>")
    for marker in ["Foundations", "Auth & Security", "Backend > CRUD APIs",
                   "HTTP methods", "method flow", "Recap", "Key Concepts"]:
        assert marker in html, marker
    # semantic highlight + callout css present (GoodNotes theme bits)
    for css in ["c-definition", "c-misconception", "hl-def", ".tldr", "details.qa"]:
        assert css in html
    # image copied next to the html and referenced relatively
    assert "images/slide_00.jpg" in html
    assert os.path.exists(out_dir / "images" / "slide_00.jpg")
    # timestamp links into the video
    assert 'href="https://youtu.be/xyz?t=12"' in html
    assert "▶ 1:00" in html  # section 2 starts at 60s -> 1:00


def test_render_html_without_video_url(tmp_path, mini_notes, slide_image):
    notes = _as_file(mini_notes, tmp_path)
    path = render_html(notes, out_dir=str(tmp_path / "h2"))
    html = open(path, encoding="utf-8").read()
    assert "▶ 0:12" in html  # span fallback instead of link


def test_render_missing_image_tolerated(tmp_path, mini_notes):
    notes = _as_file(mini_notes, tmp_path)
    path = render_html(notes, out_dir=str(tmp_path / "h3"))
    html = open(path, encoding="utf-8").read()
    assert "images/" not in html, "missing source image must be skipped silently"
