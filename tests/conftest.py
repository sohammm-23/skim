import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

import os
import pytest


@pytest.fixture
def mini_notes():
    """A compact notes.json equivalent used by renderer/exporter tests."""
    return {
        "duration": 120.0,
        "sections": [
            {"title": "Foundations", "tldr": "Backend > CRUD APIs",
             "ts_start": 0.0, "ts_end": 60.0,
             "points": ["Reliable systems", "Scalability"],
             "key_terms": [{"term": "ACID", "definition": "db guarantees"}],
             "callouts": [
                 {"type": "definition", "text": "Middleware = pipeline code"},
                 {"type": "misconception", "text": "REST != security"}],
             "qa": [{"q": "What covers RBAC?", "a": "Role-based access."}],
             "images": [{"image": "tests_assets/slide_00.jpg", "ts_start": 12.0,
                         "ts_end": 40.0, "ocr_text": "HTTP methods",
                         "caption": "method flow"}]},
            {"title": "Auth & Security", "tldr": "AuthN vs AuthZ",
             "ts_start": 60.0, "ts_end": 120.0,
             "points": ["JWT is stateless"],
             "key_terms": [{"term": "OAuth", "definition": "delegated auth"}],
             "callouts": [], "qa": [], "images": []},
        ],
        "master": {
            "intro": "A tour of backend engineering",
            "agenda": ["Foundations", "Auth & Security"],
            "recap": ["Learn HTTP deep", "Secure by default"],
            "misconceptions": ["Databases are always ACID"],
            "glossary": [{"term": "ACID", "definition": "atomic, consistent…"}],
            "concepts": [{"name": "ACID", "oneliner": "db guarantees"},
                         {"name": "OAuth", "oneliner": "delegated auth"}],
        },
    }


@pytest.fixture
def slide_image(tmp_path, monkeypatch):
    """Create a REAL tiny JPEG (renderers may decode it) at a path the
    exporters resolve module-BASE-relative."""
    from PIL import Image
    assets = tmp_path / "tests_assets"
    assets.mkdir()
    p = assets / "slide_00.jpg"
    Image.new("RGB", (320, 200), "white").save(p, "JPEG")
    monkeypatch.setattr("src.export.html_renderer.BASE_DIR", str(tmp_path))
    monkeypatch.setattr("src.export.obsidian_exporter.BASE_DIR", str(tmp_path))
    monkeypatch.setattr("src.export.notion_exporter.BASE_DIR", str(tmp_path))
    return p
