import os
from types import SimpleNamespace

import pytest

from src.export.pdf_exporter import locate_chrome, export_pdf


def test_render_embeds_images_as_data_uris(tmp_path, mini_notes, slide_image):
    from src.export.html_renderer import render_html
    path = render_html(mini_notes, out_dir=str(tmp_path / "h"))
    html = open(path, encoding="utf-8").read()
    assert "data:image/jpeg;base64," in html
    assert "images/" not in html, "embedded mode must not reference files"
    assert not os.path.exists(tmp_path / "h" / "images"), "no image dir needed"
    assert "method flow" in html
    assert os.path.getsize(path) > 1000


def test_render_file_mode_still_available(tmp_path, mini_notes, slide_image):
    from src.export.html_renderer import render_html
    path = render_html(mini_notes, out_dir=str(tmp_path / "h2"),
                       embed_images=False)
    html = open(path, encoding="utf-8").read()
    assert "images/slide_00.jpg" in html
    assert os.path.exists(tmp_path / "h2" / "images" / "slide_00.jpg")
    assert "data:image" not in html


def test_locate_chrome_found(monkeypatch):
    monkeypatch.setattr(os.path, "exists", lambda p: "Chrome.app" in p)
    assert "Chrome.app" in locate_chrome()


def test_locate_chrome_missing(monkeypatch):
    monkeypatch.setattr(os.path, "exists", lambda p: False)
    monkeypatch.setattr("src.export.pdf_exporter.shutil.which", lambda c: None)
    assert locate_chrome() is None


def test_export_pdf_runs_chrome_with_file_url(tmp_path, monkeypatch):
    html = tmp_path / "notes.html"
    html.write_text("<html></html>")
    seen = {}
    pdf = tmp_path / "notes.pdf"

    def fake_run(cmd, capture_output=None, timeout=None):
        seen["cmd"] = cmd
        pdf.write_bytes(b"%PDF-1.4" + b"x" * 2000)
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr("src.export.pdf_exporter.subprocess.run", fake_run)
    monkeypatch.setattr("src.export.pdf_exporter.locate_chrome",
                        lambda: "/Fake/Chrome")
    out = export_pdf(str(html), str(pdf))
    assert seen["cmd"][0] == "/Fake/Chrome"
    assert "file://" + str(html) in seen["cmd"][-1]
    assert out == str(pdf) and os.path.exists(out)


def test_export_pdf_error_on_bad_render(tmp_path, monkeypatch):
    html = tmp_path / "notes.html"
    html.write_text("<html></html>")

    def fake_run(cmd, capture_output=None, timeout=None):
        return SimpleNamespace(returncode=1,
                               stderr=b"boom")

    monkeypatch.setattr("src.export.pdf_exporter.subprocess.run", fake_run)
    monkeypatch.setattr("src.export.pdf_exporter.locate_chrome",
                        lambda: "/Fake/Chrome")
    with pytest.raises(RuntimeError):
        export_pdf(str(html), str(tmp_path / "x.pdf"))


def test_export_pdf_raises_without_chrome(tmp_path, monkeypatch):
    monkeypatch.setattr("src.export.pdf_exporter.locate_chrome", lambda: None)
    with pytest.raises(RuntimeError):
        export_pdf(str(tmp_path / "x.html"), str(tmp_path / "x.pdf"))
