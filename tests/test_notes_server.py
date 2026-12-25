"""`skim open`: notes served with an ask panel; questions answered on localhost."""
from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request

import pytest

from src.export import notes_server as srv
from src.export.html_renderer import render_html
from src.rag.types import Answer, Chunk, Citation


@pytest.fixture
def served(tmp_path, mini_notes, slide_image):
    html = render_html(mini_notes, out_dir=str(tmp_path / "html"),
                       video_url="https://youtu.be/abcdefghijk")
    asked = []

    def ask(q):
        asked.append(q)
        if q == "boom":
            raise RuntimeError("groq down")
        return {"text": "JWT is stateless [1].", "refused": False,
                "citations": [{"n": 1, "at": "01:05", "section": "Auth",
                               "url": "https://youtu.be/abcdefghijk?t=65"}]}

    server = srv.bind(port=18765, handler=srv.make_handler(html, ask))
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    yield base, html, asked
    server.shutdown()
    server.server_close()


def _post(url, body, headers=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def test_served_page_has_panel_but_file_on_disk_does_not(served):
    base, html, _ = served
    page = urllib.request.urlopen(base + "/").read().decode()
    assert "ask the lecture" in page and srv.ASK_PATH in page
    assert "Lecture Notes" in page
    on_disk = open(html, encoding="utf-8").read()
    assert "data-skim-live" not in on_disk    # shared copies stay static


def test_panel_comes_after_edit_script_so_save_a_copy_strips_it(served):
    base, _, _ = served
    page = urllib.request.urlopen(base + "/").read().decode()
    assert page.index("window.downloadEdits = downloadEdits") < page.index("[data-skim-live]")


def test_ask_roundtrip(served):
    base, _, asked = served
    code, data = _post(base + srv.ASK_PATH, {"question": "  is JWT stateless? "})
    assert code == 200
    assert data["citations"][0]["url"].endswith("?t=65")
    assert asked == ["is JWT stateless?"]


def test_ask_rejects_empty_and_reports_errors(served):
    base, _, _ = served
    assert _post(base + srv.ASK_PATH, {"question": "  "})[0] == 400
    code, data = _post(base + srv.ASK_PATH, {"question": "boom"})
    assert code == 500 and "groq down" in data["error"]


def test_ask_refuses_other_websites(served):
    base, _, asked = served
    code, _ = _post(base + srv.ASK_PATH, {"question": "hi"},
                    headers={"Origin": "https://evil.example"})
    assert code == 403 and asked == []
    host = base.split("//")[1]
    assert _post(base + srv.ASK_PATH, {"question": "hi"},
                 headers={"Origin": f"http://{host}"})[0] == 200


def test_no_path_traversal(served, tmp_path):
    base, _, _ = served
    (tmp_path / "secret.txt").write_text("nope")
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(base + "/../secret.txt")
    assert e.value.code == 404
    with pytest.raises(urllib.error.HTTPError):
        urllib.request.urlopen(base + "/%2e%2e/secret.txt")


def test_bind_skips_busy_port():
    a = srv.bind(port=18790, handler=srv.make_handler(__file__, lambda q: {}))
    try:
        b = srv.bind(port=18790, handler=srv.make_handler(__file__, lambda q: {}))
        assert b.server_address[1] != a.server_address[1]
        b.server_close()
    finally:
        a.server_close()


def test_answer_payload_formats_citations():
    c = Chunk(chunk_id="abcdefghijk:000065", video_id="abcdefghijk", video_title="T",
              section_title="Auth", start_sec=65.0, end_sec=90.0, text="x")
    ans = Answer(text="yes [1]", citations=[Citation(n=1, chunk=c, url="https://youtu.be/x?t=65")])
    p = srv.answer_payload(ans)
    assert p == {"text": "yes [1]", "refused": False,
                 "citations": [{"n": 1, "at": "01:05", "section": "Auth",
                                "url": "https://youtu.be/x?t=65"}]}


def test_refusal_is_worded_for_one_lecture():
    p = srv.answer_payload(Answer(text="I couldn't find this in your indexed lectures.", refused=True))
    assert p["refused"] and p["text"] == srv.NOT_IN_LECTURE and p["citations"] == []
