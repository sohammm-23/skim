import os
from types import SimpleNamespace

import pytest

from src.export import notion_exporter as ne


def test_build_blocks_structure(mini_notes):
    blocks = ne.build_blocks(mini_notes, notion=None)
    kinds = [next(iter(b)) for b in blocks]
    assert kinds[0] == "heading_1"
    assert "callout" in kinds and "bulleted_list_item" in kinds
    assert kinds.count("heading_2") == 2
    joined = str(blocks)
    assert "Reliable systems" in joined
    assert "ACID" in joined and "delegated auth" in joined
    # no image ref without a client -> caption quote still present
    assert "method flow" in joined


def test_export_refuses_without_config(monkeypatch, mini_notes):
    monkeypatch.setenv("NOTION_TOKEN", "")
    monkeypatch.setenv("NOTION_PARENT_ID", "")
    out = ne.export_notion(mini_notes)
    assert out["ok"] is False and "NOTION_TOKEN" in out["error"]


class _FakeResp(SimpleNamespace):
    def raise_for_status(self):
        pass

    def json(self):
        return self._json


def test_export_happy_path_with_mocked_http(monkeypatch, tmp_path, mini_notes, slide_image):
    calls = []

    def fake_post(url, headers=None, timeout=0, json=None, **kw):
        calls.append(("POST", url, json))
        if "/pages" in url:
            body = SimpleNamespace(icon=None)
            return _FakeResp(status_code=200, _json={"id": "page123", "url": "n"},
                             headers={}, icon=body)
        if "/file_uploads" in url:
            return _FakeResp(status_code=200,
                             _json={"id": "fu1", "upload_url": "https://put.here/x"},
                             headers={})
        return _FakeResp(status_code=200, _json={}, headers={})

    def fake_put(url, data=None, timeout=0, headers=None):
        calls.append(("PUT", url))
        return _FakeResp(status_code=200, _json={"id": "fu1"}, headers={},
                         raise_for_status=lambda: None)

    monkeypatch.setattr("src.export.notion_exporter.requests.post", fake_post)
    monkeypatch.setattr("src.export.notion_exporter.requests.put", fake_put)
    monkeypatch.setenv("NOTION_TOKEN", "tok")
    monkeypatch.setenv("NOTION_PARENT_ID", "parentA")

    client = ne.NotionClient()
    # make image upload resolvable via mocked BASE_DIR fixture target
    monkeypatch.setattr(ne, "BASE_DIR", str(tmp_path))
    out = ne.export_notion(mini_notes, notion=client, image_dir_base=str(tmp_path))

    assert out["ok"] is True and out["page_id"] == "page123"
    page_calls = [c for c in calls if c[0] == "POST" and "/pages" in c[1]]
    assert page_calls and page_calls[0][2]["parent"] == {"page_id": "parentA"}
    children = page_calls[0][2]["children"]
    assert children[0].get("heading_1")
    # image upload attempted through file_uploads flow
    assert any(c[0] == "POST" and c[1] == "https://api.notion.com/v1/file_uploads"
               for c in calls)
    assert any(c[0] == "PUT" for c in calls)
    # uploaded image lands as file_upload block
    assert any("file_upload" in b.get("image", {}) for b in children if "image" in b)
