"""`skim open` — serve a lecture's notes.html on localhost with an "ask" box.

The notes file on disk stays a plain static page. The question panel is
injected only when the page is served from here, so shared copies (WhatsApp,
GitHub Pages, "save a copy") never carry it, and the Groq key in .env never
reaches the browser: the page POSTs the question to this server, which answers
from that one lecture's transcript with timestamp citations.
"""
from __future__ import annotations

import json
import mimetypes
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Callable
from urllib.parse import unquote, urlsplit

ASK_PATH = "/skim-api/ask"
DEFAULT_PORT = 8765   # fixed, so in-browser edits (localStorage is per-origin) persist between runs
NOT_IN_LECTURE = "This lecture doesn't cover that — try rephrasing, or ask about something it explains."

ASK_PANEL = r"""
<style data-skim-live>
.skim-ask-btn{position:fixed;left:18px;bottom:16px;z-index:10;border:0;border-radius:14px;
padding:7px 16px;font:600 .9em Georgia,serif;background:#7c5cff;color:#fff;cursor:pointer;
box-shadow:0 2px 8px rgba(0,0,0,.25)}
.skim-ask{position:fixed;left:18px;bottom:58px;z-index:10;width:min(420px,calc(100vw - 36px));
max-height:70vh;display:flex;flex-direction:column;background:#fffdf5;border:1px solid #e4d9b8;
border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.22);font-family:Georgia,serif;color:#1c1c1c}
.skim-ask[hidden]{display:none}
.skim-ask header{padding:10px 14px;border-bottom:1px dashed #e4d9b8;font-weight:700;color:#5f4f2f}
.skim-ask header small{font-weight:400;color:#8a7f5c}
.skim-ask .log{overflow-y:auto;padding:10px 14px;flex:1;font-size:.93em;line-height:1.45}
.skim-ask .q{margin:.8em 0 .3em;font-weight:700;color:#5f79ff}
.skim-ask .a{white-space:pre-wrap}
.skim-ask .a code{font-size:.9em;background:#efe9ff;border-radius:4px;padding:0 4px}
.skim-ask .a.refused,.skim-ask .a.err{color:#8a7f5c;font-style:italic}
.skim-ask .cite{display:inline-block;font:600 .72em monospace;color:#fff;background:#7c5cff;
border-radius:8px;padding:0 6px;margin:0 1px;text-decoration:none;vertical-align:1px}
.skim-ask .srcs{margin-top:.4em;font-size:.82em;color:#6b6142}
.skim-ask .srcs a{color:#7c5cff}
.skim-ask form{display:flex;gap:8px;padding:10px 14px;border-top:1px dashed #e4d9b8}
.skim-ask input{flex:1;border:1px solid #e4d9b8;border-radius:10px;padding:7px 10px;
font:inherit;background:#fff}
.skim-ask form button{border:0;border-radius:10px;padding:7px 14px;background:#7c5cff;
color:#fff;font:inherit;cursor:pointer}
.skim-ask form button:disabled{opacity:.5;cursor:wait}
@media print{.skim-ask,.skim-ask-btn{display:none}}
</style>
<button class="skim-ask-btn" data-skim-live type="button">ask the lecture</button>
<div class="skim-ask" data-skim-live hidden>
  <header>Ask about this lecture <small>· answers cite the moment it was said</small></header>
  <div class="log"></div>
  <form><input placeholder="ask anything this lecture explains"
    autocomplete="off"><button type="submit">ask</button></form>
</div>
<script data-skim-live>
(function(){
  var btn = document.querySelector('.skim-ask-btn');
  var panel = document.querySelector('.skim-ask');
  var log = panel.querySelector('.log');
  var form = panel.querySelector('form');
  var input = form.querySelector('input');
  var send = form.querySelector('button');

  btn.addEventListener('click', function(){
    panel.hidden = !panel.hidden;
    if (!panel.hidden) input.focus();
  });

  function el(tag, cls, text){
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // **bold** and `code` from the model, built as nodes (never innerHTML)
  function inline(box, str){
    var re = /\*\*([^*]+)\*\*|`([^`]+)`/g, last = 0, m;
    while ((m = re.exec(str))){
      box.appendChild(document.createTextNode(str.slice(last, m.index)));
      box.appendChild(m[1] != null ? el('b', null, m[1]) : el('code', null, m[2]));
      last = re.lastIndex;
    }
    box.appendChild(document.createTextNode(str.slice(last)));
  }

  function citeChip(n, byN){
    var c = byN[n];
    var a = el(c && c.url ? 'a' : 'span', 'cite', c ? c.at : n);
    if (c && c.url){ a.href = c.url; a.target = '_blank'; a.rel = 'noopener'; }
    if (c) a.title = c.section || c.at;
    return a;
  }

  function renderAnswer(data){
    var box = el('div', 'a' + (data.refused ? ' refused' : ''));
    var byN = {};
    (data.citations || []).forEach(function(c){ byN[c.n] = c; });
    var re = /\[(\d+)\]/g, last = 0, m, text = data.text || '';
    while ((m = re.exec(text))){
      inline(box, text.slice(last, m.index));
      box.appendChild(citeChip(+m[1], byN));
      last = re.lastIndex;
    }
    inline(box, text.slice(last));
    if (data.citations && data.citations.length){
      var srcs = el('div', 'srcs');
      data.citations.forEach(function(c, i){
        if (i) srcs.appendChild(document.createTextNode(' · '));
        var a = el(c.url ? 'a' : 'span', null, c.at + (c.section ? ' ' + c.section : ''));
        if (c.url){ a.href = c.url; a.target = '_blank'; a.rel = 'noopener'; }
        srcs.appendChild(a);
      });
      box.appendChild(srcs);
    }
    return box;
  }

  form.addEventListener('submit', function(ev){
    ev.preventDefault();
    var q = input.value.trim();
    if (!q || send.disabled) return;
    log.appendChild(el('div', 'q', q));
    var pending = el('div', 'a refused', 'thinking…');
    log.appendChild(pending);
    log.scrollTop = log.scrollHeight;
    input.value = '';
    send.disabled = true;
    fetch('__ASK_PATH__', {method: 'POST', headers: {'Content-Type': 'application/json'},
                           body: JSON.stringify({question: q})})
      .then(function(r){ return r.json().then(function(d){ return [r.ok, d]; }); })
      .then(function(res){
        var ok = res[0], d = res[1];
        log.replaceChild(ok ? renderAnswer(d)
                            : el('div', 'a err', d.error || 'something went wrong'), pending);
      })
      .catch(function(){
        log.replaceChild(el('div', 'a err',
          'skim isn\u2019t running any more \u2014 run `python skim.py open` again'), pending);
      })
      .then(function(){ send.disabled = false; log.scrollTop = log.scrollHeight; input.focus(); });
  });

  // "save a copy" must not carry the live ask panel into the static file.
  var orig = window.downloadEdits;
  if (orig){
    window.downloadEdits = function(){
      var clone = document.documentElement.cloneNode(true);
      clone.querySelectorAll('[data-skim-live]').forEach(function(n){ n.remove(); });
      var b = new Blob(['<!DOCTYPE html>\n' + clone.outerHTML], {type: 'text/html'});
      var a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = 'notes-edited.html';
      document.body.appendChild(a); a.click(); a.remove();
    };
  }
})();
</script>
""".replace("__ASK_PATH__", ASK_PATH)


def inject_panel(html: str) -> str:
    """Append the ask panel. It goes after everything (the renderer's edit
    script sits after </html>) so it can wrap that script's downloadEdits."""
    return html + ASK_PANEL


def answer_payload(ans) -> dict:
    """Serialise a src.rag.types.Answer for the page."""
    from src.rag.answer import format_timestamp
    return {
        "text": (NOT_IN_LECTURE if ans.refused else ans.text),
        "refused": ans.refused,
        "citations": [
            {"n": c.n, "at": format_timestamp(c.chunk.start_sec),
             "section": c.chunk.section_title, "url": c.url}
            for c in ans.citations
        ],
    }


def make_handler(html_path: str, ask: Callable[[str], dict]):
    """Request handler serving one notes page, its assets, and the ask endpoint."""
    root = os.path.realpath(os.path.dirname(html_path))

    class Handler(BaseHTTPRequestHandler):
        server_version = "skim"

        def log_message(self, *args):   # keep the terminal quiet
            pass

        def _send(self, code, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code, obj):
            self._send(code, json.dumps(obj).encode("utf-8"), "application/json")

        def do_GET(self):
            path = unquote(urlsplit(self.path).path)
            if path in ("/", "/notes.html"):
                with open(html_path, encoding="utf-8") as f:
                    html = inject_panel(f.read())
                return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
            # assets next to the notes (images/ when rendered without embedding)
            target = os.path.realpath(os.path.join(root, path.lstrip("/")))
            if target.startswith(root + os.sep) and os.path.isfile(target):
                ctype = mimetypes.guess_type(target)[0] or "application/octet-stream"
                with open(target, "rb") as f:
                    return self._send(200, f.read(), ctype)
            self._send(404, b"not found", "text/plain")

        def do_POST(self):
            if urlsplit(self.path).path != ASK_PATH:
                return self._send(404, b"not found", "text/plain")
            # Only this page may spend the user's Groq key: refuse requests
            # another website makes to localhost from the user's browser.
            origin = self.headers.get("Origin")
            host = self.headers.get("Host", "")
            if origin and urlsplit(origin).netloc != host:
                return self._json(403, {"error": "forbidden origin"})
            try:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(min(length, 20_000)) or b"{}")
                question = str(body.get("question", "")).strip()[:1000]
            except (ValueError, AttributeError):
                return self._json(400, {"error": "bad request"})
            if not question:
                return self._json(400, {"error": "empty question"})
            try:
                return self._json(200, ask(question))
            except Exception as e:   # surface it in the panel instead of a dead spinner
                return self._json(500, {"error": f"couldn't answer: {e}"})

    return Handler


def bind(port: int = DEFAULT_PORT, tries: int = 20, handler=None) -> HTTPServer:
    """Bind 127.0.0.1 on ``port`` or the next free one."""
    last = None
    for p in range(port, port + tries):
        try:
            return HTTPServer(("127.0.0.1", p), handler)
        except OSError as e:   # in use
            last = e
    raise OSError(f"no free port in {port}-{port + tries - 1}: {last}")


def lecture_asker(base_dir: str, video_id: str):
    """Index this lecture (incremental) and return ask(question) -> payload,
    restricted to this one video. Models load once, here."""
    from src.rag.answer import GroqLLM, answer
    from src.rag.cli import MIN_RERANK_SCORE, _open
    from src.rag.embed import FastEmbedReranker
    from src.rag.index import index_video
    from src.rag.retrieve import search

    store, embedder = _open(base_dir)
    stats = index_video(os.path.join(base_dir, "data", "jobs", video_id), store, embedder)
    if stats.get("chunks", 0) == 0 and not store.existing_shas(video_id):
        raise FileNotFoundError(f"no transcript for '{video_id}' — nothing to answer from")
    reranker = FastEmbedReranker()
    llm = GroqLLM()
    # Load both models now (behind the "load" spinner), not on the first question.
    embedder.embed_query("warm up")
    reranker.score("warm up", ["warm up"])

    def ask(question: str) -> dict:
        hits = search(store, embedder, question, mode="hybrid+rerank", k=5,
                      reranker=reranker, video_ids=[video_id])
        return answer_payload(answer(question, hits, llm, min_rerank_score=MIN_RERANK_SCORE))

    return ask, store
